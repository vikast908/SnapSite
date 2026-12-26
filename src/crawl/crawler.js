import { capturePage } from '../capture/page.js';
import { deletePages } from '../lib/db.js';
import { cleanUrl, createRules, normalizeUrl, parseRobots } from './rules.js';
import {
  clearQueue, counts, crawlPages, createCrawl, deleteCrawl, getCrawl, listCrawls, requeueActive, saveCrawledPage, savedPages, takeNext, updateCrawl, updateRow,
} from './store.js';

const api = typeof browser !== 'undefined' ? browser : chrome;
const MB = 1024 * 1024;
const LOAD_TIMEOUT = 30_000;
const MAX_ATTEMPTS = 2;
const MAX_PAGES = 1000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Only one crawl runs at a time. Everything needed to resume it is in IndexedDB.
let current = null;

// Like search engines, treats a missing robots.txt as permission and a failing one as refusal.
async function loadRobots(startUrl) {
  let problem;
  try {
    const response = await fetch(new URL('/robots.txt', startUrl), { signal: AbortSignal.timeout(10_000) });
    if (response.ok) return parseRobots(await response.text());
    if (response.status < 500) return null;
    problem = `HTTP ${response.status}`;
  } catch {
    problem = 'no response';
  }
  throw new Error(`This site’s robots.txt could not be read (${problem}). Try again later, or turn off “Follow the site’s robots.txt”.`);
}

function waitForLoad(tabId) {
  return new Promise((resolve, reject) => {
    const finish = (settle, value) => {
      clearTimeout(timer);
      api.tabs.onUpdated.removeListener(updated);
      api.tabs.onRemoved.removeListener(removed);
      settle(value);
    };
    const updated = (id, change, tab) => { if (id === tabId && change.status === 'complete' && tab.url !== 'about:blank') finish(resolve); };
    const removed = (id) => { if (id === tabId) finish(reject, new Error('The tab was closed')); };
    const timer = setTimeout(() => finish(resolve), LOAD_TIMEOUT);
    api.tabs.onUpdated.addListener(updated);
    api.tabs.onRemoved.addListener(removed);
  });
}

async function rememberTabs(run) {
  await api.storage.session.set({ crawlTabs: [...run.tabs] });
}

async function openTab(run, tabId, url) {
  if (tabId !== null) {
    try {
      const loaded = waitForLoad(tabId);
      loaded.catch(() => {});
      await api.tabs.update(tabId, { url });
      await loaded;
      return tabId;
    } catch {
      run.tabs.delete(tabId);
    }
  }
  const tab = await api.tabs.create({ url: 'about:blank', active: false, windowId: run.windowId ?? undefined })
    .catch(() => api.tabs.create({ url: 'about:blank', active: false }));
  run.tabs.add(tab.id);
  await rememberTabs(run);
  await api.tabs.update(tab.id, { muted: true });
  const loaded = waitForLoad(tab.id);
  await api.tabs.update(tab.id, { url });
  await loaded;
  return tab.id;
}

// Spaces out page loads across all workers. Checks again after each wait, because another
// worker may have taken the turn, been told to slow down, or been paused.
async function takeTurn(run) {
  while (!run.stopped && run.nextStart > Date.now()) await sleep(Math.min(1000, run.nextStart - Date.now()));
  if (run.stopped) throw new Error('Stopped');
  run.nextStart = Date.now() + run.delay;
}

// Saves the page in the tab. Resolves with null, or with why it was not saved.
async function capture(run, row, tabId) {
  const address = cleanUrl((await api.tabs.get(tabId)).url);
  if (!address || !run.allows(address)) return { state: 'skipped', error: 'Redirected outside the crawl' };
  const captured = await capturePage(tabId, { ...run.config, maxZipMB: (run.maxBytes - run.bytes) / MB }, { known: run.known });
  const { status, page } = captured;
  if (status === 429 || status === 503) {
    run.nextStart = Date.now() + 30_000;
    throw new Error(`The site asked us to slow down (HTTP ${status})`);
  }
  if (status >= 500) throw new Error(`HTTP ${status}`);
  if (status >= 400) return { state: 'failed', error: `HTTP ${status}` };

  const savedUrl = normalizeUrl(page.url);
  if (run.captured.has(savedUrl)) return { state: 'skipped', error: 'Same page as another URL', savedUrl };
  if (run.bytes + page.size > run.maxBytes) {
    run.full = true;
    run.stopped = true;
    throw new Error('The size limit was reached');
  }
  const links = [...new Set(page.links.map(cleanUrl))].filter((url) => url && run.allows(url));
  // Claimed before saving, so another worker does not save the same page meanwhile.
  run.captured.add(savedUrl);
  run.bytes += page.size;
  try {
    run.queued += await saveCrawledPage(row, { ...captured, page: { ...page, crawlId: run.id, requestedUrl: row.url } }, links, run.maxQueued - run.queued);
  } catch (error) {
    run.captured.delete(savedUrl);
    run.bytes -= page.size;
    throw error;
  }
  for (const [url, entry] of captured.stored) run.known.set(url, entry);
  return null;
}

async function worker(run) {
  let tabId = null;
  while (!run.stopped) {
    // Every page opened counts, or a site of broken links would never end.
    if (run.opened + run.active >= run.maxPages) {
      if (!run.active) break;
      await sleep(200);
      continue;
    }
    run.active++;
    const row = await takeNext(run.id);
    if (!row) {
      run.active--;
      if (!run.active) break;
      await sleep(200);
      continue;
    }
    let outcome;
    try {
      await takeTurn(run);
      tabId = await openTab(run, tabId, row.address);
      outcome = await capture(run, row, tabId);
    } catch (error) {
      const retry = run.stopped || row.attempts < MAX_ATTEMPTS;
      outcome = { state: retry ? 'pending' : 'failed', error: error.message, attempts: run.stopped ? row.attempts - 1 : row.attempts };
    }
    if (outcome) await updateRow(row, outcome);
    if (outcome?.state !== 'pending') run.opened++;
    run.active--;
    run.onProgress(await progress(run.id));
  }
}

async function runWorkers(run, count) {
  let failure = null;
  await Promise.all(Array.from({ length: count }, () => worker(run).catch((error) => {
    failure ??= error;
    run.stopped = true;
  })));
  if (failure) throw failure;
}

async function run(state, crawl, config, onProgress) {
  const { id } = crawl;
  const keepAlive = setInterval(() => api.runtime.getPlatformInfo(), 20_000);
  state.id = id;
  try {
    await updateCrawl(id, { status: 'running', error: undefined });
    await api.storage.session.set({ crawlRunning: true });
    onProgress(await progress(id));
    const robots = crawl.respectRobots ? await loadRobots(crawl.startUrl) : null;
    const count = await counts(id);
    const saved = await savedPages(id);
    // state.stopped is left alone: the user may have paused already.
    Object.assign(state, {
      windowId: crawl.windowId,
      maxPages: crawl.maxPages,
      maxQueued: crawl.maxPages * 20,
      maxBytes: config.maxZipMB * MB,
      config: { ...config, allFonts: true },
      allows: createRules({ ...crawl, robots }),
      delay: Math.max(crawl.delayMs, robots?.delayMs ?? 0),
      known: new Map(),
      captured: new Set(saved.map(({ url }) => normalizeUrl(url))),
      bytes: saved.reduce((sum, { size }) => sum + size, 0),
      opened: count.done + count.failed + count.skipped,
      queued: Object.values(count).reduce((sum, n) => sum + n, 0),
      nextStart: 0,
      onProgress,
    });
    if (!state.allows(crawl.startUrl)) {
      throw new Error('The start page is not allowed by this site’s robots.txt or by your crawl rules.');
    }
    await runWorkers(state, crawl.concurrency);
    await updateCrawl(id, { status: state.stopped && !state.full ? 'paused' : 'done', finishedAt: new Date().toISOString() });
  } catch (error) {
    // Saved pages stay available. Without any there is nothing to come back to.
    const keep = crawl.status === 'paused' || (await counts(id)).done > 0;
    await updateCrawl(id, { status: keep ? 'paused' : 'failed', error: error.message });
    throw error;
  } finally {
    clearInterval(keepAlive);
    await api.tabs.remove([...state.tabs]).catch(() => {});
    await api.storage.session.remove(['crawlRunning', 'crawlTabs']);
    onProgress(await progress(id));
  }
  return id;
}

export async function progress(id) {
  const [crawl, count] = await Promise.all([getCrawl(id), counts(id)]);
  const { startUrl, status, maxPages, startedAt, error } = crawl;
  const total = Math.min(maxPages - count.failed - count.skipped, count.done + count.active + count.pending);
  return { id, startUrl, status, maxPages, startedAt, error, ...count, total };
}

export const isRunning = (id) => current !== null && (id === undefined || current.id === id);

async function exclusively(start) {
  if (current) throw new Error('A crawl is already running.');
  const state = { stopped: false, full: false, active: 0, tabs: new Set() };
  current = state;
  try {
    return await start(state);
  } finally {
    current = null;
  }
}

/** Runs a new crawl until it finishes or is paused. Resolves with its id. */
export function startCrawl(options, config, onProgress) {
  return exclusively(async (state) => {
    const crawl = {
      maxPages: 50, concurrency: 3, delayMs: 300, respectRobots: true, include: [], exclude: [], denylist: config.denylist,
      ...options, startUrl: cleanUrl(options.startUrl), status: 'running', startedAt: new Date().toISOString(),
    };
    crawl.maxPages = Math.min(MAX_PAGES, Math.max(1, Math.floor(crawl.maxPages) || 1));
    crawl.id = await createCrawl(crawl);
    return run(state, crawl, config, onProgress);
  });
}

export function resumeCrawl(id, config, onProgress) {
  return exclusively(async (state) => {
    state.id = id;
    await requeueActive(id);
    return run(state, await getCrawl(id), config, onProgress);
  });
}

/** Pages already captured are kept, so the crawl can be resumed or exported. */
export function pauseCrawl() {
  if (current) current.stopped = true;
}

/** Deletes a crawl and its pages. If interrupted, recover() finishes the job. */
export async function removeCrawl(id) {
  await updateCrawl(id, { status: 'removed' });
  await deletePages(await crawlPages(id));
  await clearQueue(id);
  await deleteCrawl(id);
}

/** The latest crawl that has not been exported or deleted. */
export async function openCrawl() {
  const crawl = (await listCrawls()).filter(({ status }) => ['running', 'paused', 'done', 'exporting'].includes(status)).pop();
  return crawl ? progress(crawl.id) : null;
}

/**
 * Called when the background worker starts. Returns the id of a crawl to continue if only
 * the worker was restarted. After a browser restart the crawl waits for the user instead.
 */
export async function recover() {
  const { crawlRunning, crawlTabs = [] } = await api.storage.session.get(['crawlRunning', 'crawlTabs']);
  const crawls = await listCrawls();
  for (const { id, status, statusBeforeExport } of crawls) {
    if (status === 'exporting') await updateCrawl(id, { status: statusBeforeExport });
    if (status === 'removed' || status === 'failed') await removeCrawl(id);
  }
  const interrupted = crawls.filter(({ status }) => status === 'running');
  if (current || !interrupted.length) return null;
  await api.tabs.remove(crawlTabs).catch(() => {});
  if (crawlRunning) return interrupted.at(-1).id;
  for (const { id } of interrupted) await updateCrawl(id, { status: 'paused' });
  return null;
}
