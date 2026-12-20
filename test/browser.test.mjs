// Real-browser tests. Usage: npm test
// LIB=path/to/file.js tests another build; MODE limits the run, e.g. MODE=rules,webkit.
//
//   rules    Chrome as it is
//   link     Chrome without Speculation Rules
//   none     Chrome also without <link rel=prefetch> and requestIdleCallback (Safari)
//   firefox, webkit  the real engines; need: npx playwright install firefox webkit
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as playwright from 'playwright';

const libPath = process.env.LIB || new URL('../instantfetch.min.js', import.meta.url);
const lib = readFileSync(libPath, 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let server, base;
let hits = [];
const pages = new Map();

const html = (body, attrs = '', head = '') =>
  `<!doctype html><html><head>${head}<link rel="icon" href="data:,"></head>` +
  `<body style="margin:0">${body}<script src="/lib.js" ${attrs}></script></body></html>`;
const link = (href, extra = '') =>
  `<p style="margin:0;height:40px"><a href="${href}" ${extra}><b>one</b> <i>two</i></a></p>`;

before(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/lib.js') {
      res.setHeader('content-type', 'text/javascript');
      return res.end(lib);
    }
    const page = pages.get(req.url);
    hits.push({ url: req.url, purpose: req.headers['sec-purpose'] || '' });
    res.setHeader('content-type', 'text/html');
    res.setHeader('cache-control', page?.cache || 'max-age=60');
    if (page?.csp) res.setHeader('content-security-policy', page.csp);
    res.end(page?.html || '<!doctype html><title>target</title>ok');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://localhost:${server.address().port}`;
});
after(() => { server.closeAllConnections(); server.close(); });

const count = (url) => hits.filter((h) => h.url === url).length;
const NO_VIEWPORT = 'data-no-viewport';

const modes = (process.env.MODE || 'rules,link,none').split(',');
const limitFeatures = (mode) => {
  if (mode !== 'link' && mode !== 'none') return;
  const supports = HTMLScriptElement.supports;
  HTMLScriptElement.supports = (t) => t !== 'speculationrules' && supports.call(HTMLScriptElement, t);
  if (mode === 'link') return;
  delete window.requestIdleCallback;
  const has = DOMTokenList.prototype.supports;
  DOMTokenList.prototype.supports = function (t) {
    return t !== 'prefetch' && t !== 'prerender' && has.call(this, t);
  };
};

// Chrome's own network estimate varies from run to run, so tests use a fixed one.
const setConnection = (overrides) => {
  const value = Object.assign(new EventTarget(),
    { saveData: false, effectiveType: '4g', downlink: 10, rtt: 50 }, overrides);
  Object.defineProperty(Navigator.prototype, 'connection', { configurable: true, get: () => value });
};

for (const name of modes) {
  describe(name, () => {
    let browser;
    before(async () => { browser = await (playwright[name] || playwright.chromium).launch(playwright[name] ? {} : { channel: process.env.CHANNEL || 'chrome' }); });
    after(() => browser.close());

    // Opens a fixture page, runs fn, and fails on any uncaught page error.
    const run = async (body, fn, { attrs = NO_VIEWPORT, csp, head, init, network = {}, context = {} } = {}) => {
      hits = [];
      pages.clear();
      pages.set('/', { html: html(body, attrs, head), csp });
      const ctx = await browser.newContext(context);
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.addInitScript(limitFeatures, name);
      await page.addInitScript(setConnection, network);
      if (init) await page.addInitScript(init);
      try {
        await page.goto(base + '/');
        await sleep(150);
        await fn(page, ctx);
        assert.deepEqual(errors, [], 'uncaught page errors');
      } finally {
        await ctx.close();
      }
    };

    // Without a method that works, the library must stay out of the way.
    if (name === 'none' || name === 'webkit') {
      test('makes no request and raises no error', () =>
        run(link('/a') + link('/b', 'data-prefetch'), async (page) => {
          await page.hover('b');
          await page.evaluate(() => document.querySelector('b').dispatchEvent(new Event('touchstart', { bubbles: true })));
          await sleep(1500);
          assert.deepEqual(hits.slice(1), []);
        }, { attrs: '' }));

      test('prefetch() rejects and links still work', () => run(link('/a'), async (page) => {
        assert.equal(await page.evaluate(() => InstantFetch.supports.prefetch()), false);
        assert.equal(await page.evaluate(() => InstantFetch.prefetch('/a').then(() => 'loaded', () => 'rejected')), 'rejected');
        await page.click('b');
        await page.waitForURL('**/a');
        assert.equal(count('/a'), 1);
      }));
      return;
    }

    test('hover prefetches the link once', () => run(link('/a'), async (page) => {
      await page.hover('b');
      await sleep(700);
      assert.ok(count('/a') >= 1, 'not fetched');
      assert.ok(count('/a') <= 2, 'fetched more than prefetch + prerender');
    }));

    test('keeps the trailing slash of the URL', () => run(link('/dir/'), async (page) => {
      await page.hover('b');
      await sleep(700);
      assert.ok(count('/dir/') >= 1);
      assert.equal(count('/dir'), 0);
    }));

    test('data-* options on the script tag are applied', () =>
      run(link('/a'), async (page) => {
        await page.hover('b');
        await sleep(900);
        assert.equal(count('/a'), 0);
      }, { attrs: 'data-no-viewport data-no-hover' }));

    test('never touches unsafe links', () => {
      const urls = ['/logout', '/cart', '/Logout', '/cikis', '/shop?add-to-cart=3'];
      const body = urls.map((u) => link(u)).join('') + link('/ok', 'data-no-prefetch');
      return run(body, async (page) => {
        for (const b of await page.$$('b')) { await b.hover(); await sleep(450); }
        assert.deepEqual(hits.slice(1), []);
      });
    });

    test('viewport prefetching works and is capped', () => {
      const body = Array.from({ length: 30 }, (_, i) => link('/v' + i)).join('');
      return run(body, async () => {
        await sleep(5000);
        const n = new Set(hits.map((h) => h.url).filter((u) => u.startsWith('/v'))).size;
        assert.ok(n >= 3, `only ${n} fetched`);
        assert.ok(n <= 6, `${n} fetched`);
      }, { attrs: '', context: { viewport: { width: 800, height: 1200 } } });
    });

    test('blocked network causes no request and no uncaught error', () =>
      run(link('/a'), async (page) => {
        await page.hover('b');
        await page.mouse.down();
        await sleep(500);
        assert.equal(count('/a'), 0);
      }, { network: { saveData: true } }));

    test('survives a missing requestIdleCallback and hide/show', () =>
      run(link('/a'), async (page) => {
        await page.evaluate(() => {
          let s = 'hidden';
          Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s });
          document.dispatchEvent(new Event('visibilitychange'));
          s = 'visible';
          document.dispatchEvent(new Event('visibilitychange'));
          window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
        });
        await page.hover('b');
        await sleep(600);
        assert.ok(count('/a') >= 1);
      }, { init: () => { delete window.requestIdleCallback; } }));

    test('moving inside a link does not restart the hover timer', () =>
      run(link('/a'), async (page) => {
        const b = await (await page.$('b')).boundingBox();
        const i = await (await page.$('i')).boundingBox();
        for (let n = 0; n < 12; n++) {
          const box = n % 2 ? i : b;
          await page.mouse.move(box.x + 5, box.y + 5);
          await sleep(35);
        }
        assert.ok(count('/a') >= 1);
      }));

    test('SVG links and document-level events are harmless', () =>
      run('<svg width="100" height="40"><a href="/svg"><rect width="100" height="40"/></a></svg>', async (page) => {
        await page.hover('rect');
        await page.evaluate(() => {
          for (const t of ['mouseover', 'mouseout', 'mousedown', 'touchstart']) document.dispatchEvent(new Event(t));
        });
        await sleep(400);
        assert.equal(hits.length, 1);
      }));

    test('links added later are handled', () => run('', async (page) => {
      await page.evaluate(() => { document.body.insertAdjacentHTML('afterbegin', '<a href="/late">late</a>'); });
      await sleep(2500);
      assert.ok(count('/late') >= 1);
    }, { attrs: '' }));

    test('public promises settle and duplicates share one request', () => run('', async (page) => {
      const r = await page.evaluate(() => {
        const one = InstantFetch.prefetch('/p');
        const two = InstantFetch.prefetch('/p');
        return Promise.race([
          Promise.all([one, two]).then((x) => x.length),
          new Promise((r) => setTimeout(r, 2000, 'hung'))
        ]);
      });
      assert.equal(r, 2);
      await sleep(300);
      assert.equal(count('/p'), 1);
    }));

    test('falls back when CSP blocks inline rules', () => run(link('/a'), async (page) => {
      await page.hover('b');
      await sleep(900);
      assert.ok(count('/a') >= 1);
    }, { csp: "script-src 'self'" }));

    test('a click reuses a cacheable page', async (t) => {
      // Playwright bypasses Firefox's HTTP cache, so the reuse cannot be seen there.
      if (name === 'firefox') return t.skip('no HTTP cache under Playwright');
      await run(link('/a'), async (page) => {
        await page.hover('b');
        await sleep(400);
        const before = count('/a');
        assert.ok(before >= 1);
        await page.click('b');
        await page.waitForURL('**/a');
        assert.equal(count('/a'), before, 'requested again');
      });
    });

    test('a click navigates without a second request', async (t) => {
      if (name !== 'rules') return t.skip('speculation rules only');
      await run(link('/a'), async (page) => {
        await page.hover('b');
        await sleep(150);
        const before = count('/a');
        assert.equal(before, 1);
        await page.click('b');
        await page.waitForURL('**/a');
        assert.equal(hits.filter((h) => h.url === '/a' && !h.purpose).length, 0, 'plain navigation request made');
      });
    });

    test('long hovers become prerenders, two at most', async (t) => {
      if (name !== 'rules') return t.skip('speculation rules only');
      await run(['/a', '/b', '/c'].map((u) => link(u)).join(''), async (page) => {
        for (const b of await page.$$('b')) { await b.hover(); await sleep(400); }
        const live = await page.evaluate(() => InstantFetch.getPrerendered().map((u) => new URL(u).pathname));
        assert.deepEqual(live, ['/b', '/c']);
      });
    });

    test('init() after auto-init still applies options', () => run(link('/a'), async (page) => {
      await page.evaluate(() => InstantFetch.init({ enableHoverPrefetch: false }));
      await page.hover('b');
      await sleep(700);
      assert.equal(count('/a'), 0);
    }));

    test('tap prefetches, swipe does not', () => run(link('/a'), async (page) => {
      const fire = (type) => page.evaluate((t) =>
        document.querySelector('b').dispatchEvent(new Event(t, { bubbles: true })), type);
      await page.evaluate(() => {
        const b = document.querySelector('b');
        b.dispatchEvent(new Event('touchstart', { bubbles: true }));
        b.dispatchEvent(new Event('touchmove', { bubbles: true }));
      });
      await sleep(400);
      assert.equal(count('/a'), 0, 'swipe triggered a request');
      await fire('touchstart');
      await sleep(500);
      assert.ok(count('/a') >= 1, 'tap did not trigger a request');
    }));
  });
}

test('can be required without a DOM (SSR)', () => {
  const api = createRequire(import.meta.url)(libPath instanceof URL ? '../instantfetch.min.js' : libPath);
  assert.equal(typeof api.prefetch, 'function');
});
