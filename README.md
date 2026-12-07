# Site Size

Chrome extension (Manifest V3) for measuring downloaded response data independently in each browser tab.

## Install

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Select **Load unpacked**.
4. Choose the repository folder containing `manifest.json`.

## Current prototype

- Separate counter for every tab.
- The toolbar badge follows the active tab.
- A top-level page navigation resets only that tab's counter.
- Cross-origin page resources are counted when they are visible to the tab's Chrome DevTools Protocol Network domain.
- Session totals are stored in `chrome.storage.session`, so they can survive a Manifest V3 service-worker restart during the same browser session.
- Requests reported through `Network.requestServedFromCache` are excluded.

## Measurement notes

The extension uses Chrome DevTools Protocol's `Network.loadingFinished.encodedDataLength`. This is a useful encoded-response-size metric, but it is not an exact measurement of bytes consumed at the network interface. It does not include all DNS, TLS, TCP/IP, retransmission, and other transport overhead.

Chrome may display a debugging notification while the extension is attached to a tab. Restricted Chrome pages cannot be measured, and attachment can fail when another debugger (including DevTools) already owns the tab.

This initial implementation is not yet a definitive internet-usage meter. Initial navigation requests may begin before the debugger has attached. Redirects, service-worker-controlled responses, out-of-process frames/workers, cache edge cases, and debugger reattachment require additional validation.

## Initial test checklist

- [ ] Load the unpacked extension.
- [ ] Open two HTTP/HTTPS sites in separate tabs and confirm independent totals.
- [ ] Switch tabs and confirm the badge follows the active tab.
- [ ] Reload one tab and confirm only that tab resets.
- [ ] Compare the result with Chrome DevTools Network.
- [ ] Test cached reloads and pages with cross-origin resources.
- [ ] Test behavior while DevTools is open.
