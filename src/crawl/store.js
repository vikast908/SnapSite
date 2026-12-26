import { putPage, result, transaction } from '../lib/db.js';
import { normalizeUrl } from './rules.js';

// Queue rows are keyed [crawlId, url], so a page is only ever queued once per crawl.
// `url` is the normalized form that identifies the page; `address` is what the tab opens.
async function addLinks(queue, crawlId, addresses, room) {
  let added = 0;
  for (const address of addresses) {
    if (added >= room) break;
    const url = normalizeUrl(address);
    if (await result(queue.getKey([crawlId, url]))) continue;
    queue.put({ crawlId, url, address, state: 'pending', order: Date.now(), attempts: 0 });
    added++;
  }
  return added;
}

/** Stores a crawl with its start page queued. Resolves with its id. */
export function createCrawl(crawl) {
  return transaction(['crawls', 'queue'], 'readwrite', async (crawls, queue) => {
    const id = await result(crawls.add(crawl));
    await addLinks(queue, id, [crawl.startUrl], 1);
    return id;
  });
}

export const getCrawl = (id) => transaction(['crawls'], 'readonly', (crawls) => result(crawls.get(id)));
export const listCrawls = () => transaction(['crawls'], 'readonly', (crawls) => result(crawls.getAll()));
export const deleteCrawl = (id) => transaction(['crawls'], 'readwrite', (crawls) => result(crawls.delete(id)));

export function updateCrawl(id, patch) {
  return transaction(['crawls'], 'readwrite', async (crawls) => {
    const crawl = { ...(await result(crawls.get(id))), ...patch };
    crawls.put(crawl);
    return crawl;
  });
}

/** Marks the oldest pending URL as active and returns it, or null. */
export function takeNext(crawlId) {
  return transaction(['queue'], 'readwrite', async (queue) => {
    const range = IDBKeyRange.bound([crawlId, 'pending', 0], [crawlId, 'pending', Infinity]);
    const cursor = await result(queue.index('next').openCursor(range));
    if (!cursor) return null;
    const row = { ...cursor.value, state: 'active', attempts: cursor.value.attempts + 1 };
    queue.put(row);
    return row;
  });
}

export const updateRow = (row, patch) => transaction(['queue'], 'readwrite', (queue) => result(queue.put({ ...row, ...patch })));

/**
 * Saves a page, marks its URL done and queues up to `room` of its links, all or nothing, so
 * an interrupted crawl neither repeats a page nor loses its links. Resolves with the number queued.
 */
export function saveCrawledPage(row, captured, links, room) {
  return transaction(['pages', 'assets', 'queue'], 'readwrite', async (pages, files, queue) => {
    await putPage(pages, files, captured);
    queue.put({ ...row, state: 'done' });
    return addLinks(queue, row.crawlId, links, room);
  });
}

const rowsIn = (crawlId, state) => IDBKeyRange.bound([crawlId, state, 0], [crawlId, state, Infinity]);

export function counts(crawlId) {
  return transaction(['queue'], 'readonly', async (queue) => {
    const count = {};
    for (const state of ['pending', 'active', 'done', 'failed', 'skipped']) count[state] = await result(queue.index('next').count(rowsIn(crawlId, state)));
    return count;
  });
}

/** Returns pages that were being captured when the browser stopped to the queue. */
export function requeueActive(crawlId) {
  return transaction(['queue'], 'readwrite', async (queue) => {
    const rows = await result(queue.index('next').getAll(rowsIn(crawlId, 'active')));
    rows.forEach((row) => queue.put({ ...row, state: 'pending', attempts: row.attempts - 1 }));
  });
}

/** URLs that turned out to be a page saved under another URL, as [url, savedUrl]. */
export async function duplicates(crawlId) {
  const rows = await transaction(['queue'], 'readonly', (queue) => result(queue.index('next').getAll(rowsIn(crawlId, 'skipped'))));
  return rows.filter((row) => row.savedUrl).map((row) => [row.url, row.savedUrl]);
}

/** The address and size of each saved page. Reads one page at a time, because their HTML can be large. */
export function savedPages(crawlId) {
  return transaction(['pages'], 'readonly', (pages) => new Promise((resolve, reject) => {
    const found = [];
    const request = pages.index('crawlId').openCursor(crawlId);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return resolve(found);
      found.push({ url: cursor.value.url, size: cursor.value.size });
      return cursor.continue();
    };
  }));
}

export function crawlPages(crawlId) {
  return transaction(['pages'], 'readonly', (pages) => result(pages.index('crawlId').getAllKeys(crawlId)));
}

export function clearQueue(crawlId) {
  return transaction(['queue'], 'readwrite', (queue) => {
    queue.delete(IDBKeyRange.bound([crawlId], [crawlId, []]));
  });
}
