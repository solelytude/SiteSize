# Site Size — Resource Timing experiment

Experimental Manifest V3 build that measures resource transfer sizes through the browser's Resource Timing API. This branch is separate from `main` and does not use `chrome.debugger`.

## Install

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Select **Load unpacked**.
4. Choose this branch's repository folder containing `manifest.json`.

## Measurement method

- A content script observes Resource Timing entries in every accessible HTTP/HTTPS frame.
- For each resource, the extension adds `PerformanceResourceTiming.transferSize`.
- Counters are independent per tab; switching tabs updates the toolbar badge.
- A top-level navigation resets only that tab.
- The On/Off popup and session counter persistence are retained.
- Existing tabs are injected when the service worker initializes or when On is selected.

## Important accuracy limitations

`transferSize` is the response size as exposed by Resource Timing (response headers plus the encoded response body). It is not a measurement of all bytes used at the network interface and excludes DNS/TLS/TCP/IP overhead.

Cross-origin resources are often reported with `transferSize = 0` unless the resource response grants timing access with the `Timing-Allow-Origin` header. Cached resources can also report zero. Resources loaded by workers, browser internals, and some service-worker or opaque responses may not be fully represented. As a result, this build can substantially undercount on sites with many cross-origin resources.

The extension intentionally does not use `chrome.debugger`, so Chrome's debugging banner should not appear.

## Comparison checklist

- [ ] Compare the badge with DevTools Network's **Transferred** column.
- [ ] Test a same-origin-heavy site.
- [ ] Test a site with many cross-origin images, scripts, fonts, and APIs.
- [ ] Compare first load with reload/cache.
- [ ] Scroll pages that lazy-load images and content.
- [ ] Confirm two tabs keep separate totals and reload resets only one tab.
