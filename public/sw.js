// Minimal service worker for inkpage.
//
// Its job is only to make the app installable as a PWA (standalone window,
// dock/taskbar icon). It deliberately does NOT cache anything: inkpage always
// talks to its local server, so network-passthrough avoids ever serving a
// stale app.js after a rebuild. If the server is down, the app is unavailable
// by design — same as opening it in a browser tab.

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

// No fetch handler that calls respondWith() → every request goes to the network.
self.addEventListener('fetch', () => {});
