import {parseStamp} from './time.js';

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
      return globalThis.Tesseract.createWorker('eng', 1, {
        workerPath: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js'
      });
    })();
    engine.catch(() => { engine = null; });
  }
  return engine;
}

export function readStamp(key, blob, customRoi, stillRelevant) {
  if (pending.has(key)) return pending.get(key);
  const task = queue.then(async () => {
    if (!stillRelevant()) return null;
    let bitmap;
    try {
      bitmap = await createImageBitmap(blob);
      const worker = await getEngine();
      const regions = customRoi ? [customRoi] : [[0, 0, 65, 12], [55, 0, 45, 12], [0, 0, 100, 25], [0, 75, 100, 25], [0, 0, 100, 100]];
      const canvas = document.createElement('canvas');
      for (const [left, top, width, height] of regions) {
        const x = Math.floor(bitmap.width * left / 100);
        const y = Math.floor(bitmap.height * top / 100);
        const w = Math.max(1, Math.min(bitmap.width - x, Math.ceil(bitmap.width * width / 100)));
        const h = Math.max(1, Math.min(bitmap.height - y, Math.ceil(bitmap.height * height / 100)));
        const scale = Math.min(3, Math.max(1, 1150 / w));
        canvas.width = Math.ceil(w * scale);
        canvas.height = Math.ceil(h * scale);
        const context = canvas.getContext('2d');
        context.filter = 'grayscale(1) contrast(1.45)';
        context.drawImage(bitmap, x, y, w, h, 0, 0, canvas.width, canvas.height);
        const {data} = await worker.recognize(canvas);
        const stamp = parseStamp(data.text);
        if (stamp !== null) return {stamp};
      }
      return {error: '时间戳解析失败'};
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

