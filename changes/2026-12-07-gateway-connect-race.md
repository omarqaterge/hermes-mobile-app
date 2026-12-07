---
rank: small
---
- **Avoid overlapping reconnect attempts on startup and resume.** Prevent concurrent `connect()` and `reconnectNow()` calls from racing during the WebSocket handshake or running post-connect setup before the socket is open. Verified with web unit tests and browser checks; not tried on a phone.
