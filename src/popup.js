const api = typeof browser !== 'undefined' ? browser : chrome;
const $ = (id) => document.getElementById(id);
const VIEWS = ['ready', 'working', 'paused', 'result'];
const PHASES = ['scrolling', 'collecting', 'downloading', 'saving'];
// Chrome keeps extensions out of its own pages and its store.
const OFF_LIMITS = /^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore|microsoftedge\.microsoft\.com\/addons)/;

let tab;
let crawl = null;
let startedAt = null;

const send = async (message) => {
  const response = await api.runtime.sendMessage({ tabId: tab?.id, ...message });
  if (!response?.success) throw new Error(response?.error || 'SnapSite did not respond. Try again.');
  return response;
};

const plural = (count, noun) => `${count.toLocaleString()} ${noun}${count === 1 ? '' : 's'}`;
const mode = () => document.querySelector('[name="mode"]:checked').value;

function show(view) {
  for (const id of VIEWS) $(id).hidden = id !== view;
  if (view !== 'working') startedAt = null;
}

function setHeader(title, url) {
  $('title').textContent = title;
  let host = '';
  if (/^https?:/.test(url ?? '')) host = new URL(url).host;
  $('host').textContent = host === title ? '' : host;
}

function setTally(id, rows) {
  $(id).replaceChildren(...rows.map(([label, value]) => {
    const row = document.createElement('div');
    const term = document.createElement('dt');
    const number = document.createElement('dd');
    term.textContent = label;
    number.textContent = value.toLocaleString();
    row.append(term, number);
    return row;
  }));
}

function showReady() {
  crawl = null;
  setHeader(tab?.title || 'This page', tab?.url);
  if (!/^https?:/.test(tab?.url ?? '') || OFF_LIMITS.test(tab.url)) {
    showResult('failed', 'This page can’t be saved', 'Browser pages and extension stores are closed to extensions. Open a website and try again.');
    $('again').hidden = true;
    return;
  }
  const site = mode() === 'site';
  $('pageOptions').hidden = site;
  $('siteOptions').hidden = !site;
  $('start').textContent = site ? 'Save site' : 'Save page';
  show('ready');
}

function showResult(kind, title, detail) {
  $('result').dataset.kind = kind;
  $('resultTitle').textContent = title;
  $('resultDetail').textContent = detail;
  $('openDownloads').hidden = kind === 'failed';
  $('again').hidden = false;
  $('again').textContent = kind === 'failed' ? 'Try again' : 'Save again';
  show('result');
}

function showCapture({ phase = 'scrolling', done, total, startedAt: started }) {
  startedAt = started ?? Date.now();
  $('workTitle').textContent = 'Saving this page';
  $('workDetail').textContent = {
    scrolling: 'Scrolling through the page so everything loads',
    collecting: 'Copying what is on screen',
    downloading: total ? `${done.toLocaleString()} of ${plural(total, 'file')}` : 'Fetching images, fonts and styles',
    saving: 'Building the file',
  }[phase];
  const reached = PHASES.indexOf(phase);
  for (const stop of $('stops').children) {
    const index = PHASES.indexOf(stop.dataset.phase);
    stop.className = index < reached ? 'passed' : index === reached ? 'here' : '';
    if (index === reached) stop.setAttribute('aria-current', 'step');
    else stop.removeAttribute('aria-current');
  }
  $('stops').hidden = false;
  $('bar').hidden = true;
  setTally('workTally', []);
  $('stop').hidden = false;
  $('stop').disabled = false;
  $('stop').textContent = 'Stop';
  $('workNote').textContent = phase === 'scrolling' ? 'Stay on this tab until the page is copied.' : 'You can close this window. Saving continues.';
  show('working');
}

function crawlTally({ pending, active, skipped, failed }) {
  return [['Waiting', pending + active], ['Skipped', skipped], ['Failed', failed]].filter(([label, value]) => value || label === 'Waiting');
}

function showCrawl(next) {
  crawl = next;
  const { status, done, total, error } = crawl;
  const host = new URL(crawl.startUrl).host;
  setHeader(host, crawl.startUrl);
  askToDiscard(false);

  if (status === 'running' || status === 'exporting') {
    const exporting = status === 'exporting';
    const percent = exporting ? 100 : total ? (done / total) * 100 : 0;
    startedAt = exporting ? null : Date.parse(crawl.startedAt);
    $('workTitle').textContent = exporting ? 'Building the ZIP' : 'Saving this site';
    $('workDetail').textContent = exporting ? plural(done, 'page') : `${done.toLocaleString()} of ${plural(total, 'page')} saved`;
    $('stops').hidden = true;
    $('bar').hidden = false;
    $('bar').setAttribute('aria-valuenow', Math.round(percent));
    $('bar').firstElementChild.style.width = `${percent}%`;
    setTally('workTally', exporting ? [] : crawlTally(crawl));
    $('stop').hidden = exporting;
    if ($('stop').textContent !== 'Pausing…') $('stop').textContent = 'Pause';
    $('workNote').textContent = exporting ? 'This can take a while for large sites.' : 'Pages open in background tabs. You can keep browsing.';
    show('working');
    return;
  }

  const finished = status === 'done';
  $('pausedTitle').textContent = finished ? 'Ready to save' : 'Paused';
  $('pausedDetail').textContent = finished ? `${plural(done, 'page')} captured, but the ZIP was not saved.` : `${done.toLocaleString()} of ${plural(total, 'page')} saved`;
  $('pausedProblem').textContent = error ?? '';
  setTally('pausedTally', finished ? [] : crawlTally(crawl));
  $('resume').hidden = finished;
  $('finish').hidden = !done;
  $('finish').textContent = finished ? 'Save ZIP' : `Save ${plural(done, 'page')} now`;
  $('finish').classList.toggle('primary', finished);
  $('stop').textContent = 'Pause';
  $('stop').disabled = false;
  show('paused');
}

// Replaces the actions while asking, so only the question can be answered.
function askToDiscard(asking) {
  $('confirmDiscard').hidden = !asking;
  $('pausedActions').hidden = asking;
}

const list = (id) => $(id).value.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);

$('ready').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    if (mode() === 'site') {
      await send({
        type: 'START_CRAWL',
        options: { maxPages: Number($('maxPages').value), include: list('include'), exclude: list('exclude'), respectRobots: $('respectRobots').checked },
      });
    } else {
      showCapture({});
      await send({ type: 'START_CAPTURE', options: { exportMode: document.querySelector('[name="format"]:checked').value } });
    }
  } catch (error) {
    showResult('failed', 'Saving did not start', error.message);
  }
});

for (const input of document.querySelectorAll('[name="mode"]')) input.addEventListener('change', showReady);

$('redact').addEventListener('change', async () => {
  // Saving waits until the choice is stored, because captures read it from there.
  $('start').disabled = true;
  try {
    const { snapsiteOptions = {} } = await api.storage.sync.get(['snapsiteOptions']);
    await api.storage.sync.set({ snapsiteOptions: { ...snapsiteOptions, redact: $('redact').checked } });
  } catch (error) {
    $('redact').checked = !$('redact').checked;
    showResult('failed', 'The redaction setting was not changed', error.message);
  } finally {
    $('start').disabled = false;
  }
});

$('stop').addEventListener('click', async () => {
  if (crawl) {
    $('stop').disabled = true;
    $('stop').textContent = 'Pausing…';
    $('workNote').textContent = 'Finishing the pages that are open.';
    await send({ type: 'PAUSE_CRAWL' });
  } else {
    await send({ type: 'STOP_CAPTURE' });
    showReady();
  }
});

async function crawlAction(type) {
  try {
    await send({ type, id: crawl.id });
  } catch (error) {
    $('pausedProblem').textContent = error.message;
  }
}

$('resume').addEventListener('click', () => crawlAction('RESUME_CRAWL'));
$('finish').addEventListener('click', () => crawlAction('FINISH_CRAWL'));
$('discard').addEventListener('click', () => {
  $('confirmText').textContent = crawl.done ? `Delete ${plural(crawl.done, 'saved page')}? This can’t be undone.` : 'Delete this crawl?';
  askToDiscard(true);
  $('discardNo').focus();
});
$('discardNo').addEventListener('click', () => {
  askToDiscard(false);
  $('discard').focus();
});
$('discardYes').addEventListener('click', async () => {
  await crawlAction('DISCARD_CRAWL');
  showReady();
});

$('openDownloads').addEventListener('click', () => api.downloads.showDefaultFolder());
$('again').addEventListener('click', showReady);
$('openOptions').addEventListener('click', () => api.runtime.openOptionsPage());

api.runtime.onMessage.addListener((message) => {
  if (message.type === 'CRAWL_PROGRESS') showCrawl(message.crawl);
  if (message.type === 'CRAWL_COMPLETE') {
    crawl = null;
    showResult('saved', 'Site saved', 'The ZIP is in your downloads folder. Extract it, then open index.html.');
  }
  if (message.tabId !== undefined && message.tabId !== tab?.id) return;
  if (message.type === 'CAPTURE_STATUS') showCapture(message);
  if (message.type === 'CAPTURE_COMPLETE') showResult('saved', 'Page saved', 'It is in your downloads folder and opens without a connection.');
  if (message.type === 'CAPTURE_ERROR') {
    if (/^(done|paused)$/.test(crawl?.status)) $('pausedProblem').textContent = message.error;
    else {
      crawl = null;
      showResult('failed', 'Not saved', message.error);
    }
  }
});

setInterval(() => {
  const seconds = startedAt ? Math.max(0, Math.floor((Date.now() - startedAt) / 1000)) : 0;
  $('elapsed').textContent = startedAt ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : '';
}, 500);

(async () => {
  [tab] = await api.tabs.query({ active: true, currentWindow: true });
  const { snapsiteOptions = {} } = await api.storage.sync.get(['snapsiteOptions']);
  $('redact').checked = Boolean(snapsiteOptions.redact);
  const state = await send({ type: 'GET_STATE' });
  if (state.capture) showCapture(state.capture);
  else if (state.crawl) showCrawl(state.crawl);
  else showReady();
})();
