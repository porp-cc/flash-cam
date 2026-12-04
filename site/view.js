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

const frameClock = stamp => new Date(stamp).toLocaleString('zh-CN',{timeZone:'Asia/Singapore',hour12:false}) + ' UTC+8';

export function frameIssue(frame) {
  if (!frame || frame.camera?.useLastModified) return null;
  if (frame.stamp != null && freshness(frame.stamp).label === '时间戳异常') {
    return {label:'時間戳異常',detail:'辨識到 ' + frameClock(frame.stamp) + '，比裝置目前時間快超過 1 分鐘。請確認畫面裡辨識到的數字，以及裝置時間。'};
  }
  const error = frame.ocrError;
  if (!error) return null;
  if (error.includes('解析')) return {label:'時間戳解析失敗',detail:'在原圖或所選區域中，找不到可辨識的日期和時間。可能是區域選錯、字太小、日期格式不同，或圖源沒有內嵌時間。'};
  if (error.includes('CORS')) return {label:'圖片限制讀取',detail:'來源允許顯示圖片，但沒有開放瀏覽器讀取像素，無法執行 OCR。'};
  return {label:error,detail:'辨識程式暫時無法執行，畫面仍可查看。'};
}

export function makePicture(camera, tab, slot, settings, persist, sync, swipe, openOcr) {
  const wrap = node('div', 'pic');
  const img = new Image();
  img.alt = camera.name;
  img.draggable = false;
  img.decoding = 'async';
  const age = button('等待画面', () => { if (frameIssue(entry)) openOcr?.(); });
  age.className = 'age';
  const error = node('span', 'image-error');
  error.hidden = true;
  const notice = node('span', 'image-notice');
  notice.setAttribute('role', 'status');
  notice.hidden = true;
  const overview = node('div', 'zoom-overview');
  overview.hidden = true;
  overview.tabIndex = 0;
  overview.setAttribute('role', 'group');
  overview.setAttribute('aria-label', '預覽框，可拖曳或用方向鍵移動');
  const mapImage = new Image();
  mapImage.alt = '';
  mapImage.draggable = false;
  const region = node('span', 'zoom-region');
  overview.append(mapImage, region);
  wrap.append(img, age, error, overview, notice);
  const key = zoomKey(tab, slot);
  const read = () => settings.zoom[key] || {z: 1, x: 0, y: 0, last: {z: 2, x: 0, y: 0}};
  let entry;
  let lastTap;
  let firstPoint;
  let multiple;
  let painted;
  let showOverview = false;
  let mapPointer;
  let mapOffset = {x: 0, y: 0};
  let noticeTimer;
  const overviewButton = button('預覽', () => { showOverview = !showOverview; paint(); }, '切換預覽框');
  const pointers = new Map();

  function paint() {
    const {z, x, y} = read();
    img.style.transform = 'translate(' + x * 100 + '%,' + y * 100 + '%) scale(' + z + ')';
    wrap.dataset.zoomed = String(z > 1);
    overviewButton.disabled = z === 1;
    overviewButton.setAttribute('aria-pressed', String(z > 1 && showOverview));
    overview.hidden = !showOverview || z === 1 || !entry?.src;
    if (!overview.hidden) {
      if (mapImage.getAttribute('src') !== entry.src) mapImage.src = entry.src;
      const width = 100 / z;
      Object.assign(region.style, {
        width: width + '%', height: width + '%',
        left: ((.5 - x / z) * 100 - width / 2) + '%',
        top: ((.5 - y / z) * 100 - width / 2) + '%'
      });
    }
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

  function mapPoint(event) {
    const rect = overview.getBoundingClientRect();
    return {x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height};
  }

  function moveMap(point) {
    const {z} = read();
    set({z, x: (.5 - point.x + mapOffset.x) * z, y: (.5 - point.y + mapOffset.y) * z});
  }

  overview.onpointerdown = event => {
    if (event.button !== 0 || mapPointer != null) return;
    event.stopPropagation();
    event.preventDefault();
    mapPointer = event.pointerId;
    overview.setPointerCapture(event.pointerId);
    const point = mapPoint(event);
    const {x, y, z} = read();
    const offset = {x: point.x - (.5 - x / z), y: point.y - (.5 - y / z)};
    mapOffset = Math.abs(offset.x) <= .5 / z && Math.abs(offset.y) <= .5 / z ? offset : {x: 0, y: 0};
    moveMap(point);
  };
  overview.onpointermove = event => {
    if (event.pointerId === mapPointer) moveMap(mapPoint(event));
  };
  overview.onpointerup = overview.onpointercancel = overview.onlostpointercapture = () => { mapPointer = null; };
  for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel', 'dblclick']) {
    overview.addEventListener(type, event => event.stopPropagation());
  }
  overview.onkeydown = event => {
    const offset = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]}[event.key];
    if (!offset) return;
    event.preventDefault();
    event.stopPropagation();
    const {z, x, y} = read();
    set({z, x: x - offset[0] * .08, y: y - offset[1] * .08});
  };

  function flash(message) {
    clearTimeout(noticeTimer);
    notice.textContent = message;
    notice.hidden = false;
    noticeTimer = setTimeout(() => { notice.hidden = true; }, 1800);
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
    if (event.target.closest('button') || event.pointerType === 'touch' || event.button !== 0 || pointers.size >= 2) return;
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
    if (event.target.closest('button')) return;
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
    const mode = entry?.camera?.useLastModified ?? camera.useLastModified;
    const archived = camera.archivedAt && (entry?.stamp == null || Date.now() - entry.stamp >= 86400000);
    const issue = archived ? null : frameIssue(entry);
    const interactive = Boolean(issue && openOcr);
    age.classList.toggle('can-edit', interactive);
    age.tabIndex = interactive ? 0 : -1;
    age.dataset.level = '';
    if (archived) {
      age.textContent = '停更畫面';
      age.dataset.level = 'old';
      age.title = '上次確認的拍攝時間：' + camera.archivedAt;
    } else if (mode) {
      const stamp = entry?.lastModified;
      if (stamp != null) {
        const text = new Date(stamp).toLocaleTimeString('zh-TW', {timeZone:'Asia/Singapore', hour:'2-digit',minute:'2-digit',hour12:false});
        const recent = Date.now() - stamp < 24*60*60*1000;
        age.textContent = '來源更新 ' + (recent ? text : new Date(stamp).toLocaleDateString('zh-TW',{timeZone:'Asia/Singapore'}));
        age.title = '圖源 Last-Modified ' + frameClock(stamp);
      } else {
        age.textContent = '無內嵌時間';
        age.title = '圖源沒有提供可讀取的 Last-Modified。';
      }
    } else if (issue) {
      age.textContent = issue.label;
      age.title = issue.detail;
    } else if (entry?.stamp != null) {
      const result = freshness(entry.stamp);
      age.textContent = result.label;
      age.dataset.level = result.level;
      age.title = frameClock(entry.stamp);
    } else {
      age.textContent = camera.unavailable ? '图源已停更' : entry?.src ? '识别时间中' : '等待画面';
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
    paint();
    tick();
  }

  paint();
  return {wrap, key, update, tick, paint, flash, overviewButton, reset: () => set({z: 1}, true)};
}

