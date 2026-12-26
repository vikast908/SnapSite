import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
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
