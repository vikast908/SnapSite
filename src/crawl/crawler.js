import { capturePage } from '../capture/page.js';
import { savePage } from '../lib/db.js';
import { createRules, normalizeUrl, parseRobots } from './rules.js';
import { counts, createCrawl, enqueue, getCrawl, listCrawls, requeueActive, takeNext, updateCrawl, updateRow } from './store.js';

const api = typeof browser !== 'undefined' ? browser : chrome;
const LOAD_TIMEOUT = 30_000;
const MAX_ATTEMPTS = 2;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Only one crawl runs at a time. Everything needed to resume it is in IndexedDB.
let current = null;

async function loadRobots(startUrl) {
  try {
    const response = await fetch(new URL('/robots.txt', startUrl), { signal: AbortSignal.timeout(10_000) });
    return response.ok ? parseRobots(await response.text()) : null;
  } catch {
    return null;
  }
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

// Spaces out page loads across all workers.
async function takeTurn(run) {
  const wait = Math.max(0, run.nextStart - Date.now());
  run.nextStart = Math.max(run.nextStart, Date.now()) + run.delay;
  await sleep(wait);
}

async function capture(run, row, tabId) {
  const { url: finalUrl } = await api.tabs.get(tabId);
  if (!run.allows(normalizeUrl(finalUrl) ?? 'about:blank')) return { state: 'skipped', error: 'Redirected outside the crawl' };
  const captured = await capturePage(tabId, run.config, { known: run.known });
  const { status } = captured;
  if (status === 429 || status === 503) {
    run.nextStart = Date.now() + 30_000;
    throw new Error(`The site asked us to slow down (HTTP ${status})`);
  }
  if (status >= 400) return { state: 'failed', error: `HTTP ${status}` };

  const key = normalizeUrl(captured.page.url);
  if (run.captured.has(key)) return { state: 'skipped', error: 'Same page as another URL' };
  run.captured.add(key);
  if (run.stopped) throw new Error('Stopped');
  const pageId = await savePage({ ...captured, page: { ...captured.page, crawlId: run.id, requestedUrl: row.url } });
  for (const [url, entry] of captured.stored) run.known.set(url, entry);

  const links = [...new Set(captured.page.links.map(normalizeUrl))].filter((url) => url && run.allows(url));
  await enqueue(run.id, links);
  return { state: 'done', pageId };
}

async function worker(run) {
  let tabId = null;
  while (!run.stopped) {
    if (run.done + run.active >= run.maxPages) {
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
      if (run.stopped) throw new Error('Stopped');
      tabId = await openTab(run, tabId, row.url);
      outcome = await capture(run, row, tabId);
    } catch (error) {
      const retry = run.stopped || row.attempts < MAX_ATTEMPTS;
      outcome = { state: retry ? 'pending' : 'failed', error: error.message, attempts: run.stopped ? row.attempts - 1 : row.attempts };
    }
    await updateRow(row, outcome);
    if (outcome.state === 'done') run.done++;
    run.active--;
    run.onProgress(await progress(run.id));
  }
}

async function run(crawl, config, onProgress) {
  const robots = crawl.respectRobots ? await loadRobots(crawl.startUrl) : null;
  const { done } = await counts(crawl.id);
  const state = {
    id: crawl.id,
    windowId: crawl.windowId,
    maxPages: crawl.maxPages,
    config: { ...config, allFonts: true },
    allows: createRules({ ...crawl, robots }),
    delay: Math.max(crawl.delayMs, robots?.delayMs ?? 0),
    known: new Map(),
    captured: new Set(),
    tabs: new Set(),
    active: 0,
    done,
    nextStart: 0,
    stopped: false,
    onProgress,
  };
  current = state;
  const keepAlive = setInterval(() => api.runtime.getPlatformInfo(), 20_000);
  try {
    await updateCrawl(crawl.id, { status: 'running' });
    await api.storage.session.set({ crawlRunning: true });
    onProgress(await progress(crawl.id));
    if (!state.allows(normalizeUrl(crawl.startUrl))) {
      throw new Error('The start page is not allowed by this site’s robots.txt or by your crawl rules.');
    }
    await Promise.all(Array.from({ length: crawl.concurrency }, () => worker(state)));
    await updateCrawl(crawl.id, { status: state.stopped ? 'paused' : 'done', finishedAt: new Date().toISOString() });
  } catch (error) {
    await updateCrawl(crawl.id, { status: 'failed', error: error.message });
    throw error;
  } finally {
    clearInterval(keepAlive);
    await api.tabs.remove([...state.tabs]).catch(() => {});
    await api.storage.session.remove(['crawlRunning', 'crawlTabs']);
    current = null;
    onProgress(await progress(crawl.id));
  }
  return crawl.id;
}

export async function progress(id) {
  const [crawl, count] = await Promise.all([getCrawl(id), counts(id)]);
  const { startUrl, status, maxPages, startedAt, error } = crawl;
  return { id, startUrl, status, maxPages, startedAt, error, ...count, total: Math.min(maxPages, count.done + count.active + count.pending) };
}

export const isRunning = () => current !== null;

/** Runs a new crawl until it finishes or is paused. Resolves with its id. */
export async function startCrawl(options, config, onProgress) {
  if (current) throw new Error('A crawl is already running.');
  current = { stopped: false };
  let crawl;
  try {
    crawl = {
      maxPages: 50, concurrency: 3, delayMs: 300, respectRobots: true, include: [], exclude: [], denylist: config.denylist,
      ...options, status: 'running', startedAt: new Date().toISOString(),
    };
    crawl.id = await createCrawl(crawl);
    await enqueue(crawl.id, [normalizeUrl(crawl.startUrl)]);
  } catch (error) {
    current = null;
    throw error;
  }
  return run(crawl, config, onProgress);
}

export async function resumeCrawl(id, config, onProgress) {
  if (current) throw new Error('A crawl is already running.');
  current = { stopped: false };
  await requeueActive(id);
  return run(await getCrawl(id), config, onProgress);
}

/** Pages already captured are kept, so the crawl can be resumed or exported. */
export function pauseCrawl() {
  if (current) current.stopped = true;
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
  for (const { id, status } of crawls) if (status === 'exporting') await updateCrawl(id, { status: 'done' });
  const interrupted = crawls.filter(({ status }) => status === 'running');
  if (current || !interrupted.length) return null;
  await api.tabs.remove(crawlTabs).catch(() => {});
  if (crawlRunning) return interrupted.at(-1).id;
  for (const { id } of interrupted) await updateCrawl(id, { status: 'paused' });
  return null;
}
