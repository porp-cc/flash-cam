import {parseRegions} from './model.js';

const prefix = 'cv1-';
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', {fatal: true});
const context = encoder.encode('checkpoint-view-ocr-backup-v1');

function encode(bytes) {
  let raw = '';
  for (const value of bytes) raw += String.fromCharCode(value);
  return btoa(raw).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function decode(text) {
  return Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), byte => byte.charCodeAt(0));
}

export function newPairingCode() {
  return prefix + encode(crypto.getRandomValues(new Uint8Array(32)));
}

export function isPairingCode(code) {
  return /^cv1-[A-Za-z0-9_-]{43}$/.test(code) && encode(decode(code.slice(prefix.length))) === code.slice(prefix.length);
}

export async function backupKeys(code) {
  if (!isPairingCode(code)) throw Error('配對碼格式有誤。');
  const material = await crypto.subtle.importKey('raw', decode(code.slice(prefix.length)), 'HKDF', false, ['deriveBits', 'deriveKey']);
  const algorithm = usage => ({name:'HKDF', hash:'SHA-256', salt:context, info:encoder.encode(usage)});
  const tokenBytes = new Uint8Array(await crypto.subtle.deriveBits(algorithm('worker authorization'), material, 256));
  const token = Array.from(tokenBytes, byte => byte.toString(16).padStart(2, '0')).join('');
  const key = await crypto.subtle.deriveKey(algorithm('profile encryption'), material, {name:'AES-GCM', length:256}, false, ['encrypt', 'decrypt']);
  return {key, token};
}

export async function encryptProfiles(key, profiles) {
  const input = encoder.encode(JSON.stringify({type:'checkpoint-view-ocr', version:1, regions:[...profiles]}));
  if (input.byteLength > 47500) throw Error('OCR 設定太大，無法備份。');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const result = await crypto.subtle.encrypt({name:'AES-GCM', iv, additionalData:context}, key, input);
  return {v:1, iv:encode(iv), data:encode(new Uint8Array(result))};
}

export async function decryptProfiles(key, envelope) {
  const {v, iv, data} = envelope;
  if (v !== 1 || typeof iv !== 'string' || typeof data !== 'string' || iv.length !== 16 || data.length > 65536) throw Error('備份格式有誤。');
  let payload;
  try {
    const bytes = await crypto.subtle.decrypt({name:'AES-GCM', iv:decode(iv), additionalData:context}, key, decode(data));
    payload = JSON.parse(decoder.decode(bytes));
  } catch {
    throw Error('無法解密這份備份。');
  }
  if (payload.type !== 'checkpoint-view-ocr' || payload.version !== 1 || !Array.isArray(payload.regions)) throw Error('備份版本有誤。');
  const profiles = parseRegions(payload.regions);
  if (profiles.size !== payload.regions.length) throw Error('備份內的 OCR 區域有誤。');
  return profiles;
}

const equalValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function mergeProfileChanges(remote, base, local) {
  const combined = new Map(remote);
  for (const key of new Set([...base.keys(), ...local.keys()])) {
    if (equalValue(base.get(key), local.get(key))) continue;
    if (local.has(key)) combined.set(key, local.get(key));
    else combined.delete(key);
  }
  return combined;
}

function equalProfiles(a, b) {
  return a.size === b.size && [...a].every(([key, value]) => equalValue(value, b.get(key)));
}

export function connectBackup({endpoint, saved, getProfiles, applyProfiles, storeLink, status}) {
  let link = saved?.code && isPairingCode(saved.code) ? {code:saved.code, base:parseRegions(saved.base)} : null;
  let keys = link ? backupKeys(link.code) : null;
  let queue = Promise.resolve();
  let pending;
  const url = new URL('/ocr-backup', endpoint);
  function dispatch(task) {
    const next = queue.then(task);
    queue = next.catch(() => {});
    return next;
  }
  function request(method, auth, headers = {}, body) {
    return fetch(url, {method, headers:{Authorization:'Bearer ' + auth.token, ...headers}, body,
      credentials:'omit', cache:'no-store', redirect:'error', referrerPolicy:'no-referrer', signal:AbortSignal.timeout(12000)});
  }
  function requireOk(response) {
    if (response.ok) return;
    if (response.status === 404) throw Error('找不到備份。請確認舊裝置已完成啟用，且配對碼正確。');
    if (response.status === 429) throw Error('同步過於頻繁，請稍後再試。');
    throw Error('目前無法連線到私人備份（HTTP ' + response.status + '）。');
  }
  async function fetchProfiles(auth) {
    const response = await request('GET', auth);
    requireOk(response);
    const revision = response.headers.get('ETag');
    if (!revision) throw Error('無法取得備份版本。');
    return {revision, profiles:await decryptProfiles(auth.key, await response.json())};
  }
  async function upload(auth, profiles, revision) {
    const encrypted = await encryptProfiles(auth.key, profiles);
    const headers = {'Content-Type':'application/json', ...(revision ? {'If-Match':revision} : {'If-None-Match':'*'})};
    return request('PUT', auth, headers, JSON.stringify(encrypted));
  }
  async function persist(code, base, auth) {
    if (!await storeLink({code, base:[...base]})) throw Error('無法在本機儲存配對設定。');
    link = {code, base};
    keys = Promise.resolve(auth);
  }
  async function sync() {
    if (!link) return;
    const auth = await keys;
    for (let attempt = 0; attempt < 3; attempt++) {
      const {revision, profiles:remote} = await fetchProfiles(auth);
      const local = new Map(getProfiles());
      const merged = mergeProfileChanges(remote, link.base, local);
      if (!equalProfiles(remote, merged)) {
        const response = await upload(auth, merged, revision);
        if (response.status === 412) continue;
        requireOk(response);
      }
      const composed = mergeProfileChanges(merged, local, getProfiles());
      if (!equalProfiles(composed, getProfiles())) await applyProfiles(composed);
      await persist(link.code, merged, auth);
      status('OCR 設定已同步。');
      return;
    }
    throw Error('另一台裝置剛更新備份，請再試一次。');
  }
  function report(error) {
    status(error instanceof TypeError || error.name === 'TimeoutError' ? '私人同步暫時無法連線，本機設定仍已保存。' : error.message);
  }
  return {
    enabled: () => Boolean(link),
    code: () => link?.code || '',
    create: () => dispatch(async () => {
      if (link) throw Error('這台裝置已配對。');
      const code = newPairingCode();
      const auth = await backupKeys(code);
      const local = new Map(getProfiles());
      requireOk(await upload(auth, local));
      await persist(code, local, auth);
      status('私人備份已建立。請將配對碼存到密碼管理器。');
    }),
    join: code => dispatch(async () => {
      if (link) throw Error('這台裝置已配對。');
      const auth = await backupKeys(code);
      const {profiles} = await fetchProfiles(auth);
      const merged = new Map([...getProfiles(), ...profiles]);
      await applyProfiles(merged);
      await persist(code, profiles, auth);
      status('已從私人備份載入 OCR 設定。');
    }),
    sync: () => dispatch(sync).catch(report),
    schedule() {
      if (!link) return;
      clearTimeout(pending);
      pending = setTimeout(() => { void dispatch(sync).catch(report); }, 850);
    },
    unlink: () => dispatch(async () => {
      if (!await storeLink(null)) throw Error('無法在本機清除配對設定。');
      clearTimeout(pending);
      link = keys = null;
      status('這台裝置已解除配對，保留本機 OCR 設定。');
    }),
    deleteBackup: () => dispatch(async () => {
      if (!link) return;
      requireOk(await request('DELETE', await keys));
      if (!await storeLink(null)) throw Error('雲端備份已刪除，本機配對紀錄無法清除。');
      clearTimeout(pending);
      link = keys = null;
      status('私人雲端備份已刪除，本機 OCR 設定仍保留。');
    })
  };
}
