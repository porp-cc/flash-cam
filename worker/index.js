import {ocrBackupRequest} from './ocr-backup.js';
export {OcrBackup} from './ocr-backup.js';

const MAX_BYTES = 8 * 1024 * 1024;
const FORMATS = new Map([
  ['image/jpeg', 'jpeg'], ['image/png', 'png'], ['image/webp', 'webp'], ['image/gif', 'gif']
]);

export function allowedSource(raw, allowed) {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.port || url.username || url.password || url.search || url.hash) return null;
    if (/%|\\|\/\//.test(url.pathname)) return null;
    const prefixes = Object.hasOwn(allowed, url.hostname) && allowed[url.hostname];
    return Array.isArray(prefixes) && prefixes.some(path => typeof path === 'string' && path.startsWith('/') && url.pathname.startsWith(path))
      && /\.(jpe?g|png|webp|gif)$/i.test(url.pathname) ? url : null;
  } catch {
    return null;
  }
}

function signature(bytes) {
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'jpeg';
  if ([137,80,78,71,13,10,26,10].every((byte, index) => bytes[index] === byte)) return 'png';
  const prefix = String.fromCharCode(...bytes.slice(0, 12));
  if (prefix.startsWith('RIFF') && prefix.slice(8) === 'WEBP') return 'webp';
  if (prefix.startsWith('GIF87a') || prefix.startsWith('GIF89a')) return 'gif';
  return '';
}

async function boundedImage(body) {
  if (!body) return null;
  const reader = body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return new Blob(chunks);
}

function cors(response, origin) {
  const headers = new Headers(response.headers);
  if (origin) headers.set('Access-Control-Allow-Origin', origin);
  headers.set('Vary', 'Origin');
  headers.set('Access-Control-Expose-Headers', 'Retry-After, ETag, Last-Modified');
  headers.set('X-Content-Type-Options', 'nosniff');
  return new Response(response.body, {status: response.status, headers});
}

export default {
  async fetch(request, env, context) {
    const origin = request.headers.get('Origin');
    const approved = (env.ALLOWED_ORIGINS || '').split(',').map(item => item.trim()).includes(origin);
    const reply = (status, message, headers = {}) => cors(new Response(message, {status, headers: {'Cache-Control': 'no-store', ...headers}}), approved ? origin : null);
    if (!approved) return reply(403, 'Origin not allowed');
    if (new URL(request.url).pathname === '/ocr-backup') {
      return cors(await ocrBackupRequest(request, env), origin);
    }
    if (request.method !== 'GET' && request.method !== 'OPTIONS') return reply(405, 'Method not allowed', {Allow: 'GET, OPTIONS'});
    let allowlist;
    try {
      allowlist = JSON.parse(env.ALLOWED_SOURCES || '{}');
    } catch {
      return reply(503, 'Invalid Worker configuration');
    }
    const requestUrl = new URL(request.url);
    const upstream = allowedSource(requestUrl.searchParams.get('url'), allowlist);
    if (!upstream) return reply(403, 'Source not allowed');
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    let permitted;
    try {
      permitted = await env.RATE_LIMITER.limit({key: 'client:' + ip});
    } catch {
      return reply(503, 'Rate limiter unavailable');
    }
    if (!permitted.success) return reply(429, 'Too many requests', {'Retry-After': '60'});
    if (request.method === 'OPTIONS') {
      const method = request.headers.get('Access-Control-Request-Method');
      if (method !== 'GET' || request.headers.has('Access-Control-Request-Headers')) return reply(400, 'Unsupported preflight');
      return reply(204, null, {'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Max-Age': '600'});
    }
    const cache = caches.default;
    const cacheUrl = new URL('/__checkpoint_cache', requestUrl);
    cacheUrl.searchParams.set('source', upstream.href);
    const cacheKey = new Request(cacheUrl);
    const cached = await cache.match(cacheKey);
    if (cached) return cors(cached, origin);
    try {
      const upstreamBudget = await env.RATE_LIMITER.limit({key: 'source:' + upstream.hostname});
      if (!upstreamBudget.success) return reply(429, 'Upstream request budget reached', {'Retry-After': '60'});
      const response = await fetch(upstream, {redirect: 'manual', signal: AbortSignal.timeout(8000)});
      if (response.status >= 300 && response.status < 400) return reply(502, 'Redirect rejected');
      if (!response.ok) {
        const retry = response.headers.get('Retry-After');
        return reply(response.status, 'Upstream HTTP ' + response.status, retry ? {'Retry-After': retry} : {});
      }
      const type = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
      if (!FORMATS.has(type) && type !== 'application/octet-stream') return reply(415, 'Unsupported image type');
      if (Number(response.headers.get('Content-Length')) > MAX_BYTES) return reply(413, 'Image too large');
      const blob = await boundedImage(response.body);
      if (!blob) return reply(413, 'No image body or image too large');
      const actual = signature(new Uint8Array(await blob.slice(0, 12).arrayBuffer()));
      if (!actual || (FORMATS.has(type) && FORMATS.get(type) !== actual)) return reply(415, 'Invalid raster image');
      const control = response.headers.get('Cache-Control') || '';
      const originAge = Number(control.match(/(?:^|,)\s*(?:s-maxage|max-age)=(\d+)/i)?.[1] ?? 30);
      const ttl = /no-cache|no-store|private/i.test(control) ? 0 : Math.min(30, originAge);
      const headers = new Headers({
        'Content-Type': 'image/' + actual, 'Cache-Control': ttl > 0 ? 'public, max-age=' + ttl : 'no-store'
      });
      for (const name of ['ETag', 'Last-Modified']) {
        if (response.headers.has(name)) headers.set(name, response.headers.get(name));
      }
      const result = new Response(blob, {headers});
      if (ttl > 0) context.waitUntil(cache.put(cacheKey, result.clone()).catch(() => {}));
      return cors(result, origin);
    } catch {
      return reply(502, 'Upstream network error');
    }
  }
};

