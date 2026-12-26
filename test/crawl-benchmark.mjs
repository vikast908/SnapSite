// Crawls a generated local site. Usage: npm run benchmark:crawl -- [pages=1000] [delayMs=0]
import { launch, serveFixtures } from './harness.mjs';

const [pages = 1000, delayMs = 0] = process.argv.slice(2).map(Number);
const site = await serveFixtures();
const ext = await launch();
const page = await ext.browser.newPage();
await page.goto(`${site.url}/site/1`);
const { files, zipBytes, seconds } = await ext.capture(page, { type: 'START_CRAWL', options: { maxPages: pages, delayMs } }, 3_600_000);
const saved = Object.keys(files).filter((f) => f.endsWith('.html') && f !== 'index.html');
const names = new Set(saved);
let broken = 0;
for (const name of saved) {
  for (const [, href] of files[name].toString().matchAll(/<a [^>]*href="([^"#]+)/g)) {
    if (!href.startsWith('http') && !names.has(decodeURIComponent(href))) broken++;
  }
}
console.log(JSON.stringify({ pages: saved.length, seconds, secondsPerPage: seconds / saved.length, zipMB: zipBytes / 1e6, brokenLinks: broken }));
await ext.close();
site.close();
