// IndexedDB storage shared by the background worker and extension pages.
const NAME = 'snapsite';
const VERSION = 2;
let opening;

function open() {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(NAME, VERSION);
    request.onupgradeneeded = ({ oldVersion }) => {
      const db = request.result;
      if (oldVersion < 1) {
        db.createObjectStore('pages', { keyPath: 'id', autoIncrement: true }).createIndex('assets', 'assets', { multiEntry: true });
        db.createObjectStore('assets', { keyPath: 'name' });
      }
      if (oldVersion < 2) {
        request.transaction.objectStore('pages').createIndex('crawlId', 'crawlId');
        db.createObjectStore('crawls', { keyPath: 'id', autoIncrement: true });
        db.createObjectStore('queue', { keyPath: ['crawlId', 'url'] }).createIndex('next', ['crawlId', 'state', 'order']);
      }
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => { request.result.close(); opening = null; };
      resolve(request.result);
    };
    request.onerror = () => { opening = null; reject(request.error); };
  });
  return opening;
}

export const result = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

export async function transaction(stores, mode, work) {
  const tx = (await open()).transaction(stores, mode);
  const finished = new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
  let value;
  try {
    value = await work(...[].concat(stores).map((name) => tx.objectStore(name)));
  } catch (error) {
    // Otherwise the changes made before the error would be kept.
    finished.catch(() => {});
    try { tx.abort(); } catch { /* already aborted */ }
    throw error;
  }
  await finished;
  return value;
}

/** Adds a captured page inside an open transaction. Resolves with its id. */
export function putPage(pages, files, { page, assets }) {
  for (const [name, blob] of assets) files.put({ name, blob });
  return result(pages.add(page));
}

export const savePage = (captured) => transaction(['pages', 'assets'], 'readwrite', (pages, files) => putPage(pages, files, captured));

export const getPage = (id) => transaction('pages', 'readonly', (pages) => result(pages.get(id)));

export async function getAsset(name) {
  return (await transaction('assets', 'readonly', (files) => result(files.get(name))))?.blob ?? null;
}

// Deletes pages and any asset no remaining page uses.
export function deletePages(ids) {
  return transaction(['pages', 'assets'], 'readwrite', async (pages, files) => {
    const candidates = new Set();
    for (const id of ids) {
      const page = await result(pages.get(id));
      page?.assets.forEach((name) => candidates.add(name));
      pages.delete(id);
    }
    for (const name of candidates) {
      if (!(await result(pages.index('assets').count(name)))) files.delete(name);
    }
  });
}
