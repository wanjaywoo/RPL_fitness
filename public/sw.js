// public/sw.js
// Service Worker untuk Progressive Web App FitStreak (NFR-07)
// Menyimpan berkas UI statis secara lokal untuk kehandalan offline

const CACHE_NAME = 'fitstreak-cache-v13';
const STATIC_ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/css/base.css',
  '/css/layout.css',
  '/css/components.css',
  '/js/app.js',
  '/js/api.js',
  '/js/authView.js',
  '/js/dashboardView.js',
  '/js/checkinView.js',
  '/js/catalogView.js',
  '/js/detailView.js',
  '/js/routinesView.js',
  '/js/targetView.js',
  '/js/historyView.js',
  '/js/reminderView.js',
  '/js/profileView.js',
  '/js/svgMuscle.js',
  '/icons/icon.svg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      console.log('[Service Worker] Menyimpan aset UI statis ke cache...');
      return cache.addAll(STATIC_ASSETS);
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            console.log('[Service Worker] Menghapus cache usang:', key);
            return caches.delete(key);
          }
        })
      );
    })
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  // Hanya layani aset GET dan bukan endpoint /api/
  if (event.request.method !== 'GET' || event.request.url.includes('/api/')) {
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cachedResponse) => {
      if (cachedResponse) {
        return cachedResponse;
      }
      return fetch(event.request).then((networkResponse) => {
        if (!networkResponse || networkResponse.status !== 200 || networkResponse.type !== 'basic') {
          return networkResponse;
        }
        const responseToCache = networkResponse.clone();
        caches.open(CACHE_NAME).then((cache) => {
          cache.put(event.request, responseToCache);
        });
        return networkResponse;
      }).catch(() => {
        // Fallback offline untuk halaman
        if (event.request.headers.get('accept').includes('text/html')) {
          return caches.match('/index.html');
        }
      });
    })
  );
});

// Tangani event Web Push dari server (BR-07)
self.addEventListener('push', (event) => {
  let data = {
    title: 'FitStreak - Waktunya Latihan!',
    body: 'Jangan putus streak-mu! Ayo check-in hari ini.',
    url: '/#/checkin'
  };
  try {
    if (event.data) {
      data = { ...data, ...event.data.json() };
    }
  } catch (e) {
    // Abaikan jika payload bukan JSON
  }

  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      icon: '/icons/icon.svg',
      badge: '/icons/icon.svg',
      vibrate: [250, 100, 250, 100, 350],
      requireInteraction: true,
      tag: 'fitstreak-reminder',
      data: { url: data.url || '/#/checkin' }
    })
  );
});

// Buka aplikasi saat notifikasi diklik
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/#/checkin';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          client.navigate(targetUrl);
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
