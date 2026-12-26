const api = typeof browser !== 'undefined' ? browser : chrome;
const $ = (id) => document.getElementById(id);
const PHASES = {
  scrolling: { label: 'Loading', from: 5, to: 25 },
  collecting: { label: 'Copying', from: 25, to: 35 },
  downloading: { label: 'Downloading', from: 35, to: 95 },
  saving: { label: 'Saving', from: 95, to: 99 },
};

let tab;
let mode = 'single';
let crawl = null;
let startedAt = null;

const send = async (message) => {
  const response = await api.runtime.sendMessage({ tabId: tab?.id, ...message });
  if (!response?.success) throw new Error(response?.error || 'SnapSite did not respond. Try again.');
  return response;
};

const show = (id, visible) => $(id).classList.toggle('hidden', !visible);

function setProgress(percent, count = '') {
  $('bar').style.width = `${percent}%`;
  $('pct').textContent = `${Math.round(percent)}%`;
  $('countMeta').textContent = count;
}

// state: ready | capturing | crawling | paused
function setState(state, status) {
  const busy = state === 'capturing' || state === 'crawling';
  document.body.dataset.state = state;
  document.querySelector('.progress-bar').classList.toggle('capturing', busy);
  show('startBtn', state === 'ready');
  show('pausedActions', state === 'paused');
  show('resumeBtn', crawl?.status !== 'done');
  show('singleOptions', state === 'ready' && mode === 'single');
  show('crawlOptions', state === 'ready' && mode === 'crawl');
  show('stopBtn', busy && crawl?.status !== 'exporting');
  $('stopBtn').textContent = state === 'crawling' ? 'Pause crawl' : 'Stop capture';
  $('stopBtn').disabled = false;
  $('startBtn').textContent = mode === 'crawl' ? 'Start crawl' : 'Capture page';
  for (const button of [$('singleModeBtn'), $('crawlModeBtn')]) button.disabled = state !== 'ready';
  if (status !== undefined) $('status').textContent = status;
}

function setMode(next) {
  mode = next;
  for (const [id, value] of [['singleModeBtn', 'single'], ['crawlModeBtn', 'crawl']]) {
    $(id).classList.toggle('selected', value === mode);
    $(id).setAttribute('aria-pressed', String(value === mode));
  }
}

function showCapture({ phase, status, done, total, startedAt: started }) {
  startedAt = started;
  const { label, from, to } = PHASES[phase] ?? { label: 'Starting', from: 0, to: 5 };
  setState('capturing', status ? `${label}: ${status}` : label);
  setProgress(from + (to - from) * (total ? done / total : 0), phase === 'downloading' ? `${done}/${total} files` : '');
}

function showCrawl(next) {
  crawl = next;
  if (!crawl) return;
  setMode('crawl');
  startedAt = crawl.status === 'running' ? Date.parse(crawl.startedAt) : null;
  const failed = crawl.failed ? `, ${crawl.failed} failed` : '';
  const text = `${crawl.done} of ${crawl.total} pages saved${failed}`;
  if (crawl.status === 'running') setState('crawling', text);
  else if (crawl.status === 'paused') setState('paused', `Paused: ${text}`);
  else if (crawl.status === 'done') setState('paused', `Finished: ${text}`);
  else if (crawl.status === 'exporting') setState('crawling', 'Building the ZIP file');
  setProgress(crawl.total ? (crawl.done / crawl.total) * 100 : 0, `${crawl.done}/${crawl.total} pages`);
}

function showReady(status = 'Ready') {
  startedAt = null;
  crawl = null;
  setState('ready', status);
}

const list = (id) => $(id).value.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);

async function start() {
  if (!/^https?:/.test(tab?.url ?? '')) {
    showReady('SnapSite can only capture web pages, not browser pages.');
    return;
  }
  startedAt = Date.now();
  setProgress(0);
  try {
    if (mode === 'crawl') {
      const maxPages = Math.min(1000, Math.max(1, Number($('maxPages').value) || 50));
      setState('crawling', 'Starting');
      await send({
        type: 'START_CRAWL',
        options: { maxPages, include: list('include'), exclude: list('exclude'), respectRobots: $('respectRobots').checked },
      });
    } else {
      setState('capturing', 'Starting');
      await send({ type: 'START_CAPTURE', options: { exportMode: $('exportMode').value } });
    }
  } catch (error) {
    showReady(error.message);
  }
}

$('startBtn').addEventListener('click', start);
$('singleModeBtn').addEventListener('click', () => { setMode('single'); showReady(); });
$('crawlModeBtn').addEventListener('click', () => { setMode('crawl'); showReady(); });
$('stopBtn').addEventListener('click', async () => {
  if (mode === 'crawl') {
    $('stopBtn').disabled = true;
    $('status').textContent = 'Pausing after the current pages';
    await send({ type: 'PAUSE_CRAWL' });
  } else {
    await send({ type: 'STOP_CAPTURE' });
    showReady('Stopped');
    setProgress(0);
  }
});
$('resumeBtn').addEventListener('click', () => {
  setState('crawling', 'Resuming');
  send({ type: 'RESUME_CRAWL', id: crawl.id }).catch((error) => showReady(error.message));
});
$('finishBtn').addEventListener('click', () => {
  setState('crawling', 'Building the ZIP file');
  send({ type: 'FINISH_CRAWL', id: crawl.id }).catch((error) => { $('status').textContent = error.message; });
});
$('discardBtn').addEventListener('click', async () => {
  await send({ type: 'DISCARD_CRAWL', id: crawl.id });
  setProgress(0);
  showReady('Crawl deleted');
});
$('openOptionsLink').addEventListener('click', (event) => {
  event.preventDefault();
  api.runtime.openOptionsPage();
});

api.runtime.onMessage.addListener((message) => {
  if (message.type === 'CRAWL_PROGRESS') showCrawl(message.crawl);
  if (message.type === 'CRAWL_COMPLETE') { showReady('Crawl saved'); setProgress(100); }
  if (message.tabId !== undefined && message.tabId !== tab?.id) return;
  if (message.type === 'CAPTURE_STATUS') showCapture(message);
  if (message.type === 'CAPTURE_COMPLETE') { showReady('Page saved'); setProgress(100); }
  if (message.type === 'CAPTURE_ERROR') {
    if (/^(done|paused)$/.test(crawl?.status)) $('status').textContent = message.error;
    else { showReady(message.error); setProgress(0); }
  }
});

setInterval(() => {
  const seconds = startedAt ? Math.floor((Date.now() - startedAt) / 1000) : 0;
  $('elapsedMeta').textContent = startedAt ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : '';
}, 500);

(async () => {
  setMode('single');
  showReady();
  [tab] = await api.tabs.query({ active: true, currentWindow: true });
  const state = await send({ type: 'GET_STATE' });
  if (state.capture) showCapture(state.capture);
  else if (state.crawl) showCrawl(state.crawl);
})();
