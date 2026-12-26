// Popup script for SnapSite 2.1
// Cross-browser compatibility
const browserAPI = typeof browser !== 'undefined' ? browser : chrome;
console.log('[SnapSite Popup] Loaded (v2.1)');

// DOM elements
const statusEl = document.getElementById('status');
const startBtn = document.getElementById('startBtn');
const stopBtn = document.getElementById('stopBtn');
const barEl = document.getElementById('bar');
const pctEl = document.getElementById('pct');
const countMetaEl = document.getElementById('countMeta');
const elapsedMetaEl = document.getElementById('elapsedMeta');
const openOptionsLink = document.getElementById('openOptionsLink');
const singleModeBtn = document.getElementById('singleModeBtn');
const crawlModeBtn = document.getElementById('crawlModeBtn');
const crawlOptions = document.getElementById('crawlOptions');
const maxPagesInput = document.getElementById('maxPages');
const singleOptions = document.getElementById('singleOptions');
const exportModeSelect = document.getElementById('exportMode');

// State
let captureMode = 'single';
let startedAt = null;
let isCapturing = false;

// Utilities
function setStatus(text) {
  if (statusEl) statusEl.textContent = text;
}

function fmtTime(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

// Each phase gets a floor percentage so the bar visibly advances between
// phases even if a specific phase never reports granular progress. Download
// phase spans a range (its progress scales within that range).
const PHASE_RANGE = {
  starting:    [5,  10],
  scrolling:   [10, 20],
  collecting:  [20, 30],
  fetchingCss: [30, 45],
  downloading: [45, 90],
  processing:  [90, 94],
  zipping:     [94, 98],
  saving:      [98, 99]
};

let currentPhase = null;
let lastPct = 0;

function setProgress(done, total, phase) {
  total = Math.max(1, Number(total) || 1);
  done = Math.max(0, Math.min(total, Number(done) || 0));
  const ratio = done / total;
  const effectivePhase = phase || currentPhase;

  let pct;
  if (effectivePhase && PHASE_RANGE[effectivePhase]) {
    const [lo, hi] = PHASE_RANGE[effectivePhase];
    pct = Math.round(lo + (hi - lo) * ratio);
  } else {
    pct = Math.floor(ratio * 100);
  }

  // Never go backwards during a capture — visually confusing.
  if (isCapturing && pct < lastPct) pct = lastPct;
  lastPct = pct;

  if (barEl) barEl.style.width = Math.min(99, pct) + '%';
  if (pctEl) pctEl.textContent = pct + '%';
  if (countMetaEl) {
    if (effectivePhase === 'downloading') countMetaEl.textContent = `${done}/${total} assets`;
    else if (effectivePhase === 'fetchingCss') countMetaEl.textContent = `${done}/${total} CSS`;
    else countMetaEl.textContent = done > 0 ? `${done} assets` : '';
  }

  const elapsed = startedAt ? Date.now() - startedAt : 0;
  if (elapsedMetaEl) elapsedMetaEl.textContent = fmtTime(elapsed);
}

function setPhase(phase) {
  currentPhase = phase;
  // Re-run progress with current knowledge so the bar jumps to the new floor.
  if (PHASE_RANGE[phase]) {
    const [lo] = PHASE_RANGE[phase];
    if (lo > lastPct) {
      lastPct = lo;
      if (barEl) barEl.style.width = lo + '%';
      if (pctEl) pctEl.textContent = lo + '%';
    }
  }
}

function resetProgress() {
  currentPhase = null;
  lastPct = 0;
  setProgress(0, 1);
  startedAt = null;
}

let elapsedTimer = null;
function startElapsedTicker() {
  stopElapsedTicker();
  elapsedTimer = setInterval(() => {
    if (!startedAt || !elapsedMetaEl) return;
    elapsedMetaEl.textContent = fmtTime(Date.now() - startedAt);
  }, 500);
}
function stopElapsedTicker() {
  if (elapsedTimer) {
    clearInterval(elapsedTimer);
    elapsedTimer = null;
  }
}

function showCapturingState() {
  isCapturing = true;
  startBtn.classList.add('hidden');
  stopBtn.classList.remove('hidden');
  stopBtn.classList.add('capturing');
  document.querySelector('.progress-bar')?.classList.add('capturing');
  startElapsedTicker();
}

function showReadyState() {
  isCapturing = false;
  startBtn.classList.remove('hidden');
  stopBtn.classList.add('hidden');
  stopBtn.classList.remove('capturing');
  document.querySelector('.progress-bar')?.classList.remove('capturing');
  stopElapsedTicker();
}

// Mode selection
function setModeUI(mode) {
  captureMode = mode;

  [singleModeBtn, crawlModeBtn].forEach(btn => {
    if (btn) {
      btn.classList.remove('selected');
      btn.setAttribute('aria-pressed', 'false');
    }
  });

  if (mode === 'single' && singleModeBtn) {
    singleModeBtn.classList.add('selected');
    singleModeBtn.setAttribute('aria-pressed', 'true');
    crawlOptions?.classList.add('hidden');
    singleOptions?.classList.remove('hidden');
  } else if (mode === 'crawl' && crawlModeBtn) {
    crawlModeBtn.classList.add('selected');
    crawlModeBtn.setAttribute('aria-pressed', 'true');
    crawlOptions?.classList.remove('hidden');
    singleOptions?.classList.add('hidden');
  }
}

if (singleModeBtn) {
  singleModeBtn.addEventListener('click', () => {
    if (!isCapturing) {
      setModeUI('single');
      setStatus('Ready to capture');
    }
  });
}

if (crawlModeBtn) {
  crawlModeBtn.addEventListener('click', () => {
    if (!isCapturing) {
      setModeUI('crawl');
      setStatus('Ready to crawl site');
    }
  });
}

// Start capture
if (startBtn) {
  startBtn.addEventListener('click', async () => {
    if (isCapturing) return;

    try {
      const [tab] = await browserAPI.tabs.query({ active: true, currentWindow: true });

      if (!tab) throw new Error('No active tab');
      if (tab.url.startsWith('chrome://') || tab.url.startsWith('edge://') ||
          tab.url.startsWith('about:') || !tab.url.startsWith('http')) {
        throw new Error('Cannot capture this page');
      }

      startedAt = Date.now();
      showCapturingState();

      if (captureMode === 'crawl') {
        const maxPages = parseInt(maxPagesInput?.value) || 10;
        setStatus(`Starting crawl (max ${maxPages} pages)...`);
        setProgress(5, 100);

        const response = await browserAPI.runtime.sendMessage({
          type: 'START_CRAWL',
          tabId: tab.id,
          options: { maxPages, crawlDelay: 500 }
        });

        if (response && !response.success) {
          throw new Error(response.error || 'Failed to start crawl');
        }
      } else {
        const exportMode = exportModeSelect?.value || 'zip';
        setStatus(exportMode === 'singleHtml' ? 'Starting single-file capture...' : 'Starting capture...');
        setProgress(10, 100);

        const response = await browserAPI.runtime.sendMessage({
          type: 'START_CAPTURE',
          tabId: tab.id,
          options: { exportMode }
        });

        if (response && !response.success) {
          throw new Error(response.error || 'Failed to start capture');
        }
      }
    } catch (error) {
      console.error('[SnapSite] Error:', error);
      // "Capture already in progress" isn't really an error — it means another
      // popup/tab already kicked this off. Stay in capturing state so the user
      // can Stop it, and let GET_CAPTURE_STATE hydrate the progress.
      if (/already in progress/i.test(error.message || '')) {
        setStatus('Capture already running — stop or wait for it to finish');
        // Keep capturing UI — don't reset.
        return;
      }
      setStatus('Error: ' + error.message);
      resetProgress();
      showReadyState();
    }
  });
}

// Stop capture
if (stopBtn) {
  stopBtn.addEventListener('click', async () => {
    setStatus('Stopping…');
    const [tab] = await browserAPI.tabs.query({ active: true, currentWindow: true });
    browserAPI.runtime.sendMessage({
      type: captureMode === 'crawl' ? 'STOP_CRAWL' : 'STOP_CAPTURE',
      tabId: tab?.id
    });
    // Proactively reset UI — the background will also confirm via CAPTURE_ERROR.
    setTimeout(() => {
      if (isCapturing) {
        showReadyState();
        setStatus('Stopped');
      }
    }, 1000);
  });
}

// Open settings
if (openOptionsLink) {
  openOptionsLink.addEventListener('click', (e) => {
    e.preventDefault();
    browserAPI.windows.create({
      url: browserAPI.runtime.getURL('src/options.html'),
      type: 'popup',
      width: 720,
      height: 700
    });
  });
}

// Message handler
browserAPI.runtime.onMessage.addListener((message, sender, sendResponse) => {
  console.log('[SnapSite Popup] Message:', message.type);

  switch (message.type) {
    case 'CAPTURE_STATUS': {
      const phaseLabel = {
        starting: 'Starting',
        scrolling: 'Scrolling',
        collecting: 'Collecting',
        fetchingCss: 'Fetching CSS',
        downloading: 'Downloading',
        processing: 'Processing',
        zipping: 'Zipping',
        saving: 'Saving'
      }[message.phase];
      const text = phaseLabel ? `${phaseLabel} — ${message.status || ''}` : (message.status || 'Processing...');
      setStatus(text.trim());
      if (message.phase) setPhase(message.phase);
      if (message.progress) {
        setProgress(message.progress.done, message.progress.total, message.phase);
      } else if (message.phase) {
        // Phase change with no explicit progress — re-render at new baseline.
        setProgress(0, 1, message.phase);
      }
      break;
    }

    case 'CRAWL_PROGRESS':
      setStatus(`Crawling ${message.current}/${message.total} pages`);
      // Crawl has its own semantics — use straight percentage, not phase baseline.
      currentPhase = null;
      if (barEl) {
        const pct = Math.floor((message.current / Math.max(1, message.total)) * 100);
        lastPct = pct;
        barEl.style.width = Math.min(99, pct) + '%';
        if (pctEl) pctEl.textContent = pct + '%';
      }
      if (countMetaEl) countMetaEl.textContent = `${message.current}/${message.total} pages`;
      break;

    case 'CRAWL_COMPLETE':
      setStatus(`Done! ${message.pageCount} pages captured`);
      setProgress(100, 100);
      showReadyState();
      break;

    case 'CAPTURE_COMPLETE':
    case 'DOWNLOAD_SUCCESS':
      setStatus('Download complete!');
      setProgress(100, 100);
      showReadyState();
      break;

    case 'CAPTURE_ERROR':
      setStatus('Error: ' + (message.error || 'Unknown'));
      resetProgress();
      showReadyState();
      break;

    case 'MEMORY_WARNING':
      setStatus(`Warning: High memory (${message.percent}%)`);
      break;
  }

  sendResponse({ received: true });
  return true;
});

// Initialize — also query background for in-flight capture so reopening
// the popup during a running capture shows the Stop button + live progress
// instead of resetting to Start.
resetProgress();
setModeUI('single');
setStatus('Ready to capture');

(async function restoreState() {
  try {
    const [tab] = await browserAPI.tabs.query({ active: true, currentWindow: true });
    if (!tab) return;
    const state = await browserAPI.runtime.sendMessage({ type: 'GET_CAPTURE_STATE', tabId: tab.id });
    if (!state || !state.isCapturing) return;

    // Rebuild UI as if we'd been running
    if (state.mode === 'crawl') setModeUI('crawl');
    else setModeUI('single');

    startedAt = state.status?.startedAt || Date.now();
    showCapturingState();

    if (state.crawl) {
      setStatus(`Crawling: ${state.crawl.current}/${state.crawl.total} pages`);
      setProgress(state.crawl.current, state.crawl.total);
      if (countMetaEl) countMetaEl.textContent = `${state.crawl.current}/${state.crawl.total} pages`;
    } else if (state.status) {
      const phaseLabel = {
        starting: 'Starting', scrolling: 'Scrolling', collecting: 'Collecting',
        fetchingCss: 'Fetching CSS', downloading: 'Downloading',
        processing: 'Processing', zipping: 'Zipping', saving: 'Saving'
      }[state.status.phase] || '';
      const text = phaseLabel ? `${phaseLabel} — ${state.status.status || ''}` : (state.status.status || 'Working…');
      setStatus(text.trim());
      if (state.status.phase) setPhase(state.status.phase);
      if (state.status.done != null && state.status.total != null) {
        setProgress(state.status.done, state.status.total, state.status.phase);
      } else if (state.status.phase) {
        setProgress(0, 1, state.status.phase);
      }
    } else {
      setStatus('Capture in progress…');
    }
  } catch (e) {
    // If the background has no record, just stay in ready state.
  }
})();
