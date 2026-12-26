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
  const photos = Object.keys(files).filter((f) => f.endsWith('.png') && files[f].length > 500_000);
  assert.equal(photos.length, 2, 'images that differ only by query string stay separate');
  const offline = await ext.openOffline(files);
  assert.deepEqual(offline.requests, []);
  assert.doesNotMatch(html, /<script/i);
  const broken = await offline.page.$$eval('img', (els) => els.filter((e) => !e.naturalWidth).length);
  assert.equal(broken, 0);
  assert.notEqual(await offline.page.$eval('#c', (e) => getComputedStyle(e).backgroundImage), 'none');
  const rendered = await offline.page.evaluate(() => ({
    shadow: getComputedStyle(document.querySelector('my-card').shadowRoot.querySelector('b')).color,
    adopted: getComputedStyle(document.querySelector('#adopted')).color,
    background: getComputedStyle(document.querySelector('#bg')).backgroundImage,
    frames: [...document.querySelectorAll('iframe')].map((f) => f.contentDocument.body.textContent.trim().length > 0),
  }));
  assert.equal(rendered.shadow, 'rgb(1, 2, 3)');
  assert.equal(rendered.adopted, 'rgb(9, 8, 7)');
  assert.match(rendered.background, /assets\/[0-9a-f]{32}\.png/);
  assert.deepEqual(rendered.frames, [true, true]);
  await offline.page.close();
});

test('interactive mode keeps scripts working', async () => {
  const { files } = await captureFixture({ interactive: true });
  const { page, requests } = await ext.openOffline(files);
  await page.click('#btn');
  assert.equal(await page.$eval('#out', (e) => e.textContent), 'clicked');
  assert.deepEqual(requests, []);
  await page.close();
});

test('single-file export needs no other files', async () => {
  const { html, files } = await captureFixture({}, 'singleHtml');
  assert.deepEqual(Object.keys(files), ['index.html']);
  assert.doesNotMatch(html, /assets\//);
  const { page, requests } = await ext.openOffline(files);
  assert.equal(await page.$$eval('img', (els) => els.filter((e) => !e.naturalWidth).length), 0);
  assert.deepEqual(requests, []);
  await page.close();
});

test('redaction hides personal data and leaves ordinary numbers alone', async () => {
  const { html } = await captureFixture({ redact: true });
  for (const secret of ['jane@example.com', '4111 1111 1111 1111', '415 555 0100', 'typed-text']) {
    assert.ok(!html.includes(secret), secret);
  }
  assert.match(html, /released 2026-04-22, order 12345/);
  assert.doesNotMatch(html, /<script/i);
});

test('skip videos is honoured', async () => {
  const { html, files } = await captureFixture({ skipVideo: true });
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
