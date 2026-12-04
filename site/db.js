let connection;
function db() {
  connection ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('checkpoint-view-frames', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('frames', {keyPath: 'key'});
      request.result.createObjectStore('ocr', {keyPath: 'key'});
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(Error('IndexedDB blocked'));
  });
  return connection;
}

export async function read(store, key) {
  try {
    const database = await db();
    return await new Promise((resolve, reject) => {
      const request = database.transaction(store).objectStore(store).get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } catch {
    return undefined;
  }
}

export async function put(store, value, maximum) {
  try {
    const database = await db();
    await new Promise((resolve, reject) => {
      const transaction = database.transaction(store, 'readwrite');
      const items = transaction.objectStore(store);
      items.put({...value, saved: Date.now()});
      const request = items.getAll();
      request.onsuccess = () => {
        const excess = request.result.length - maximum;
        if (excess > 0) {
          request.result.sort((a, b) => a.saved - b.saved).slice(0, excess).forEach(item => items.delete(item.key));
        }
      };
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } catch {
    // Browsers may disable storage or evict the image cache.
  }
}

