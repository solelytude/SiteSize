# Site Size — No Debugger (Experimental)

A separate experimental Manifest V3 build of Site Size. This branch does not use the Chrome Debugger API and should not trigger Chrome's "debugging this browser" notification.

## Install

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Select **Load unpacked**.
4. Choose this branch's repository folder containing `manifest.json`.

## Behavior

- Separate counter for every tab.
- The toolbar badge follows the active tab.
- A top-level page navigation resets only that tab's counter.
- Cross-origin HTTP/HTTPS responses are observed through `chrome.webRequest`.
- The On/Off popup is retained. Turning the extension off pauses counting but preserves current tab totals.
- Session totals are stored in `chrome.storage.session`.

## Experimental measurement method and limitations

This build does **not** use `chrome.debugger`. It adds the numeric `Content-Length` response header for completed HTTP(S) requests (and redirect responses), excluding responses Chrome reports as coming from cache.

This is deliberately a lower-fidelity estimate than the Debugger build:

- Responses without a usable `Content-Length` header are not counted. This commonly affects chunked or dynamically-delimited responses.
- The header may describe the encoded representation size, but it is not guaranteed to match the exact bytes transferred in every protocol/server configuration.
- Cache behavior and service-worker-generated responses may differ from the Debugger build.
- The value is not physical network-interface usage and excludes DNS, TLS, TCP/IP, retransmissions, and other transport overhead.
- Requests from browser-internal pages and requests not associated with a normal tab are not included.

The purpose of this branch is to compare its totals against the Debugger-based `main` branch on the same pages and test conditions. Expect undercounting, especially on sites that use streaming, chunked responses, or omit `Content-Length`.

## Suggested comparison

1. Load this branch as an unpacked extension in a separate Chrome profile, or disable the main-branch extension while testing.
2. Use the same site, same navigation, same scroll actions, and same cache state for each run.
3. Compare the final badge value from this build with the Debugger-based build and Chrome DevTools Network's **Transferred** column.
4. Repeat each test more than once, noting that dynamic pages can change their requests between runs.

This is an experimental comparison build, not a replacement for the Debugger-based main branch.
