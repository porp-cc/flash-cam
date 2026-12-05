import {ALL, activeIds, catalog, deleteGroup, entryCamera, entrySlot, https, legacyRegions, listEntries, loadSettings, MAIN_SETTINGS, normalize, parseRegions, removeListEntry, renameGroup, roi, roiSourceKey, saveSettings, selectList, settingsKey, useProfile, visibleLists, zoomKey, mergeShared, shareSummary} from './model.js';
import {VERSION} from './version.js';
import {put, read} from './db.js';
import {frameStore} from './frames.js';
import {button, frameIssue, makePicture, node} from './view.js';
import {connectBackup} from './ocr-sync.js';

const $ = id => document.getElementById(id);
// ?profile=c2 opens that session's own lists (see useProfile in model.js).
const profileParam = new URLSearchParams(location.search).get('profile');
const profile = /^[a-z0-9_-]{1,24}$/i.test(profileParam || '') ? profileParam : '';
useProfile(profile);
const presetKey = 'checkpoint-preset@' + profile;
const loaded = loadSettings();
const s = loaded.settings;
// A new session starts with this device's own image service, theme and refresh interval.
if (profile && localStorage.getItem(settingsKey()) === null) {
  const main = loadSettings(localStorage, MAIN_SETTINGS).settings;
  for (const field of ['worker', 'workerEnabled', 'theme', 'interval']) s[field] = main[field];
}
let allowSave = loaded.readable;
let defaults = [];
let cameras = new Map();
let frames;
let catalogError = '';
let defaultWorker = '';
let ocrProfiles = new Map();
const savedOcrProfiles = read('ocr-regions', 'profiles');
const savedPairing = read('ocr-regions', 'pairing');
let privateSync;
let lastCloudCheck = 0;
let fullLocation;
let fullView;
let dragging;
let generation = 0;
let thumbnailGeneration = 0;
let thumbObserver;
let saveTimer;
let viewRevision = 0;
const cards = new Map();
const thumbnails = new Map();
const roiFields = ['x', 'y', 'w', 'h'];

function save() {
  if (!allowSave) {
    $('notice').textContent = '原有设置无法读取。可导入已备份的 JSON 恢复。';
    return;
  }
  try {
    saveSettings(s);
  } catch {
    $('notice').textContent = '浏览器储存不可写，请先导出设置备份。';
  }
}
function deferSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 150);
}
addEventListener('pagehide', save);

function sync(id, key) {
  cards.get(key)?.view.paint();
  orderViews.get(key)?.view.paint();
  if (fullView?.key === key) fullView.paint();
}

function sourceTag(camera) {
  if (!['cp', 'btj'].includes(camera.source)) return null;
  const badge = node('small', 'source-tag', camera.source);
  badge.title = camera.source === 'cp' ? 'Checkpoint · LTA' : 'Beat the Jam';
  return badge;
}

function notify(id) {
  const camera = cameras.get(id);
  if (!camera) return;
  const entry = frames.get(camera);
  for (const card of cards.values()) {
    if (card.id === id) card.view.update(entry);
  }
  if (id === fullLocation?.id) fullView?.update(entry);
  if (editing?.id === id && $('editor').open) {
    $('ocr-diagnostic').textContent = frameIssue(entry)?.detail || '';
    if (entry.src && !$('roi-image').hasAttribute('src')) showRoiImage(entry.src);
  }
  for (const {id: viewId, view} of orderViews.values()) if (viewId === id) view.update(entry);
  if (adjusting?.id === id) adjusting.view.update(entry);
  const thumb = thumbnails.get(id);
  const diagnostic = thumb?.closest('.source')?.querySelector('.catalog-status');
  if (diagnostic) {
    const issue = frameIssue(entry);
    diagnostic.textContent = issue?.label || '';
    diagnostic.hidden = !issue;
  }
  if (thumb && thumb.dataset.current !== (entry.src || '')) {
    thumb.dataset.current = entry.src || '';
    if (entry.src) thumb.src = entry.src;
    else thumb.removeAttribute('src');
  }
}

function drawTabs() {
  const selected = visibleLists(s);
  const tabs = [ALL, ...Object.keys(s.groups)].map(name => {
    const tab = button(name, () => {
      selectList(s, name);
      save();
      render();
      refresh();
    });
    tab.setAttribute('aria-pressed', String(selected.includes(name)));
    return tab;
  });
  const scroll = $('tabs').scrollLeft;
  $('tabs').replaceChildren(...tabs);
  $('tabs').scrollLeft = scroll;
  const current = tabs.find(tab => tab.textContent === s.tab);
  if (current) {
    const nav = $('tabs');
    if (current.offsetLeft < nav.scrollLeft || current.offsetLeft + current.offsetWidth > nav.scrollLeft + nav.clientWidth) {
      nav.scrollLeft = Math.max(0, current.offsetLeft - nav.offsetLeft);
    }
  }
}

function render() {
  ++generation;
  drawTabs();
  showCols();
  if (s.theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = s.theme;

  const scopes = visibleLists(s);
  const wanted = new Set();
  const items = [];
  for (const scope of scopes) {
    const group = listEntries(scope, s, cameras);
    if (scopes.length > 1) items.push(node('h2', 'group-heading', scope));
    if (!group.length) {
      items.push(node('p', 'empty', catalogError || '清单为空。在设置中选择摄像头。'));
      continue;
    }
    for (const entry of group) {
      const id = entryCamera(entry);
      const slot = entrySlot(entry);
      const key = zoomKey(scope, slot);
      wanted.add(key);
      let card = cards.get(key);
      if (!card || card.revision !== viewRevision) {
        const source = cameras.get(id);
        const camera = {...source, name:s.labels[key] || source.name};
        const article = node('article');
        const info = node('div', 'info');
        const name = node('b', 'card-name', camera.name);
        name.title = camera.name;
        const view = makePicture(camera, scope, slot, s, deferSave, sync, null, () => editCamera(cameras.get(id)), {peekable: true});
        const badge = sourceTag(camera);
        info.append(name);
        if (badge) info.append(badge);
        view.wrap.prepend(refreshButton(id, view));
        const fullButton = button('⛶', () => openFull(scope, entry), '全屏预览');
        fullButton.classList.add('icon');
        info.append(view.editButton, view.cancelButton, view.resetButton, fullButton);
        article.append(view.wrap, info);
        card = {id, article, view, revision: viewRevision, name};
        cards.set(key, card);
        if (frames) view.update(frames.get(camera));
      }
      items.push(card.article);
    }
  }
  for (const key of cards.keys()) {
    if (!wanted.has(key)) cards.delete(key);
  }
  const grid = $('grid');
  const keep = new Set(items);
  for (const child of [...grid.children]) {
    if (!keep.has(child)) child.remove();
  }
  for (const [index, item] of items.entries()) {
    if (grid.children[index] !== item) grid.insertBefore(item, grid.children[index] || null);
  }
  if ($('full').open && !wanted.has(fullView?.key)) $('full').close();
}

function refresh(force = false) {
  if (!frames || document.hidden) return;
  const selected = generation;
  const ids = activeIds(s, cameras);
  return Promise.all(ids.map(id => frames.request(cameras.get(id), {
    force, eligible: () => selected === generation && !document.hidden
  })));
}

function refreshButton(id, view) {
  const control = button('', async () => {
    const camera = cameras.get(id);
    if (!camera || !frames || document.hidden) return;
    const before = frames.get(camera).last;
    control.disabled = true;
    control.setAttribute('aria-busy','true');
    view.flash('正在檢查畫面…');
    try {
      const [entry] = await Promise.all([
        frames.request(camera, {force:true, eligible: () => control.isConnected && !document.hidden}),
        new Promise(resolve => setTimeout(resolve,350))
      ]);
      if (entry.last === before) view.flash(entry.error || '已是最新，依圖源間隔更新');
      else view.flash(entry.error || '畫面已檢查');
    } finally {
      control.disabled = Boolean(camera.unavailable);
      control.removeAttribute('aria-busy');
    }
  }, '刷新 ' + cameras.get(id).name);
  control.className = 'refresh-camera';
  control.append(node('span','refresh-icon','↻'));
  control.disabled = Boolean(cameras.get(id).unavailable);
  return control;
}

// Fullscreen is for looking: it opens at 100% and leaves the saved framing alone.
function openFull(scope, entry) {
  const id = entryCamera(entry);
  const slot = entrySlot(entry);
  const source = cameras.get(id);
  if (!source) return;
  const camera = {...source,name:s.labels[zoomKey(scope,slot)] || source.name};
  fullLocation = {scope, id, slot};
  const images = listEntries(scope, s, cameras);
  $('full-name').textContent = camera.name;
  $('prev').disabled = $('next').disabled = images.length < 2;
  fullView = makePicture(camera, scope, slot, s, deferSave, sync, stepFull, () => editCamera(cameras.get(id)), {free: true, temporary: true});
  fullView.wrap.prepend(refreshButton(id, fullView));
  $('full-pic').replaceChildren(fullView.wrap);
  $('full-actions').replaceChildren(fullView.resetButton);
  void frames?.request(source, {eligible: () => $('full').open && fullLocation?.slot === slot});
  notify(id);
  if (!$('full').open) $('full').showModal();
}

function stepFull(direction) {
  if (!fullLocation) return;
  const {scope, slot} = fullLocation;
  const images = listEntries(scope, s, cameras);
  if (images.length < 2) return;
  const index = images.findIndex(entry => entrySlot(entry) === slot);
  openFull(scope, images[(index + direction + images.length) % images.length]);
}
$('prev').onclick = () => stepFull(-1);
$('next').onclick = () => stepFull(1);
$('exit').onclick = () => $('full').close();
$('full').onclose = () => { fullLocation = fullView = null; $('full-pic').replaceChildren(); };
$('full').onkeydown = event => {
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault();
    stepFull(event.key === 'ArrowLeft' ? -1 : 1);
  }
};

const orderViews = new Map();
let adjusting = null;

// Adjust a list entry's preview framing in a frame shaped like the main-page card.
// Nothing is saved until 儲存; closing or 取消 leaves the saved framing as it was.
function openAdjust(group, entry, label) {
  const id = entryCamera(entry);
  const slot = entrySlot(entry);
  const source = cameras.get(id);
  if (!source) return;
  const key = zoomKey(group, slot);
  const view = makePicture({...source, name: label}, group, slot, s, deferSave, sync, null, null,
    {free: true, temporary: true, initial: s.zoom[key] || null});
  adjusting = {id, key, view};
  $('adjust-title').textContent = '調整預覽畫面 · ' + label;
  $('adjust-pic').replaceChildren(view.wrap);
  if (frames) {
    view.update(frames.get(source));
    void frames.request(source, {preview: true, eligible: () => $('adjust').open});
  }
  $('adjust').showModal();
  view.wrap.focus();
}
$('adjust-reset').onclick = () => adjusting?.view.reset();
$('adjust-cancel').onclick = () => $('adjust').close();
$('adjust-save').onclick = () => {
  if (!adjusting) return;
  const {key, id, view} = adjusting;
  const framing = view.framing();
  if (framing.z > 1) s.zoom[key] = framing;
  else delete s.zoom[key];
  save();
  sync(id, key);
  for (const item of orderViews.values()) item.view.paint();
  $('adjust').close();
  toast('預覽畫面已儲存。');
};
$('adjust').onclose = () => { adjusting = null; $('adjust-pic').replaceChildren(); };

function orderGroup() {
  const group = $('group').value;
  const ids = s.groups[group] || [];
  orderViews.clear();
  $('order').replaceChildren(...ids.map((entry, index) => {
    const id = entryCamera(entry);
    const slot = entrySlot(entry);
    const item = node('li', 'order-item');
    const row = node('div', 'row order-controls');
    const source = cameras.get(id);
    const name = s.labels[zoomKey(group,slot)] || source?.name || id;
    const number = ids.slice(0, index + 1).filter(item => entryCamera(item) === id).length;
    const label = number > 1 ? name + ' · 副本 ' + number : name;
    const up = button('↑', () => move(index, index - 1), name + ' 上移');
    const down = button('↓', () => move(index, index + 1), name + ' 下移');
    up.disabled = index === 0;
    down.disabled = index === ids.length - 1;
    const adjust = button('⤢', () => openAdjust(group, entry, label), '調整預覽畫面 ' + label);
    const copy = button('⧉', () => {
      ids.splice(index + 1, 0, {id, slot: 'copy:' + crypto.randomUUID()});
      updateOrder();
    }, '加副本 ' + label);
    copy.disabled = !cameras.has(id) || Boolean(cameras.get(id).unavailable);
    const remove = button('✕', () => {
      removeListEntry(s, group, entry);
      updateOrder();
      drawCatalog();
    }, '移除 ' + label);
    const rename = button('✎', () => renameImage(group,entry), '為這張圖命名 ' + label);
    // Source settings (URL, OCR region) for sources already in the list, which left the catalog below.
    const settingsButton = button('⚙', () => source && editCamera(source), '圖源設定 ' + label);
    settingsButton.disabled = !source;
    for (const control of [up, down, adjust, copy, rename, settingsButton, remove]) control.classList.add('icon');
    // The preview shows the saved framing, exactly as the card on the main page.
    const key = zoomKey(group, slot);
    const preview = source ? makePicture({...source, name}, group, slot, s, deferSave, sync, null, null) : null;
    if (preview) {
      preview.wrap.classList.add('order-thumb');
      preview.wrap.onclick = () => openAdjust(group, entry, label);
      orderViews.set(key, {id, view: preview});
      if (frames) {
        preview.update(frames.get(source));
        void frames.request(source, {preview: true, eligible: () => $('settings').open && !document.hidden});
      }
    }
    const names = node('div', 'order-names');
    names.append(node('span', '', label));
    if (s.labels[key] && source && s.labels[key] !== source.name) names.append(node('small', 'original-name', '原名：' + source.name));
    row.append(up, down, adjust, copy, rename, settingsButton, remove);
    item.append(...(preview ? [preview.wrap] : []), names, row);
    item.draggable = true;
    item.ondragstart = event => {
      dragging = slot;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', slot);
    };
    item.ondragover = event => {
      if (dragging && dragging !== slot) {
        event.preventDefault();
        item.dataset.over = 'true';
      }
    };
    item.ondragleave = () => { delete item.dataset.over; };
    item.ondragend = () => { dragging = null; delete item.dataset.over; };
    item.ondrop = event => {
      event.preventDefault();
      const from = ids.findIndex(item => entrySlot(item) === dragging);
      if (from !== -1) move(from, index);
      dragging = null;
    };
    return item;
  }));

  function move(from, to) {
    if (to < 0 || to >= ids.length || from === to) return;
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    updateOrder();
  }

  function updateOrder() {
    save();
    orderGroup();
    render();
    refresh();
  }
}

function drawCatalog() {
  ++thumbnailGeneration;
  const selectedRevision = thumbnailGeneration;
  thumbObserver?.disconnect();
  thumbnails.clear();
  const group = $('group').value;
  const ids = s.groups[group];
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      const camera = cameras.get(entry.target.dataset.camera);
      if (camera && frames) void frames.request(camera, {
        preview: true,
        eligible: () => $('settings').open && !document.hidden && selectedRevision === thumbnailGeneration
      });
    }
  }, {root: $('settings'), rootMargin: '120px'});
  thumbObserver = observer;
  $('catalog').replaceChildren(...Array.from(cameras.values(), camera => {
    // Added sources move up into the list above; here are only the ones not in it yet.
    if (camera.unavailable || ids?.some(entry => entryCamera(entry) === camera.id)) return null;
    const item = node('div', 'source');
    const img = new Image();
    img.className = 'thumb';
    img.dataset.camera = camera.id;
    img.alt = camera.unavailable ? '图源已停更' : camera.name;
    const label = node('label', '', camera.name);
    const tools = node('div', 'row');
    const add = button('＋', () => {
      ids.push(camera.id);
      save();
      orderGroup();
      drawCatalog();
      render();
      refresh();
    }, '加入 ' + camera.name);
    add.classList.add('icon', 'add-source');
    add.disabled = !ids;
    tools.append(add);
    const badge = sourceTag(camera);
    if (badge) tools.append(badge);
    const edit = button('✎', () => editCamera(camera), '编辑 ' + camera.name);
    const remove = button('✕', () => removeCamera(camera), '删除 ' + camera.name);
    edit.classList.add('icon');
    remove.classList.add('icon');
    tools.append(edit, remove);
    const diagnostic = node('small','catalog-status');
    diagnostic.hidden = true;
    item.append(img, label, diagnostic, tools);
    thumbnails.set(camera.id, img);
    observer.observe(img);
    return item;
  }).filter(Boolean));
  $('catalog-title').textContent = group ? '可加入「' + group + '」的圖源' : '圖源';
  $('catalog-empty').hidden = $('catalog').children.length > 0;
  if (frames) for (const id of thumbnails.keys()) notify(id);
}

function manage(group = s.tab) {
  const groups = Object.keys(s.groups);
  const picker = $('group');
  picker.replaceChildren(...groups.map(name => new Option(name, name)));
  picker.value = groups.includes(group) ? group : groups[0] || '';
  $('rename').disabled = $('remove').disabled = !groups.length;
  $('theme').value = s.theme;
  $('interval').value = String(s.interval);
  $('worker').value = s.worker;
  $('worker-enabled').checked = s.workerEnabled;
  $('worker').placeholder = '留空使用網站預設';
  orderGroup();
  drawCatalog();
}

let renaming;
function renameImage(scope,entry) {
  const slot = entrySlot(entry);
  const id = entryCamera(entry);
  const source = cameras.get(id);
  if (!source) return;
  renaming = {key:zoomKey(scope,slot),source};
  const field = $('rename-image-label');
  field.value = s.labels[renaming.key] || '';
  field.placeholder = source.name;
  $('rename-image').showModal();
}
function commitName(label) {
  if (!renaming) return;
  const {key, source} = renaming;
  if (label) s.labels[key] = label;
  else delete s.labels[key];
  save();
  const card = cards.get(key);
  const name = label || source.name;
  if (card) {
    card.name.textContent = name;
    card.name.title = name;
    card.view.wrap.setAttribute('aria-label', name + '，可缩放的画面');
  }
  if (fullView?.key === key) $('full-name').textContent = name;
  if ($('settings').open) orderGroup();
  $('rename-image').close();
}
$('rename-image-close').onclick = () => $('rename-image').close();
$('rename-image-reset').onclick = () => commitName('');
$('rename-image-form').onsubmit = event => {
  event.preventDefault();
  commitName($('rename-image-label').value.trim());
};

// Another tab or window of the app saved its settings (for example a preset shortcut opened in a
// new tab). Take them over, so this page never writes its older lists back over them later.
window.addEventListener('storage', event => {
  if (event.key !== settingsKey() || event.newValue == null) return;
  const next = loadSettings();
  if (!next.readable) return;
  for (const key of Object.keys(s)) delete s[key];
  Object.assign(s, next.settings);
  if (!defaults.length) return;
  ++viewRevision;
  cameras = catalog(defaults, s, ocrProfiles);
  render();
  if ($('settings').open) manage();
  refresh();
});

function cameraChanged(group) {
  ++viewRevision;
  cameras = catalog(defaults, s, ocrProfiles);
  save();
  render();
  manage(group);
  refresh();
}

function removeCamera(camera) {
  if (!confirm('删除图源 ' + camera.name + '？它也会从所有清单中移除。')) return;
  if (Object.hasOwn(s.custom, camera.id)) delete s.custom[camera.id];
  else {
    s.deleted.push(camera.id);
    delete s.overrides[camera.id];
  }
  for (const [group, entries] of Object.entries(s.groups)) {
    for (const entry of entries.filter(item => entryCamera(item) === camera.id)) removeListEntry(s, group, entry);
  }
  delete s.zoom[zoomKey(ALL, camera.id)];
  delete s.labels[zoomKey(ALL, camera.id)];
  cameraChanged($('group').value);
}

let editing;
let roiStart;
let roiPointer;
const roiImage = $('roi-image');
const roiStage = $('roi-stage');

function paintRoi(area = roi(roiFields.map(field => Number($('roi-' + field).value)))) {
  const box = $('roi-box');
  box.hidden = !area;
  if (!area) return;
  const [x, y, width, height] = area;
  Object.assign(box.style, {left: x + '%', top: y + '%', width: width + '%', height: height + '%'});
}

function showRoiImage(src) {
  roiStage.hidden = true;
  $('roi-status').textContent = '正在载入原图…';
  roiImage.src = src;
}

roiImage.onload = () => {
  roiStage.hidden = false;
  $('roi-status').textContent = roiImage.naturalWidth + ' × ' + roiImage.naturalHeight;
  paintRoi();
};
roiImage.onerror = () => {
  roiStage.hidden = true;
  $('roi-status').textContent = '无法载入原图，请确认摄像头地址后重试。';
};

function loadRoi() {
  const url = https($('camera-url').value);
  if (editing && frames && (!url || url === editing.url)) {
    const camera = editing;
    const frame = frames.get(camera);
    if (frame.src) showRoiImage(frame.src);
    else {
      $('roi-status').textContent = '正在载入原图…';
      void frames.request(camera, {preview: true, eligible: () => $('editor').open && editing === camera}).then(result => {
        if (!$('editor').open || editing !== camera || roiImage.hasAttribute('src')) return;
        if (result.src) showRoiImage(result.src);
        else $('roi-status').textContent = '暂无可用画面，请稍后重试。';
      });
    }
  } else if (url) showRoiImage(url);
  else $('roi-status').textContent = '请先填写 HTTPS 图片地址。';
}

function pointInRoi(event) {
  const rect = roiImage.getBoundingClientRect();
  const percent = (value, min, size) => Math.round(Math.max(0, Math.min(100, (value - min) / size * 100)) * 10) / 10;
  return [percent(event.clientX, rect.left, rect.width), percent(event.clientY, rect.top, rect.height)];
}

function drawnRoi(event) {
  const [x0, y0] = roiStart;
  const [x1, y1] = pointInRoi(event);
  const delta = (a, b) => Number(Math.abs(a - b).toFixed(1));
  return roi([Math.min(x0, x1), Math.min(y0, y1), delta(x0, x1), delta(y0, y1)]);
}

roiStage.onpointerdown = event => {
  if (event.button !== 0 || roiPointer != null) return;
  roiPointer = event.pointerId;
  roiStart = pointInRoi(event);
  roiStage.setPointerCapture(event.pointerId);
};
roiStage.onpointermove = event => {
  if (roiPointer === event.pointerId) paintRoi(drawnRoi(event));
};
roiStage.onpointerup = event => {
  if (roiPointer !== event.pointerId) return;
  const area = drawnRoi(event);
  if (area) roiFields.forEach((field, index) => { $('roi-' + field).value = area[index]; });
  roiStart = roiPointer = null;
  paintRoi();
};
roiStage.onpointercancel = () => { roiStart = roiPointer = null; paintRoi(); };
$('roi-load').onclick = loadRoi;
$('roi-clear').onclick = () => {
  roiFields.forEach(field => { $('roi-' + field).value = ''; });
  paintRoi(null);
};
roiFields.forEach(field => { $('roi-' + field).oninput = () => paintRoi(); });
$('editor').onclose = () => {
  editing = null;
  roiImage.removeAttribute('src');
  roiStage.hidden = true;
};

function editCamera(source) {
  const camera = source ? cameras.get(source.id) || source : null;
  editing = camera;
  $('camera-name').value = camera?.name || '';
  $('camera-url').value = camera?.url || '';
  $('camera-proxy').checked = camera?.proxy || false;
  $('camera-rate').value = camera?.minimumSeconds || 60;
  const builtIn = camera && !Object.hasOwn(s.custom, camera.id);
  $('camera-url').disabled = $('camera-proxy').disabled = $('camera-rate').disabled = Boolean(builtIn);
  $('url-field').hidden = Boolean(camera?.provider);
  roiFields.forEach((field, index) => { $('roi-' + field).value = camera?.roi?.[index] ?? ''; });
  $('editor-error').textContent = '';
  $('ocr-diagnostic').textContent = camera && frames ? frameIssue(frames.get(camera))?.detail || '' : '';
  $('camera-modified').checked = Boolean(camera?.useLastModified);
  $('roi-status').textContent = '';
  $('roi-fields').open = false;
  roiStage.hidden = true;
  roiImage.removeAttribute('src');
  $('editor').showModal();
  if (camera) loadRoi();
}

const saveRegions = profiles => put('ocr-regions', {key:'profiles', entries:[...profiles]}, 2);
const shareFormat = 'checkpoint-view-ocr';

function currentRegionJson() {
  return JSON.stringify({format:shareFormat, version:1, regions:[...ocrProfiles]}, null, 2);
}

$('ocr-sharing').ontoggle = () => {
  if (!$('ocr-sharing').open) return;
  $('ocr-json').value = currentRegionJson();
  $('ocr-share-status').textContent = '';
};
$('ocr-copy').onclick = async () => {
  const area = $('ocr-json');
  area.value = currentRegionJson();
  try {
    await navigator.clipboard.writeText(area.value);
    $('ocr-share-status').textContent = 'OCR JSON 已複製。';
  } catch {
    area.focus();
    area.select();
    $('ocr-share-status').textContent = '已選取 OCR JSON，可以手動複製。';
  }
};
$('ocr-paste').onclick = async () => {
  const control = $('ocr-paste');
  const status = $('ocr-share-status');
  control.disabled = true;
  try {
    const json = JSON.parse($('ocr-json').value);
    if (json.format !== shareFormat || json.version !== 1 || !Array.isArray(json.regions)) throw Error('Unrecognized format');
    const incoming = parseRegions(json.regions);
    if (incoming.size !== json.regions.length) throw Error('Invalid regions');
    const profiles = new Map([...ocrProfiles, ...incoming]);
    if (!await saveRegions(profiles)) {
      status.textContent = '無法儲存 OCR 設定，請檢查瀏覽器儲存權限。';
      return;
    }
    ocrProfiles = profiles;
    privateSync?.schedule();
    const group = $('group').value;
    cameraChanged(group);
    for (const camera of cameras.values()) {
      if (incoming.has(roiSourceKey(camera))) frames?.updatedCamera(camera);
    }
    status.textContent = '已套用 ' + incoming.size + ' 個圖源的 OCR 設定。';
  } catch {
    status.textContent = '請貼上由 Checkpoint View 複製的有效 OCR JSON。';
  } finally {
    control.disabled = false;
  }
};

$('camera-form').onsubmit = async event => {
  event.preventDefault();
  const name = $('camera-name').value.trim();
  const url = https($('camera-url').value);
  const values = roiFields.map(field => $('roi-' + field).value);
  const area = values.every(value => value === '') ? null : values.every(value => value !== '') ? roi(values.map(Number)) : null;
  if (!name || (!editing?.provider && !url) || (!area && values.some(Boolean))) {
    $('editor-error').textContent = '请填写名称、HTTPS 图片地址及有效的 OCR 区域。';
    return;
  }
  const id = editing?.id || 'custom-' + crypto.randomUUID();
  const builtIn = editing && !Object.hasOwn(s.custom, id);
  const source = builtIn ? {...editing, name} : {id, name, url, proxy: $('camera-proxy').checked, minimumSeconds: Number($('camera-rate').value)};
  const key = roiSourceKey(source);
  const candidate = new Map(ocrProfiles);
  if ($('camera-modified').checked) candidate.set(key, {mode:'last-modified',roi:area});
  else if (area || editing?.roi || editing?.useLastModified || ocrProfiles.has(key)) candidate.set(key, area);
  if (event.submitter) event.submitter.disabled = true;
  const persisted = await saveRegions(candidate);
  if (event.submitter) event.submitter.disabled = false;
  if (!persisted) {
    $('editor-error').textContent = '无法保存 OCR 区域，请检查浏览器储存权限后重试。';
    return;
  }
  ocrProfiles = candidate;
  privateSync?.schedule();
  if (builtIn) s.overrides[id] = {...s.overrides[id], name};
  else s.custom[id] = source;
  if (builtIn) delete s.overrides[id].roi;
  $('editor').close();
  cameraChanged($('group').value);
  if (frames && cameras.has(id)) frames.updatedCamera(cameras.get(id));
};

$('editor-close').onclick = () => $('editor').close();
$('custom').onclick = () => editCamera(null);
$('manage').onclick = () => { $('settings').showModal(); manage(); };
$('close').onclick = () => $('settings').close();
$('settings').onclose = () => { ++thumbnailGeneration; thumbObserver?.disconnect(); thumbnails.clear(); $('catalog').replaceChildren(); };
$('group').onchange = () => manage($('group').value);
$('add').onclick = () => {
  const name = prompt('清单名称')?.trim();
  if (!name) return;
  if (!renameGroup(s, '', name)) { $('notice').textContent = '请使用未占用的清单名称。'; return; }
  save();
  manage(name);
  render();
  refresh();
};
$('rename').onclick = () => {
  const group = $('group').value;
  const name = prompt('新名称', group)?.trim();
  if (!name || name === group) return;
  if (!renameGroup(s, group, name)) { $('notice').textContent = '请使用未占用的清单名称。'; return; }
  save();
  manage(name);
  render();
  refresh();
};
$('remove').onclick = () => {
  const group = $('group').value;
  if (!group || !confirm('删除清单 ' + group + '？')) return;
  deleteGroup(s, group);
  save();
  manage();
  render();
  refresh();
};
// One button cycles 1 → 2 → 3 columns; its icon shows the current layout.
function columnName(n) { return ['单列', '双列', '三列'][n - 1]; }
function showCols() {
  const grid = $('grid');
  grid.style.setProperty('--cols', s.cols);
  grid.dataset.cols = String(s.cols);
  const gap = 2;
  const width = (18 - gap * (s.cols - 1)) / s.cols;
  const bars = Array.from({length: s.cols}, (_, i) =>
    `<rect x="${3 + i * (width + gap)}" y="3" width="${width}" height="18" rx="1.5"/>`).join('');
  $('cols').innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true">${bars}</svg>`;
  const label = '布局：' + columnName(s.cols) + '（点击切换）';
  $('cols').title = label;
  $('cols').setAttribute('aria-label', label);
}
$('cols').onclick = () => {
  s.cols = s.cols % 3 + 1;
  showCols();
  save();
  toast(columnName(s.cols));
};
$('theme').onchange = () => { s.theme = $('theme').value; save(); render(); refresh(); };
$('interval').onchange = () => { s.interval = Number($('interval').value); save(); refresh(); };
$('worker-enabled').onchange = () => {
  s.workerEnabled = $('worker-enabled').checked;
  save();
  refresh(true);
};
$('worker-form').onsubmit = event => {
  event.preventDefault();
  const value = $('worker').value.trim();
  if (value && !https(value)) { $('notice').textContent = '請輸入 HTTPS 圖片服務網址。'; return; }
  s.worker = https(value);
  save();
  $('notice').textContent = s.worker ? '自訂圖片服務已儲存。' : defaultWorker ? '已恢復網站預設圖片服務。' : '已切换为直接加载。';
  refresh(true);
};
const settingsJson = () => JSON.stringify({...s, ocrProfiles:[...ocrProfiles]}, null, 2);
// A share carries the layout (lists, copies, names, zoom, sources, OCR regions) but not this device's
// image service, theme or refresh interval; the receiver keeps their own.
const shareFields = ['schema', 'groups', 'selectedLists', 'tab', 'cols', 'labels', 'zoom', 'custom', 'overrides', 'deleted'];
const deviceFields = ['worker', 'workerEnabled', 'theme', 'interval'];
const shareJson = () => JSON.stringify({...Object.fromEntries(shareFields.map(field => [field, s[field]])), ocrProfiles:[...ocrProfiles]});

async function encodeShare(text) {
  const stream = new Blob([new TextEncoder().encode(text)]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function decodeShare(code) {
  const binary = atob(code.replace(/-/g, '+').replace(/_/g, '/'));
  const stream = new Blob([Uint8Array.from(binary, char => char.charCodeAt(0))]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return await new Response(stream).text();
}

// The import box takes plain JSON, a full share link, or just the share code.
async function transferText(value) {
  const text = value.trim();
  const code = text.match(/(?:#|^)share=([A-Za-z0-9_-]+)/)?.[1] || (/^[A-Za-z0-9_-]{24,}$/.test(text) ? text : '');
  return code ? await decodeShare(code) : text;
}
const transfer = $('settings-transfer');
const transferJson = $('transfer-json');
const transferStatus = $('transfer-status');
let importingSettings = false;

function openTransfer(isImport) {
  $('settings-transfer-title').textContent = isImport ? '匯入設定' : '匯出設定';
  $('transfer-export-actions').hidden = isImport;
  $('transfer-import-actions').hidden = !isImport;
  $('transfer-json-label').hidden = !isImport;
  $('import-apply').hidden = !isImport;
  transferJson.readOnly = !isImport;
  transferJson.value = '';
  transferStatus.textContent = '';
  transfer.showModal();
}

$('export').onclick = () => openTransfer(false);
$('import').onclick = () => openTransfer(true);
$('transfer-close').onclick = () => transfer.close();
transfer.onclose = () => { transferJson.value = ''; $('file').value = ''; };

$('export-copy').onclick = async () => {
  const value = settingsJson();
  try {
    await navigator.clipboard.writeText(value);
    transferStatus.textContent = '完整設定已複製到剪貼簿。';
  } catch {
    $('transfer-json-label').hidden = false;
    transferJson.value = value;
    transferJson.focus();
    transferJson.select();
    transferStatus.textContent = '無法直接存取剪貼簿。已選取設定，可手動複製。';
  }
};

async function shareLink() {
  const link = new URL(location.pathname, location.origin);
  link.hash = 'share=' + await encodeShare(shareJson());
  return link.href;
}

let toastTimer;
function toast(message) {
  clearTimeout(toastTimer);
  $('toast').textContent = message;
  $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 2600);
}

// Sharing out: a plain link by default, so it still opens when pasted anywhere.
// The optional description goes on its own line before the link.
let outgoingLink = '';
const DESCRIBE_KEY = 'checkpoint-share-describe';

function shareDescription() {
  const lists = Object.entries(s.groups).filter(([, entries]) => entries.length)
    .map(([name, entries]) => name + '（' + entries.length + ' 張）');
  return 'Checkpoint View 設定：' + (lists.join('、') || '尚無清單');
}

function shareText() {
  return $('share-describe').checked ? shareDescription() + '\n' + outgoingLink : outgoingLink;
}

$('share').onclick = async () => {
  try {
    outgoingLink = await shareLink();
  } catch {
    toast('這個瀏覽器無法建立分享連結，請到設定改用 JSON 匯出。');
    return;
  }
  $('share-describe').checked = localStorage.getItem(DESCRIBE_KEY) === 'true';
  $('share-system').hidden = !navigator.share;
  $('share-status').textContent = '';
  $('share-preview').textContent = shareText();
  $('share-out').showModal();
};
$('share-describe').onchange = () => {
  localStorage.setItem(DESCRIBE_KEY, String($('share-describe').checked));
  $('share-preview').textContent = shareText();
};
$('share-out-close').onclick = () => $('share-out').close();
$('share-system').onclick = async () => {
  try {
    await navigator.share($('share-describe').checked
      ? {title: 'Checkpoint View', text: shareDescription(), url: outgoingLink}
      : {url: outgoingLink});
    $('share-out').close();
  } catch (error) {
    if (error.name !== 'AbortError') $('share-status').textContent = '無法開啟分享選單，請改用「複製」。';
  }
};
$('share-copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(shareText());
    $('share-out').close();
    toast($('share-describe').checked ? '已複製說明和連結。' : '連結已複製，可以直接貼給別人。');
  } catch {
    $('share-status').textContent = '無法存取剪貼簿，請長按上方內容手動複製。';
  }
};

// Receiving a share: show what it contains, then merge it in or replace the current setup.
let incoming = null;

function openShareIn(json) {
  const shared = normalize(json);
  incoming = {json, shared};
  const {lists, copies, names, sources} = shareSummary(shared);
  const items = lists.map(({name, count}) => node('li', '', name + '：' + (count ? count + ' 張圖' : '空清單')));
  const extras = [];
  if (copies) extras.push(copies + ' 個副本');
  if (names) extras.push(names + ' 個自訂名稱');
  if (sources) extras.push(sources + ' 個自訂圖源');
  if (Array.isArray(json.ocrProfiles) && json.ocrProfiles.length) extras.push(json.ocrProfiles.length + ' 個 OCR 區域');
  if (extras.length) items.push(node('li', '', '另含 ' + extras.join('、')));
  $('share-in-summary').replaceChildren(...items);
  $('share-in-status').textContent = '';
  $('share-in').showModal();
}

$('share-in-close').onclick = () => $('share-in').close();
$('share-in').onclose = () => { incoming = null; };
$('share-merge').onclick = () => void applyIncoming(true);
$('share-replace').onclick = () => void applyIncoming(false);

async function applyPreset(code) {
  try {
    const json = JSON.parse(await decodeShare(code));
    incoming = {json, shared: normalize(json)};
    await applyIncoming(false, {quiet: true});
  } catch {
    incoming = null;
    toast('這組預設設定的連結不完整或已損壞。');
  }
}

function showProfile() {
  $('profile-tag').hidden = $('profile-section').hidden = !profile;
  if (!profile) return;
  $('profile-tag').textContent = profile;
  $('profile-name').textContent = profile;
  document.title = 'Checkpoint View · ' + profile;
  $('profile-reset').hidden = !localStorage.getItem(presetKey);
}

$('profile-reset').onclick = async () => {
  const code = localStorage.getItem(presetKey);
  if (!code || !confirm('把「' + profile + '」重設為預設清單？這個工作階段裡的調整會被取代。')) return;
  await applyPreset(code);
  toast('已重設為「' + profile + '」預設。');
};

async function applyIncoming(merge, {quiet = false} = {}) {
  if (!incoming) return;
  const {json, shared} = incoming;
  try {
    const sharedProfiles = Array.isArray(json.ocrProfiles) ? parseRegions(json.ocrProfiles) : new Map();
    let next;
    let profiles;
    if (merge) {
      next = mergeShared(s, shared);
      profiles = new Map(ocrProfiles);
      for (const [key, area] of sharedProfiles) if (!profiles.has(key)) profiles.set(key, area);
    } else {
      next = shared;
      for (const field of deviceFields) next[field] = s[field];
      profiles = new Map([...ocrProfiles, ...sharedProfiles]);
    }
    await commitSettings(next, profiles);
    $('share-in').close();
    if (!quiet) toast(merge ? '已合併分享的清單。' : '已改用分享的設定。');
  } catch {
    if (quiet) toast('無法載入這組預設設定，請確認瀏覽器允許儲存資料。');
    else $('share-in-status').textContent = '無法套用這份分享，請確認瀏覽器允許儲存資料。';
  }
}

$('export-share').onclick = async () => {
  let value;
  try {
    value = await shareLink();
  } catch {
    transferStatus.textContent = '這個瀏覽器無法建立分享連結，請改用「複製到剪貼簿」分享 JSON。';
    return;
  }
  const note = value.length > 6000 ? ' 連結較長，部分聊天 App 可能截斷，必要時改用「複製到剪貼簿」貼 JSON。' : '';
  try {
    await navigator.clipboard.writeText(value);
    transferStatus.textContent = '分享連結已複製（' + value.length + ' 字元）。對方打開後確認即可套用清單、副本、命名和縮放。' + note;
  } catch {
    $('transfer-json-label').hidden = false;
    transferJson.value = value;
    transferJson.focus();
    transferJson.select();
    transferStatus.textContent = '無法直接存取剪貼簿。已選取分享連結，可手動複製。' + note;
  }
};

$('export-file').onclick = () => {
  const url = URL.createObjectURL(new Blob([settingsJson()], {type:'application/json'}));
  const link = node('a');
  link.href = url;
  link.download = 'checkpoint-settings.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  transferStatus.textContent = '已開始下載設定檔。';
};

$('import-paste').onclick = async () => {
  try {
    const value = await navigator.clipboard.readText();
    if (!value.trim()) {
      transferStatus.textContent = '剪貼簿沒有文字。';
      return;
    }
    transferJson.value = value;
    transferStatus.textContent = '已貼上，請按「套用貼上的設定」。';
  } catch {
    transferStatus.textContent = '無法直接讀取剪貼簿，請長按或使用快捷鍵貼到設定 JSON。';
  }
  transferJson.focus();
};

async function commitSettings(next, profiles) {
  const migrated = legacyRegions(defaults, next, profiles);
  if (!await saveRegions(profiles)) throw Error('OCR storage unavailable');
  for (const options of migrated) delete options.roi;
  try {
    saveSettings(next);
  } catch (error) {
    await saveRegions(ocrProfiles);
    throw error;
  }
  ocrProfiles = profiles;
  privateSync?.schedule();
  Object.assign(s, next);
  allowSave = true;
  cameraChanged(s.tab);
}

async function importSettings(value) {
  if (importingSettings) return;
  importingSettings = true;
  try {
    const json = JSON.parse(await transferText(value));
    const imported = normalize(json);
    // A share link (no device fields) gets the merge-or-replace choice; a full backup replaces.
    if (!Object.hasOwn(json, 'worker')) {
      transfer.close();
      openShareIn(json);
      return;
    }
    const profiles = Array.isArray(json.ocrProfiles) ? parseRegions(json.ocrProfiles) : new Map(ocrProfiles);
    if (Array.isArray(json.ocrProfiles) && profiles.size !== json.ocrProfiles.length) throw Error('Invalid OCR settings');
    if (!confirm('用這份備份取代目前的全部設定？')) return;
    await commitSettings(imported, profiles);
    transfer.close();
    $('notice').textContent = '設定已匯入。';
  } catch {
    transferStatus.textContent = '無法匯入設定。請檢查 JSON、分享連結是否完整，以及瀏覽器儲存權限。';
  } finally {
    importingSettings = false;
  }
}

$('import-apply').onclick = () => { void importSettings(transferJson.value); };
$('import-file').onclick = () => $('file').click();
$('file').onchange = async () => {
  const file = $('file').files[0];
  if (!file) return;
  try {
    await importSettings(await file.text());
  } catch {
    transferStatus.textContent = '無法讀取這個 JSON 檔案。';
  } finally {
    $('file').value = '';
  }
};
$('refresh').replaceChildren(node('span','refresh-icon','↻'));
$('refresh').onclick = () => { void manualRefresh(); };

const pull = $('pull-refresh');
const pullThreshold = 80;
let pullOrigin;
let pullDistance = 0;
let lockPull = false;
let isPullingRefresh = false;
let feedbackTimer;

async function manualRefresh() {
  if (isPullingRefresh || !frames || document.hidden) return;
  const ids = activeIds(s,cameras).filter(id => !cameras.get(id).unavailable);
  clearTimeout(feedbackTimer);
  if (!ids.length) {
    showPull('目前的清單沒有可更新的圖源');
    feedbackTimer = setTimeout(() => { pull.hidden = true; }, 1400);
    return;
  }
  const before = new Map(ids.map(id => [id,frames.get(cameras.get(id)).last]));
  isPullingRefresh = true;
  $('refresh').classList.add('refreshing');
  $('refresh').setAttribute('aria-busy','true');
  pull.setAttribute('aria-busy','true');
  showPull('正在檢查目前畫面…');
  try {
    await Promise.all([refresh(true),new Promise(resolve => setTimeout(resolve,350))]);
    const count = ids.filter(id => cameras.has(id) && frames.get(cameras.get(id)).last !== before.get(id)).length;
    showPull(count ? '已檢查 ' + count + ' 路圖源' : '已是最新，依圖源間隔更新');
  } finally {
    isPullingRefresh = false;
    $('refresh').classList.remove('refreshing');
    $('refresh').removeAttribute('aria-busy');
    pull.removeAttribute('aria-busy');
    feedbackTimer = setTimeout(() => { pull.hidden = true; }, 1250);
  }
}

function showPull(label, distance = pullThreshold) {
  pull.textContent = label;
  pull.style.setProperty('--pull-offset', (22 + Math.min(82, distance)) + 'px');
  pull.hidden = false;
}

function resetPull() {
  pullOrigin = null;
  pullDistance = 0;
  lockPull = false;
  if (!isPullingRefresh) pull.hidden = true;
}

document.addEventListener('touchstart', event => {
  if (scrollY > 1 || isPullingRefresh || event.touches.length !== 1 ||
    event.target.closest('dialog, button, input, select, nav, .pic[data-editing=true]')) {
    resetPull();
    return;
  }
  clearTimeout(feedbackTimer);
  pull.hidden = true;
  const touch = event.touches[0];
  pullOrigin = {x: touch.clientX, y: touch.clientY};
}, {passive:true});

document.addEventListener('touchmove', event => {
  if (!pullOrigin || event.touches.length !== 1 || lockPull) return;
  const finger = event.touches[0];
  const dx = finger.clientX - pullOrigin.x;
  const dy = finger.clientY - pullOrigin.y;
  if (dy < -6 || (Math.abs(dx) > 14 && Math.abs(dx) > dy) || scrollY > 1) {
    lockPull = true;
    pull.hidden = true;
    pullDistance = 0;
    return;
  }
  if (dy < 8 && pullDistance === 0) return;
  if (event.cancelable) event.preventDefault();
  pullDistance = Math.max(0, dy);
  showPull(pullDistance >= pullThreshold ? '鬆手刷新' : '下拉刷新', pullDistance * .64);
}, {passive:false});

document.addEventListener('touchend', async event => {
  if (event.touches.length) return;
  const run = pullDistance >= pullThreshold && pullOrigin && !lockPull;
  resetPull();
  if (run) void manualRefresh();
}, {passive:true});
document.addEventListener('touchcancel', resetPull, {passive:true});

async function start() {
  $('app-version').textContent = 'v' + VERSION;
  showProfile();
  render();
  let providers = {};
  try {
    const response = await fetch('./cameras.json', {cache: 'no-cache'});
    if (!response.ok) throw Error();
    const config = await response.json();
    defaults = config.cameras;
    providers = config.providers;
    defaultWorker = https(config.defaultWorker);
  } catch {
    catalogError = '摄像头目录暂不可用，请在联网后重新打开。';
  }
  ocrProfiles = parseRegions((await savedOcrProfiles)?.entries);
  const migrated = legacyRegions(defaults, s, ocrProfiles);
  if (migrated.length && await saveRegions(ocrProfiles)) {
    for (const options of migrated) delete options.roi;
    save();
  }
  cameras = catalog(defaults, s, ocrProfiles);
  frames = frameStore(providers, () => ({...s, worker: s.workerEnabled ? s.worker || defaultWorker : ''}), notify);
  render();
  if ($('settings').open) manage();
  refresh();
  if (location.hash.startsWith('#apply=')) {
    // Preset shortcuts (such as /commute) load their layout straight away, with no prompt.
    // Like a share, they keep this device's image service, theme and refresh interval.
    // In a session the preset loads only the first time; later visits keep that session's own
    // changes, and 設置 offers 重設為預設 with the latest preset.
    const code = location.hash.slice('#apply='.length);
    history.replaceState(null, '', location.pathname + location.search);
    const first = !profile || localStorage.getItem(presetKey) === null;
    if (profile) {
      try { localStorage.setItem(presetKey, code); } catch {}
      showProfile();
    }
    if (first) await applyPreset(code);
  } else if (location.hash.startsWith('#share=')) {
    // A share link only opens the merge-or-replace choice; nothing changes until the user picks.
    const code = location.hash.slice('#share='.length);
    history.replaceState(null, '', location.pathname + location.search);
    try {
      openShareIn(JSON.parse(await decodeShare(code)));
    } catch {
      toast('這個分享連結不完整或已損壞，請對方重新分享。');
    }
  }
  const pairing = (await savedPairing)?.value;
  if (defaultWorker) {
    privateSync = connectBackup({
      endpoint:defaultWorker, saved:pairing,
      getProfiles:() => ocrProfiles,
      applyProfiles:async profiles => {
        if (!await saveRegions(profiles)) throw Error('無法儲存下載的 OCR 設定。');
        const before = cameras;
        ocrProfiles = profiles;
        cameras = catalog(defaults, s, ocrProfiles);
        for (const camera of cameras.values()) {
          const previous = before.get(camera.id);
          if (camera.useLastModified !== previous?.useLastModified || JSON.stringify(camera.roi) !== JSON.stringify(previous?.roi)) frames.updatedCamera(camera);
        }
      },
      storeLink:value => put('ocr-regions',{key:'pairing',value},2),
      status:text => { $('private-status').textContent = text; }
    });
    updatePrivatePanel();
    if (privateSync.enabled()) void privateSync.sync();
  } else {
    $('private-sync').hidden = true;
  }
}
void start();
setInterval(() => {
  if (document.hidden) return;
  cards.forEach(card => card.view.tick());
  fullView?.tick();
}, 1000);
setInterval(() => { if (s.interval) refresh(); }, 1000);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  if (s.interval) refresh();
  if (Date.now() - lastCloudCheck > 60000 && privateSync?.enabled()) { lastCloudCheck = Date.now(); void privateSync.sync(); }
  if ($('settings').open) drawCatalog();
});
addEventListener('online', () => { if (privateSync?.enabled()) void privateSync.sync(); });

const privateButtons = ['private-create','private-restore','private-now','private-show','private-copy','private-unlink','private-delete'];
function updatePrivatePanel() {
  const paired = privateSync?.enabled() || false;
  $('private-paired').hidden = !paired;
  $('private-unpaired').hidden = paired;
  if (!paired) {
    $('private-recovery').hidden = true;
    $('private-pairing-output').value = '';
  }
}
async function privateAction(action) {
  if (!privateSync) return;
  privateButtons.forEach(id => { $(id).disabled = true; });
  try {
    await action(privateSync);
  } catch (err) {
    $('private-status').textContent = err instanceof TypeError || err.name === 'TimeoutError' ? '私人備份暫時無法連線。' : err.message;
  } finally {
    updatePrivatePanel();
    privateButtons.forEach(id => { $(id).disabled = false; });
  }
}
$('private-create').onclick = () => privateAction(sync => sync.create());
$('private-join').onsubmit = event => {
  event.preventDefault();
  void privateAction(async sync => {
    const field = $('private-code');
    await sync.join(field.value.trim());
    field.value = '';
  });
};
$('private-now').onclick = () => privateAction(sync => sync.sync());
$('private-unlink').onclick = () => privateAction(sync => sync.unlink());
$('private-delete').onclick = () => {
  if (confirm('刪除所有已配對裝置共用的雲端 OCR 備份？各裝置本機設定會保留。')) void privateAction(sync => sync.deleteBackup());
};
$('private-show').onclick = () => {
  const field = $('private-pairing-output');
  const area = $('private-recovery');
  area.hidden = !area.hidden;
  field.value = area.hidden ? '' : privateSync?.code() || '';
};
$('private-copy').onclick = async () => {
  if (!privateSync?.enabled()) return;
  try {
    await navigator.clipboard.writeText(privateSync.code());
    $('private-status').textContent = '配對碼已複製，請妥善保管。';
  } catch {
    $('private-recovery').hidden = false;
    $('private-pairing-output').value = privateSync.code();
    $('private-pairing-output').select();
  }
};
$('settings').addEventListener('close',() => {
  $('private-recovery').hidden = true;
  $('private-pairing-output').value = '';
});

if ('serviceWorker' in navigator) {
  let controlled = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (controlled) location.reload();
    controlled = true;
  });
  void navigator.serviceWorker.register('./sw.js', {updateViaCache: 'none'}).catch(() => {});
}

