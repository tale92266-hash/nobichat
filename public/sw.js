/* Nobi Chat service worker: offline app shell + Web Push.
   API and SSE always go to the network — chat data is never cached here. */
const CACHE = 'nobichat-shell-v1';
const SHELL = ['/', '/index.html', '/manifest.webmanifest', '/icon.svg'];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET') return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/events') return; // live data: network only
  if (url.origin !== self.location.origin) return;

  if (event.request.mode === 'navigate') {
    // Network first for the page (fresh deploy wins), cached shell when offline.
    event.respondWith(
      fetch(event.request)
        .then(res => {
          const copy = res.clone();
          caches.open(CACHE).then(cache => cache.put('/', copy)).catch(() => {});
          return res;
        })
        .catch(() => caches.match('/').then(hit => hit || caches.match('/index.html')))
    );
    return;
  }
  // Static shell assets: cache first, refresh in background.
  event.respondWith(
    caches.match(event.request).then(hit => {
      const network = fetch(event.request)
        .then(res => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then(cache => cache.put(event.request, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => hit);
      return hit || network;
    })
  );
});

self.addEventListener('push', event => {
  let data = { title: 'Nobi Chat', body: 'New message', url: '/' };
  try { if (event.data) data = { ...data, ...event.data.json() }; } catch (e) {
    try { data.body = event.data.text(); } catch (_) {}
  }
  event.waitUntil(
    self.registration.showNotification(data.title || 'Nobi Chat', {
      body: data.body || 'New message',
      icon: '/icon.svg',
      badge: '/icon.svg',
      tag: data.convId ? 'nobi-' + data.convId : 'nobi-chat',
      renotify: true,
      data: { url: data.url || '/', convId: data.convId || null, msgId: data.msgId || null }
    })
  );
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
      for (const client of list) {
        if ('focus' in client) {
          if (event.notification.data && event.notification.data.convId) {
            client.postMessage({ type: 'open-conv', convId: event.notification.data.convId });
          }
          return client.focus();
        }
      }
      return self.clients.openWindow(target);
    })
  );
});
