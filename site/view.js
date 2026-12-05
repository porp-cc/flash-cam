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

// Tapping a time tag switches every card between "N 分钟前" and the camera's own clock time.
let showClock = globalThis.localStorage?.getItem('checkpoint-age-clock') === '1';
function clockLabel(stamp) {
  const options = {timeZone: 'Asia/Singapore', hour12: false};
  const time = new Date(stamp).toLocaleTimeString('zh-CN', {...options, hour: '2-digit', minute: '2-digit', second: '2-digit'});
  const day = date => new Date(date).toLocaleDateString('zh-CN', {...options, month: '2-digit', day: '2-digit'});
  return day(stamp) === day(Date.now()) ? time : day(stamp) + ' ' + time;
}
const frameClock = stamp => new Date(stamp).toLocaleString('zh-CN',{timeZone:'Asia/Singapore',hour12:false}) + ' UTC+8';

export function frameIssue(frame) {
  if (!frame || frame.camera?.useLastModified) return null;
  if (frame.stamp != null && freshness(frame.stamp).label === '时间戳异常') {
    return {label:'時間戳異常',detail:'辨識到 ' + frameClock(frame.stamp) + '，比裝置目前時間快超過 1 分鐘。請確認畫面裡辨識到的數字，以及裝置時間。'};
  }
  const error = frame.ocrError;
  if (!error) return null;
  if (error.includes('離線')) return {label:'攝影機離線',detail:'圖源目前顯示「CAM DOWN」佔位畫面，這支攝影機暫時沒有影像。'};
  if (error.includes('解析')) return {label:'時間戳解析失敗',detail:'在原圖或所選區域中，找不到可辨識的日期和時間。可能是區域選錯、字太小、日期格式不同，或圖源沒有內嵌時間。'};
  if (error.includes('CORS')) return {label:'圖片限制讀取',detail:'來源允許顯示圖片，但沒有開放瀏覽器讀取像素，無法執行 OCR。'};
  return {label:error,detail:'辨識程式暫時無法執行，畫面仍可查看。'};
}

export function makePicture(camera, tab, slot, settings, persist, sync, swipe, openOcr, {free = false, temporary = false, peekable = false, initial = null} = {}) {
  const wrap = node('div', 'pic');
  const img = new Image();
  img.alt = camera.name;
  img.draggable = false;
  img.decoding = 'async';
  // A failed read falls back to the source's own update time (Last-Modified), marked ⓘ;
  // tapping it shows the clock cut out of the photo.
  const fallback = () => !(entry?.camera?.useLastModified ?? camera.useLastModified) &&
    frameIssue(entry)?.label === '時間戳解析失敗' && entry?.lastModified != null;
  const age = button('等待画面', () => {
    if (fallback()) {
      clipOpen = !clipOpen;
      return void tick();
    }
    if (frameIssue(entry)) return void openOcr?.();
    if (entry?.stamp == null || (entry?.camera?.useLastModified ?? camera.useLastModified)) return;
    showClock = !showClock;
    try { localStorage.setItem('checkpoint-age-clock', showClock ? '1' : '0'); } catch {}
    tick();
  });
  age.className = 'age';
  const error = node('span', 'image-error');
  error.hidden = true;
  const notice = node('span', 'image-notice');
  notice.setAttribute('role', 'status');
  notice.hidden = true;
  // When OCR fails, a small ❕ sits bottom-left; tapping it shows the camera's own clock, cut out
  // of the photo, and tapping again folds it back.
  let clipOpen = false;
  const clip = button('', () => {
    clipOpen = !clipOpen;
    tick();
  }, '');
  clip.className = 'stamp-clip';
  clip.hidden = true;
  const clipImage = node('span', 'stamp-clip-image');
  clip.append(node('span', 'stamp-clip-mark', '!'), clipImage);
  wrap.append(img, age, clip, error, notice);
  const key = zoomKey(tab, slot);
  const unzoomed = () => ({z: 1, x: 0, y: 0, last: {z: 2, x: 0, y: 0}});
  // A temporary view never touches the saved framing. Fullscreen browsing starts at 100%;
  // the adjust dialog starts from the saved framing (`initial`) and saves it explicitly.
  let local = initial ? structuredClone(initial) : unzoomed();
  // On main-page cards a two-finger pinch "peeks": it zooms only on screen, starting from the saved
  // framing, until 還原 or edit mode. The saved framing changes only through edit mode.
  let peek = null;
  const read = () => temporary ? local : peek || settings.zoom[key] || unzoomed();
  let entry;
  let lastTap;
  let firstPoint;
  let multiple;
  let painted;
  let noticeTimer;
  // Outside edit mode the photo ignores gestures, so a finger on it scrolls the page.
  // Fullscreen is a modal with nothing to scroll, so it is always directly adjustable.
  let editing = false;
  let snapshot;
  const interactive = () => free || editing;
  const editButton = button('✎', () => (editing ? finishEdit() : startEdit()), '調整縮放和位置');
  const cancelButton = button('取消', () => cancelEdit(), '放棄這次調整');
  cancelButton.hidden = true;
  const resetButton = button('1×', () => {
    if (peek && !editing) {
      peek = null;
      paint();
    } else set({z: 1}, true);
  }, '重置缩放');
  const pointers = new Map();

  function paint() {
    const {z, x, y} = read();
    img.style.transform = 'translate(' + x * 100 + '%,' + y * 100 + '%) scale(' + z + ')';
    wrap.dataset.zoomed = String(z > 1);
    wrap.dataset.editing = String(editing);
    const peeking = Boolean(peek) && !editing;
    resetButton.hidden = !peeking && z === 1;
    resetButton.textContent = peeking ? '還原' : '1×';
    resetButton.classList.toggle('icon', !peeking);
    resetButton.title = peeking ? '回到已儲存的畫面' : '重置缩放';
    resetButton.setAttribute('aria-label', resetButton.title);
    cancelButton.hidden = !editing;
    editButton.textContent = editing ? '儲存' : '✎';
    editButton.classList.toggle('icon', !editing);
    editButton.title = editing ? '儲存這次調整' : '調整縮放和位置';
    editButton.setAttribute('aria-label', editButton.title);
    editButton.setAttribute('aria-pressed', String(editing));
  }

  function startEdit() {
    peek = null;
    snapshot = settings.zoom[key] ? structuredClone(settings.zoom[key]) : null;
    editing = true;
    paint();
    flash('拖曳移動，雙指或滾輪縮放');
  }

  function finishEdit() {
    editing = false;
    snapshot = undefined;
    pointers.clear();
    paint();
    persist();
  }

  function cancelEdit() {
    if (snapshot) settings.zoom[key] = snapshot;
    else delete settings.zoom[key];
    finishEdit();
    sync(camera.id, key);
  }

  function set(next, preserve = false) {
    const value = position(next);
    const last = !preserve && value.z > 1 ? value : read().last;
    if (temporary) {
      local = {...value, last};
      paint();
      return;
    }
    if (peekable && !editing) {
      peek = {...value, last};
      paint();
      return;
    }
    settings.zoom[key] = {...value, last};
    paint();
    persist();
    sync(camera.id, key);
  }

  function toggle() {
    const value = read();
    set(value.z > 1 ? {z: 1} : value.last?.z > 1 ? value.last : {z: 2}, true);
  }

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
    if (!interactive() || event.target.closest('button') || event.pointerType === 'touch' || event.button !== 0 || pointers.size >= 2) return;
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
    if (swipe && read().z === 1 && Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.4) swipe(dx < 0 ? 1 : -1);
  };
  wrap.onpointercancel = wrap.onlostpointercapture = event => pointers.delete(event.pointerId);
  let touchStart;
  let previousTouch;
  let multiTouch = false;

  function touchMetric(touches) {
    const a = touches[0];
    const b = touches[1];
    if (!a) return null;
    if (!b) return {x: a.clientX, y: a.clientY, distance: 0};
    return {x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2,
      distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)};
  }

  const pinchable = () => interactive() || peekable;
  wrap.addEventListener('touchstart', event => {
    if (!pinchable() || event.target.closest('button')) return;
    const next = touchMetric(event.touches);
    if (!touchStart) {
      touchStart = next;
      multiTouch = false;
    }
    multiTouch ||= event.touches.length > 1;
    previousTouch = next;
  }, {passive: true});

  wrap.addEventListener('touchmove', event => {
    if (!pinchable()) return;
    const next = touchMetric(event.touches);
    if (!touchStart || !previousTouch || !next) return;
    if (next.distance && previousTouch.distance) {
      if (event.cancelable) event.preventDefault();
      zoomAt(read().z * next.distance / previousTouch.distance, previousTouch, next);
    } else if (interactive() && !multiTouch && read().z > 1) {
      // In edit mode one finger moves the photo in every direction instead of scrolling the page.
      if (event.cancelable) event.preventDefault();
      zoomAt(read().z, previousTouch, next);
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
    } else if (interactive() && Math.hypot(dx, dy) < 12) {
      const now = performance.now();
      if (lastTap && now - lastTap.time < 300 && Math.hypot(finish.x - lastTap.x, finish.y - lastTap.y) < 30) {
        toggle();
        lastTap = null;
      } else lastTap = {...finish, time: now};
    }
  }, {passive: true});

  wrap.addEventListener('touchcancel', () => { touchStart = previousTouch = lastTap = null; }, {passive: true});
  wrap.addEventListener('wheel', event => {
    // Trackpad pinches arrive as ctrl+wheel; a plain wheel over a main-page card scrolls the page.
    if (!interactive() && !(peekable && event.ctrlKey)) return;
    event.preventDefault();
    zoomAt(read().z * (event.deltaY < 0 ? 1.15 : 1 / 1.15), {x: event.clientX, y: event.clientY});
  }, {passive: false});
  wrap.ondblclick = event => {
    if (!interactive() || event.sourceCapabilities?.firesTouchEvents) return;
    toggle();
  };
  wrap.tabIndex = 0;
  wrap.setAttribute('aria-label', camera.name + '，可缩放的画面');
  wrap.onkeydown = event => {
    if (editing && (event.key === 'Enter' || event.key === 'Escape')) {
      event.preventDefault();
      if (event.key === 'Enter') finishEdit();
      else cancelEdit();
      return;
    }
    if (!interactive() || !['+', '=', '-', '0', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const bounds = wrap.getBoundingClientRect();
    const v = read();
    const step = {ArrowLeft: [.08, 0], ArrowRight: [-.08, 0], ArrowUp: [0, .08], ArrowDown: [0, -.08]}[event.key];
    if (step) set({z: v.z, x: v.x + step[0], y: v.y + step[1]});
    else if (event.key === '0') set({z: 1}, true);
    else zoomAt(v.z * (event.key === '-' ? 1 / 1.2 : 1.2), {x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2});
  };

  function tick() {
    const mode = entry?.camera?.useLastModified ?? camera.useLastModified;
    const backup = fallback();
    const issue = backup ? null : frameIssue(entry);
    const interactive = Boolean(issue && openOcr);
    age.removeAttribute('aria-label');
    const toggles = backup || (!issue && !mode && entry?.stamp != null);
    age.classList.toggle('can-edit', interactive);
    age.classList.toggle('can-toggle', toggles);
    age.tabIndex = interactive || toggles ? 0 : -1;
    age.dataset.level = '';
    age.dataset.issue = String(Boolean(issue));
    // A read time sits top-right; only a failed read moves down, out of the way of the photo.
    age.dataset.corner = issue ? 'bl' : 'tr';
    showClip(issue, backup);
    if (backup) {
      const result = freshness(entry.lastModified);
      age.textContent = 'ⓘ ' + (showClock ? clockLabel(entry.lastModified) : result.label);
      age.dataset.level = result.level;
      age.title = '無法辨識圖上時間，改用圖源更新時間 ' + frameClock(entry.lastModified) + '。點擊' + (clipOpen ? '收起' : '查看') + '圖上的時間。';
      age.setAttribute('aria-label', age.textContent + '，' + age.title);
      age.setAttribute('aria-expanded', String(clipOpen));
      return;
    }
    age.removeAttribute('aria-expanded');
    if (mode) {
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
      age.textContent = showClock && result.label !== '时间戳异常' ? clockLabel(entry.stamp) : result.label;
      age.dataset.level = result.level;
      age.title = frameClock(entry.stamp) + '（點擊切換顯示' + (showClock ? '多久以前' : '圖上時間') + '）';
      age.setAttribute('aria-label', age.textContent + '，' + age.title);
    } else {
      age.textContent = camera.unavailable ? '图源已停更' : entry?.src ? '识别时间中' : '等待画面';
      age.title = age.textContent;
    }
  }

  // Show the region OCR judged most text-like, scaled up, in place of the failure badge.
  function showClip(issue, backup = false) {
    const region = backup || issue?.label === '時間戳解析失敗' ? entry?.ocrClip : null;
    const ready = region && entry?.src && img.naturalWidth;
    // With a fallback time the tag stays up and the clip only appears while opened from it.
    clip.hidden = !ready || (backup && !clipOpen);
    age.hidden = Boolean(ready) && !backup;
    if (!ready) return;
    const [left, top, width, height] = region;
    const ratio = (width * img.naturalWidth) / (height * img.naturalHeight);
    clipImage.hidden = !clipOpen;
    clip.setAttribute('aria-expanded', String(clipOpen));
    clip.title = clipOpen ? '圖上的時間（無法自動辨識）。點擊收起。' : '無法自動辨識時間。點擊查看圖上的時間。';
    clip.setAttribute('aria-label', clip.title);
    if (!clipOpen) return;
    const box = wrap.getBoundingClientRect();
    const clipHeight = Math.max(14, Math.min(22, (box.width - 40) / ratio, box.height * .13));
    Object.assign(clipImage.style, {
      width: clipHeight * ratio + 'px', height: clipHeight + 'px',
      backgroundImage: 'url("' + entry.src + '")',
      backgroundSize: (10000 / width) + '% ' + (10000 / height) + '%',
      backgroundPosition: (width < 100 ? left / (100 - width) * 100 : 0) + '% ' + (height < 100 ? top / (100 - height) * 100 : 0) + '%'
    });
  }
  img.addEventListener('load', () => tick());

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
  return {wrap, key, update, tick, paint, flash, editButton, cancelButton, resetButton, reset: () => set({z: 1}, true),
    editing: () => editing, framing: () => structuredClone(read())};
}

