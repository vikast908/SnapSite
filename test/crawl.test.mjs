import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launch, serveFixtures } from './harness.mjs';

let site;
before(async () => { site = await serveFixtures(); });
after(() => site.close());

const pageFiles = (files) => Object.keys(files).filter((f) => f.endsWith('.html') && f !== 'index.html');

test('crawls in background tabs and links pages offline', async () => {
  const ext = await launch();
  const page = await ext.browser.newPage();
  await page.goto(`${site.url}/site/1`);
  const { files } = await ext.capture(page, { type: 'START_CRAWL', options: { maxPages: 7, delayMs: 0, exclude: ['/site/5'] } });
  assert.equal(page.url(), `${site.url}/site/1`);
  assert.equal(pageFiles(files).length, 7);
  assert.ok(!files['site-5.html']);
  assert.ok(!site.requested.includes('/private') && !site.requested.includes('/logout'));
  assert.equal(Object.keys(files).filter((f) => f.endsWith('.css')).length, 1);

  const offline = await ext.openOffline(files);
  await Promise.all([offline.page.waitForNavigation(), offline.page.click('ol a')]);
  await Promise.all([offline.page.waitForNavigation(), offline.page.click('a[href^="site-2.html#top"]')]);
  assert.equal(await offline.page.$eval('h1', (e) => e.textContent), 'Page 2');
  assert.ok(await offline.page.$eval('img', (e) => e.naturalWidth > 0));
  assert.deepEqual(offline.requests, []);
  await ext.close();
});

test('a crawl resumes after the browser restarts', async () => {
  const profile = await mkdtemp(path.join(tmpdir(), 'snapsite-profile-'));
  const first = await launch({ profile });
  const page = await first.browser.newPage();
  await page.goto(`${site.url}/site/1`);
  await first.message({ type: 'START_CRAWL', tabId: await first.tabId(page), options: { maxPages: 20, delayMs: 100 } });
  let state;
  do state = (await first.message({ type: 'GET_STATE' })).crawl; while (state.done < 5);
  first.browser.process().kill('SIGKILL');

  const second = await launch({ profile });
  const { crawl } = await second.message({ type: 'GET_STATE' });
  assert.equal(crawl.status, 'paused');
  assert.ok(crawl.done >= 5);
  const already = site.requested.length;
  await second.message({ type: 'RESUME_CRAWL', id: crawl.id });
  const { files } = await second.waitForFile();
  assert.equal(pageFiles(files).length, 20);
  const refetched = site.requested.slice(already).filter((p) => p === '/site/1');
  assert.equal(refetched.length, 0, 'finished pages are not captured again');
  await second.close();
});

// Serves pages from { path: html | [status, headers, html] | () => either }.
async function serve(pages) {
  const requested = [];
  const server = http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (pathname !== '/favicon.ico' && pathname !== '/robots.txt') requested.push(pathname);
    let page = pages[pathname] ?? [404, {}, 'missing'];
    if (typeof page === 'function') page = await page();
    const [status, headers, body] = Array.isArray(page) ? page : [200, {}, `<!doctype html><title>${pathname}</title>${page}`];
    res.writeHead(status, { 'content-type': 'text/html', ...headers });
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, resolve));
  return { url: `http://localhost:${server.address().port}`, requested, close: () => server.close() };
}

const links = (paths) => paths.map((path) => `<a href="${path}">${path}</a>`).join(' ');
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Runs `work` with a browser on the start page of a small site.
async function withSite(pages, work, { start = '/', options = {} } = {}) {
  const small = await serve(pages);
  const ext = await launch();
  try {
    await ext.setOptions(options);
    const page = await ext.browser.newPage();
    await page.goto(small.url + start);
    small.requested.length = 0;
    const crawl = async () => (await ext.message({ type: 'GET_STATE' })).crawl;
    const waitFor = async (status) => {
      for (let i = 0; i < 100; i++) {
        const state = await crawl();
        if (state?.status === status) return state;
        await pause(150);
      }
      throw new Error(`The crawl never became ${status}`);
    };
    const tabId = await ext.tabId(page);
    await work({ ext, page, tabId, site: small, crawl, waitFor });
  } finally {
    await ext.close();
    small.close();
  }
}

test('failed pages count towards the page limit', () => withSite({
  '/': links(Array.from({ length: 30 }, (_, i) => `/missing${i}`)),
}, async ({ ext, page, site: small }) => {
  await ext.capture(page, { type: 'START_CRAWL', options: { maxPages: 4, delayMs: 0 } });
  assert.equal(new Set(small.requested).size, 4);
}));

test('server errors are retried once', () => {
  let calls = 0;
  return withSite({ '/': links(['/flaky']), '/flaky': () => (++calls === 1 ? [500, {}, 'error'] : 'fine') }, async ({ ext, page }) => {
    const { files } = await ext.capture(page, { type: 'START_CRAWL', options: { delayMs: 0 } });
    assert.ok(files['flaky.html']);
  });
});

test('pausing works while robots.txt is loading', () => withSite({
  '/robots.txt': async () => { await pause(2500); return [404, {}, '']; },
  '/': links(['/a', '/b']), '/a': 'a', '/b': 'b',
}, async ({ ext, tabId, site: small, waitFor }) => {
  await ext.message({ type: 'START_CRAWL', tabId, options: { delayMs: 0 } });
  await ext.message({ type: 'PAUSE_CRAWL' });
  await waitFor('paused');
  assert.deepEqual(small.requested, []);
}));

test('an unavailable robots.txt stops the crawl', () => withSite({
  '/robots.txt': [503, {}, ''], '/': 'home',
}, async ({ ext, tabId, site: small, crawl }) => {
  await ext.message({ type: 'START_CRAWL', tabId, options: { delayMs: 0 } });
  await pause(1500);
  assert.equal(await crawl(), null);
  assert.deepEqual(small.requested, []);
}));

test('links that redirect to a saved page work offline', () => withSite({
  '/': links(['/go1', '/go2', '/folder/']), '/go1': [302, { location: '/target' }, ''], '/go2': [302, { location: '/target' }, ''],
  '/target': 'target', '/folder/': 'needs its slash',
}, async ({ ext, page }) => {
  const { files } = await ext.capture(page, { type: 'START_CRAWL', options: { delayMs: 0 } });
  assert.deepEqual(pageFiles(files).sort(), ['folder.html', 'home.html', 'target.html']);
  const hrefs = [...files['home.html'].toString().matchAll(/<a href="([^"]*)"/g)].map(([, href]) => href);
  assert.deepEqual(hrefs, ['target.html', 'target.html', 'folder.html']);
}));

test('a paused crawl can be resumed after its export fails, without repeating pages', () => withSite({
  '/': links(['/go1', '/go2', '/b']), '/go1': [302, { location: '/target' }, ''], '/go2': [302, { location: '/target' }, ''],
  '/target': 'target', '/b': 'b',
}, async ({ ext, tabId, crawl, waitFor }) => {
  await ext.message({ type: 'START_CRAWL', tabId, options: { delayMs: 1500, concurrency: 1 } });
  while (!((await crawl())?.done >= 2)) await pause(100);
  await ext.message({ type: 'PAUSE_CRAWL' });
  const { id, pending } = await waitFor('paused');
  assert.ok(pending > 0);
  const worker = await (await ext.browser.waitForTarget((t) => t.type() === 'service_worker')).worker();
  await worker.evaluate(() => {
    globalThis.realDownload = chrome.downloads.download;
    chrome.downloads.download = async () => { throw new Error('Download canceled'); };
  });
  assert.equal((await ext.message({ type: 'FINISH_CRAWL', id })).success, false);
  assert.equal((await crawl()).status, 'paused');
  await worker.evaluate(() => { chrome.downloads.download = globalThis.realDownload; });
  await ext.message({ type: 'RESUME_CRAWL', id });
  const { files } = await ext.waitForFile();
  assert.deepEqual(pageFiles(files).sort(), ['b.html', 'home.html', 'target.html']);
  while (await crawl()) await pause(100);
}));

test('blocked start pages are refused and the size limit covers the whole crawl', () => withSite({
  '/': links(['/a', '/b', '/c']), '/a': 'x'.repeat(400_000), '/b': 'x'.repeat(400_000), '/c': 'x'.repeat(400_000),
}, async ({ ext, page, tabId, crawl }) => {
  const { files } = await ext.capture(page, { type: 'START_CRAWL', options: { delayMs: 0 } });
  assert.equal(pageFiles(files).length, 3);
  while (await crawl()) await pause(100);
  await ext.setOptions({ denylist: ['localhost'] });
  await ext.message({ type: 'START_CRAWL', tabId, options: {} });
  await pause(1000);
  assert.equal(await crawl(), null);
}, { options: { maxZipMB: 1 } }));

test('redacted crawls hide addresses in names, lists and links', () => withSite({
  '/': links(['/invite?mail=sam%40example.com']), '/invite': 'Welcome sam@example.com',
}, async ({ ext, page }) => {
  const { files } = await ext.capture(page, { type: 'START_CRAWL', options: { delayMs: 0 } });
  assert.equal(pageFiles(files).length, 2);
  assert.doesNotMatch(Object.entries(files).flat().map(String).join('\n'), /sam(@|%40|-)example/);
}, { options: { redact: true } }));
