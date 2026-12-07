// Lightweight Wayfinder Navigation Notification Worker
// Intentionally has NO fetch handler so it never caches or interferes with Vite dev modules.

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('notificationclick', (event) => {
  const action = event.action;
  const notification = event.notification;

  if (action === 'stop') {
    notification.close();
    event.waitUntil(
      self.clients
        .matchAll({type: 'window', includeUncontrolled: true})
        .then((clientList) => {
          for (const client of clientList) {
            client.postMessage({type: 'WAYFINDER_STOP_NAV'});
          }
        })
    );
    return;
  }

  // User tapped live notification while in another app (e.g. YouTube) -> focus existing Wayfinder tab immediately
  event.waitUntil(
    self.clients
      .matchAll({type: 'window', includeUncontrolled: true})
      .then((clientList) => {
        for (const client of clientList) {
          if ('focus' in client) {
            return client.focus();
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow('/');
        }
        return undefined;
      })
  );
});
