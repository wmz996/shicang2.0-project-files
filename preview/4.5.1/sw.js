// 米仓 4.2 · Service Worker
// 策略：页面导航与 JS/CSS 走网络优先，图标等走「先缓存、后台更新」。
// 这样升级后不会像旧版那样被永久缓存锁死。
const CACHE = 'micang-review-static-v4.5.1';
const CORE = [
  './', './index.html', './styles.css', './manifest.webmanifest', './icon.svg',
  './icon-192.png', './icon-512.png',
  './src/app.js', './src/db.js', './src/model.js', './src/backup.js', './src/zip.js', './src/docs.js', './src/platform.js', './src/media.js', './src/importer.js', './src/merge.js', './src/safety.js',
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.all(CORE.map(async url => {
      try { await cache.add(new Request(url, { cache: 'reload' })); } catch (error) { /* 单个资源失败不阻塞安装 */ }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith('micang-review-static') && key !== CACHE).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith('/sw.js')) return;

  // 页面导航：网络优先，断网时回退缓存
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(request);
        const cache = await caches.open(CACHE);
        cache.put('./index.html', fresh.clone());
        return fresh;
      } catch {
        return (await caches.match('./index.html')) || (await caches.match('./')) || Response.error();
      }
    })());
    return;
  }

  // 代码与样式：网络优先，保证升级后立刻拿到新版本；断网回退缓存
  if (/\.(?:js|css|webmanifest)$/.test(url.pathname)) {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(request);
        if (fresh && fresh.ok) {
          const cache = await caches.open(CACHE);
          cache.put(request, fresh.clone());
        }
        return fresh;
      } catch {
        return (await caches.match(request)) || Response.error();
      }
    })());
    return;
  }

  // 其它静态资源：先给缓存，同时在后台更新
  event.respondWith((async () => {
    const cached = await caches.match(request);
    const network = fetch(request).then(response => {
      if (response && response.ok) {
        const copy = response.clone();
        caches.open(CACHE).then(cache => cache.put(request, copy));
      }
      return response;
    }).catch(() => null);
    if (cached) return cached;
    return (await network) || Response.error();
  })());
});
