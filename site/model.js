export const ALL = '全部';
const STORAGE = 'checkpoint-view';
// A preset shortcut opens its own session ("profile"): its lists are stored apart from the
// device's own, so trying a shared preset never replaces what was there.
let storageKey = STORAGE;
export function useProfile(name) {
  storageKey = name ? STORAGE + '@' + name : STORAGE;
  return storageKey;
}
export const settingsKey = () => storageKey;
export const MAIN_SETTINGS = STORAGE;
const fresh = () => ({schema: 4, groups: {去: [], 回: []}, tab: ALL, selectedLists: [], cols: 1, interval: 60, theme: 'system', worker: '', workerEnabled: true, labels: {}, zoom: {}, custom: {}, overrides: {}, deleted: []});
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
    if (!validGroup(name) || !Array.isArray(ids)) throw Error('清单格式无效');
    const entries = new Map();
    for (const entry of ids) {
      if (typeof entry === 'string' && entry) entries.set(entry, entry);
      else if (record(entry) && typeof entry.id === 'string' && entry.id &&
        typeof entry.slot === 'string' && /^copy:[a-f0-9-]{36}$/i.test(entry.slot)) {
        entries.set(entry.slot, {id: entry.id, slot: entry.slot});
      } else throw Error('摄像头副本格式无效');
    }
    result.groups[name] = [...entries.values()];
  }
  const legacyTab = Object.hasOwn(result.groups, value.tab) ? value.tab : ALL;
  result.selectedLists = Array.isArray(value.selectedLists)
    ? [...new Set(value.selectedLists.filter(name => typeof name === 'string' && Object.hasOwn(result.groups, name)))]
    : legacyTab === ALL ? [] : [legacyTab];
  // Older versions let several lists be shown at once; keep just one now that tabs switch.
  if (result.selectedLists.length > 1) result.selectedLists = [result.selectedLists.includes(legacyTab) ? legacyTab : result.selectedLists.at(-1)];
  result.tab = result.selectedLists[0] || ALL;
  if ([1, 2, 3].includes(value.cols)) result.cols = value.cols;
  if ([0, 30, 60, 120].includes(value.interval)) result.interval = value.interval;
  if (['system', 'light', 'dark'].includes(value.theme)) result.theme = value.theme;
  result.worker = https(value.worker);
  result.workerEnabled = value.workerEnabled !== false;
  result.labels = Object.create(null);
  for (const [key, label] of Object.entries(record(value.labels) ? value.labels : {})) {
    if (typeof label === 'string' && label.trim()) result.labels[key] = label.trim().slice(0, 120);
  }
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
  const options = {name: camera.name.trim()};
  if (Object.hasOwn(camera, 'roi')) options.roi = roi(camera.roi);
  if (https(camera.url)) options.url = https(camera.url);
  if (typeof camera.proxy === 'boolean') options.proxy = camera.proxy;
  if (Number.isInteger(camera.minimumSeconds)) options.minimumSeconds = clamp(camera.minimumSeconds, 30, 86400);
  return options;
}

export function loadSettings(storage = localStorage, key = storageKey) {
  try {
    const stored = storage.getItem(key);
    return {settings: normalize(stored ? JSON.parse(stored) : undefined), readable: true};
  } catch {
    return {settings: normalize(), readable: false};
  }
}

export function saveSettings(settings, storage = localStorage, key = storageKey) {
  storage.setItem(key, JSON.stringify(settings));
}

export const roiSourceKey = camera => JSON.stringify([camera.id, camera.url || null, camera.provider || null, camera.cameraId || null]);

export function parseRegions(entries) {
  const regions = new Map();
  if (!Array.isArray(entries)) return regions;
  for (const item of entries) {
    if (!Array.isArray(item) || item.length !== 2 || typeof item[0] !== 'string' || !item[0] || item[0].length > 4096) continue;
    const profile = item[1];
    if (profile === null || roi(profile)) regions.set(item[0], profile);
    else if (record(profile) && profile.mode === 'last-modified' && (profile.roi === null || roi(profile.roi))) {
      regions.set(item[0], {mode:'last-modified', roi:profile.roi});
    }
  }
  return regions;
}

export function legacyRegions(defaults, settings, profiles) {
  const cameras = catalog(defaults, settings);
  const migrated = [];
  for (const source of [settings.overrides, settings.custom]) {
    for (const [id, options] of Object.entries(source)) {
      const camera = cameras.get(id);
      if (!camera || !Object.hasOwn(options,'roi')) continue;
      const key = roiSourceKey(camera);
      if (!profiles.has(key)) profiles.set(key, options.roi);
      migrated.push(options);
    }
  }
  return migrated;
}

export function catalog(defaults, settings, profiles = new Map()) {
  const result = new Map(defaults.filter(camera => !settings.deleted.includes(camera.id)).map(camera => [
    camera.id, {...camera, ...settings.overrides[camera.id]}
  ]));
  for (const camera of Object.values(settings.custom)) result.set(camera.id, camera);
  for (const [id,camera] of result) {
    const key = roiSourceKey(camera);
    if (!profiles.has(key)) continue;
    const profile = profiles.get(key);
    result.set(id, profile?.mode === 'last-modified' ? {...camera, roi:profile.roi, useLastModified:true} : {...camera, roi:profile});
  }
  return result;
}

export const entryCamera = entry => typeof entry === 'string' ? entry : entry.id;
export const entrySlot = entry => typeof entry === 'string' ? entry : entry.slot;

export function listEntries(scope, settings, cameras) {
  const entries = scope === ALL ? Array.from(cameras.values()).filter(camera => !camera.unavailable).map(camera => camera.id)
    : settings.groups[scope] || [];
  return entries.filter(entry => cameras.has(entryCamera(entry)));
}

export function visibleLists(settings) {
  const chosen = Object.keys(settings.groups).filter(name => settings.selectedLists.includes(name));
  return chosen.length ? chosen : [ALL];
}

export function activeIds(settings, cameras) {
  return [...new Set(visibleLists(settings).flatMap(scope => listEntries(scope, settings, cameras).map(entryCamera)))];
}

// Tabs switch: choosing a list shows only that list; 全部 shows every available source.
export function selectList(settings, name) {
  settings.selectedLists = name !== ALL && Object.hasOwn(settings.groups, name) ? [name] : [];
  settings.tab = settings.selectedLists[0] || ALL;
}

export function deleteGroup(settings, name) {
  for (const entry of settings.groups[name] || []) {
    const key = zoomKey(name, entrySlot(entry));
    delete settings.zoom[key];
    delete settings.labels[key];
  }
  delete settings.groups[name];
  settings.selectedLists = settings.selectedLists.filter(item => item !== name);
  if (settings.tab === name) settings.tab = settings.selectedLists.at(-1) || ALL;
}

export function removeListEntry(settings, name, entry) {
  const entries = settings.groups[name];
  const slot = entrySlot(entry);
  const index = entries.findIndex(item => entrySlot(item) === slot);
  if (index < 0) return;
  entries.splice(index, 1);
  delete settings.zoom[zoomKey(name, slot)];
  delete settings.labels[zoomKey(name, slot)];
}

export function renameGroup(settings, from, to) {
  to = to.trim();
  if (!validGroup(to) || Object.hasOwn(settings.groups, to)) return false;
  settings.groups = Object.assign(Object.create(null), Object.fromEntries(Object.entries(settings.groups).map(([name, ids]) => [name === from ? to : name, ids])));
  if (settings.tab === from) settings.tab = to;
  settings.selectedLists = settings.selectedLists.map(name => name === from ? to : name);
  if (from) {
    for (const entry of settings.groups[to]) {
      const id = entrySlot(entry);
      const key = zoomKey(from, id);
      if (Object.hasOwn(settings.labels, key)) {
        settings.labels[zoomKey(to, id)] = settings.labels[key];
        delete settings.labels[key];
      }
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


// Merge a shared layout into the current one without touching the user's own lists.
// A shared list whose name is taken by different contents is added as "name（分享）".
// Names and zoom are carried over for the shared lists only, and never overwrite existing ones.
export function mergeShared(current, shared) {
  const result = normalize(JSON.parse(JSON.stringify(current)));
  const target = new Map();
  for (const [name, entries] of Object.entries(shared.groups)) {
    let destination = name;
    if (Object.hasOwn(result.groups, name) && JSON.stringify(result.groups[name]) !== JSON.stringify(entries)) {
      destination = name + '（分享）';
      for (let n = 2; Object.hasOwn(result.groups, destination); n++) destination = name + '（分享 ' + n + '）';
    }
    target.set(name, destination);
    if (!Object.hasOwn(result.groups, destination)) result.groups[destination] = JSON.parse(JSON.stringify(entries));
  }
  for (const field of ['labels', 'zoom']) {
    for (const [key, value] of Object.entries(shared[field])) {
      let tab, slot;
      try { [tab, slot] = JSON.parse(key); } catch { continue; }
      if (!target.has(tab)) continue;
      const destination = zoomKey(target.get(tab), slot);
      if (!Object.hasOwn(result[field], destination)) result[field][destination] = JSON.parse(JSON.stringify(value));
    }
  }
  for (const [id, camera] of Object.entries(shared.custom)) {
    if (!Object.hasOwn(result.custom, id)) result.custom[id] = {...camera};
  }
  return normalize(result);
}

// What a share contains, for the confirmation shown before applying it.
export function shareSummary(shared) {
  const lists = Object.entries(shared.groups).map(([name, entries]) => ({name, count: entries.length}));
  const copies = Object.values(shared.groups).flat().filter(entry => typeof entry === 'object').length;
  return {lists, copies, names: Object.keys(shared.labels).length, sources: Object.keys(shared.custom).length};
}
