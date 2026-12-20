# Changelog

## 2.0.2

### Changed
- Browsers with neither Speculation Rules nor `<link rel=prefetch>` (Safari) no longer load anything ahead. The `fetch()` fallback is gone: on an iPhone with Safari 27.3 the page was requested again on every navigation, so it only added requests.
- In those browsers the library does not start, so `onNavigate` is not called either.

## 2.0.1

### Fixed
- Nothing was loaded in WebKit builds that report support for Speculation Rules without acting on them (seen in WebKit 26.5). They now use the `fetch()` fallback.

### Added
- The tests can also run in the real Firefox and WebKit engines.

## 2.0.0

### Fixed
- `data-*` options on the script tag were overwritten during start-up and had no effect.
- In Chrome, hovering `/logout`, `/cart` or any other ignored path still loaded it, because the document rules did not include `ignoredPaths`.
- Viewport prefetching did nothing in Chrome and stopped after the first link in other browsers.
- Nothing worked in browsers without `<link rel=prefetch>` (Safari); the `fetch()` fallback was unreachable.
- A trailing slash was removed from URLs, so `/page/` was prefetched as `/page` and often redirected.
- Loads started by touch or mouse press used `conservative` eagerness, which waits for a press that had already happened.
- Uncaught promise rejections on slow networks, and errors from `requestIdleCallback`, SVG links and document-level events.
- Moving the pointer between elements inside one link restarted the hover timer.
- Duplicate `prefetch()` calls could return a promise that never settled.
- A strict CSP silently disabled everything. The script's `nonce` is now reused, with a fallback to `<link rel=prefetch>`.
- A page that is itself being prerendered no longer triggers further loads.
- `onNavigate` and `onError` were never called.
- `require()` without a DOM (server rendering) threw.

### Changed
- `instantfetch.min.js` is now actually minified. The source is in `src/`.
- The script decides which links to load; document rules are gone, along with `enableDocumentRules`, `defaultEagerness`, `speculationBatchSize`, `speculationBatchDelay`, `maxPrerenderModerate`, `mousedownDelay`, `timingHistorySize`, `enablePageLifecycle`, `enableNoVarySearch` and `mousePredictionEnabled`.
- A swipe no longer triggers a load; a tap does.
- Viewport prefetching starts after the page has loaded and is limited to 6 links. Links marked `data-prefetch` or `data-prerender` are not counted.
- At most 2 live prerenders; the oldest is cancelled.
- Mouse prediction is off by default. Enable it with `data-prediction`.
- The adaptive hover delay uses the current page's server response time.
- More ignored paths, including Turkish ones, add-to-cart links and `data-method` links. Matching ignores case.

### Added
- `destroy()`, `getStats().loadedFrom`, TypeScript definitions, licence file and browser tests.
