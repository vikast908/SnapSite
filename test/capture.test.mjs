import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, serveFixtures } from './harness.mjs';

let ext;
let site;
before(async () => { site = await serveFixtures(); ext = await launch(); });
after(async () => { await ext?.close(); site?.close(); });

async function captureFixture(options = {}, exportMode = 'zip') {
  await ext.setOptions(options);
  const page = await ext.browser.newPage();
  await page.goto(`${site.url}/index.html`);
  await page.type('#t', 'typed-text');
  await page.type('#pw', 'hunter2');
  const result = await ext.capture(page, { type: 'START_CAPTURE', options: { exportMode } });
  await page.close();
  return { ...result, html: result.files['index.html'].toString() };
}

test('default capture keeps content but never saves tokens or passwords', async () => {
  const { html, files } = await captureFixture();
  for (const secret of ['CSRF-SECRET-123', 'META-SECRET-456', 'hunter2']) assert.ok(!html.includes(secret), secret);
  assert.match(html, /typed-text/);
  assert.match(html, /jane@example\.com/);
  const photos = Object.keys(files).filter((f) => f.startsWith('assets/photo'));
  assert.equal(photos.length, 2, 'images that differ only by query string stay separate');
  const offline = await ext.openOffline(files);
  await offline.page.click('#btn');
  assert.equal(await offline.page.$eval('#out', (e) => e.textContent), 'clicked');
  await offline.page.close();
});

test('redaction hides personal data and leaves ordinary numbers alone', async () => {
  const { html } = await captureFixture({ redact: true });
  for (const secret of ['jane@example.com', '4111 1111 1111 1111', '415 555 0100', 'typed-text']) {
    assert.ok(!html.includes(secret), secret);
  }
  assert.match(html, /released 2026-04-22, order 12345/);
  assert.doesNotMatch(html, /<script/i);
});

test('strip scripts and skip videos are honoured', async () => {
  const { html, files } = await captureFixture({ stripScripts: true, skipVideo: true });
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /clip\.mp4|data:video/);
  assert.ok(!Object.keys(files).some((f) => f.endsWith('.mp4')));
});

test('blocked patterns are not crawled', async () => {
  await ext.setOptions({ denylist: ['/p[34]\\.html', '('] });
  const page = await ext.browser.newPage();
  await page.goto(`${site.url}/index.html`);
  const { files } = await ext.capture(page, { type: 'START_CRAWL', options: { maxPages: 10, crawlDelay: 100 } });
  const index = files['index.html'].toString();
  assert.match(index, /p2\.html/);
  assert.match(index, /p5\.html/);
  assert.doesNotMatch(index, /p3\.html|p4\.html/);
  await page.close();
});

test('settings page saves options where captures read them', async () => {
  const page = await ext.browser.newPage();
  await page.goto((await ext.optionsUrl()));
  await page.click('label[for="redact"]');
  await page.click('#saveBtn');
  await page.waitForSelector('#saved.show');
  const saved = await page.evaluate(() => chrome.storage.sync.get('snapsiteOptions'));
  assert.equal(saved.snapsiteOptions.redact, true);
  await page.close();
});
