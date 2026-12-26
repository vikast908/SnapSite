import http from 'node:http';
import { existsSync } from 'node:fs';
import { readFile, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import puppeteer from 'puppeteer';

const JSZip = createRequire(import.meta.url)('../src/vendor/jszip.min.js');
export const root = fileURLToPath(new URL('..', import.meta.url));
const fixtures = path.join(root, 'test/fixtures');
const types = { '.html': 'text/html', '.css': 'text/css', '.png': 'image/png', '.js': 'text/javascript', '.mp4': 'video/mp4', '.vtt': 'text/vtt' };

// Two different files over the 500 KB embed threshold, so both land in assets/.
const large = { 1: Buffer.concat([await readFile(path.join(fixtures, 'small.png')), randomBytes(600_000)]),
  2: Buffer.concat([await readFile(path.join(fixtures, 'bg.png')), randomBytes(600_000)]) };

const systemFont = ['/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf', 'C:/Windows/Fonts/cour.ttf', '/System/Library/Fonts/Supplemental/Courier New.ttf']
  .find((file) => existsSync(file));

export async function serveFixtures() {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/photo') {
        res.setHeader('content-type', 'image/png');
        return res.end(large[url.searchParams.get('id')]);
      }
      if (url.pathname === '/big.js') {
        res.setHeader('content-type', 'text/javascript');
        return res.end(`/*${'x'.repeat(600_000)}*/\nbtn.onclick = () => { out.textContent = 'clicked'; };`);
      }
      if (url.pathname === '/clip.mp4') {
        res.setHeader('content-type', 'video/mp4');
        return res.end(Buffer.alloc(2000, 1));
      }
      if (url.pathname === '/font.ttf') {
        res.setHeader('content-type', 'font/ttf');
        return res.end(await readFile(systemFont));
      }
      if (url.pathname === '/slow.png') await new Promise((resolve) => setTimeout(resolve, 3000));
      let body = await readFile(path.join(fixtures, path.basename(url.pathname === '/slow.png' ? 'small.png' : url.pathname)));
      if (/^\/(index|engine)\.html$/.test(url.pathname)) body = body.toString().replaceAll('__OTHER_ORIGIN__', `http://127.0.0.1:${server.address().port}`);
      res.setHeader('content-type', types[path.extname(url.pathname)] || 'application/octet-stream');
      res.end(body);
    } catch {
      res.statusCode = 404;
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, resolve));
  return { url: `http://localhost:${server.address().port}`, close: () => server.close() };
}

export async function launch() {
  const browser = await puppeteer.launch({
    headless: true, pipe: true, enableExtensions: [process.env.EXTENSION_DIR || root],
    args: ['--no-sandbox', '--disable-features=LocalNetworkAccessChecks'], defaultViewport: { width: 1280, height: 800 },
  });
  const target = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().endsWith('background.js'));
  const extensionId = new URL(target.url()).host;
  const downloads = await mkdtemp(path.join(tmpdir(), 'snapsite-'));
  const cdp = await browser.target().createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });

  async function setOptions(options) {
    const page = await browser.newPage();
    await page.goto(`chrome-extension://${extensionId}/src/options.html`);
    await page.evaluate((o) => chrome.storage.sync.set({ snapsiteOptions: o }), options);
    await page.close();
  }

  // Resolves with the unzipped output: { files: {name: Buffer}, zipBytes, seconds }.
  async function capture(page, message, timeout = 60_000) {
    if (process.env.DEBUG) page.on('console', (m) => console.log(m.text().slice(0, 200)));
    const before = new Set(await readdir(downloads));
    const popup = await browser.newPage();
    await popup.goto(`chrome-extension://${extensionId}/src/popup.html`);
    await page.bringToFront();
    const started = Date.now();
    await popup.evaluate(async (url, msg) => {
      const tab = (await chrome.tabs.query({})).find((t) => t.url === url);
      chrome.runtime.sendMessage({ ...msg, tabId: tab.id });
    }, page.url(), message);
    let name;
    while (!name) {
      if (Date.now() - started > timeout) throw new Error('No download within the time limit');
      await new Promise((r) => setTimeout(r, 200));
      name = (await readdir(downloads)).find((f) => !before.has(f) && /\.(zip|html?)$/.test(f));
    }
    const seconds = (Date.now() - started) / 1000;
    await popup.close();
    const data = await readFile(path.join(downloads, name));
    // Chrome on Windows saves HTML as .htm.
    if (/\.html?$/.test(name)) return { files: { 'index.html': data }, zipBytes: data.length, seconds };
    const zip = await JSZip.loadAsync(data);
    const files = {};
    for (const f of Object.values(zip.files)) if (!f.dir) files[f.name] = await f.async('nodebuffer');
    return { files, zipBytes: data.length, seconds };
  }

  // Opens a capture with every network request blocked and recorded.
  async function openOffline(files, entry = 'index.html') {
    const dir = await mkdtemp(path.join(tmpdir(), 'snapsite-open-'));
    const { mkdir } = await import('node:fs/promises');
    for (const [name, data] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
      await writeFile(path.join(dir, name), data);
    }
    const page = await browser.newPage();
    const requests = [];
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.setRequestInterception(true);
    page.on('request', (r) => {
      if (!r.url().startsWith('http')) return r.continue();
      requests.push(r.url());
      return r.abort();
    });
    await page.goto(`file://${dir}/${entry}`, { waitUntil: 'load' });
    return { page, requests, errors };
  }

  const close = async () => {
    await browser.close();
    await rm(downloads, { recursive: true, force: true });
  };
  const optionsUrl = () => `chrome-extension://${extensionId}/src/options.html`;
  return { browser, downloads, optionsUrl, setOptions, capture, openOffline, close };
}
