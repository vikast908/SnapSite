import { result, transaction } from '../lib/db.js';

// Queue rows are keyed [crawlId, url], so a URL is only ever queued once per crawl.
export const createCrawl = (crawl) => transaction(['crawls'], 'readwrite', (crawls) => result(crawls.add(crawl)));
export const getCrawl = (id) => transaction(['crawls'], 'readonly', (crawls) => result(crawls.get(id)));
export const listCrawls = () => transaction(['crawls'], 'readonly', (crawls) => result(crawls.getAll()));

export function updateCrawl(id, patch) {
  return transaction(['crawls'], 'readwrite', async (crawls) => {
    const crawl = { ...(await result(crawls.get(id))), ...patch };
    crawls.put(crawl);
    return crawl;
  });
}

export function enqueue(crawlId, urls) {
  return transaction(['queue'], 'readwrite', async (queue) => {
    for (const url of urls) {
      if (!(await result(queue.getKey([crawlId, url])))) queue.put({ crawlId, url, state: 'pending', order: Date.now(), attempts: 0 });
    }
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

const count = (queue, crawlId, state) => result(queue.index('next').count(IDBKeyRange.bound([crawlId, state, 0], [crawlId, state, Infinity])));

export function counts(crawlId) {
  return transaction(['queue'], 'readonly', async (queue) => ({
    pending: await count(queue, crawlId, 'pending'),
    active: await count(queue, crawlId, 'active'),
    done: await count(queue, crawlId, 'done'),
    failed: await count(queue, crawlId, 'failed'),
  }));
}

/** Returns pages that were being captured when the browser stopped to the queue. */
export function requeueActive(crawlId) {
  return transaction(['queue'], 'readwrite', async (queue) => {
    const rows = await result(queue.index('next').getAll(IDBKeyRange.bound([crawlId, 'active', 0], [crawlId, 'active', Infinity])));
    rows.forEach((row) => queue.put({ ...row, state: 'pending' }));
  });
}

export function crawlPages(crawlId) {
  return transaction(['pages'], 'readonly', (pages) => result(pages.index('crawlId').getAllKeys(crawlId)));
}

export function clearQueue(crawlId) {
  return transaction(['queue'], 'readwrite', (queue) => {
    queue.delete(IDBKeyRange.bound([crawlId], [crawlId, []]));
  });
}
