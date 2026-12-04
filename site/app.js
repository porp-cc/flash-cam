import {ALL, activeIds, catalog, https, loadSettings, normalize, renameGroup, roi, saveSettings, zoomKey} from './model.js';
import {frameStore} from './frames.js';
import {button, makePicture, node} from './view.js';

const $ = id => document.getElementById(id);
const loaded = loadSettings();
const s = loaded.settings;
let allowSave = loaded.readable;
let defaults = [];
let cameras = new Map();
let frames;
let catalogError = '';
let fullId;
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
  for (const view of [cards.get(id)?.view, fullId === id ? fullView : null]) {
    if (view?.key === key) view.paint();
  }
}

function notify(id) {
  const camera = cameras.get(id);
  if (!camera) return;
  const entry = frames.get(camera);
  cards.get(id)?.view.update(entry);
  if (id === fullId) fullView?.update(entry);
  const thumb = thumbnails.get(id);
  if (thumb && thumb.dataset.current !== (entry.src || '')) {
    thumb.dataset.current = entry.src || '';
    if (entry.src) thumb.src = entry.src;
    else thumb.removeAttribute('src');
  }
}

function drawTabs() {
  const tabs = [ALL, ...Object.keys(s.groups)].map(name => {
    const tab = button(name, () => {
      s.tab = name;
      save();
      render();
      refresh();
    });
    tab.setAttribute('aria-current', String(s.tab === name));
    return tab;
  });
  $('tabs').replaceChildren(...tabs);
  const current = $('tabs').querySelector('[aria-current=true]');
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
  $('grid').style.setProperty('--cols', s.cols);
  $('cols').value = String(s.cols);
  if (s.theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = s.theme;

  const ids = activeIds(s, cameras);
  const active = new Set(ids);
  for (const [id, card] of cards) {
    if (!active.has(id) || card.tab !== s.tab || card.revision !== viewRevision) {
      card.article.remove();
      cards.delete(id);
    }
  }
  $('grid').querySelector('.empty')?.remove();
  const items = ids.map(id => {
    if (cards.has(id)) return cards.get(id).article;
    const camera = cameras.get(id);
    const article = node('article');
    const info = node('div', 'info');
    const name = node('b', '', camera.name);
    name.title = camera.name;
    const view = makePicture(camera, s.tab, s, deferSave, sync);
    info.append(name, button('1×', view.reset, '重置缩放'), button('⛶', () => openFull(id), '全屏预览'));
    article.append(view.wrap, info);
    cards.set(id, {article, view, tab: s.tab, revision: viewRevision});
    notify(id);
    return article;
  });
  if (items.length) {
    for (const [index, article] of items.entries()) {
      if ($('grid').children[index] !== article) $('grid').insertBefore(article, $('grid').children[index] || null);
    }
  } else {
    $('grid').append(node('p', 'empty', catalogError || '清单为空。在设置中选择摄像头。'));
  }
  if ($('full').open && !active.has(fullId)) $('full').close();
}

function refresh(force = false) {
  if (!frames || document.hidden) return;
  const selected = generation;
  const ids = activeIds(s, cameras);
  for (const id of ids) {
    void frames.request(cameras.get(id), {force, eligible: () => selected === generation && !document.hidden});
  }
}

function openFull(id) {
  fullId = id;
  const camera = cameras.get(id);
  if (!camera) return;
  const ids = activeIds(s, cameras);
  $('full-name').textContent = camera.name;
  $('prev').disabled = $('next').disabled = ids.length < 2;
  fullView = makePicture(camera, s.tab, s, deferSave, sync, stepFull);
  $('full-pic').replaceChildren(fullView.wrap);
  notify(id);
  if (!$('full').open) $('full').showModal();
}

function stepFull(direction) {
  const ids = activeIds(s, cameras);
  if (ids.length > 1) openFull(ids[(ids.indexOf(fullId) + direction + ids.length) % ids.length]);
}
$('prev').onclick = () => stepFull(-1);
$('next').onclick = () => stepFull(1);
$('exit').onclick = () => $('full').close();
$('full-reset').onclick = () => fullView?.reset();
$('full').onclose = () => { fullId = fullView = null; $('full-pic').replaceChildren(); };
$('full').onkeydown = event => {
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault();
    stepFull(event.key === 'ArrowLeft' ? -1 : 1);
  }
};

function orderGroup() {
  const group = $('group').value;
  const ids = s.groups[group] || [];
  $('order').replaceChildren(...ids.map((id, index) => {
    const item = node('li');
    const row = node('div', 'row');
    const name = cameras.get(id)?.name || id;
    const up = button('↑', () => move(index, index - 1), name + ' 上移');
    const down = button('↓', () => move(index, index + 1), name + ' 下移');
    up.disabled = index === 0;
    down.disabled = index === ids.length - 1;
    row.append(node('span', '', name), up, down);
    item.append(row);
    item.draggable = true;
    item.ondragstart = event => {
      dragging = id;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', id);
    };
    item.ondragover = event => {
      if (dragging && dragging !== id) {
        event.preventDefault();
        item.dataset.over = 'true';
      }
    };
    item.ondragleave = () => { delete item.dataset.over; };
    item.ondragend = () => { dragging = null; delete item.dataset.over; };
    item.ondrop = event => {
      event.preventDefault();
      const from = ids.indexOf(dragging);
      if (from !== -1) move(from, index);
      dragging = null;
    };
    return item;
  }));

  function move(from, to) {
    if (to < 0 || to >= ids.length || from === to) return;
    ids.splice(to, 0, ids.splice(from, 1)[0]);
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
    if (camera.unavailable && !ids?.includes(camera.id)) return null;
    const item = node('div', 'source');
    const img = new Image();
    img.className = 'thumb';
    img.dataset.camera = camera.id;
    img.alt = camera.unavailable ? '图源已停更' : camera.name;
    const label = node('label');
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.checked = ids?.includes(camera.id) || false;
    check.disabled = !ids || (camera.unavailable && !check.checked);
    check.onchange = () => {
      const index = ids.indexOf(camera.id);
      if (check.checked && index < 0) ids.push(camera.id);
      if (!check.checked && index >= 0) ids.splice(index, 1);
      save();
      orderGroup();
      render();
      refresh();
    };
    label.append(check, camera.name);
    const tools = node('div', 'row');
    tools.append(button('编辑', () => editCamera(camera), '编辑 ' + camera.name), button('删除', () => removeCamera(camera), '删除 ' + camera.name));
    item.append(img, label, tools);
    thumbnails.set(camera.id, img);
    observer.observe(img);
    return item;
  }).filter(Boolean));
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
  orderGroup();
  drawCatalog();
}

function cameraChanged(group) {
  ++viewRevision;
  cameras = catalog(defaults, s);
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
  for (const ids of Object.values(s.groups)) {
    const index = ids.indexOf(camera.id);
    if (index >= 0) ids.splice(index, 1);
  }
  for (const tab of [ALL, ...Object.keys(s.groups)]) delete s.zoom[zoomKey(tab, camera.id)];
  cameraChanged($('group').value);
}

let editing;
function editCamera(camera) {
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
  $('editor').showModal();
}

$('camera-form').onsubmit = event => {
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
  if (editing && !Object.hasOwn(s.custom, id)) s.overrides[id] = {name, roi: area};
  else s.custom[id] = {id, name, url, roi: area, proxy: $('camera-proxy').checked, minimumSeconds: Number($('camera-rate').value)};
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
  for (const id of s.groups[group]) delete s.zoom[zoomKey(group, id)];
  delete s.groups[group];
  if (s.tab === group) s.tab = ALL;
  save();
  manage();
  render();
  refresh();
};
$('cols').onchange = () => {
  s.cols = Number($('cols').value);
  $('grid').style.setProperty('--cols', s.cols);
  save();
};
$('theme').onchange = () => { s.theme = $('theme').value; save(); render(); refresh(); };
$('interval').onchange = () => { s.interval = Number($('interval').value); save(); refresh(); };
$('worker-form').onsubmit = event => {
  event.preventDefault();
  const value = $('worker').value.trim();
  if (value && !https(value)) { $('notice').textContent = '请输入 HTTPS Worker 地址。'; return; }
  s.worker = https(value);
  save();
  $('notice').textContent = s.worker ? 'Worker 地址已保存。' : '已切换为直接加载。';
  refresh(true);
};
$('export').onclick = () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify(s, null, 2)], {type: 'application/json'}));
  const link = node('a');
  link.href = url;
  link.download = 'checkpoint-settings.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
};
$('import').onclick = () => $('file').click();
$('file').onchange = async () => {
  const file = $('file').files[0];
  if (!file) return;
  try {
    const imported = normalize(JSON.parse(await file.text()));
    if (!confirm('用导入文件替换当前设置？')) return;
    saveSettings(imported);
    Object.assign(s, imported);
    allowSave = true;
    cameraChanged(s.tab);
    $('notice').textContent = '设置已导入。';
  } catch {
    $('notice').textContent = '设置文件无法导入。';
  } finally {
    $('file').value = '';
  }
};
$('refresh').onclick = () => refresh(true);

async function start() {
  render();
  let providers = {};
  try {
    const response = await fetch('./cameras.json', {cache: 'no-cache'});
    if (!response.ok) throw Error();
    const config = await response.json();
    defaults = config.cameras;
    providers = config.providers;
  } catch {
    catalogError = '摄像头目录暂不可用，请在联网后重新打开。';
  }
  cameras = catalog(defaults, s);
  frames = frameStore(providers, () => s, notify);
  render();
  if ($('settings').open) manage();
  refresh();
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
  if ($('settings').open) drawCatalog();
});
if ('serviceWorker' in navigator) {
  let controlled = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (controlled) location.reload();
    controlled = true;
  });
  void navigator.serviceWorker.register('./sw.js', {updateViaCache: 'none'}).catch(() => {});
}

