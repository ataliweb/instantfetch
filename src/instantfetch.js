/*! InstantFetch 2.0.1 | MIT | https://github.com/ataliweb/instantfetch */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else if (typeof define === 'function' && define.amd) define(factory);
  else root.InstantFetch = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const hasDom = typeof window !== 'undefined' && typeof document !== 'undefined';

  const config = {
    // Timing (ms)
    hoverDelay: 65,          // hover time before prefetching
    minHoverDelay: 20,
    maxHoverDelay: 200,
    adaptiveTimingEnabled: true,
    upgradeDelay: 150,       // further hover time before prefetch becomes prerender
    touchDelay: 50,          // long enough to tell a tap from the start of a scroll
    viewportDelay: 300,      // how long a link must stay visible
    cacheTtl: 270000,        // Chrome drops prefetched pages after 5 minutes

    // Limits per page view
    maxPrefetch: 50,
    maxPrerender: 2,         // live prerenders; the oldest is cancelled
    maxViewportPrefetch: 6,  // links marked data-prefetch / data-prerender are not counted
    maxConcurrent: 4,
    requestsPerSecond: 3,    // for queued (viewport) requests

    intersectionThreshold: 0.1,
    intersectionRootMargin: '0px',

    // Network
    saveDataRespect: true,
    slowConnectionRespect: true,
    minBandwidth: 1.5,       // Mbps
    maxRtt: 500,
    prerenderMinBandwidth: 2,
    prerenderMaxRtt: 300,

    // Features
    enableSpeculationRules: true,
    enablePrerender: true,
    enableViewportPrefetch: true,
    enableHoverPrefetch: true,
    enableTouchPrerender: true,
    enableMousedownPrerender: true,
    enableLayeredUpgrade: true,
    enableMousePrediction: false,
    mousePredictionDistance: 100, // ms of movement to look ahead
    mouseVelocityThreshold: 0.5,  // px/ms
    enableBFCache: true,
    enableServiceWorker: false,
    enableCrossOrigin: false,
    allowedOrigins: [],      // when not empty, the only other origins allowed
    noVarySearch: '',        // e.g. 'params=("utm_source")'

    // Safety. Paths match anywhere in path + query, ignoring case.
    ignoredPaths: [
      '/logout', '/signout', '/sign-out', '/log-out', '/cikis', '/oturum-kapat',
      '/login', '/signin', '/sign-in', '/log-in', '/giris',
      '/cart', '/checkout', '/basket', '/sepet', '/odeme',
      '/admin', '/wp-admin', '/wp-login', '/dashboard',
      '/api/', '/ajax/', '/_next/', '/__',
      '?logout', '&logout', 'add-to-cart=', 'add_to_cart', 'action=', 'nonce=',
      '/unsubscribe', '/delete', '/remove',
      '.pdf', '.zip', '.exe', '.dmg'
    ],
    ignoredSelectors: [
      '[data-no-prefetch]', '[data-no-prefetch] *',
      '[data-instant="false"]', '[data-instant="false"] *',
      '[download]', '[data-method]', '[data-turbo-method]',
      '[target="_blank"]:not([data-prefetch])'
    ],

    onPrefetch: null,
    onPrerender: null,
    onNavigate: null,
    onError: null,
    debug: false
  };

  const prefetched = new Map();  // url -> { at, script, promise }
  const prerendered = new Map(); // url -> { at, script }
  const MARKED = '[data-prefetch],[data-prerender]';

  let initialized = false;
  let paused = false;
  let rulesBlocked = false;  // CSP refused our inline speculation rules
  let fetchUseless = false;  // pages are not cacheable, so fetch() cannot help
  let hoverDelay = config.hoverDelay;
  let bfCacheRestored = false;
  let nonce = '';
  let listeners = null;

  const now = () => performance.now();
  const log = (...args) => { if (config.debug) console.log('[InstantFetch]', ...args); };
  const ignore = () => {};

  // ── Environment ────────────────────────────────────────────────────────────

  // WebKit reports support for speculation rules without acting on them, so also look for
  // document.prerendering, which only engines that implement them have.
  const supportsRules = () => hasDom && !rulesBlocked && config.enableSpeculationRules &&
    'prerendering' in document &&
    !!HTMLScriptElement.supports && HTMLScriptElement.supports('speculationrules');

  const supportsLink = () => {
    if (!hasDom) return false;
    const list = document.createElement('link').relList;
    return !!(list && list.supports && list.supports('prefetch'));
  };

  const supportsPrefetch = () => hasDom && (supportsRules() || supportsLink() || 'fetch' in window);

  const connection = () => {
    const c = (hasDom && navigator.connection) || {};
    return {
      saveData: !!c.saveData,
      effectiveType: c.effectiveType || '4g',
      downlink: c.downlink ?? 10,
      rtt: c.rtt ?? 50,
      type: c.type || 'unknown'
    };
  };

  const canPrefetch = () => {
    if (paused || document.visibilityState === 'hidden') return false;
    const c = connection();
    return !(config.saveDataRespect && c.saveData) &&
      !(config.slowConnectionRespect && /2g$/.test(c.effectiveType)) &&
      c.downlink >= config.minBandwidth && c.rtt <= config.maxRtt;
  };

  const canPrerender = () => {
    const c = connection();
    return config.enablePrerender && supportsRules() && canPrefetch() &&
      c.effectiveType === '4g' &&
      c.rtt <= config.prerenderMaxRtt && c.downlink >= config.prerenderMinBandwidth &&
      !(navigator.deviceMemory < 4) && !(navigator.hardwareConcurrency < 4);
  };

  // ── Links ──────────────────────────────────────────────────────────────────

  // The URL is kept exactly as the click would request it, minus the fragment.
  const normalize = (url) => {
    try {
      const u = new URL(url, document.baseURI);
      if (!/^https?:$/.test(u.protocol)) return null;
      u.hash = '';
      return u.href;
    } catch (e) {
      return null;
    }
  };

  const isSameOrigin = (url) => new URL(url).origin === location.origin;

  const linkFrom = (target) =>
    target && target.closest ? target.closest('a[href]') : null;

  // Returns the URL to load for a link, or null when it must be left alone.
  const usableUrl = (link) => {
    if (!link || typeof link.href !== 'string') return null; // SVG links have an object here
    const url = normalize(link.href);
    if (!url || url === normalize(location.href)) return null;

    const u = new URL(url);
    if (u.protocol === 'http:' && location.protocol === 'https:') return null;
    if (u.origin !== location.origin) {
      if (!config.enableCrossOrigin && !('external' in link.dataset || 'prefetch' in link.dataset)) return null;
      if (config.allowedOrigins.length && !config.allowedOrigins.includes(u.origin)) return null;
    }

    const path = (u.pathname + u.search).toLowerCase();
    if (config.ignoredPaths.some((p) => path.includes(p.toLowerCase()))) return null;

    for (const selector of config.ignoredSelectors) {
      try {
        if (link.matches(selector)) return null;
      } catch (e) {
        log('invalid selector', selector);
      }
    }
    return url;
  };

  // ── Loading ────────────────────────────────────────────────────────────────

  const drop = (map, url) => {
    const entry = map.get(url);
    if (entry && entry.script) entry.script.remove(); // also cancels the speculation
    map.delete(url);
  };

  const isFresh = (map, url) => {
    const entry = map.get(url);
    if (!entry) return false;
    if (now() - entry.at < config.cacheTtl) return true;
    drop(map, url);
    return false;
  };

  const addRule = (type, url, eagerness) => {
    const rule = { source: 'list', urls: [url], eagerness };
    if (config.noVarySearch) rule.expects_no_vary_search = config.noVarySearch;
    // Cross-origin prefetches carry no cookies and must not expose the referring page.
    if (!isSameOrigin(url)) rule.referrer_policy = 'strict-origin-when-cross-origin';

    const script = document.createElement('script');
    script.type = 'speculationrules';
    if (nonce) script.nonce = nonce;
    script.textContent = JSON.stringify({ [type]: [rule] });
    document.head.appendChild(script);
    return script;
  };

  let inFlight = 0;

  const loadWithLink = (url, priority) => new Promise((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'prefetch';
    link.href = url;
    if (priority !== 'auto') link.fetchPriority = priority;
    link.onload = () => { link.remove(); resolve(url); };
    link.onerror = () => { link.remove(); reject(new Error('Prefetch failed: ' + url)); };
    document.head.appendChild(link);
  });

  // Only helps when the response may be reused from the HTTP cache, so stop if it may not.
  const loadWithFetch = async (url, priority) => {
    const res = await fetch(url, {
      credentials: 'same-origin',
      priority,
      headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' }
    });
    if (/no-store|no-cache|max-age=0/.test(res.headers.get('cache-control') || '')) {
      fetchUseless = true;
      log('pages are not cacheable; fetch fallback switched off');
    }
    await res.text(); // an unread body is never stored
    if (!res.ok) throw new Error('HTTP ' + res.status + ': ' + url);
    return url;
  };

  const loadWithWorker = (url) => {
    navigator.serviceWorker.controller.postMessage({ type: 'PREFETCH', url });
    return Promise.resolve(url);
  };

  // The loader for browsers without Speculation Rules, or null when none would help.
  const pickLoader = (url) => {
    const same = isSameOrigin(url);
    const worker = config.enableServiceWorker && navigator.serviceWorker && navigator.serviceWorker.controller;
    if (same && worker) return loadWithWorker;
    if (supportsLink()) return loadWithLink;
    return same && !fetchUseless ? loadWithFetch : null;
  };

  const loadWithoutRules = (load, url, priority) => {
    inFlight++;
    const done = () => { inFlight--; };
    const promise = load(url, priority);
    promise.then(done, done);
    return promise;
  };

  const prefetch = (target, options = {}) => {
    const { priority = 'auto', eagerness = 'immediate', eager = false, context = 'api' } = options;
    const url = hasDom ? normalize(target) : null;
    if (!url) return Promise.reject(new Error('Invalid URL: ' + target));
    if (isFresh(prefetched, url)) return prefetched.get(url).promise;
    if (prefetched.size >= config.maxPrefetch) return Promise.reject(new Error('Prefetch limit reached'));
    if (!eager && !canPrefetch()) return Promise.reject(new Error('Prefetch blocked'));

    const rules = supportsRules();
    const load = rules ? null : pickLoader(url);
    if (!rules && !load) return Promise.reject(new Error('Prefetch not possible: ' + url));

    log('prefetch', url, context);
    const entry = { at: now(), script: null, promise: null };
    prefetched.set(url, entry);
    if (rules) {
      entry.script = addRule('prefetch', url, eagerness);
      entry.promise = Promise.resolve(url);
    } else {
      entry.promise = loadWithoutRules(load, url, priority);
      entry.promise.catch((error) => {
        prefetched.delete(url);
        if (config.onError) config.onError(error, url);
      });
    }
    if (config.onPrefetch) config.onPrefetch(url, context);
    return entry.promise;
  };

  const prerender = (target, options = {}) => {
    const { eagerness = 'immediate', eager = false, context = 'api' } = options;
    const url = hasDom ? normalize(target) : null;
    if (!url) return Promise.reject(new Error('Invalid URL: ' + target));
    if (isFresh(prerendered, url)) return Promise.resolve(url);

    const allowed = eager ? config.enablePrerender && supportsRules() : canPrerender();
    if (!allowed || !isSameOrigin(url) || config.maxPrerender < 1) {
      return prefetch(url, { priority: 'high', eager, context });
    }

    log('prerender', url, context);
    while (prerendered.size >= config.maxPrerender) drop(prerendered, prerendered.keys().next().value);
    prerendered.set(url, { at: now(), script: addRule('prerender', url, eagerness) });
    if (config.onPrerender) config.onPrerender(url, context);
    return Promise.resolve(url);
  };

  // User-triggered loads: a refusal (slow network, limit reached) is not an error.
  const speculate = (kind, link, url, context) => {
    const newTab = link.target && link.target !== '_self';
    (kind === 'prerender' && !newTab ? prerender : prefetch)(url, { priority: 'high', context }).catch(ignore);
  };

  // The violation event is dispatched on the refused script itself.
  const onCspViolation = (event) => {
    if (event.disposition === 'report' || rulesBlocked) return;
    const ours = [...prefetched.values(), ...prerendered.values()].some((e) => e.script === event.target);
    if (!ours) return;
    rulesBlocked = true;
    log('CSP blocks speculation rules; add \'inline-speculation-rules\' to script-src');
    const urls = new Set([...prefetched.keys(), ...prerendered.keys()]);
    clearLoaded();
    for (const url of urls) prefetch(url, { priority: 'high', context: 'csp-fallback' }).catch(ignore);
  };

  // ── Queue ──────────────────────────────────────────────────────────────────

  let queue = [];
  let queueTimer = 0;
  let lastRun = -Infinity;

  const runNext = () => {
    const { url, type, options } = queue.shift();
    lastRun = now();
    (type === 'prerender' ? prerender : prefetch)(url, options).catch(ignore);
  };

  const pump = () => {
    if (queueTimer || !queue.length || !canPrefetch()) return;
    const wait = inFlight >= config.maxConcurrent ? 100 : lastRun + 1000 / config.requestsPerSecond - now();
    queueTimer = setTimeout(() => {
      queueTimer = 0;
      if (queue.length && canPrefetch() && inFlight < config.maxConcurrent) runNext();
      pump();
    }, Math.max(0, wait));
  };

  const enqueue = (url, type = 'prefetch', options = {}) => {
    queue.push({ url, type, options });
    pump();
  };

  const flush = () => { while (queue.length) runNext(); };

  // ── Intent: hover, focus, touch, press ─────────────────────────────────────

  let activeLink = null;
  let intentTimer = 0;
  let touchTimer = 0;
  let lastTouch = -Infinity;

  const cancelIntent = () => {
    clearTimeout(intentTimer);
    activeLink = null;
  };
  const cancelTouch = () => clearTimeout(touchTimer);

  const watchIntent = (link, context) => {
    if (link === activeLink) return; // still inside the same link
    cancelIntent();
    const url = usableUrl(link);
    if (!url) return;
    activeLink = link;
    intentTimer = setTimeout(() => {
      speculate('prefetch', link, url, context);
      if (!config.enableLayeredUpgrade || !canPrerender()) return;
      intentTimer = setTimeout(() => speculate('prerender', link, url, context), config.upgradeDelay);
    }, config.adaptiveTimingEnabled ? hoverDelay : config.hoverDelay);
  };

  const onMouseOver = (event) => {
    if (!config.enableHoverPrefetch || now() - lastTouch < 1000) return;
    const link = linkFrom(event.target);
    if (link) watchIntent(link, 'hover');
  };

  const onMouseOut = (event) => {
    if (activeLink && linkFrom(event.relatedTarget) !== activeLink) cancelIntent();
  };

  const onFocusIn = (event) => {
    const link = linkFrom(event.target);
    if (link && config.enableHoverPrefetch) watchIntent(link, 'keyboard');
  };

  const onTouchStart = (event) => {
    lastTouch = now();
    cancelTouch();
    if (!config.enableTouchPrerender) return;
    const link = linkFrom(event.target);
    const url = usableUrl(link);
    if (url) touchTimer = setTimeout(() => speculate('prerender', link, url, 'touch'), config.touchDelay);
  };

  const onMouseDown = (event) => {
    if (!config.enableMousedownPrerender || event.button !== 0 ||
        event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = linkFrom(event.target);
    const url = usableUrl(link);
    if (url) speculate('prerender', link, url, 'mousedown');
  };

  const onClick = (event) => {
    if (!config.onNavigate || event.defaultPrevented) return;
    const link = linkFrom(event.target);
    const url = link && typeof link.href === 'string' && normalize(link.href);
    if (url) config.onNavigate(url, prerendered.has(url) ? 'prerender' : prefetched.has(url) ? 'prefetch' : 'network');
  };

  // Opt-in: prefetches the link the pointer is heading for. elementFromPoint can force
  // layout, so it runs at most ten times a second.
  let lastMove = null;
  const onMouseMove = (event) => {
    const t = event.timeStamp;
    if (lastMove && t - lastMove.t < 100) return;
    const from = lastMove;
    lastMove = { x: event.clientX, y: event.clientY, t };
    if (!config.enableMousePrediction || !from || t - from.t > 300) return;
    const vx = (event.clientX - from.x) / (t - from.t);
    const vy = (event.clientY - from.y) / (t - from.t);
    if (Math.hypot(vx, vy) < config.mouseVelocityThreshold) return;
    const ahead = config.mousePredictionDistance;
    const link = linkFrom(document.elementFromPoint(event.clientX + vx * ahead, event.clientY + vy * ahead));
    const url = usableUrl(link);
    if (url) prefetch(url, { priority: 'low', context: 'prediction' }).catch(ignore);
  };

  // ── Viewport ───────────────────────────────────────────────────────────────

  let intersection = null;
  let mutations = null;
  let scanTimer = 0;
  let viewportCount = 0;
  let seen = new WeakSet();
  let visible = new Map(); // link -> dwell timer

  const onDwell = (link) => {
    visible.delete(link);
    intersection.unobserve(link);
    const marked = link.matches(MARKED);
    if (!marked && viewportCount >= config.maxViewportPrefetch) return;
    const url = usableUrl(link);
    if (!url || isFresh(prefetched, url)) return;
    if (!marked) viewportCount++;
    const full = 'prerender' in link.dataset || link.dataset.prefetch === 'prerender';
    enqueue(url, full ? 'prerender' : 'prefetch', { priority: 'low', context: 'viewport' });
  };

  const onIntersect = (entries) => {
    for (const { target, isIntersecting } of entries) {
      clearTimeout(visible.get(target));
      visible.delete(target);
      if (isIntersecting) visible.set(target, setTimeout(onDwell, config.viewportDelay, target));
    }
  };

  const scan = () => {
    scanTimer = 0;
    if (!intersection) return;
    const full = viewportCount >= config.maxViewportPrefetch;
    for (const link of document.querySelectorAll(full ? 'a[data-prefetch],a[data-prerender]' : 'a[href]')) {
      if (seen.has(link)) continue;
      seen.add(link);
      intersection.observe(link);
    }
  };

  const scheduleScan = () => { if (!scanTimer) scanTimer = setTimeout(scan, 200); };

  const stopViewport = () => {
    if (intersection) intersection.disconnect();
    if (mutations) mutations.disconnect();
    intersection = mutations = null;
    clearTimeout(scanTimer);
    scanTimer = 0;
    visible.forEach(clearTimeout);
    visible.clear();
    seen = new WeakSet();
  };

  const startViewport = () => {
    if (intersection || !initialized || !config.enableViewportPrefetch || !('IntersectionObserver' in window)) return;
    intersection = new IntersectionObserver(onIntersect, {
      threshold: config.intersectionThreshold,
      rootMargin: config.intersectionRootMargin
    });
    mutations = new MutationObserver((records) => {
      if (records.some((r) => r.addedNodes.length)) scheduleScan();
    });
    mutations.observe(document.body || document.documentElement, { childList: true, subtree: true });
    scan();
  };

  // ── Page lifecycle ─────────────────────────────────────────────────────────

  const clearLoaded = () => {
    for (const map of [prefetched, prerendered]) for (const url of [...map.keys()]) drop(map, url);
  };

  const cancelPending = () => {
    cancelIntent();
    cancelTouch();
    clearTimeout(queueTimer);
    queueTimer = 0;
    queue = [];
  };

  const restartViewport = () => {
    viewportCount = 0;
    stopViewport();
    startViewport();
  };

  const onPageShow = (event) => {
    if (!event.persisted || !config.enableBFCache) return;
    bfCacheRestored = true;
    clearLoaded();
    restartViewport();
  };

  const onVisibility = () => {
    if (document.visibilityState === 'hidden') {
      cancelIntent();
      cancelTouch();
    } else pump();
  };

  const navigationEntry = () => hasDom && performance.getEntriesByType
    ? performance.getEntriesByType('navigation')[0] : undefined;

  // How the current page itself was loaded.
  const loadedFrom = () => {
    const nav = navigationEntry();
    if (!nav) return 'unknown';
    if (nav.activationStart > 0) return 'prerender';
    if (nav.deliveryType === 'navigational-prefetch') return 'prefetch';
    if (nav.deliveryType === 'cache' || (nav.transferSize === 0 && nav.decodedBodySize > 0)) return 'cache';
    return 'network';
  };

  // A slow server needs an earlier start; a fast one can wait for clearer intent.
  const adaptDelay = () => {
    hoverDelay = config.hoverDelay;
    const nav = navigationEntry();
    if (!nav || loadedFrom() !== 'network') return;
    const ttfb = nav.responseStart - nav.requestStart;
    if (ttfb > 600) hoverDelay = Math.max(config.minHoverDelay, hoverDelay * 0.5);
    else if (ttfb < 100) hoverDelay = Math.min(config.maxHoverDelay, hoverDelay * 1.3);
    hoverDelay = Math.round(hoverDelay);
  };

  const start = () => {
    if (!initialized || listeners) return;
    const controller = new AbortController();
    listeners = controller;
    const on = (target, type, fn) =>
      target.addEventListener(type, fn, { capture: true, passive: true, signal: controller.signal });

    on(document, 'securitypolicyviolation', onCspViolation);
    on(document, 'mouseover', onMouseOver);
    on(document, 'mouseout', onMouseOut);
    on(document, 'mousedown', onMouseDown);
    on(document, 'focusin', onFocusIn);
    on(document, 'touchstart', onTouchStart);
    on(document, 'touchmove', cancelTouch);
    on(document, 'touchcancel', cancelTouch);
    on(document, 'visibilitychange', onVisibility);
    on(window, 'pageshow', onPageShow);
    on(window, 'pagehide', cancelPending);
    // Bubble phase on window, so that page handlers had the chance to cancel the click.
    window.addEventListener('click', onClick, { passive: true, signal: controller.signal });
    if (config.enableMousePrediction) on(document, 'mousemove', onMouseMove);
    if (navigator.connection && navigator.connection.addEventListener) on(navigator.connection, 'change', pump);

    adaptDelay();

    // Viewport work waits until the current page has finished loading.
    const idle = () => {
      if (window.requestIdleCallback) requestIdleCallback(startViewport, { timeout: 2000 });
      else setTimeout(startViewport, 200);
    };
    if (document.readyState === 'complete') idle();
    else on(window, 'load', idle);
    log('ready', connection());
  };

  // ── Public API ─────────────────────────────────────────────────────────────

  const configure = (options = {}) => {
    const wasViewport = config.enableViewportPrefetch;
    Object.assign(config, options);
    if (!initialized || !listeners) return;
    adaptDelay();
    if (wasViewport !== config.enableViewportPrefetch) restartViewport();
  };

  const init = (options) => {
    configure(options);
    if (initialized || !supportsPrefetch()) return;
    initialized = true;
    // A page that is itself being prerendered must not trigger further loads.
    if (document.prerendering) document.addEventListener('prerenderingchange', start, { once: true });
    else start();
  };

  const pause = () => {
    paused = true;
    cancelIntent();
    cancelTouch();
  };

  const resume = () => {
    paused = false;
    pump();
  };

  const reset = () => {
    cancelPending();
    clearLoaded();
    restartViewport();
  };

  const destroy = () => {
    cancelPending();
    clearLoaded();
    stopViewport();
    viewportCount = 0;
    if (listeners) listeners.abort();
    listeners = null;
    initialized = false;
  };

  const getStats = () => {
    const from = loadedFrom();
    const nav = navigationEntry();
    const hit = from === 'prefetch' || from === 'prerender';
    return {
      loadedFrom: from,
      prefetchHits: hit ? 1 : 0,
      prefetchMisses: from === 'unknown' || hit ? 0 : 1,
      hitRate: hit ? 1 : 0,
      avgLoadTime: nav && nav.loadEventEnd ? nav.loadEventEnd - Math.max(nav.startTime, nav.activationStart || 0) : null,
      navigationCount: nav ? 1 : 0,
      adaptiveDelay: hoverDelay,
      connection: connection()
    };
  };

  const features = () => ({
    speculationRules: supportsRules(),
    prefetch: supportsPrefetch(),
    prerender: supportsRules()
  });

  const getState = () => ({
    initialized,
    isPaused: paused,
    pageState: hasDom && document.visibilityState === 'hidden' ? 'hidden' : 'active',
    prefetchedCount: prefetched.size,
    prerenderedCount: prerendered.size,
    queueLength: queue.length,
    inFlightCount: inFlight,
    adaptiveDelay: hoverDelay,
    hitRate: getStats().hitRate,
    bfCacheSupported: bfCacheRestored,
    features: features()
  });

  const api = {
    init, configure, pause, resume, reset, destroy,
    prefetch, prerender, enqueue, flush,
    getState, getStats,
    getPrefetched: () => [...prefetched.keys()],
    getPrerendered: () => [...prerendered.keys()],
    supports: { speculationRules: supportsRules, prefetch: supportsPrefetch, all: features },
    version: '2.0.1'
  };

  if (!hasDom) return api;

  // ── Script tag options ─────────────────────────────────────────────────────

  const script = document.currentScript;
  const data = script ? script.dataset : {};
  if (script) nonce = script.nonce || '';

  const flags = {
    debug: ['debug', true],
    noViewport: ['enableViewportPrefetch', false],
    noHover: ['enableHoverPrefetch', false],
    noTouch: ['enableTouchPrerender', false],
    noMousedown: ['enableMousedownPrerender', false],
    noPrerender: ['enablePrerender', false],
    prediction: ['enableMousePrediction', true],
    crossOrigin: ['enableCrossOrigin', true],
    serviceWorker: ['enableServiceWorker', true]
  };
  for (const name in flags) if (name in data) config[flags[name][0]] = flags[name][1];

  const numbers = { delay: 'hoverDelay', limit: 'maxPrefetch', viewportLimit: 'maxViewportPrefetch' };
  for (const name in numbers) {
    const value = parseInt(data[name], 10);
    if (value >= 0) config[numbers[name]] = value;
  }

  if (!('manual' in data)) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => init(), { once: true });
    else init();
  }

  return api;
});
