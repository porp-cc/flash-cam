import {clamp, position, zoomKey} from './model.js';
import {freshness} from './time.js';

export function node(tag, className, label) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (label) element.textContent = label;
  return element;
}

export function button(label, action, title = '') {
  const element = node('button', '', label);
  element.type = 'button';
  if (title) {
    element.title = title;
    element.setAttribute('aria-label', title);
  }
  element.onclick = action;
  return element;
}

export function makePicture(camera, tab, settings, persist, sync, swipe) {
  const wrap = node('div', 'pic');
  const img = new Image();
  img.alt = camera.name;
  img.draggable = false;
  img.decoding = 'async';
  const age = node('span', 'age', '等待画面');
  const error = node('span', 'image-error');
  error.hidden = true;
  wrap.append(img, age, error);
  const key = zoomKey(tab, camera.id);
  const read = () => settings.zoom[key] || {z: 1, x: 0, y: 0, last: {z: 2, x: 0, y: 0}};
  let entry;
  let lastTap;
  let firstPoint;
  let moved;
  let multiple;
  let painted;
  const pointers = new Map();

  function paint() {
    const {z, x, y} = read();
    img.style.transform = 'translate(' + x * 100 + '%,' + y * 100 + '%) scale(' + z + ')';
    wrap.dataset.zoomed = String(z > 1);
  }

  function set(next, preserve = false) {
    const value = position(next);
    const last = !preserve && value.z > 1 ? value : read().last;
    settings.zoom[key] = {...value, last};
    paint();
    persist();
    sync(camera.id, key);
  }

  function toggle() {
    const value = read();
    set(value.z > 1 ? {z: 1} : value.last?.z > 1 ? value.last : {z: 2}, true);
  }

  function metric() {
    const [a, b] = pointers.values();
    if (!a) return null;
    return b ? {x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.hypot(a.x - b.x, a.y - b.y)} : {...a, distance: 0};
  }

  function zoomAt(nextZoom, before, after = before) {
    const v = read();
    const bounds = wrap.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const z = clamp(nextZoom, 1, 8);
    const ratio = z / v.z;
    const x = (before.x - bounds.left) / bounds.width - .5;
    const y = (before.y - bounds.top) / bounds.height - .5;
    set({z,
      x: x + (v.x - x) * ratio + (after.x - before.x) / bounds.width,
      y: y + (v.y - y) * ratio + (after.y - before.y) / bounds.height
    });
  }

  wrap.onpointerdown = event => {
    if (event.button !== 0 || pointers.size >= 2) return;
    const point = {x: event.clientX, y: event.clientY};
    if (!pointers.size) {
      firstPoint = point;
      moved = false;
      multiple = false;
    } else multiple = true;
    pointers.set(event.pointerId, point);
    wrap.setPointerCapture(event.pointerId);
  };
  wrap.onpointermove = event => {
    if (!pointers.has(event.pointerId)) return;
    const point = {x: event.clientX, y: event.clientY};
    if (Math.hypot(point.x - firstPoint.x, point.y - firstPoint.y) > 8) moved = true;
    const before = metric();
    pointers.set(event.pointerId, point);
    const after = metric();
    if (before.distance && after.distance) zoomAt(read().z * after.distance / before.distance, before, after);
    else if (read().z > 1) zoomAt(read().z, before, after);
  };
  wrap.onpointerup = event => {
    if (!pointers.delete(event.pointerId) || pointers.size || multiple) return;
    const dx = event.clientX - firstPoint.x;
    const dy = event.clientY - firstPoint.y;
    if (swipe && read().z === 1 && Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      swipe(dx < 0 ? 1 : -1);
      return;
    }
    if (event.pointerType === 'mouse' || moved) return;
    const now = performance.now();
    if (lastTap && now - lastTap.time < 300 && Math.hypot(dx + firstPoint.x - lastTap.x, dy + firstPoint.y - lastTap.y) < 30) {
      toggle();
      lastTap = null;
    } else lastTap = {time: now, x: event.clientX, y: event.clientY};
  };
  wrap.onpointercancel = wrap.onlostpointercapture = event => pointers.delete(event.pointerId);
  wrap.addEventListener('wheel', event => {
    event.preventDefault();
    zoomAt(read().z * (event.deltaY < 0 ? 1.15 : 1 / 1.15), {x: event.clientX, y: event.clientY});
  }, {passive: false});
  wrap.ondblclick = event => {
    if (event.sourceCapabilities?.firesTouchEvents) return;
    toggle();
  };
  wrap.tabIndex = 0;
  wrap.setAttribute('aria-label', camera.name + '，可缩放的画面');
  wrap.onkeydown = event => {
    if (!['+', '=', '-', '0'].includes(event.key)) return;
    event.preventDefault();
    const bounds = wrap.getBoundingClientRect();
    if (event.key === '0') set({z: 1}, true);
    else zoomAt(read().z * (event.key === '-' ? 1 / 1.2 : 1.2), {x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2});
  };

  function tick() {
    const time = entry?.stamp;
    if (time != null) {
      const result = freshness(time);
      age.textContent = result.label;
      age.dataset.level = result.level;
      age.title = new Date(time).toLocaleString('zh-CN', {timeZone: 'Asia/Singapore', hour12: false}) + ' UTC+8';
    } else {
      age.textContent = camera.unavailable ? '图源已停更' : entry?.ocrError || (entry?.src ? '识别时间中' : '等待画面');
      age.dataset.level = '';
      age.title = age.textContent;
    }
  }

  function update(value) {
    entry = value;
    if (value.src !== painted) {
      painted = value.src;
      if (value.src) img.src = value.src;
      else img.removeAttribute('src');
    }
    error.textContent = value.error;
    error.hidden = !value.error;
    tick();
  }

  paint();
  return {wrap, key, update, tick, paint, reset: () => set({z: 1}, true)};
}

