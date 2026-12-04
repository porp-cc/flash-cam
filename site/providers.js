import {https} from './model.js';

export class ImageFailure extends Error {
  constructor(message, response) {
    super(message);
    this.status = response?.status;
    this.retryAfter = response?.headers.get('retry-after');
  }
}

export async function checkedFetch(url, options = {}, timeout = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  const upstreamSignal = options.signal;
  const abort = () => controller.abort();
  upstreamSignal?.addEventListener('abort', abort, {once: true});
  if (upstreamSignal?.aborted) abort();
  try {
    const response = await fetch(url, {...options, signal: controller.signal, credentials: 'omit'});
    if (!response.ok) throw new ImageFailure('HTTP ' + response.status, response);
    return response;
  } catch (error) {
    if (error.name === 'AbortError') throw new ImageFailure('网络超时');
    throw error;
  } finally {
    clearTimeout(timer);
    upstreamSignal?.removeEventListener('abort', abort);
  }
}

// Provider adapters resolve a camera descriptor to an HTTPS image URL.
// Adapters can share a single catalog response and supply a stable image revision.
const adapters = {
  lta: {
    // LTA images carry no burned-in clock; the feed's per-camera timestamp is the capture time.
    parse: value => (value.items?.[0]?.cameras || []).map(camera => {
      const stamp = Date.parse(camera.timestamp);
      return [String(camera.camera_id), {url: camera.image, stamp: Number.isFinite(stamp) ? stamp : null}];
    })
  }
};

export function sourceResolver(providers) {
  const feeds = new Map();
  return async (camera) => {
    if (camera.url) return {url: camera.url};
    const provider = providers[camera.provider];
    const adapter = adapters[provider?.type];
    if (!adapter || !https(provider.endpoint)) throw new ImageFailure('动态图源配置无效');
    let feed = feeds.get(camera.provider);
    if (!feed || Date.now() >= feed.until) {
      feed = {until: Date.now() + Math.max(30, provider.minimumSeconds || 60) * 1000};
      feed.request = checkedFetch(provider.endpoint, {cache: 'no-cache'})
        .then(async response => new Map(adapter.parse(await response.json())))
        .catch(error => {
          if (error.status === 403) feed.until = Infinity;
          if (error.retryAfter) {
            const seconds = Number(error.retryAfter);
            const next = Number.isFinite(seconds) ? Date.now() + seconds * 1000 : Date.parse(error.retryAfter);
            if (Number.isFinite(next)) feed.until = Math.max(feed.until, next);
          }
          throw error;
        });
      feeds.set(camera.provider, feed);
    }
    const result = (await feed.request).get(camera.cameraId);
    if (!https(result?.url)) throw new ImageFailure('动态图源暂无画面');
    return result;
  };
}

