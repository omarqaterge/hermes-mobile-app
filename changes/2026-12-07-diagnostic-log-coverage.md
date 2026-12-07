---
rank: small
---
- **More diagnostic detail for WebSocket and startup problems.** Problem reports now record whether Hermes rejected the WebSocket handshake, which WebSocket library and Hermes build are installed, whether a system proxy or VPN is active when a WebSocket fails (booleans only, never hosts or app names), missing Termux permission when starting Hermes, HTTP 403 failures, and local WebView resource errors — keeping the same strict no-free-text privacy rules. Verified with Python, Java, Android lint, web unit tests and browser checks; not tried on a physical phone.
