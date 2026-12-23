// Offline এ চলার জন্য: internet থাকলে নতুন ফাইল, না থাকলে আগে রাখা কপি
const CACHE = 's-scanner', FILES = ['./', 'style.css', 'scan.js', 'pdf.js', 'store.js', 'app.js', 'camera.js', 'manifest.webmanifest', 'icon.png',
  'lib/opencv.js', 'lib/pdf.min.js', 'lib/pdf.worker.min.js'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES))));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(self.registration.scope)) return;
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then(c => c.put(e.request, copy))); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
