import {parseClockNear, parseStamp} from './time.js';

let engine;
let queue = Promise.resolve();
const pending = new Map();

function getEngine() {
  if (!engine) {
    engine = (async () => {
      if (!globalThis.Tesseract) {
        await new Promise((resolve, reject) => {
          const script = document.createElement('script');
          script.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
          script.onload = resolve;
          script.onerror = () => { script.remove(); reject(Error('OCR script unavailable')); };
          document.head.append(script);
        });
      }
      const worker = await globalThis.Tesseract.createWorker('eng', 1, {
        workerPath: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js'
      });
      // Camera clocks are one line of digits, separators, and weekday, month or AM/PM letters.
      await worker.setParameters({
        tessedit_pageseg_mode: '7',
        tessedit_char_whitelist: '0123456789-/:., ADFJMNOPSTWabcdeghilnoprtuvy'
      });
      return worker;
    })();
    engine.catch(() => { engine = null; });
  }
  return engine;
}

// Overlays sit in a corner: top-left (Beat the Jam), top-right (LTA via Beat the Jam), or along the bottom.
const DEFAULT_REGIONS = [[0, 0, 42, 8], [58, 0, 42, 8], [0, 92, 50, 8], [50, 92, 50, 8]];

function crop(bitmap, [left, top, width, height]) {
  const x = Math.floor(bitmap.width * left / 100);
  const y = Math.floor(bitmap.height * top / 100);
  const w = Math.max(1, Math.min(bitmap.width - x, Math.ceil(bitmap.width * width / 100)));
  const h = Math.max(1, Math.min(bitmap.height - y, Math.ceil(bitmap.height * height / 100)));
  // Enlarge smoothly before thresholding: small clocks (about 13 px tall) keep cleaner glyph edges.
  const k = Math.max(1, Math.min(4, Math.round(1400 / w)));
  const canvas = document.createElement('canvas');
  canvas.width = w * k;
  canvas.height = h * k;
  const context = canvas.getContext('2d', {willReadFrequently: true});
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, x, y, w, h, 0, 0, canvas.width, canvas.height);
  return {w: canvas.width, h: canvas.height, k, data: context.getImageData(0, 0, canvas.width, canvas.height).data};
}

// Black text on white, enlarged so the digits are big enough for Tesseract.
function render({w, h}, ink) {
  const small = document.createElement('canvas');
  small.width = w;
  small.height = h;
  const smallContext = small.getContext('2d');
  const image = smallContext.createImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    const value = ink[i] ? 0 : 255;
    image.data[i * 4] = image.data[i * 4 + 1] = image.data[i * 4 + 2] = value;
    image.data[i * 4 + 3] = 255;
  }
  smallContext.putImageData(image, 0, 0);
  const scale = Math.min(4, Math.max(1, 1400 / w));
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(w * scale);
  canvas.height = Math.ceil(h * scale);
  const context = canvas.getContext('2d');
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(small, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function bright(area, threshold) {
  const ink = new Uint8Array(area.w * area.h);
  for (let i = 0; i < ink.length; i++) {
    const d = area.data;
    ink[i] = d[i * 4] * .299 + d[i * 4 + 1] * .587 + d[i * 4 + 2] * .114 > threshold ? 1 : 0;
  }
  return ink;
}

// Night scenes put dotted lights behind the clock. Keep bright blobs sized like characters,
// plus (when `band`) the small separators that sit on the same line as those characters.
function glyphs(area, on, band, imageWidth, imageHeight) {
  const {w, h} = area;
  if (!on) return null;
  const label = new Int32Array(w * h).fill(-1);
  const parts = [];
  const stack = [];
  for (let start = 0; start < on.length; start++) {
    if (!on[start] || label[start] >= 0) continue;
    const id = parts.length;
    const part = {pixels: [], x0: w, x1: 0, y0: h, y1: 0};
    label[start] = id;
    stack.push(start);
    while (stack.length) {
      const p = stack.pop();
      part.pixels.push(p);
      const px = p % w;
      const py = (p / w) | 0;
      part.x0 = Math.min(part.x0, px); part.x1 = Math.max(part.x1, px);
      part.y0 = Math.min(part.y0, py); part.y1 = Math.max(part.y1, py);
      for (const q of [px > 0 ? p - 1 : -1, px < w - 1 ? p + 1 : -1, py > 0 ? p - w : -1, py < h - 1 ? p + w : -1]) {
        if (q >= 0 && on[q] && label[q] < 0) {
          label[q] = id;
          stack.push(q);
        }
      }
    }
    parts.push(part);
  }
  const minHeight = imageHeight * .012;
  const maxHeight = imageHeight * .06;
  const maxWidth = imageWidth * .06;
  const sized = part => {
    const height = part.y1 - part.y0 + 1;
    return height >= minHeight && height <= maxHeight && part.x1 - part.x0 + 1 <= maxWidth;
  };
  const characters = parts.filter(sized);
  if (!characters.length) return null;
  const middle = characters.map(part => (part.y0 + part.y1) / 2).sort((a, b) => a - b)[characters.length >> 1];
  const size = characters.map(part => part.y1 - part.y0 + 1).sort((a, b) => a - b)[characters.length >> 1];
  const ink = new Uint8Array(w * h);
  for (const part of parts) {
    const onLine = Math.abs((part.y0 + part.y1) / 2 - middle) < size * .6;
    const keep = band
      ? (sized(part) && onLine) || (part.y0 >= middle - size * .75 && part.y1 <= middle + size * .75 &&
        part.y1 - part.y0 + 1 <= size && part.x1 - part.x0 + 1 <= size * 1.2 && part.pixels.length >= 2)
      : sized(part);
    if (keep) for (const p of part.pixels) ink[p] = 1;
  }
  // Bounds of the characters on the clock line, padded, so a failed read can show just the clock.
  const line = characters.filter(part => Math.abs((part.y0 + part.y1) / 2 - middle) < size * .6);
  // How clock-like this area is: character-sized shapes of about the same height on one line.
  // Cars, barrier stripes and leaves are character-sized too, but scattered and of mixed heights.
  ink.characters = line.filter(part => Math.abs(part.y1 - part.y0 + 1 - size) <= size * .25).length;
  // Wider side padding: the separators and last digits are often filtered out as small blobs.
  const pad = size * .45;
  const side = size * 1.6;
  ink.box = {
    x0: Math.max(0, Math.min(...line.map(part => part.x0)) - side), y0: Math.max(0, Math.min(...line.map(part => part.y0)) - pad),
    x1: Math.min(w, Math.max(...line.map(part => part.x1)) + side), y1: Math.min(h, Math.max(...line.map(part => part.y1)) + pad)
  };
  return ink;
}

// The clock's own colour: the average of the brightest few pixels in the area. Keeping only pixels
// close to that colour (and blanking every other colour) helps with coloured or tinted clocks.
function fontColour(area, tolerance) {
  const {w, h, data} = area;
  const n = w * h;
  const lum = new Float32Array(n);
  for (let i = 0; i < n; i++) lum[i] = data[i * 4] * .299 + data[i * 4 + 1] * .587 + data[i * 4 + 2] * .114;
  const cut = Float32Array.from(lum).sort()[Math.floor(n * .97)];
  let r = 0, g = 0, b = 0, count = 0;
  for (let i = 0; i < n; i++) {
    if (lum[i] < cut) continue;
    r += data[i * 4]; g += data[i * 4 + 1]; b += data[i * 4 + 2]; count++;
  }
  if (!count) return null;
  r /= count; g /= count; b /= count;
  const ink = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    ink[i] = Math.hypot(data[i * 4] - r, data[i * 4 + 1] - g, data[i * 4 + 2] - b) < tolerance ? 1 : 0;
  }
  return ink;
}

function dark(area, threshold) {
  const ink = new Uint8Array(area.w * area.h);
  for (let i = 0; i < ink.length; i++) {
    const d = area.data;
    ink[i] = d[i * 4] * .299 + d[i * 4 + 1] * .587 + d[i * 4 + 2] * .114 < threshold ? 1 : 0;
  }
  return ink;
}

// Cheapest first; stop at the first reading that parses as a date and time.
const BRIGHT_TEXT = [
  (area) => bright(area, 160),
  (area) => bright(area, 190),
  (area, width, height) => glyphs(area, bright(area, 180), true, width, height),
  (area, width, height) => glyphs(area, bright(area, 160), true, width, height),
  (area, width, height) => glyphs(area, bright(area, 215), false, width, height),
  (area, width, height) => glyphs(area, bright(area, 200), false, width, height),
  (area, width, height) => glyphs(area, bright(area, 175), false, width, height),
  (area) => fontColour(area, 60),
  (area, width, height) => glyphs(area, fontColour(area, 60), true, width, height),
  (area, width, height) => glyphs(area, fontColour(area, 90), false, width, height)
];
// Some cameras print a black clock, which sits on bright sky (EDL).
const DARK_TEXT = [
  (area) => dark(area, 70),
  (area) => dark(area, 100),
  (area, width, height) => glyphs(area, dark(area, 80), true, width, height),
  (area, width, height) => glyphs(area, dark(area, 55), false, width, height)
];

// Some clocks flip each character between white and black to stand out from what is behind it
// (BSI). The text is grey either way, so keep near-white and near-black pixels with little colour;
// the glyph filter then drops the large bright or dark patches of the scene.
function extremes(area, high, low, saturation = 48) {
  const {data} = area;
  const ink = new Uint8Array(area.w * area.h);
  for (let i = 0; i < ink.length; i++) {
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
    const lum = r * .299 + g * .587 + b * .114;
    ink[i] = (lum > high || lum < low) && Math.max(r, g, b) - Math.min(r, g, b) < saturation ? 1 : 0;
  }
  return ink;
}
// Each character judged against its own surroundings: a pixel is ink when it is near-white and
// clearly brighter than the area around it, or near-black and clearly darker. A dark roof
// touching a black digit is dark all over, so it is not much darker than its own surroundings.
function local(area, delta, radiusShare) {
  const {w, h, data} = area;
  const lum = new Float32Array(w * h);
  for (let i = 0; i < lum.length; i++) lum[i] = data[i * 4] * .299 + data[i * 4 + 1] * .587 + data[i * 4 + 2] * .114;
  const sums = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += lum[y * w + x];
      sums[(y + 1) * (w + 1) + x + 1] = sums[y * (w + 1) + x + 1] + row;
    }
  }
  const r = Math.max(4, Math.round(h * radiusShare));
  const ink = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      const mean = (sums[y1 * (w + 1) + x1] - sums[y0 * (w + 1) + x1] - sums[y1 * (w + 1) + x0] + sums[y0 * (w + 1) + x0]) / ((x1 - x0) * (y1 - y0));
      const i = y * w + x, v = lum[i];
      const grey = Math.max(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]) - Math.min(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]) < 60;
      ink[i] = grey && ((v > 165 && v - mean > delta) || (v < 95 && mean - v > delta)) ? 1 : 0;
    }
  }
  return ink;
}
const MIXED_TEXT = [
  (area, width, height) => glyphs(area, local(area, 45, .2), true, width, height),
  (area, width, height) => glyphs(area, local(area, 30, .35), true, width, height),
  (area, width, height) => glyphs(area, extremes(area, 205, 60), true, width, height),
  (area, width, height) => glyphs(area, extremes(area, 222, 45), true, width, height),
  (area, width, height) => glyphs(area, extremes(area, 190, 75), false, width, height)
];

// A bright area most likely carries dark text, so try those first there.
function attemptsFor(area) {
  let sum = 0;
  const {data} = area;
  for (let i = 0; i < data.length; i += 4) sum += data[i] * .299 + data[i + 1] * .587 + data[i + 2] * .114;
  return sum / (data.length / 4) > 135 ? [...DARK_TEXT, ...BRIGHT_TEXT, ...MIXED_TEXT] : [...BRIGHT_TEXT, ...DARK_TEXT, ...MIXED_TEXT];
}

// Beat the Jam swaps an offline camera for a black "CAM DOWN" card; there is no clock to read.
function offline(bitmap) {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 48;
  const context = canvas.getContext('2d', {willReadFrequently: true});
  context.drawImage(bitmap, 0, 0, 64, 48);
  const data = context.getImageData(0, 0, 64, 48).data;
  let dark = 0;
  for (let i = 0; i < data.length; i += 4) if (data[i] + data[i + 1] + data[i + 2] < 45) dark++;
  return dark / (64 * 48) > .82;
}

export function readStamp(key, blob, customRoi, stillRelevant) {
  if (pending.has(key)) return pending.get(key);
  const task = queue.then(async () => {
    if (!stillRelevant()) return null;
    let bitmap;
    try {
      bitmap = await createImageBitmap(blob);
      if (offline(bitmap)) return {error: '攝影機離線'};
      const worker = await getEngine();
      // A misread digit can still form a valid date (04/12 read as 01/12). A reading near the device
      // clock is accepted at once; a distant one only when a second attempt reads the same minute,
      // so a camera that really stopped still shows its old time, but a one-off misread does not.
      const distant = new Map();
      let clockOnly = null;
      const regions = customRoi ? [customRoi] : DEFAULT_REGIONS;
      // If nothing parses, report the area that looks most like a line of text, so the card can
      // show the camera's own clock instead.
      let clip = customRoi ? {region: customRoi, characters: Infinity} : null;
      for (const region of regions) {
        const area = crop(bitmap, region);
        for (const attempt of attemptsFor(area)) {
          if (!stillRelevant()) return null;
          const ink = attempt(area, bitmap.width * area.k, bitmap.height * area.k);
          if (!ink) continue;
          if (ink.characters > (clip?.characters ?? 0)) {
            const {x0, y0, x1, y1} = ink.box;
            const [left, top, width, height] = region;
            clip = {characters: ink.characters, region: [
              left + width * x0 / area.w, top + height * y0 / area.h, width * (x1 - x0) / area.w, height * (y1 - y0) / area.h
            ].map(value => Math.round(value * 100) / 100)};
          }
          const {data} = await worker.recognize(render(area, ink));
          const stamp = parseStamp(data.text);
          if (stamp === null) {
            clockOnly ??= parseClockNear(data.text);
            continue;
          }
          // A camera clock is not ahead of real time: a later reading is a misread digit
          // (13:47 for 13:41, 08-12 for 05-12), so keep trying the other treatments.
          if (stamp > Date.now() + 2 * 60000) continue;
          if (Date.now() - stamp < 6 * 3600000) return {stamp};
          const minute = Math.round(stamp / 60000);
          const seen = distant.get(minute) || {count: 0, result: {stamp}};
          seen.count++;
          distant.set(minute, seen);
          if (seen.count >= 2) return seen.result;
        }
      }
      // Nothing gave a full date, but one attempt read a complete time close to now.
      if (clockOnly !== null) return {stamp: clockOnly};
      // Six or more character-sized shapes is a fair sign of a clock line worth showing.
      return {error: '时间戳解析失败', clip: clip && clip.characters >= 6 ? clip.region : null};
    } catch {
      const previous = engine;
      engine = null;
      if (previous) void previous.then(worker => worker.terminate()).catch(() => {});
      return {error: 'OCR 引擎错误'};
    } finally {
      bitmap?.close();
    }
  });
  queue = task.catch(() => {});
  pending.set(key, task);
  void task.finally(() => pending.delete(key));
  return task;
}
