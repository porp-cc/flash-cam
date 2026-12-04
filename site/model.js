export const ALL = '全部';
const STORAGE = 'checkpoint-view';
const fresh = () => ({schema: 4, groups: {去: [], 回: []}, tab: ALL, cols: 1, interval: 60, theme: 'system', worker: '', zoom: {}, custom: {}, overrides: {}, deleted: []});
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const validGroup = value => typeof value === 'string' && value.trim() && ![ALL, '__proto__', 'constructor', 'prototype'].includes(value);
export const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
export const zoomKey = (tab, id) => JSON.stringify([tab, id]);

export function https(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.hash) return url.href;
  } catch {}
  return '';
}

export function roi(value) {
  if (!Array.isArray(value) || value.length !== 4 || !value.every(Number.isFinite)) return null;
  const [x, y, w, h] = value;
  return x >= 0 && y >= 0 && w >= .1 && h >= .1 && x + w <= 100 && y + h <= 100 ? value : null;
}

export function position(value) {
  const z = clamp(Number(value?.z) || 1, 1, 8);
  const limit = (z - 1) / 2;
  return {z, x: clamp(Number(value?.x) || 0, -limit, limit), y: clamp(Number(value?.y) || 0, -limit, limit)};
}

export function normalize(value = fresh()) {
  if (!record(value) || !record(value.groups) || (value.schema != null && value.schema !== 4)) throw Error('设置格式不受支持');
  const result = fresh();
  result.groups = Object.create(null);
  for (const [name, ids] of Object.entries(value.groups)) {
    if (!validGroup(name) || !Array.isArray(ids) || !ids.every(id => typeof id === 'string')) throw Error('清单格式无效');
    result.groups[name] = [...new Set(ids)];
  }
  result.tab = Object.hasOwn(result.groups, value.tab) ? value.tab : ALL;
  if ([1, 2, 3].includes(value.cols)) result.cols = value.cols;
  if ([0, 30, 60, 120].includes(value.interval)) result.interval = value.interval;
  if (['system', 'light', 'dark'].includes(value.theme)) result.theme = value.theme;
  result.worker = https(value.worker);
  result.zoom = Object.create(null);
  for (const [key, view] of Object.entries(value.zoom || {})) {
    // v3 used a group name followed by "|" and the camera ID.
    const split = key.lastIndexOf('|');
    if (value.schema !== 4 && split < 0) continue;
    const target = value.schema === 4 ? key : zoomKey(key.slice(0, split), key.slice(split + 1));
    const current = position(view);
    result.zoom[target] = {...current, last: position(view.last || current)};
  }
  result.custom = Object.create(null);
  for (const [id, camera] of Object.entries(value.custom || {})) {
    if (!record(camera) || !https(camera.url) || typeof camera.name !== 'string' || !camera.name.trim()) throw Error('自定义图源格式无效');
    result.custom[id] = {...sourceOptions(camera), id};
  }
  result.overrides = Object.create(null);
  for (const [id, camera] of Object.entries(value.overrides || {})) {
    if (!record(camera) || typeof camera.name !== 'string' || !camera.name.trim()) throw Error('图源设置格式无效');
    result.overrides[id] = sourceOptions(camera);
  }
  if (Array.isArray(value.deleted)) result.deleted = [...new Set(value.deleted.filter(id => typeof id === 'string'))];
  return result;
}

function sourceOptions(camera) {
  const options = {name: camera.name.trim(), roi: roi(camera.roi)};
  if (https(camera.url)) options.url = https(camera.url);
  if (typeof camera.proxy === 'boolean') options.proxy = camera.proxy;
  if (Number.isInteger(camera.minimumSeconds)) options.minimumSeconds = clamp(camera.minimumSeconds, 30, 86400);
  return options;
}

export function loadSettings(storage = localStorage) {
  try {
    const stored = storage.getItem(STORAGE);
    return {settings: normalize(stored ? JSON.parse(stored) : undefined), readable: true};
  } catch {
    return {settings: normalize(), readable: false};
  }
}

export function saveSettings(settings, storage = localStorage) {
  storage.setItem(STORAGE, JSON.stringify(settings));
}

export function catalog(defaults, settings) {
  const result = new Map(defaults.filter(camera => !settings.deleted.includes(camera.id)).map(camera => [
    camera.id, {...camera, ...settings.overrides[camera.id]}
  ]));
  for (const camera of Object.values(settings.custom)) result.set(camera.id, camera);
  return result;
}

export function activeIds(settings, cameras) {
  const ids = settings.tab === ALL ? [...new Set(Object.values(settings.groups).flat())] : settings.groups[settings.tab] || [];
  return ids.filter(id => cameras.has(id));
}

export function renameGroup(settings, from, to) {
  to = to.trim();
  if (!validGroup(to) || Object.hasOwn(settings.groups, to)) return false;
  settings.groups = Object.assign(Object.create(null), Object.fromEntries(Object.entries(settings.groups).map(([name, ids]) => [name === from ? to : name, ids])));
  if (settings.tab === from) settings.tab = to;
  if (from) {
    for (const id of settings.groups[to]) {
      const key = zoomKey(from, id);
      if (Object.hasOwn(settings.zoom, key)) {
        settings.zoom[zoomKey(to, id)] = settings.zoom[key];
        delete settings.zoom[key];
      }
    }
  } else {
    settings.groups[to] = [];
  }
  return true;
}

