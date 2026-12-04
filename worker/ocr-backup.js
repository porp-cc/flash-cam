const MAX_BODY = 64 * 1024;
const envelopePattern = /^[A-Za-z0-9_-]+$/;
const methods = 'GET, PUT, DELETE, OPTIONS';
const headers = 'Authorization, Content-Type, If-Match, If-None-Match';

function output(status, body = null, extras = {}) {
  return new Response(body, {status, headers: {'Cache-Control': 'private, no-store', ...extras}});
}

async function readEnvelope(request) {
  if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json' ||
    !request.body || Number(request.headers.get('Content-Length')) > MAX_BODY) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', {fatal: true});
  let body = '';
  let size = 0;
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY) {
        await reader.cancel();
        return null;
      }
      body += decoder.decode(value, {stream: true});
    }
    body += decoder.decode();
    const {v, iv, data} = JSON.parse(body);
    if (v !== 1 || typeof iv !== 'string' || iv.length !== 16 || !envelopePattern.test(iv) ||
      typeof data !== 'string' || data.length < 22 || !envelopePattern.test(data)) return null;
    return JSON.stringify({v, iv, data});
  } catch {
    await reader.cancel().catch(() => {});
    return null;
  }
}

export async function ocrBackupRequest(request, env) {
  const url = new URL(request.url);
  if (url.search) return output(400, 'Query parameters are not supported');
  if (request.method === 'OPTIONS') {
    const method = request.headers.get('Access-Control-Request-Method');
    const requested = (request.headers.get('Access-Control-Request-Headers') || '').toLowerCase().split(',').map(value => value.trim()).filter(Boolean);
    const approvedHeaders = headers.toLowerCase().split(', ');
    if (!['GET', 'PUT', 'DELETE'].includes(method) || requested.some(name => !approvedHeaders.includes(name))) {
      return output(400, 'Unsupported preflight');
    }
    return output(204, null, {'Access-Control-Allow-Methods': methods, 'Access-Control-Allow-Headers': headers, 'Access-Control-Max-Age': '600'});
  }
  if (!['GET', 'PUT', 'DELETE'].includes(request.method)) return output(405, 'Method not allowed', {Allow: methods});
  const auth = request.headers.get('Authorization')?.match(/^Bearer ([a-f0-9]{64})$/);
  if (!auth) return output(401, 'Pairing authorization required', {'WWW-Authenticate': 'Bearer'});
  if (!env.OCR_BACKUPS || !env.OCR_LIMITER) return output(503, 'OCR storage unavailable');
  try {
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const client = await env.OCR_LIMITER.limit({key: 'client:' + ip});
    if (!client.success) return output(429, 'Too many OCR requests', {'Retry-After': '60'});
    const keyBytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(auth[1])));
    const key = Array.from(keyBytes, value => value.toString(16).padStart(2, '0')).join('');
    const object = env.OCR_BACKUPS.get(env.OCR_BACKUPS.idFromName(key));
    const headers = new Headers();
    let body;
    if (request.method === 'PUT') {
      const revision = request.headers.get('If-Match');
      const creation = request.headers.get('If-None-Match');
      if (!(creation === '*' && !revision) && !(!creation && /^"[a-f0-9-]{36}"$/.test(revision || ''))) {
        return output(428, 'Revision required');
      }
      if (creation) {
        const admissions = await env.OCR_LIMITER.limit({key: 'new-backups'});
        if (!admissions.success) return output(429, 'Too many new backups', {'Retry-After': '60'});
        headers.set('If-None-Match', creation);
      } else headers.set('If-Match', revision);
      body = await readEnvelope(request);
      if (!body) return output(400, 'Invalid or oversized ciphertext');
    }
    return await object.fetch('https://ocr-backup.internal/', {method:request.method, headers, body});
  } catch {
    return output(503, 'OCR storage unavailable');
  }
}

export class OcrBackup {
  constructor(ctx) {
    this.storage = ctx.storage;
  }

  async fetch(request) {
    const headers = {'Content-Type': 'application/json'};
    if (request.method === 'GET') {
      const snapshot = await this.storage.get('snapshot');
      return snapshot ? output(200, snapshot.ciphertext, {...headers, ETag:snapshot.revision}) : output(404, 'Backup not found');
    }
    if (request.method === 'DELETE') {
      await this.storage.delete('snapshot');
      return output(204);
    }
    if (request.method !== 'PUT') return output(405);
    const ciphertext = await request.text();
    const create = request.headers.get('If-None-Match') === '*';
    const expected = request.headers.get('If-Match');
    return this.storage.transaction(async () => {
      const snapshot = await this.storage.get('snapshot');
      if (create ? Boolean(snapshot) : snapshot?.revision !== expected) {
        return output(snapshot ? 412 : 404, snapshot ? 'Backup changed' : 'Backup not found');
      }
      const revision = '"' + crypto.randomUUID() + '"';
      await this.storage.put('snapshot', {revision, ciphertext});
      return output(204, null, {ETag:revision});
    });
  }
}
