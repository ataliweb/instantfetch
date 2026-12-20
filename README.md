# ⚡ InstantFetch

Makes page navigations feel instant by loading a page just before the visitor clicks its link. One script, no dependencies, about 5.5 KB gzipped.

## Install

```html
<script src="https://cdn.jsdelivr.net/gh/ataliweb/instantfetch@main/instantfetch.min.js" defer></script>
```

You can also copy `instantfetch.min.js` to your own server. For production, pin a commit or tag instead of `@main`, so that updates reach your site only when you choose.

## What it does

| Visitor action | Result |
| --- | --- |
| Hovers or focuses a link for about 65 ms | Prefetch |
| Stays on it for another 150 ms | Prerender, on fast connections and capable devices |
| Presses the mouse button, or taps | Prerender |
| Sees a link for 300 ms | Prefetch, up to 6 links per page, after the page has loaded |

| Browser | Method |
| --- | --- |
| With Speculation Rules (Chrome, Edge) | Prefetch and prerender |
| With `<link rel=prefetch>` only (Firefox) | Prefetch |
| With neither (Safari) | Nothing; links work as usual |

`<link rel=prefetch>` only helps when your pages may be cached, for example with `Cache-Control: max-age=60`.

Safari 27.3 added prefetching through Speculation Rules. It is not used yet, because it made no request in a test on an iPhone over `http`; it has not been tested over `https`.

Nothing is loaded when the visitor has Data Saver on, is on a 2G or very slow connection, or has the tab in the background.

## Links that are skipped

Login, logout, cart, checkout, admin and API paths, add-to-cart links, downloads, links to other sites and links that open a new tab. See `ignoredPaths` and `ignoredSelectors` in [the source](src/instantfetch.js) for the full lists.

A prefetch is a real GET request. **If a link on your site changes something when it is opened, exclude it:**

```html
<a href="/favourites/add/5" data-no-prefetch>Add</a>
<nav data-no-prefetch>…every link in here is skipped…</nav>
```

To load a link as soon as it is visible:

```html
<a href="/popular" data-prefetch>…</a>
<a href="/next-step" data-prerender>…</a>
```

Prerendering runs the target page's scripts before the visitor opens it. If your analytics does not wait for `prerenderingchange`, turn prerendering off with `data-no-prerender`.

## Options

On the script tag:

| Attribute | Effect |
| --- | --- |
| `data-delay="65"` | Hover delay in ms |
| `data-limit="50"` | Maximum prefetches per page view |
| `data-viewport-limit="6"` | Maximum viewport prefetches per page view |
| `data-no-viewport`, `data-no-hover`, `data-no-touch`, `data-no-mousedown`, `data-no-prerender` | Turn a feature off |
| `data-prediction` | Also prefetch the link the pointer is moving towards |
| `data-cross-origin` | Include links to other sites |
| `data-service-worker` | Without Speculation Rules, send `{ type: 'PREFETCH', url }` to your service worker |
| `data-manual` | Do not start until `InstantFetch.init()` is called |
| `data-debug` | Log to the console |

In JavaScript, with every option from [the type definitions](instantfetch.d.ts):

```js
InstantFetch.init({ maxViewportPrefetch: 3, onNavigate: (url, from) => console.log(url, from) });
```

`ignoredPaths` and `ignoredSelectors` replace the default lists.

## API

`init(options)`, `configure(options)`, `prefetch(url)`, `prerender(url)`, `enqueue(url)`, `flush()`, `pause()`, `resume()`, `reset()`, `destroy()`, `getState()`, `getStats()`, `getPrefetched()`, `getPrerendered()`, `supports`, `version`.

`prefetch()` and `prerender()` return a promise that rejects when the load is refused, for example on a slow connection. `getStats().loadedFrom` tells how the current page was loaded.

## Content Security Policy

With a CSP, allow Speculation Rules by adding `'inline-speculation-rules'` to `script-src`, or put a `nonce` on the script tag. Otherwise Chrome falls back to `<link rel=prefetch>`.

## Development

```sh
npm install
npm test
```

`npm test` builds `instantfetch.min.js` from `src/` and runs the tests in your installed Chrome. To run them in Firefox and WebKit too:

```sh
npx playwright install firefox webkit
MODE=firefox,webkit npm test
```

## Licence

MIT © ATALIWeb
