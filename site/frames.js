import {read, put} from './db.js';
import {readStamp} from './ocr.js';
import {checkedFetch, ImageFailure, sourceResolver} from './providers.js';
import {retryAt} from './time.js';

export function decode(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = 'async';
    const timer = setTimeout(() => finish(Error('Image timeout')), 12000);
    function finish(error) {
      clearTimeout(timer);
      image.onload = image.onerror = null;
      if (error) {
        image.removeAttribute('src');
        reject(error);
      } else resolve(image);
    }
    image.onload = () => image.decode().then(() => finish(), finish);
    image.onerror = () => finish(Error('Image load failed'));
    image.src = src;
  });
}

function localFrame(url, mode, token = '') {
  const endpoint = new URL('./__frame', import.meta.url);
  endpoint.search = new URLSearchParams({url, mode, token});
  return endpoint.href;
}

async function opaqueImage(url) {
  const worker = navigator.serviceWorker?.controller;
  if (!worker) {
    await decode(url);
    return {src: url};
  }
  const token = crypto.randomUUID();
  const staged = localFrame(url, 'stage', token);
  try {
    await decode(staged);
    const channel = new MessageChannel();
    const committed = new Promise(resolve => {
      const timer = setTimeout(() => { channel.port1.close(); resolve(false); }, 2500);
      channel.port1.onmessage = event => {
        clearTimeout(timer);
        channel.port1.close();
        resolve(event.data === true);
      };
    });
    worker.postMessage({type: 'save-frame', url, token}, [channel.port2]);
    if (await committed) return {src: localFrame(url, 'saved', token), opaque: true, token};
    return {src: staged};
  } catch {
    worker.postMessage({type: 'drop-frame', url, token});
    throw new ImageFailure('网络或图片错误（跨域 HTTP 状态不可读）');
  }
}

const signature = camera => JSON.stringify([camera.id, camera.provider, camera.cameraId, camera.url]);
const roiKey = camera => JSON.stringify(camera.roi || null);
const imageTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'image/bmp', 'application/octet-stream']);

export function frameStore(providers, getSettings, onChange) {
  const resolveSource = sourceResolver(providers);
  const states = new Map();
  const waiting = new Map();
  let active = 0;

  function get(camera) {
    const key = signature(camera);
    let entry = states.get(camera.id);
    if (!entry || entry.key !== key) {
      if (entry?.blob && entry.src) release(entry.src);
      entry = {key, last: 0, retry: 0, attempts: 0, error: '', stamp: null, ocrError: '', checkedRoi: '', route: '', camera};
      states.set(camera.id, entry);
      entry.ready = restore(camera, entry);
    } else {
      entry.camera = camera;
    }
    return entry;
  }

  async function restore(camera, entry) {
    const saved = await read('frames', entry.key);
    if (!saved) return;
    if (saved.blob) {
      entry.blob = saved.blob;
      entry.hash = saved.hash;
      entry.src = URL.createObjectURL(saved.blob);
    } else if (saved.opaque && navigator.serviceWorker?.controller) {
      const src = localFrame(saved.url, 'saved', saved.token);
      try {
        await decode(src);
        entry.src = src;
        entry.ocrError = 'CORS：OCR 无法读取';
      } catch {}
    }
    entry.url = saved.url;
    entry.lastModified = saved.lastModified || null;
    if (entry.src) {
      onChange(camera.id);
      void identify(entry.camera, entry);
    }
  }

  function release(src) {
    if (src?.startsWith('blob:')) setTimeout(() => URL.revokeObjectURL(src), 3000);
  }

  async function identify(camera, entry) {
    if (camera.provider) {
      // Feed-backed sources report their own capture time, so OCR would only waste the shared queue.
      entry.stamp = entry.sourceStamp ?? null;
      entry.ocrError = '';
      onChange(camera.id);
      return;
    }
    if (camera.useLastModified || !entry.blob) return;
    const region = roiKey(camera);
    if (entry.checkedRoi === entry.hash + region) return;
    const hash = entry.hash;
    const blob = entry.blob;
    const key = 'v9:' + hash + ':' + region;
    entry.checkedRoi = hash + region;
    entry.stamp = null;
    entry.ocrClip = null;
    entry.ocrError = '';
    onChange(camera.id);
    const stillRelevant = () => states.get(camera.id) === entry && entry.hash === hash && !entry.camera.useLastModified && roiKey(entry.camera) === region;
    // A manual refresh of a failed or doubtful reading skips the cached result and reads again.
    const saved = entry.ocrFresh ? null : await read('ocr', key);
    entry.ocrFresh = false;
    const result = saved?.result || await readStamp(key, blob, camera.roi, stillRelevant);
    if (result && result.error !== 'OCR 引擎错误' && !saved) void put('ocr', {key, result}, 300);
    if (!stillRelevant()) return;
    if (!result) {
      entry.checkedRoi = '';
      return;
    }
    entry.stamp = result.stamp ?? null;
    entry.ocrClip = result.clip || null;
    entry.ocrError = result.error || '';
    if (result.error === 'OCR 引擎错误') {
      entry.ocrRetry = Date.now() + 300000;
      entry.checkedRoi = '';
    }
    onChange(camera.id);
  }

  function request(camera, {force = false, eligible = () => !document.hidden, preview = false} = {}) {
    const entry = get(camera);
    if (camera.unavailable) return Promise.resolve(entry);
    let task = waiting.get(entry);
    if (!task) {
      let resolve;
      const done = new Promise(finish => { resolve = finish; });
      task = {entry, done, resolve, force, eligible: [], live: !preview, running: false};
      waiting.set(entry, task);
    }
    task.force ||= force;
    task.live ||= !preview;
    task.eligible.push(eligible);
    pump();
    return task.done;
  }

  function pump() {
    for (const task of waiting.values()) {
      if (active >= 3) break;
      if (task.running) continue;
      if (!task.eligible.some(check => check())) {
        waiting.delete(task.entry);
        task.resolve(task.entry);
        continue;
      }
      task.running = true;
      active++;
      void update(task).catch(() => {}).finally(() => {
        active--;
        waiting.delete(task.entry);
        task.resolve(task.entry);
        pump();
      });
    }
  }

  async function update(task) {
    const {entry} = task;
    await entry.ready;
    if (states.get(entry.camera.id) !== entry || !task.eligible.some(check => check())) return;
    const camera = entry.camera;
    // Refresh pressed on a card whose time failed or looks wrong: run OCR again on the current
    // picture now, even when the picture itself is too recent to fetch again.
    const doubtful = entry.ocrError || (entry.stamp != null && entry.stamp - Date.now() > 300000);
    if (task.force && doubtful && entry.blob && !camera.provider) {
      entry.checkedRoi = '';
      entry.ocrFresh = true;
      void identify(camera, entry);
    }
    const settings = getSettings();
    const route = camera.proxy && settings.worker ? settings.worker : '';
    if (route !== entry.route) {
      entry.retry = entry.last = entry.attempts = 0;
      entry.route = route;
    }
    let result;
    const now = Date.now();
    const minimum = Math.max(30, camera.minimumSeconds || 60);
    const interval = task.force ? minimum : Math.max(minimum, settings.interval || minimum);
    if (now < entry.retry || (entry.last && now - entry.last < interval * 1000) || (!task.live && entry.src)) return;
    entry.last = now;
    try {
      const {url, stamp: sourceStamp = null} = await resolveSource(camera);
      if (!task.eligible.some(check => check())) {
        entry.last = 0;
        return;
      }
      entry.sourceStamp = sourceStamp;
      if (camera.provider && entry.src && entry.url === url && entry.lastRoute === route) {
        void identify(camera, entry);
        return;
      }
      let fetchUrl = url;
      if (route) {
        const worker = new URL(route);
        worker.searchParams.set('url', url);
        fetchUrl = worker.href;
      }
      let response;
      let lastModified = null;
      try {
        response = await checkedFetch(fetchUrl, {mode: 'cors', cache: 'no-cache'});
      } catch (error) {
        if (!(error instanceof TypeError)) throw error;
        if (route) throw new ImageFailure('圖片服務暫時無法讀取');
        result = await opaqueImage(url).catch(() => { throw new ImageFailure('网络或图片错误（跨域 HTTP 状态不可读）'); });
      }
      if (response) {
        const modified = Date.parse(response.headers.get('Last-Modified') || '');
        lastModified = Number.isFinite(modified) ? modified : null;
        const contentType = response.headers.get('content-type')?.split(';')[0].toLowerCase();
        if (!imageTypes.has(contentType)) throw new ImageFailure('响应不是支持的图片');
        const blob = await response.blob();
        if (blob.size > 16 * 1024 * 1024) throw new ImageFailure('图片超过 16 MB');
        const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))]
          .map(byte => byte.toString(16).padStart(2, '0')).join('');
        if (hash === entry.hash && entry.src) {
          result = {unchanged: true};
        } else {
          const src = URL.createObjectURL(blob);
          try {
            await decode(src);
          } catch {
            release(src);
            throw new ImageFailure('图片解码失败');
          }
          result = {src, blob, hash};
        }
      }
      if (states.get(camera.id) !== entry) {
        release(result.src);
        return;
      }
      entry.url = url;
      entry.lastRoute = route;
      const changedTime = entry.lastModified !== lastModified;
      entry.lastModified = lastModified;
      if (!result.unchanged) {
        release(entry.src);
        Object.assign(entry, {src: result.src, blob: result.blob, hash: result.hash, stamp: null, ocrClip: null, checkedRoi: '', ocrError: result.blob ? '' : 'CORS：OCR 无法读取'});
        if (result.blob || result.opaque) {
          void put('frames', {key: entry.key, url, blob: result.blob, hash: result.hash, opaque: result.opaque, token: result.token, lastModified}, 60);
        }
      } else if (changedTime && entry.blob) {
        void put('frames', {key: entry.key, url, blob:entry.blob, hash:entry.hash, lastModified}, 60);
      }
      entry.error = '';
      entry.retry = entry.attempts = 0;
      if (!entry.ocrRetry || entry.ocrRetry <= now) void identify(entry.camera, entry);
    } catch (error) {
      entry.error = error instanceof ImageFailure ? error.message : '网络或图片错误';
      entry.attempts++;
      const backoff = Math.min(1800, 30 * 2 ** (entry.attempts - 1)) * 1000;
      entry.retry = error.status === 403 ? Infinity : Math.max(now + backoff, retryAt(error.retryAfter, now));
      if (error.status === 403) entry.error = 'HTTP 403 · 已停止请求';
    }
    onChange(camera.id);
  }

  return {get, request, updatedCamera(camera) {
    const entry = get(camera);
    entry.ocrRetry = 0;
    entry.checkedRoi = '';
    onChange(camera.id);
    void entry.ready.then(() => identify(camera, entry));
  }};
}

