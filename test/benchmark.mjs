// Captures live sites and compares each saved page, opened offline, with the original.
// Usage: npm run benchmark -- [site ...]     EXTENSION_DIR=path tests another build.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { launch, root } from './harness.mjs';

const require = createRequire(import.meta.url);
const { PNG } = require('pngjs');
const { ssim } = require('ssim.js');

const SITES = {
  wikipedia: 'https://en.wikipedia.org/wiki/Web_archiving',
  stripe: 'https://stripe.com',
  github: 'https://github.com/vikast908/SnapSite',
  react: 'https://react.dev',
  bbc: 'https://www.bbc.com/',
  tailwind: 'https://tailwindcss.com',
  mdn: 'https://developer.mozilla.org/en-US/docs/Web/CSS',
  hackernews: 'https://news.ycombinator.com',
  python: 'https://www.python.org',
  verge: 'https://www.theverge.com',
};

const wanted = process.argv.slice(2);
const names = wanted.length ? wanted : Object.keys(SITES);
const outDir = path.resolve(process.env.RESULTS_DIR || path.join(root, 'test/results'));
await mkdir(outDir, { recursive: true });

const settle = (ms) => new Promise((r) => setTimeout(r, ms));
const decode = (buffer) => {
  const { data, width, height } = PNG.sync.read(Buffer.from(buffer));
  return { data, width, height };
};

async function transferSize(page) {
  return page.evaluate(() => performance.getEntriesByType('resource')
    .concat(performance.getEntriesByType('navigation'))
    .reduce((sum, e) => sum + (e.encodedBodySize || 0), 0));
}

const rows = [];
for (const name of names) {
  const ext = await launch();
  const row = { site: name };
  try {
    const page = await ext.browser.newPage();
    await page.goto(SITES[name], { waitUntil: 'load', timeout: 60_000 });
    await settle(3000);
    const live = await page.screenshot({ path: path.join(outDir, `${name}-live.png`) });
    row.pageMB = (await transferSize(page)) / 1e6;
    const result = await ext.capture(page, { type: 'START_CAPTURE', options: { exportMode: 'zip' } }, 170_000);
    row.seconds = result.seconds;
    row.zipMB = result.zipBytes / 1e6;
    const { page: saved, requests, errors } = await ext.openOffline(result.files);
    await settle(2000);
    const shot = await saved.screenshot({ path: path.join(outDir, `${name}-saved.png`) });
    row.similarity = ssim(decode(live), decode(shot), { downsample: false }).mssim;
    row.requests = requests.length;
    row.scriptErrors = errors.length;
    const images = await saved.$$eval('img', (els) => els.filter((e) => e.currentSrc || e.src).map((e) => e.complete && e.naturalWidth > 0));
    row.brokenImages = images.filter((ok) => !ok).length;
    row.images = images.length;
  } catch (error) {
    row.error = String(error.message).slice(0, 200);
  }
  await ext.close();
  rows.push(row);
  console.log(JSON.stringify(row));
}

const scored = rows.filter((r) => r.similarity !== undefined);
const summary = {
  date: new Date().toISOString(),
  meanSimilarity: scored.reduce((s, r) => s + r.similarity, 0) / scored.length,
  captured: `${scored.length}/${rows.length}`,
  sitesMakingRequests: scored.filter((r) => r.requests > 0).length,
  rows,
};
await writeFile(path.join(outDir, 'results.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify({ ...summary, rows: undefined }));
