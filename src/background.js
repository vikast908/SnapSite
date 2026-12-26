// SnapSite 2.0 Background Script with Multi-Page Crawling Support
// Cross-browser compatibility: Use browser.* if available (Firefox), otherwise use chrome.*
import { defaults } from './defaults.js';

const browserAPI = typeof browser !== 'undefined' ? browser : chrome;
console.log('[SnapSite BG] Background script loaded (v2.0)');

// Merge defaults with any user overrides from storage. Runs lazily so each
// capture picks up the latest settings without requiring a reload.
async function getEffectiveConfig() {
  try {
    const stored = await browserAPI.storage.sync.get(['snapsiteOptions']);
    const overrides = stored?.snapsiteOptions || {};
    return { ...defaults, ...overrides };
  } catch {
    return { ...defaults };
  }
}

// Track which tabs are currently capturing to prevent duplicate injections
const capturingTabs = new Set();

// Per-tab capture options (export mode, etc.) staged between message and injection
const capturingOptions = new Map();

// Latest status snapshot per tab — lets a reopened popup restore its UI
// without asking the content script (which may be busy). Keep it small.
const captureStatus = new Map(); // tabId -> { phase, status, done, total, startedAt, mode }

function recordStatus(tabId, patch) {
  if (!tabId) return;
  const cur = captureStatus.get(tabId) || {};
  captureStatus.set(tabId, { ...cur, ...patch, updatedAt: Date.now() });
}

function clearStatus(tabId) {
  if (tabId) captureStatus.delete(tabId);
}

// ==================== CRAWL STATE MANAGEMENT (v2.0) ====================

const crawlState = {
  isRunning: false,
  queue: [],              // URLs to crawl
  visited: new Set(),     // Already crawled URLs
  pages: [],              // Captured page data [{url, html, title}]
  assets: new Map(),      // hash -> {blob, filename} for deduplication
  assetUrlToHash: new Map(), // url -> hash mapping
  baseDomain: null,
  denylist: [],
  bytes: 0,               // size of the pages and shared assets so far
  maxPages: 100,
  currentTabId: null,
  startTime: null,
  crawlDelay: 500,        // ms between page captures
  pageCount: 0
};

// Pages of a crawl that ended with the browser or the worker. Runs before any crawl can start.
const leftoversRemoved = browserAPI.storage.local.get(null).then((stored) => {
  const keys = Object.keys(stored).filter((key) => key.startsWith('snapsite_crawl_page_'));
  return browserAPI.storage.local.remove(keys);
}).catch((error) => console.warn('[SnapSite BG] Could not remove old crawl pages:', error.message));

function resetCrawlState() {
  // Best-effort cleanup of streamed page HTML in chrome.storage.local.
  // Fire-and-forget: the reset itself is synchronous, but unused keys
  // don't hurt correctness on the next crawl.
  const stragglers = crawlState.pages.map(p => p.storageKey).filter(Boolean);
  if (stragglers.length > 0) {
    browserAPI.storage.local.remove(stragglers).catch(() => {});
  }

  if (crawlState.currentTabId) clearStatus(crawlState.currentTabId);

  crawlState.isRunning = false;
  crawlState.queue = [];
  crawlState.visited.clear();
  crawlState.pages = [];
  crawlState.assets.clear();
  crawlState.assetUrlToHash.clear();
  crawlState.baseDomain = null;
  crawlState.bytes = 0;
  crawlState.currentTabId = null;
  crawlState.startTime = null;
  crawlState.pageCount = 0;
}

// ==================== MESSAGE HANDLING ====================

browserAPI.runtime.onMessage.addListener((message, sender, sendResponse) => {
  console.log('[SnapSite BG] Received message:', message.type);

  switch (message.type) {
    case 'START_CAPTURE':
      if (message.options) capturingOptions.set(message.tabId, message.options);
      recordStatus(message.tabId, {
        mode: 'single',
        phase: 'starting',
        status: 'Starting capture…',
        done: 0,
        total: 100,
        startedAt: Date.now()
      });
      handleStartCapture(message.tabId, sendResponse);
      return true; // Keep message channel open for async response

    case 'START_CRAWL':
      recordStatus(message.tabId, {
        mode: 'crawl',
        phase: 'starting',
        status: 'Starting crawl…',
        done: 0,
        total: message.options?.maxPages || 100,
        startedAt: Date.now()
      });
      handleStartCrawl(message.tabId, message.options, sendResponse);
      return true;

    case 'STOP_CRAWL':
      handleStopCrawl(sendResponse);
      return true;

    case 'STOP_CAPTURE':
      // We can't interrupt the content script IIFE cleanly, but we can clear
      // the tracking state and tell the popup to reset. The content script
      // will finish its current operation (download/zip) and exit on its own.
      if (message.tabId) {
        capturingTabs.delete(message.tabId);
        clearStatus(message.tabId);
      }
      browserAPI.runtime.sendMessage({ type: 'CAPTURE_ERROR', error: 'Capture stopped by user' }).catch(() => {});
      if (sendResponse) sendResponse({ success: true });
      return true;

    case 'GET_CAPTURE_STATE':
      // Popup calls this on open to restore its UI. Return any known state
      // for the active tab, plus a global crawl flag.
      handleGetCaptureState(message.tabId, sendResponse);
      return true;

    case 'PAGE_CAPTURED':
      handlePageCaptured(message.pageData, message.links, sender);
      break;

    case 'ASSET_REGISTER':
      handleAssetRegister(message.url, message.hash, message.data, sendResponse);
      return true;

    case 'ASSET_CHECK':
      handleAssetCheck(message.hash, sendResponse);
      return true;

    case 'DOWNLOAD_ZIP':
      handleDownloadZip(message.data);
      break;

    case 'FETCH_ASSET':
      handleFetchAsset(message.url, sendResponse, sender);
      return true;

    case 'CAPTURE_STATUS':
      // Cache latest status so a popup reopen can recover the UI.
      // Important: only overwrite done/total when the message explicitly provides them —
      // otherwise a phase-change message (which carries no progress) would reset the bar.
      if (sender?.tab?.id) {
        const patch = {
          phase: message.phase || (captureStatus.get(sender.tab.id)?.phase),
          status: message.status
        };
        if (message.progress?.done != null) patch.done = message.progress.done;
        if (message.progress?.total != null) patch.total = message.progress.total;
        recordStatus(sender.tab.id, patch);
      }
      break;

    case 'CAPTURE_COMPLETE':
    case 'CAPTURE_ERROR':
      if (sender.tab) {
        capturingTabs.delete(sender.tab.id);
        clearStatus(sender.tab.id);
      }
      break;

    default:
      console.log('[SnapSite BG] Unknown message type:', message.type);
  }

  return false;
});

function handleGetCaptureState(tabId, sendResponse) {
  const singleStatus = captureStatus.get(tabId);
  const isSingleCapturing = capturingTabs.has(tabId);
  const isCrawlRunning = crawlState.isRunning && crawlState.currentTabId === tabId;

  sendResponse({
    isCapturing: isSingleCapturing || isCrawlRunning,
    mode: isCrawlRunning ? 'crawl' : (singleStatus?.mode || null),
    status: singleStatus || null,
    crawl: isCrawlRunning ? {
      current: crawlState.pageCount,
      total: crawlState.maxPages,
      baseDomain: crawlState.baseDomain
    } : null
  });
}

// ==================== SINGLE PAGE CAPTURE ====================

async function handleStartCapture(tabId, sendResponse) {
  console.log('[SnapSite BG] Starting single-page capture for tab:', tabId);

  // Check if this tab is already capturing
  if (capturingTabs.has(tabId)) {
    console.warn('[SnapSite BG] Capture already in progress for tab:', tabId);
    sendResponse({ success: false, error: 'Capture already in progress for this tab' });
    return;
  }

  // Mark this tab as capturing
  capturingTabs.add(tabId);

  // Set a timeout to automatically clear this tab after 5 minutes
  setTimeout(() => {
    if (capturingTabs.has(tabId)) {
      console.warn('[SnapSite BG] Capture timeout for tab:', tabId, '- clearing...');
      capturingTabs.delete(tabId);
    }
  }, 5 * 60 * 1000);

  try {
    const config = await getEffectiveConfig();
    const exportMode = capturingOptions.get(tabId)?.exportMode || 'zip';
    capturingOptions.delete(tabId);

    // First, inject JSZip
    await browserAPI.scripting.executeScript({
      target: { tabId: tabId },
      files: ['src/vendor/jszip.min.js']
    });
    console.log('[SnapSite BG] JSZip injected successfully');

    // Small delay to ensure JSZip is fully loaded
    await new Promise(resolve => setTimeout(resolve, 100));

    // Inject browser polyfill for cross-browser compatibility
    await browserAPI.scripting.executeScript({
      target: { tabId: tabId },
      files: ['src/sanitize.js']
    });

    // Publish config + export mode to the page before content.js loads
    await browserAPI.scripting.executeScript({
      target: { tabId: tabId },
      func: (cfg, mode) => {
        window.__SNAPSITE_CONFIG__ = cfg;
        window.__SNAPSITE_EXPORT_MODE__ = mode;
      },
      args: [config, exportMode]
    });

    // Then inject content script
    await browserAPI.scripting.executeScript({
      target: { tabId: tabId },
      files: ['src/content.js']
    });

    console.log('[SnapSite BG] Content scripts injected successfully');
    sendResponse({ success: true });
  } catch (error) {
    console.error('[SnapSite BG] Failed to inject scripts:', error);
    capturingTabs.delete(tabId);
    sendResponse({ success: false, error: error.message });

    browserAPI.runtime.sendMessage({
      type: 'CAPTURE_ERROR',
      error: error.message
    }).catch(() => {});
  }
}

// ==================== FETCH ASSET (Background has more permissions) ====================

// Chunked base64 encoding — avoids stack overflow from spreading large Uint8Arrays as function args.
function arrayBufferToBase64(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

function isSameOrigin(targetUrl, senderUrl) {
  try {
    return new URL(targetUrl).origin === new URL(senderUrl).origin;
  } catch {
    return false;
  }
}

async function handleFetchAsset(url, sendResponse, sender) {
  console.log('[SnapSite BG] Fetching asset:', url.substring(0, 60) + '...');

  try {
    // Only send cookies to same-origin as the initiating tab — avoids leaking
    // auth to 3rd-party CDNs and analytics while still authenticating first-party assets.
    const senderUrl = sender?.tab?.url || sender?.url || '';
    const credentials = senderUrl && isSameOrigin(url, senderUrl) ? 'include' : 'omit';

    const response = await fetch(url, {
      mode: 'cors',
      credentials,
      cache: 'force-cache',
      signal: AbortSignal.timeout(defaults.requestTimeoutMs)
    });

    if (!response.ok) {
      sendResponse({ success: false, error: `HTTP ${response.status}` });
      return;
    }

    const blob = await response.blob();
    const arrayBuffer = await blob.arrayBuffer();
    const base64 = arrayBufferToBase64(arrayBuffer);

    sendResponse({
      success: true,
      data: base64,
      mimeType: blob.type,
      size: blob.size
    });
  } catch (error) {
    console.warn('[SnapSite BG] Failed to fetch asset:', error.message);
    sendResponse({ success: false, error: error.message });
  }
}

// ==================== MULTI-PAGE CRAWL (v2.0) ====================

async function handleStartCrawl(tabId, options, sendResponse) {
  console.log('[SnapSite BG] Starting crawl for tab:', tabId, 'options:', options);

  if (crawlState.isRunning) {
    sendResponse({ success: false, error: 'Crawl already in progress' });
    return;
  }

  try {
    await leftoversRemoved;
    // Get the current tab URL
    const tab = await browserAPI.tabs.get(tabId);
    const startUrl = tab.url;
    const urlObj = new URL(startUrl);

    const denylist = compileDenylist((await getEffectiveConfig()).denylist);
    if (denylist.some((pattern) => pattern.test(normalizeUrl(startUrl)))) {
      throw new Error('This page matches a blocked pattern in Settings.');
    }

    // Reset and initialize crawl state
    resetCrawlState();
    crawlState.isRunning = true;
    crawlState.baseDomain = urlObj.hostname;
    crawlState.maxPages = options.maxPages || 100;
    crawlState.currentTabId = tabId;
    crawlState.startTime = Date.now();
    crawlState.crawlDelay = options.crawlDelay || 500;
    crawlState.denylist = denylist;

    // Add starting URL to queue
    const normalizedStart = normalizeUrl(startUrl);
    crawlState.queue.push(normalizedStart);

    console.log('[SnapSite BG] Crawl initialized:', {
      baseDomain: crawlState.baseDomain,
      maxPages: crawlState.maxPages,
      startUrl: normalizedStart
    });

    sendResponse({ success: true });

    // Start crawling
    await processNextPage();

  } catch (error) {
    console.error('[SnapSite BG] Failed to start crawl:', error);
    resetCrawlState();
    sendResponse({ success: false, error: error.message });
  }
}

function handleStopCrawl(sendResponse) {
  console.log('[SnapSite BG] Stopping crawl...');

  if (crawlState.isRunning) {
    crawlState.isRunning = false;

    // If we have pages, generate the ZIP
    if (crawlState.pages.length > 0) {
      generateCrawlZip().then(() => {
        resetCrawlState();
        if (sendResponse) sendResponse({ success: true, pagesCaptured: crawlState.pages.length });
      });
    } else {
      resetCrawlState();
      if (sendResponse) sendResponse({ success: true, pagesCaptured: 0 });
    }
  } else {
    if (sendResponse) sendResponse({ success: false, error: 'No crawl in progress' });
  }
}

async function processNextPage() {
  if (!crawlState.isRunning) {
    console.log('[SnapSite BG] Crawl stopped');
    return;
  }

  // Check if we've reached the max pages
  if (crawlState.pageCount >= crawlState.maxPages) {
    console.log('[SnapSite BG] Reached max pages limit:', crawlState.maxPages);
    await finishCrawl();
    return;
  }

  // Get next URL from queue
  let nextUrl = null;
  while (crawlState.queue.length > 0 && !nextUrl) {
    const candidate = crawlState.queue.shift();
    if (!crawlState.visited.has(candidate)) {
      nextUrl = candidate;
    }
  }

  if (!nextUrl) {
    console.log('[SnapSite BG] No more URLs to crawl');
    await finishCrawl();
    return;
  }

  // Mark as visited
  crawlState.visited.add(nextUrl);
  crawlState.pageCount++;

  console.log(`[SnapSite BG] Crawling page ${crawlState.pageCount}/${crawlState.maxPages}: ${nextUrl}`);

  // Update popup with progress + cache so reopened popups can restore UI
  const crawlTotal = Math.min(crawlState.maxPages, crawlState.queue.length + crawlState.pageCount);
  recordStatus(crawlState.currentTabId, {
    mode: 'crawl',
    phase: 'crawling',
    status: `Crawling ${crawlState.pageCount}/${crawlTotal}: ${nextUrl}`,
    done: crawlState.pageCount,
    total: crawlTotal
  });
  browserAPI.runtime.sendMessage({
    type: 'CRAWL_PROGRESS',
    current: crawlState.pageCount,
    total: crawlTotal,
    url: nextUrl
  }).catch(() => {});

  try {
    // Navigate to the URL
    await browserAPI.tabs.update(crawlState.currentTabId, { url: nextUrl });

    // Wait for page to load
    await waitForPageLoad(crawlState.currentTabId);

    // Add a small delay for dynamic content
    await new Promise(r => setTimeout(r, crawlState.crawlDelay));

    // Inject scripts for crawl mode capture
    await injectCrawlScripts(crawlState.currentTabId, crawlState.baseDomain);

  } catch (error) {
    console.error('[SnapSite BG] Error processing page:', nextUrl, error);

    // Continue to next page on error
    await new Promise(r => setTimeout(r, 500));
    await processNextPage();
  }
}

async function waitForPageLoad(tabId, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const startTime = Date.now();

    const checkComplete = async () => {
      try {
        const tab = await browserAPI.tabs.get(tabId);
        if (tab.status === 'complete') {
          resolve();
        } else if (Date.now() - startTime > timeoutMs) {
          resolve(); // Timeout, but continue anyway
        } else {
          setTimeout(checkComplete, 200);
        }
      } catch (e) {
        reject(e);
      }
    };

    checkComplete();
  });
}

async function injectCrawlScripts(tabId, baseDomain) {
  try {
    const config = await getEffectiveConfig();
    config.maxZipMB = Math.max(0, config.maxZipMB - crawlState.bytes / (1024 * 1024));

    // Pass the set of URLs already downloaded on prior pages so content.js
    // can skip re-downloading shared assets (logos, CSS, fonts, bundles).
    // We only need URL → filename; the blob itself lives in crawlState.assets
    // and gets written to the final ZIP's assets/ folder at the end.
    const knownAssets = {};
    for (const [url, hash] of crawlState.assetUrlToHash) {
      const asset = crawlState.assets.get(hash);
      if (asset) knownAssets[url] = { filename: asset.filename };
    }

    // Set crawl mode variables + config + known-assets map
    await browserAPI.scripting.executeScript({
      target: { tabId: tabId },
      func: (domain, cfg, known) => {
        window.__SNAPSITE_CRAWL_MODE__ = true;
        window.__SNAPSITE_CRAWL_DOMAIN__ = domain;
        window.__SNAPSITE_CONFIG__ = cfg;
        window.__SNAPSITE_CRAWL_KNOWN_ASSETS__ = known;
      },
      args: [baseDomain, config, knownAssets]
    });

    // Inject JSZip (still needed for individual page processing)
    await browserAPI.scripting.executeScript({
      target: { tabId: tabId },
      files: ['src/vendor/jszip.min.js']
    });

    await new Promise(r => setTimeout(r, 100));

    // Inject browser polyfill for cross-browser compatibility
    await browserAPI.scripting.executeScript({
      target: { tabId: tabId },
      files: ['src/sanitize.js']
    });

    // Inject content script
    await browserAPI.scripting.executeScript({
      target: { tabId: tabId },
      files: ['src/content.js']
    });

    console.log('[SnapSite BG] Crawl scripts injected for tab:', tabId);
  } catch (error) {
    console.error('[SnapSite BG] Failed to inject crawl scripts:', error);
    throw error;
  }
}

async function handlePageCaptured(pageData, links, sender) {
  if (!crawlState.isRunning) return;

  const { maxZipMB } = await getEffectiveConfig();
  crawlState.bytes += pageData.html.length;
  if (crawlState.bytes > maxZipMB * 1024 * 1024) {
    console.warn('[SnapSite BG] Size limit reached, finishing without this page');
    await finishCrawl();
    return;
  }

  console.log('[SnapSite BG] Page captured:', pageData.url, 'with', links?.length || 0, 'links');

  // Stream the page HTML to chrome.storage.local so the service worker doesn't
  // have to hold every page's full HTML in RAM. Only light metadata stays in-memory.
  let storageKey = null;
  let htmlFallback = null;
  try {
    const key = `snapsite_crawl_page_${crawlState.pageCount - 1}_${Date.now()}`;
    await browserAPI.storage.local.set({ [key]: pageData.html });
    storageKey = key;
  } catch (e) {
    console.warn('[SnapSite BG] Failed to persist page to storage, keeping in memory:', e?.message);
    htmlFallback = pageData.html;
  }

  crawlState.pages.push({
    url: pageData.url,
    title: pageData.title,
    storageKey,
    htmlFallback,
    assets: pageData.assets || []
  });

  // Add new links to queue (filtered to same domain)
  if (links && Array.isArray(links)) {
    for (const link of links) {
      const normalized = normalizeUrl(link);
      if (crawlState.denylist.some((pattern) => pattern.test(normalized))) continue;
      if (!crawlState.visited.has(normalized) && !crawlState.queue.includes(normalized)) {
        // Verify same domain
        try {
          const linkUrl = new URL(normalized);
          if (linkUrl.hostname === crawlState.baseDomain ||
              linkUrl.hostname.endsWith('.' + crawlState.baseDomain)) {
            crawlState.queue.push(normalized);
          }
        } catch (e) {}
      }
    }
  }

  console.log('[SnapSite BG] Queue size:', crawlState.queue.length, 'Visited:', crawlState.visited.size);

  // Process next page
  setTimeout(() => processNextPage(), 100);
}

function handleAssetRegister(url, hash, data, sendResponse) {
  if (hash && !crawlState.assets.has(hash)) {
    // Blobs can't cross runtime.sendMessage boundaries; content.js sends base64
    // and we reconstruct the blob at ZIP-generation time.
    crawlState.bytes += (data.base64?.length || 0) * 0.75;
    crawlState.assets.set(hash, {
      filename: data.filename,
      base64: data.base64 || null,
      mimeType: data.mimeType || 'application/octet-stream'
    });
  }
  if (url && hash) {
    crawlState.assetUrlToHash.set(url, hash);
  }
  sendResponse({ success: true, filename: crawlState.assets.get(hash)?.filename });
}

function handleAssetCheck(hash, sendResponse) {
  const exists = crawlState.assets.has(hash);
  sendResponse({ exists: exists });
}

async function finishCrawl() {
  console.log('[SnapSite BG] Finishing crawl with', crawlState.pages.length, 'pages');

  crawlState.isRunning = false;

  if (crawlState.pages.length > 0) {
    await generateCrawlZip();
  }

  // Send completion message
  browserAPI.runtime.sendMessage({
    type: 'CRAWL_COMPLETE',
    pageCount: crawlState.pages.length,
    duration: Date.now() - crawlState.startTime
  }).catch(() => {});

  resetCrawlState();
}

async function generateCrawlZip() {
  console.log('[SnapSite BG] Generating crawl ZIP...');

  browserAPI.runtime.sendMessage({
    type: 'CAPTURE_STATUS',
    status: `Generating ZIP with ${crawlState.pages.length} pages...`
  }).catch(() => {});

  try {
    // Rehydrate pages from chrome.storage.local (where handlePageCaptured
    // streamed each HTML). This is the first point we need the full text of
    // every page, so keeping it out of RAM until now bounds service-worker memory.
    const pageMetas = crawlState.pages;
    const storageKeys = pageMetas.map(p => p.storageKey).filter(Boolean);
    let storedHtml = {};
    if (storageKeys.length > 0) {
      try {
        storedHtml = await browserAPI.storage.local.get(storageKeys);
      } catch (e) {
        console.warn('[SnapSite BG] Failed to read page HTML from storage:', e?.message);
      }
    }

    const pages = pageMetas.map(meta => ({
      url: meta.url,
      title: meta.title,
      html: (meta.storageKey && storedHtml[meta.storageKey]) || meta.htmlFallback || ''
    }));

    const hostname = crawlState.baseDomain.replace(/[^a-z0-9]/gi, '-');
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, -5);
    const filename = `${hostname}-crawl-${pages.length}pages-${timestamp}.zip`;

    // Generate index with links to all pages
    let indexHtml = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Crawl: ${crawlState.baseDomain}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 800px; margin: 40px auto; padding: 20px; }
    h1 { color: #333; }
    .page-list { list-style: none; padding: 0; }
    .page-list li { padding: 10px; border-bottom: 1px solid #eee; }
    .page-list a { color: #0066cc; text-decoration: none; }
    .page-list a:hover { text-decoration: underline; }
    .meta { color: #666; font-size: 14px; margin-top: 20px; }
  </style>
</head>
<body>
  <h1>Captured Site: ${crawlState.baseDomain}</h1>
  <p>Captured ${pages.length} pages on ${new Date().toLocaleString()}</p>
  <h2>Pages</h2>
  <ul class="page-list">
`;

    pages.forEach((page, index) => {
      const pageFilename = index === 0 ? 'page-0.html' : `page-${index}.html`;
      indexHtml += `    <li><a href="${pageFilename}">${page.title || page.url}</a><br><small>${page.url}</small></li>\n`;
    });

    indexHtml += `  </ul>
  <div class="meta">
    <p>Generated by SnapSite 2.0</p>
    <p>Crawl duration: ${Math.round((Date.now() - crawlState.startTime) / 1000)}s</p>
  </div>
</body>
</html>`;

    // Send the ZIP data to a content script for generation
    // Since background service workers have limited blob handling,
    // we'll use a different approach - inject into current tab

    // Serialize the shared assets map (accumulated from all pages) for transport
    // into the page context where JSZip runs. We pass base64 so the strings survive
    // the structured-clone boundary — blobs would not.
    const sharedAssets = [];
    for (const [hash, asset] of crawlState.assets) {
      if (asset && asset.base64 && asset.filename) {
        sharedAssets.push({
          filename: asset.filename,
          base64: asset.base64,
          mimeType: asset.mimeType
        });
      }
    }
    console.log(`[SnapSite BG] Including ${sharedAssets.length} shared assets in crawl ZIP`);

    // Make sure JSZip is loaded in the target tab before we try to use it.
    try {
      await browserAPI.scripting.executeScript({
        target: { tabId: crawlState.currentTabId },
        files: ['src/vendor/jszip.min.js']
      });
    } catch (e) {
      console.warn('[SnapSite BG] Failed to re-inject JSZip, proceeding:', e?.message);
    }

    await browserAPI.scripting.executeScript({
      target: { tabId: crawlState.currentTabId },
      func: async (pagesData, indexContent, zipFilename, assets) => {
        // Create ZIP using JSZip (should already be loaded)
        if (!window.JSZip) {
          console.error('[SnapSite] JSZip not available for ZIP generation');
          return;
        }

        const zip = new JSZip();

        // Add index
        zip.file('index.html', indexContent);

        // Add each page
        pagesData.forEach((page, index) => {
          zip.file(`page-${index}.html`, page.html);
        });

        // Add shared assets folder (deduplicated across all crawled pages)
        if (assets && assets.length > 0) {
          const assetsFolder = zip.folder('assets');
          const used = new Set();
          for (const a of assets) {
            // Avoid filename collisions if two assets hashed the same filename
            let name = a.filename;
            let i = 1;
            while (used.has(name)) name = `${i++}-${a.filename}`;
            used.add(name);
            assetsFolder.file(name, a.base64, { base64: true });
          }
        }

        // Add README
        const readme = `# Crawl Capture

Domain: ${pagesData[0]?.url ? new URL(pagesData[0].url).hostname : 'Unknown'}
Pages: ${pagesData.length}
Shared assets: ${assets ? assets.length : 0}
Captured: ${new Date().toISOString()}

## Pages Captured
${pagesData.map((p, i) => `${i + 1}. ${p.title || 'Untitled'} - ${p.url}`).join('\n')}

Generated by SnapSite 2.0
`;
        zip.file('README.md', readme);

        // Generate and download
        const blob = await zip.generateAsync({
          type: 'blob',
          compression: 'DEFLATE',
          compressionOptions: { level: 6 }
        });

        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = zipFilename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1000);

        console.log('[SnapSite] Crawl ZIP downloaded:', zipFilename);
      },
      args: [pages, indexHtml, filename, sharedAssets]
    });

    console.log('[SnapSite BG] Crawl ZIP generation initiated');

  } catch (error) {
    console.error('[SnapSite BG] Failed to generate crawl ZIP:', error);
    browserAPI.runtime.sendMessage({
      type: 'CAPTURE_ERROR',
      error: 'Failed to generate ZIP: ' + error.message
    }).catch(() => {});
  }
}

// ==================== UTILITY FUNCTIONS ====================

function compileDenylist(patterns = []) {
  return patterns.flatMap((pattern) => {
    try {
      return [new RegExp(pattern, 'i')];
    } catch {
      console.warn('[SnapSite BG] Ignoring invalid blocked-site pattern:', pattern);
      return [];
    }
  });
}

function normalizeUrl(url) {
  try {
    const parsed = new URL(url);
    // Remove tracking parameters
    const trackingParams = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
                           'fbclid', 'gclid', 'ref', 'source', '_ga'];
    trackingParams.forEach(param => parsed.searchParams.delete(param));
    // Remove hash
    parsed.hash = '';
    // Normalize trailing slash
    let normalized = parsed.href;
    if (parsed.pathname !== '/' && normalized.endsWith('/')) {
      normalized = normalized.slice(0, -1);
    }
    return normalized;
  } catch (e) {
    return url;
  }
}

// ==================== DOWNLOAD HANDLING ====================

async function handleDownloadZip(data) {
  console.log('[SnapSite BG] Downloading ZIP file');

  try {
    const blob = new Blob([data.zipData], { type: 'application/zip' });
    const url = URL.createObjectURL(blob);

    await browserAPI.downloads.download({
      url: url,
      filename: data.filename,
      saveAs: true
    });

    setTimeout(() => URL.revokeObjectURL(url), 60000);
    browserAPI.runtime.sendMessage({ type: 'DOWNLOAD_SUCCESS' }).catch(() => {});
  } catch (error) {
    console.error('[SnapSite BG] Download failed:', error);
    browserAPI.runtime.sendMessage({
      type: 'DOWNLOAD_ERROR',
      error: error.message
    }).catch(() => {});
  }
}

// ==================== MEMORY MONITORING ====================

// Check memory usage periodically during crawl
setInterval(() => {
  if (crawlState.isRunning && performance.memory) {
    const usedHeapSize = performance.memory.usedJSHeapSize;
    const totalHeapSize = performance.memory.jsHeapSizeLimit;
    const usagePercent = Math.round((usedHeapSize / totalHeapSize) * 100);

    if (usagePercent > 80) {
      console.warn('[SnapSite BG] High memory usage:', usagePercent + '%');
      browserAPI.runtime.sendMessage({
        type: 'MEMORY_WARNING',
        percent: usagePercent
      }).catch(() => {});
    }
  }
}, 10000);
