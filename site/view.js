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

export function makePicture(camera, tab, slot, settings, persist, sync, swipe) {
  const wrap = node('div', 'pic');
  const img = new Image();
  img.alt = camera.name;
  img.draggable = false;
  img.decoding = 'async';
  const age = node('span', 'age', '等待画面');
  const error = node('span', 'image-error');
  error.hidden = true;
  wrap.append(img, age, error);
  const key = zoomKey(tab, slot);
  const read = () => settings.zoom[key] || {z: 1, x: 0, y: 0, last: {z: 2, x: 0, y: 0}};
  let entry;
  let lastTap;
  let firstPoint;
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
    if (event.pointerType === 'touch' || event.button !== 0 || pointers.size >= 2) return;
    const point = {x: event.clientX, y: event.clientY};
    if (!pointers.size) {
      firstPoint = point;
      multiple = false;
    } else multiple = true;
    pointers.set(event.pointerId, point);
    wrap.setPointerCapture(event.pointerId);
  };
  wrap.onpointermove = event => {
    if (!pointers.has(event.pointerId)) return;
    const point = {x: event.clientX, y: event.clientY};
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

  };
  wrap.onpointercancel = wrap.onlostpointercapture = event => pointers.delete(event.pointerId);
  let touchStart;
  let previousTouch;
  let touchDirection;
  let multiTouch = false;

  function touchMetric(touches) {
    const a = touches[0];
    const b = touches[1];
    if (!a) return null;
    if (!b) return {x: a.clientX, y: a.clientY, distance: 0};
    return {x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2,
      distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)};
  }

  wrap.addEventListener('touchstart', event => {
    const next = touchMetric(event.touches);
    if (!touchStart) {
      touchStart = next;
      touchDirection = '';
      multiTouch = false;
    }
    multiTouch ||= event.touches.length > 1;
    previousTouch = next;
  }, {passive: true});

  wrap.addEventListener('touchmove', event => {
    const next = touchMetric(event.touches);
    if (!touchStart || !previousTouch || !next) return;
    if (next.distance && previousTouch.distance) {
      if (event.cancelable) event.preventDefault();
      zoomAt(read().z * next.distance / previousTouch.distance, previousTouch, next);
    } else if (!multiTouch) {
      const dx = next.x - touchStart.x;
      const dy = next.y - touchStart.y;
      if (!touchDirection && Math.hypot(dx, dy) > 6) touchDirection = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'x' : 'y';
      if (read().z > 1 && (swipe || touchDirection === 'x')) {
        zoomAt(read().z, previousTouch, swipe ? next : {...next, y: previousTouch.y});
      }
    }
    previousTouch = next;
  }, {passive: false});

  wrap.addEventListener('touchend', event => {
    if (event.touches.length) {
      previousTouch = touchMetric(event.touches);
      return;
    }
    const start = touchStart;
    const finish = touchMetric(event.changedTouches);
    touchStart = previousTouch = null;
    if (!start || !finish || multiTouch) return;
    const dx = finish.x - start.x;
    const dy = finish.y - start.y;
    if (swipe && read().z === 1 && Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      swipe(dx < 0 ? 1 : -1);
    } else if (Math.hypot(dx, dy) < 12) {
      const now = performance.now();
      if (lastTap && now - lastTap.time < 300 && Math.hypot(finish.x - lastTap.x, finish.y - lastTap.y) < 30) {
        toggle();
        lastTap = null;
      } else lastTap = {...finish, time: now};
    }
  }, {passive: true});

  wrap.addEventListener('touchcancel', () => { touchStart = previousTouch = lastTap = null; }, {passive: true});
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

