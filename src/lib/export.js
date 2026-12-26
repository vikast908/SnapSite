import '../sanitize.js';
import { crawlPages, duplicates, getCrawl } from '../crawl/store.js';
import { normalizeUrl } from '../crawl/rules.js';
import { getAsset, getPage } from './db.js';
import { createZip } from './zip.js';

const ASSET = /(?:assets\/)?([0-9a-f]{32}\.[a-z0-9]+)/g;

// Pages keep their real address in storage; a redacted page must not export it.
const addressOf = ({ url, redacted }) => (redacted ? globalThis.SnapSiteSanitize.redactUrl(url) : url);

export function fileName(page, extension) {
  const host = new URL(page.url).hostname.replace(/^www\./, '');
  const title = page.title.normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 60);
  return `${[host, title, page.capturedAt.slice(0, 10)].filter(Boolean).join('-')}.${extension}`;
}

function toDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export async function toSingleHtml(page) {
  const urls = new Map();
  async function inline(text) {
    const names = [...new Set([...text.matchAll(ASSET)].map((m) => m[1]))].filter((name) => page.assets.includes(name));
    for (const name of names) {
      if (urls.has(name)) continue;
      urls.set(name, 'data:,');
      let blob = await getAsset(name);
      if (blob && name.endsWith('.css')) blob = new Blob([await inline(await blob.text())], { type: 'text/css' });
      if (blob) urls.set(name, await toDataUrl(blob));
    }
    return text.replace(ASSET, (match, name) => urls.get(name) ?? match);
  }
  return new Blob([await inline(page.html)], { type: 'text/html' });
}

export function toZip(page) {
  async function* entries() {
    yield { name: 'index.html', data: page.html };
    for (const name of page.assets) yield { name: `assets/${name}`, data: await getAsset(name) ?? '' };
    const { title, capturedAt } = page;
    const url = addressOf(page);
    yield { name: 'snapsite.json', data: JSON.stringify({ url, title, capturedAt }, null, 2) };
  }
  return createZip(entries());
}

// Attribute values in saved HTML are always double-quoted.
const LINK = /(<a(?:rea)?(?:\s+[^\s"=>]+(?:="[^"]*")?)*?\s+href=")([^"#]+)(#[^"]*)?"/g;
const escapeHtml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

function pageFileNames(pages) {
  const taken = new Set(['index.html']);
  return pages.map((page) => {
    const { pathname, search } = new URL(addressOf(page));
    const base = decodeURIComponentSafe(pathname + search).replace(/\.html?$/i, '')
      .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 80) || 'home';
    let name = `${base}.html`;
    for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${base}-${i}.html`;
    taken.add(name.toLowerCase());
    return name;
  });
}

function decodeURIComponentSafe(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function rewriteLinks(html, fileByUrl) {
  return html.replace(LINK, (match, before, href, hash = '') => {
    const file = fileByUrl.get(normalizeUrl(href.replace(/&amp;/g, '&')));
    return file ? `${before}${encodeURIComponent(file)}${hash}"` : match;
  });
}

function crawlIndex(startUrl, startedAt, pages) {
  const rows = pages.map(({ title, address: url, file }) => `<li><a href="${encodeURIComponent(file)}">${escapeHtml(title)}</a><small>${escapeHtml(url)}</small></li>`);
  return `<!DOCTYPE html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(new URL(startUrl).host)}</title>
<style>body{font:16px/1.5 system-ui;max-width:760px;margin:40px auto;padding:0 20px}li{margin:10px 0}small{display:block;color:#666;overflow-wrap:anywhere}</style>
<h1>${escapeHtml(new URL(startUrl).host)}</h1><p>${pages.length} pages saved from ${escapeHtml(startUrl)} on ${startedAt.slice(0, 10)}</p><ol>${rows.join('\n')}</ol></html>`;
}

/** Exports pages with the links between them pointing at the saved files. */
export async function exportCrawl(id) {
  const crawl = await getCrawl(id);
  const pages = [];
  const assets = new Set();
  for (const pageId of await crawlPages(id)) {
    const { url, requestedUrl, redacted, title, capturedAt, assets: names } = await getPage(pageId);
    pages.push({ pageId, url, requestedUrl, redacted, address: addressOf({ url, redacted }), title, capturedAt });
    names.forEach((name) => assets.add(name));
  }
  if (!pages.length) throw new Error('No pages were captured.');
  const files = pageFileNames(pages);
  const fileByUrl = new Map();
  pages.forEach((page, i) => {
    page.file = files[i];
    for (const url of [page.url, page.requestedUrl]) if (url) fileByUrl.set(normalizeUrl(url), files[i]);
  });

  for (const [url, savedUrl] of await duplicates(id)) if (fileByUrl.has(savedUrl)) fileByUrl.set(url, fileByUrl.get(savedUrl));
  const startUrl = addressOf({ url: crawl.startUrl, redacted: pages.some((page) => page.redacted) });

  async function* entries() {
    yield { name: 'index.html', data: crawlIndex(startUrl, crawl.startedAt, pages) };
    for (const page of pages) yield { name: page.file, data: rewriteLinks((await getPage(page.pageId)).html, fileByUrl) };
    for (const name of assets) yield { name: `assets/${name}`, data: await getAsset(name) ?? '' };
    yield { name: 'snapsite.json', data: JSON.stringify({ startUrl, pages: pages.map(({ file, address: url, title, capturedAt }) => ({ file, url, title, capturedAt })) }, null, 2) };
  }
  const name = fileName({ url: crawl.startUrl, title: `${pages.length} pages`, capturedAt: crawl.startedAt }, 'zip');
  return { blob: await createZip(entries()), name };
}

/** Returns { blob, name } for a stored page, or for a crawl when format is 'crawl'. */
export async function exportPage(id, format) {
  if (format === 'crawl') return exportCrawl(id);
  const page = await getPage(id);
  if (!page) throw new Error('This capture no longer exists.');
  if (format === 'singleHtml') return { blob: await toSingleHtml(page), name: fileName(page, 'html') };
  return { blob: await toZip(page), name: fileName(page, 'zip') };
}
