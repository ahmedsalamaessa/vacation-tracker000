/* 📱 Service Worker — قشرة التطبيق الأوفلاين (نظام الإجازات 000)
 * مبنية على حقيقة إن البناء single-file: كل الـ HTML+CSS+JS في ملف واحد.
 * الاستراتيجية:
 *  - التنقّل (navigation): الشبكة أولًا — الرجعة للـ cache لو النت واقع (يفتح التطبيق أوفلاين)
 *  - /api/*: الشبكة فقط — مفيش كاش للبيانات خالص (المصدر الوحيد للحقيقة هو السيرفر،
 *    وطابور الأوفلاين بتاع syncQueue بياخد التعديلات لما النت يرجع)
 *  - الأيقونات/المانيفست: الكاش أولًا (ثابتة)
 *  update الكاش: غيّر VERSION تحت (v1 → v2) — activations بتنضّف القديم.
 */
const VERSION = 'vsys-v1';
const SHELL_CACHE = `${VERSION}-shell`;
const ASSET_CACHE = `${VERSION}-assets`;
const SHELL_URLS = ['/', '/manifest.json'];
const ASSET_URLS = ['/icon-192.png', '/icon-512.png', '/icon-maskable-512.png', '/apple-touch-icon.png'];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const [shell, assets] = await Promise.all([
      caches.open(SHELL_CACHE),
      caches.open(ASSET_CACHE),
    ]);
    await shell.addAll(SHELL_URLS).catch(() => {});
    await assets.addAll(ASSET_URLS).catch(() => {});
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (!key.startsWith(VERSION)) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return; // التعديلات (POST/PUT/DELETE) مش بتلمسها — الطابور عند syncQueue
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return; // بيانات دايمًا لايف — مفيش كاش

  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req)
        .then((res) => {
          // نجح أونلاين: حدّث قشرة الكاش في الخلفية — النسخة الجديدة توصل أول ما النت يكون واقع
          const copy = res.clone();
          caches.open(SHELL_CACHE).then((c) => c.put('/', copy)).catch(() => {});
          return res;
        })
        .catch(async () => (await caches.match('/')) || Response.error()),
    );
    return;
  }

  // أصول ثابتة (أيقونات/مانيفست): كاش أولًا
  e.respondWith(
    caches.match(req).then((hit) => hit || fetch(req)),
  );
});
