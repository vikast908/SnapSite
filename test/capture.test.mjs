import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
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

test('settings page saves valid changes at once and explains invalid ones', async () => {
  const page = await ext.browser.newPage();
  const stored = () => page.evaluate(async () => (await chrome.storage.sync.get('snapsiteOptions')).snapsiteOptions ?? {});
  const change = async (id, value) => {
    await page.$eval(id, (el, v) => { el.value = v; el.dispatchEvent(new Event('change')); }, value);
    await new Promise((r) => setTimeout(r, 150));
  };
  await ext.setOptions({});
  await page.goto(ext.optionsUrl(), { waitUntil: 'networkidle0' });
  await page.click('label[for="redact"]');
  await page.waitForSelector('#saved.show');
  assert.equal((await stored()).redact, true);
  assert.ok(await page.$eval('#interactive', (el) => el.disabled));

  await change('#maxMillis', '30');
  await change('#maxMillis', '5');
  assert.equal((await stored()).maxMillis, 30_000);
  assert.match(await page.$eval('#maxMillisProblem', (el) => el.textContent), /10 to 600/);

  await change('#denylist', 'example\\.com\n(');
  assert.equal((await stored()).denylist, undefined);
  assert.match(await page.$eval('#denylistProblem', (el) => el.textContent), /Line 2/);
  await change('#denylist', 'example\\.com');
  assert.deepEqual((await stored()).denylist, ['example\\.com']);
  assert.equal((await stored()).redact, true);
  await page.close();
});

async function open(path, options = {}) {
  await ext.setOptions(options);
  const page = await ext.browser.newPage();
  await page.goto(site.url + path);
  return page;
}

test('stylesheet images and mixed srcset values survive', async () => {
  const page = await open('/review.html');
  const { files } = await ext.capture(page, { type: 'START_CAPTURE', options: { exportMode: 'zip' } });
  const html = files['index.html'].toString();
  const { page: offline, requests } = await ext.openOffline(files);
  assert.match(await offline.$eval('.bg', (e) => getComputedStyle(e).backgroundImage), /assets\/[0-9a-f]{32}\.png/);
  assert.ok(await offline.$eval('#set', (e) => e.naturalWidth) > 0);
  assert.deepEqual(requests, []);
  assert.match(await offline.$eval('#legacy', (e) => e.contentDocument.body.textContent), /café/);
  await offline.close();
  assert.ok(!html.includes('FRAME-SECRET-1'));
  await page.close();
});

test('masks and images in CSS variables are embedded, because their files would not load', async () => {
  const page = await open('/review.html');
  await page.evaluate(() => {
    document.head.insertAdjacentHTML('beforeend', '<style>:root{--icon:url(/icon.svg)}#m1{mask:url("/small.png")}#m2{mask-image:var(--icon)}</style><link rel="stylesheet" href="/uses-variable.css">');
    document.body.insertAdjacentHTML('beforeend', '<i id="m1"></i><i id="m2"></i><i id="m3" style="mask-image:url(/small.png)"></i><i id="v1" style="--art:url(/small.png)"></i>');
    return new Promise((resolve) => { document.querySelector('link[href="/uses-variable.css"]').onload = () => resolve(); });
  });
  const { files } = await ext.capture(page, { type: 'START_CAPTURE', options: { exportMode: 'zip' } });
  const { page: offline } = await ext.openOffline(files);
  const masks = await offline.$$eval('#m1, #m2', (els) => els.map((e) => getComputedStyle(e).maskImage));
  assert.match(masks[0], /^url\("data:image\/png/);
  assert.match(masks[1], /^url\("data:image\/svg/);
  assert.match(await offline.$eval('#m3', (e) => getComputedStyle(e).maskImage), /^url\("data:/);
  // The stylesheet that uses the variable is in another folder than the page that sets it.
  assert.match(await offline.$eval('#v1', (e) => getComputedStyle(e).backgroundImage), /^url\("data:/);
  await offline.close();
  await page.close();
});

test('drawings animated by scripts keep playing without them', async () => {
  const page = await open('/drawing.html');
  const { files } = await ext.capture(page, { type: 'START_CAPTURE', options: { exportMode: 'zip' } });
  assert.ok(!files['index.html'].toString().includes('requestAnimationFrame'));
  const { page: offline } = await ext.openOffline(files);
  const seen = await offline.evaluate(async () => {
    const read = () => ({
      card: Number(getComputedStyle(document.querySelector('#card')).opacity),
      x: new DOMMatrix(getComputedStyle(document.querySelector('#box')).transform).e,
      late: getComputedStyle(document.querySelector('#late')).display,
      once: Number(getComputedStyle(document.querySelector('#grow')).opacity),
    });
    const animation = document.querySelector('#box').getAnimations()[0];
    const length = animation?.effect.getTiming().duration;
    const at = [];
    for (const share of [0, 0.25, 0.5, 0.75]) {
      document.getAnimations().forEach((a) => { a.pause(); a.currentTime = length * share; });
      at.push(read());
    }
    return { length, at };
  });
  assert.ok(Math.abs(seen.length - 2000) < 150, 'loop of ' + seen.length + ' ms');
  const spread = (values) => Math.max(...values) - Math.min(...values);
  assert.ok(spread(seen.at.map((s) => s.x)) > 25, 'the box moves');
  assert.deepEqual([...new Set(seen.at.map((s) => s.late))].sort(), ['block', 'none']);
  assert.ok(seen.at.every((s) => s.once > 0.99), 'a finished drawing stays finished');
  await offline.close();
  await page.close();
});

test('content that restarts or appears during the scroll is saved filled', async () => {
  const page = await open('/chat.html');
  const { files } = await ext.capture(page, { type: 'START_CAPTURE', options: { exportMode: 'zip' } });
  const html = files['index.html'].toString();
  assert.match(html, /First message.*Second message/s);
  assert.doesNotMatch(html, /Loading the pictures/);
  assert.doesNotMatch(html, /<li style="opacity: ?0/, 'rows that appear on screen one by one');
  await page.close();
});

test('images are requested in the formats a browser accepts, which keeps them transparent', async () => {
  const page = await open('/review.html');
  await page.evaluate(() => new Promise((resolve) => {
    const image = new Image();
    image.onload = resolve;
    image.id = 'negotiated';
    image.src = '/negotiated';
    document.body.append(image);
  }));
  const { files } = await ext.capture(page, { type: 'START_CAPTURE', options: { exportMode: 'zip' } });
  assert.match(files['index.html'].toString(), /id="negotiated"[^>]* src="assets\/[0-9a-f]{32}\.png"/);
  await page.close();
});

test('redaction covers frames, rich text and archive metadata', async () => {
  const page = await open('/review.html?invite=kim%40example.com', { redact: true });
  await page.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend', '<p>Call +1 415 555 0199.</p><video src="clip.mp4"><track default src="data:text/vtt,WEBVTT%0A%0A00:00.000 --> 00:01.000%0AINLINE-CUE tom@example.com"></video>');
  });
  const { files } = await ext.capture(page, { type: 'START_CAPTURE', options: { exportMode: 'zip' } });
  let all = Object.values(files).map(String).join('\n');
  all += [...all.matchAll(/data:text\/html[^,]*;base64,([A-Za-z0-9+/=]+)/g)].map(([, data]) => Buffer.from(data, 'base64').toString()).join('\n');
  for (const secret of ['jane@example.com', 'inner@example.com', 'my private note', 'FRAME-SECRET-1', 'FRAME-SECRET-2',
    '555 0199', 'tom@example.com', 'tom%40example.com', 'kim%40example.com', 'sam%40example.com', 'pat@example.com', '0a1b2c3d4e5f60718293a4b5c6d7e8f9', '+14155550100']) assert.ok(!all.includes(secret), secret);
  assert.doesNotMatch(all, /<option[^>]* selected|<input[^>]* checked/);
  assert.match(all, /INLINE-CUE/);
  assert.match(all, /review2\.html\?token=\[redacted\]/);
  await page.close();
});

test('the size limit covers files that would cross it', async () => {
  const page = await open('/index.html', { maxZipMB: 1 });
  const { zipBytes } = await ext.capture(page, { type: 'START_CAPTURE', options: { exportMode: 'zip' } });
  assert.ok(zipBytes <= 1024 * 1024, String(zipBytes));
  await page.close();
});

test('circular imports, captions, iframe fonts and iframe blob images are saved', async () => {
  const page = await open('/engine.html');
  await new Promise((resolve) => setTimeout(resolve, 500));
  const { files } = await ext.capture(page, { type: 'START_CAPTURE', options: { exportMode: 'zip' } });
  assert.ok(Object.keys(files).some((name) => name.endsWith('.ttf')), 'font used only by a frame');
  const { page: offline } = await ext.openOffline(files);
  assert.deepEqual(await offline.$$eval('#a, #b', (els) => els.map((e) => getComputedStyle(e).color)), ['rgb(1, 1, 1)', 'rgb(2, 2, 2)']);
  assert.deepEqual(await offline.$$eval('iframe', (els) => els.map((f) => f.contentDocument.querySelector('#blob').naturalWidth > 0)), [true, true]);
  const cue = await offline.evaluate(async () => {
    const { track } = document.querySelector('track');
    track.mode = 'showing';
    for (let i = 0; i < 20 && !track.cues?.length; i++) await new Promise((resolve) => setTimeout(resolve, 100));
    return track.cues?.[0]?.text;
  });
  assert.match(cue, /CAPTION/);
  await offline.close();
  await page.close();
});

test('interactive captures isolate scripts of iframes from other sites', async () => {
  const page = await open('/engine.html', { interactive: true });
  await page.evaluate(() => { delete document.body.dataset.reached; });
  const { files } = await ext.capture(page, { type: 'START_CAPTURE', options: { exportMode: 'zip' } });
  const { page: offline } = await ext.openOffline(files);
  assert.deepEqual(await offline.$$eval('iframe', (els) => els.map((f) => f.sandbox.contains('allow-same-origin'))), [true, false]);
  assert.equal((await offline.evaluate(() => document.body.dataset.reached)).match(/about:/g).length, 1);
  await offline.close();
  await page.close();
});

test('stopping a capture does not disturb its retry', async () => {
  const page = await open('/index.html');
  await page.evaluate(() => { document.body.append(Object.assign(new Image(), { src: '/slow.png' })); });
  const popup = await ext.browser.newPage();
  await popup.goto(ext.optionsUrl());
  const before = (await readdir(ext.downloads)).length;
  await page.bringToFront();
  const done = await popup.evaluate(async (url) => {
    const { id: tabId } = (await chrome.tabs.query({})).find((t) => t.url === url);
    let completed = 0;
    chrome.runtime.onMessage.addListener((m) => { if (m.type === 'CAPTURE_COMPLETE') completed++; });
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const start = () => chrome.runtime.sendMessage({ type: 'START_CAPTURE', tabId, options: { exportMode: 'zip' } });
    await start();
    await pause(300);
    await chrome.runtime.sendMessage({ type: 'STOP_CAPTURE', tabId });
    await start();
    for (let i = 0; i < 100 && !completed; i++) await pause(200);
    await pause(3000);
    return completed;
  }, page.url());
  assert.equal(done, 1);
  assert.equal((await readdir(ext.downloads)).length - before, 1);
  await popup.close();
  await page.close();
});
