/* Service worker: offline support + reminders that can fire when the app is closed. */
const CACHE = 'taskplanner-v2';
const SHELL = [
  './', 'index.html', 'style.css', 'ring.js', 'pwa.js', 'main.js',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png',
];
const ALARM_WINDOW_MS = 2 * 60 * 60 * 1000; // late background checks may still remind within 2 hours

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => Promise.all(SHELL.map((url) => cache.add(url).catch(() => {}))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

/* ---- Offline: always try the network first, fall back to the saved copy ---- */
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  const allowed = url.origin === self.location.origin ||
    url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com';
  if (!allowed) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE).then((c) => c.put('index.html', copy));
          return response;
        })
        .catch(() => caches.match('index.html').then((r) => r || caches.match('./'))),
    );
    return;
  }

  // Network first, so an updated version of the app shows up right away.
  // The saved copy is only used when the device is offline.
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response && (response.ok || response.type === 'opaque')) {
          const copy = response.clone();
          caches.open(CACHE).then((c) => c.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request)),
  );
});

/* ---- Small IndexedDB store shared with the page (tasks, alarmed, settings) ---- */
const openDb = () => new Promise((resolve, reject) => {
  const req = indexedDB.open('studyplanner', 1);
  req.onupgradeneeded = () => req.result.createObjectStore('kv');
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});
const dbGet = async (key) => {
  try {
    const db = await openDb();
    return await new Promise((res) => {
      const q = db.transaction('kv').objectStore('kv').get(key);
      q.onsuccess = () => res(q.result);
      q.onerror = () => res(undefined);
    });
  } catch { return undefined; }
};
const dbSet = async (key, value) => {
  try {
    const db = await openDb();
    await new Promise((res) => {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(value, key);
      tx.oncomplete = res;
      tx.onerror = res;
    });
  } catch { /* ignore */ }
};

/* ---- Reminders: look for due tasks and show a system notification ---- */
async function checkDue() {
  const tasks = (await dbGet('tasks')) || [];
  const alarmed = (await dbGet('alarmed')) || {};
  const settings = (await dbGet('settings')) || {};
  const now = Date.now();
  let changed = false;

  for (const task of tasks) {
    const key = `${task.id}-${task.date}-${task.time}`;
    const at = new Date(`${task.date}T${task.time}`).getTime();
    if (task.done || alarmed[key] || !(now >= at && now < at + ALARM_WINDOW_MS)) continue;

    try {
      await self.registration.showNotification('Task reminder', {
        body: `Time to start: ${task.title}`,
        tag: key,
        icon: 'icons/icon-192.png',
        badge: 'icons/badge-96.png',
        requireInteraction: true,
        vibrate: settings.vibrate === false ? [] : [300, 120, 300, 120, 600],
        data: { url: './' },
      });
      alarmed[key] = true;
      changed = true;
      // If the app is open (even in the background), let it play the chosen ring.
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      windows.forEach((w) => w.postMessage({ type: 'RING', title: task.title }));
    } catch { /* notification permission missing: try again next time */ }
  }
  if (changed) await dbSet('alarmed', alarmed);
}

self.addEventListener('periodicsync', (event) => {
  if (event.tag === 'check-alarms') event.waitUntil(checkDue());
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'CHECK') event.waitUntil(checkDue());
});

/* Ready for real push messages if you later add a push server. */
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { /* plain text */ }
  event.waitUntil(
    self.registration.showNotification(data.title || 'Task reminder', {
      body: data.body || 'You have a task due.',
      icon: 'icons/icon-192.png',
      badge: 'icons/badge-96.png',
      requireInteraction: true,
      data: { url: './' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      if (list.length) return list[0].focus();
      return self.clients.openWindow('./');
    }),
  );
});
