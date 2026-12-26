import '../sanitize.js';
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

/** Returns { blob, name } for a stored page. */
export async function exportPage(id, format) {
  const page = await getPage(id);
  if (!page) throw new Error('This capture no longer exists.');
  if (format === 'singleHtml') return { blob: await toSingleHtml(page), name: fileName(page, 'html') };
  return { blob: await toZip(page), name: fileName(page, 'zip') };
}
