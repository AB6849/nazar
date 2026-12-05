// Price history in IndexedDB. One row per (run, product, platform, location).

const DB_NAME = 'qcomTracker';
const DB_VERSION = 1;
const OBS = 'observations';

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(OBS)) {
        const s = db.createObjectStore(OBS, { keyPath: 'id', autoIncrement: true });
        s.createIndex('ts', 'ts');
        s.createIndex('series', ['productId', 'platform', 'locationId', 'ts']);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

const done = (tx) =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });

export async function addObservations(rows) {
  if (!rows.length) return;
  const db = await openDb();
  const tx = db.transaction(OBS, 'readwrite');
  const s = tx.objectStore(OBS);
  for (const r of rows) s.add(r);
  await done(tx);
}

export async function getObservations({ since = 0, until = Date.now() } = {}) {
  const db = await openDb();
  const tx = db.transaction(OBS, 'readonly');
  const req = tx.objectStore(OBS).index('ts').getAll(IDBKeyRange.bound(since, until));
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function getSeries(productId, platform, locationId, since = 0, until = Infinity) {
  const db = await openDb();
  const tx = db.transaction(OBS, 'readonly');
  const range = IDBKeyRange.bound([productId, platform, locationId, since], [productId, platform, locationId, until]);
  const req = tx.objectStore(OBS).index('series').getAll(range);
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function pruneOlderThan(ts) {
  const db = await openDb();
  const tx = db.transaction(OBS, 'readwrite');
  const req = tx.objectStore(OBS).index('ts').openCursor(IDBKeyRange.upperBound(ts, true));
  req.onsuccess = () => {
    const cur = req.result;
    if (cur) {
      cur.delete();
      cur.continue();
    }
  };
  await done(tx);
}

export async function clearAll() {
  const db = await openDb();
  const tx = db.transaction(OBS, 'readwrite');
  tx.objectStore(OBS).clear();
  await done(tx);
}

export async function countObservations() {
  const db = await openDb();
  const req = db.transaction(OBS, 'readonly').objectStore(OBS).count();
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
