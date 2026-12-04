const VERSION = '0.6.11';
const shellName = 'checkpoint-shell-' + VERSION + '-' + self.registration.scope;
const opaqueName = 'checkpoint-opaque-' + self.registration.scope;
const scope = new URL(self.registration.scope);
const files = ['index.html', 'style.css', 'app.js', 'model.js', 'view.js', 'db.js', 'frames.js', 'ocr.js', 'ocr-sync.js',
  'time.js', 'providers.js', 'version.js', 'cameras.json', 'manifest.json', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png'];
const shellFiles = new Set(files.map(path => new URL(path, scope).href));
const pending = new Map();

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(shellName);
    await cache.addAll(files.map(path => new Request(new URL(path, scope), {cache: 'reload'})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith('checkpoint-shell-') && key.endsWith('-' + scope.href) && key !== shellName).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

function frameKey(source) {
  const url = new URL('__opaque', scope);
  url.searchParams.set('url', source);
  return url.href;
}

function isHttps(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.hash;
  } catch {
    return false;
  }
}

function sameApp(client) {
  return client?.url?.startsWith(scope.href);
}

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.href.startsWith(scope.href) && url.pathname === new URL('__frame', scope).pathname && event.request.destination === 'image') {
    event.respondWith(opaque(event, url));
    return;
  }
  if (!url.href.startsWith(scope.href)) return;
  if (event.request.mode === 'navigate' && [scope.pathname, new URL('index.html', scope).pathname].includes(url.pathname)) {
    event.respondWith(caches.open(shellName).then(cache => cache.match(new URL('index.html', scope))));
    return;
  }
  if (shellFiles.has(url.href)) {
    event.respondWith(caches.open(shellName).then(async cache => await cache.match(url.href) || fetch(event.request)));
  }
});

async function opaque(event, url) {
  const source = url.searchParams.get('url');
  const mode = url.searchParams.get('mode');
  const token = url.searchParams.get('token');
  if (!isHttps(source) || !sameApp(await self.clients.get(event.clientId))) return Response.error();
  if (mode === 'saved') return await (await caches.open(opaqueName)).match(frameKey(source)) || Response.error();
  if (mode !== 'stage' || !/^[a-f0-9-]{36}$/.test(token || '')) return Response.error();
  const key = source + '|' + token;
  if (pending.has(key)) return pending.get(key).clone();
  if (pending.size >= 12) pending.delete(pending.keys().next().value);
  try {
    const response = await fetch(source, {mode: 'no-cors', credentials: 'omit', cache: 'no-cache', signal: AbortSignal.timeout(10000)});
    if (response.type !== 'opaque' && !response.ok) return Response.error();
    pending.set(key, response.clone());
    return response;
  } catch {
    return Response.error();
  }
}

self.addEventListener('message', event => {
  if (!sameApp(event.source)) return;
  const {type, url, token} = event.data || {};
  const key = url + '|' + token;
  if (type === 'drop-frame') pending.delete(key);
  if (type !== 'save-frame') return;
  event.waitUntil((async () => {
    const response = pending.get(key);
    if (!response) { event.ports[0]?.postMessage(false); return; }
    try {
      const cache = await caches.open(opaqueName);
      const savedKey = frameKey(url);
      // Reinsertion makes the last successful frame the newest cache entry.
      await cache.put(savedKey, response);
      const keys = await cache.keys();
      await Promise.all(keys.filter(item => item.url !== savedKey).slice(0, Math.max(0, keys.length - 30)).map(item => cache.delete(item)));
      event.ports[0]?.postMessage(true);
    } catch {
      event.ports[0]?.postMessage(false);
    }
  })());
});

