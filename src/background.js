import { defaults } from './defaults.js';
import { capturePage } from './capture/page.js';
import { openCrawl, isRunning, pauseCrawl, progress, recover, removeCrawl, resumeCrawl, startCrawl } from './crawl/crawler.js';
import { updateCrawl } from './crawl/store.js';
import { deletePages, savePage } from './lib/db.js';
import { downloadPage } from './lib/download.js';

const api = typeof browser !== 'undefined' ? browser : chrome;

// tabId -> { phase, status, done, total, startedAt }; lets a reopened popup restore its state.
const captures = new Map();

async function getConfig() {
  const { snapsiteOptions = {} } = await api.storage.sync.get(['snapsiteOptions']);
  return { ...defaults, ...snapsiteOptions };
}

// Chrome stops an idle service worker after 30 seconds; calling an API resets that timer.
const keepAwake = () => setInterval(() => api.runtime.getPlatformInfo(), 20_000);

// Fails when the popup is closed, which is fine.
const notify = (message) => api.runtime.sendMessage(message).catch(() => {});

async function captureTab(tabId, { exportMode = 'zip' } = {}) {
  if (captures.has(tabId)) throw new Error('This page is already being captured.');
  const state = { startedAt: Date.now() };
  captures.set(tabId, state);
  const keepAlive = keepAwake();
  const report = (update) => {
    Object.assign(state, update);
    notify({ type: 'CAPTURE_STATUS', tabId, ...state });
  };
  try {
    const captured = await capturePage(tabId, await getConfig(), { report });
    if (captures.get(tabId) !== state) return;
    const id = await savePage(captured);
    try {
      if (captures.get(tabId) !== state) return;
      report({ phase: 'saving', status: 'Saving the file' });
      await downloadPage(id, exportMode);
    } finally {
      await deletePages([id]);
    }
    notify({ type: 'CAPTURE_COMPLETE', tabId });
  } catch (error) {
    if (captures.get(tabId) === state) notify({ type: 'CAPTURE_ERROR', tabId, error: error.message });
  } finally {
    clearInterval(keepAlive);
    if (captures.get(tabId) === state) captures.delete(tabId);
  }
}

const reportCrawl = (crawl) => notify({ type: 'CRAWL_PROGRESS', crawl });

const exporting = new Set();

function requireIdle(id) {
  if (isRunning(id)) throw new Error('Pause the crawl first.');
  if (exporting.has(id)) throw new Error('This crawl is already being saved.');
}

async function finishCrawl(id) {
  requireIdle(id);
  exporting.add(id);
  const keepAlive = keepAwake();
  try {
    const { status } = await progress(id);
    await updateCrawl(id, { status: 'exporting', statusBeforeExport: status });
    reportCrawl(await progress(id));
    try {
      await downloadPage(id, 'crawl');
    } catch (error) {
      // A paused crawl can still be resumed.
      await updateCrawl(id, { status });
      reportCrawl(await progress(id));
      throw error;
    }
    await removeCrawl(id);
    notify({ type: 'CRAWL_COMPLETE' });
  } finally {
    clearInterval(keepAlive);
    exporting.delete(id);
  }
}

async function runCrawl(running) {
  try {
    const id = await running;
    if ((await progress(id)).status === 'done') await finishCrawl(id);
  } catch (error) {
    notify({ type: 'CAPTURE_ERROR', error: error.message });
  }
}

const handlers = {
  START_CAPTURE({ tabId, options }) {
    captureTab(tabId, options);
  },
  STOP_CAPTURE({ tabId }) {
    captures.delete(tabId);
  },
  async START_CRAWL({ tabId, options }) {
    if (isRunning()) throw new Error('A crawl is already running.');
    const tab = await api.tabs.get(tabId);
    runCrawl(startCrawl({ ...options, startUrl: tab.url, windowId: tab.windowId }, await getConfig(), reportCrawl));
  },
  PAUSE_CRAWL() {
    pauseCrawl();
  },
  async RESUME_CRAWL({ id }) {
    runCrawl(resumeCrawl(id, await getConfig(), reportCrawl));
  },
  FINISH_CRAWL({ id }) {
    return finishCrawl(id);
  },
  DISCARD_CRAWL({ id }) {
    requireIdle(id);
    return removeCrawl(id);
  },
  async GET_STATE({ tabId }) {
    return { capture: captures.get(tabId) ?? null, crawl: await openCrawl() };
  },
};

api.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const handler = handlers[message.type];
  if (!handler || message.target) return undefined;
  Promise.resolve()
    .then(() => handler(message))
    .then((value) => sendResponse({ success: true, ...value }))
    .catch((error) => sendResponse({ success: false, error: error.message }));
  return true;
});

recover().then(async (id) => {
  if (id !== null) runCrawl(resumeCrawl(id, await getConfig(), reportCrawl));
});
