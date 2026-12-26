// Turns frame snapshots into one page record plus content-addressed assets.
import '../sanitize.js';
import { rewriteCss } from './css.js';

const EXTENSIONS = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp',
  'image/avif': 'avif', 'image/svg+xml': 'svg', 'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico',
  'image/bmp': 'bmp', 'image/jxl': 'jxl', 'font/woff2': 'woff2', 'font/woff': 'woff', 'font/ttf': 'ttf',
  'font/otf': 'otf', 'application/font-woff2': 'woff2', 'application/font-woff': 'woff', 'text/css': 'css',
  'text/javascript': 'js', 'application/javascript': 'js', 'application/x-javascript': 'js',
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg',
  'audio/wav': 'wav', 'audio/mp4': 'm4a', 'application/pdf': 'pdf',
};
const MISSING = 'data:,';
// Pages opened from disk may show image files, but not use them as masks or shapes.
const NEEDS_EMBEDDING = /^(-webkit-)?mask|^shape-outside$|^clip-path$|^(-webkit-)?filter$/;
const MAX_EMBEDDED_SVG = 64 * 1024;
const MAX_EMBEDDED_VARIABLE = 2 * 1024 * 1024;
// What Chrome sends. Image servers that are not told send JPEG, which loses transparency.
const ACCEPT_IMAGE = 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8';
const ACCEPT_STYLE = 'text/css,*/*;q=0.1';
const REF = /snapsite-ref-(\d+)-end/g;
const FRAME = /snapsite-frame-([a-z0-9]+)-end/g;

const escapeAttribute = (text) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

function extensionFor(blob, url) {
  const known = EXTENSIONS[blob.type.split(';')[0].trim().toLowerCase()];
  if (known) return known;
  const fromUrl = url.startsWith('http') && /\.([a-z0-9]{2,5})$/i.exec(new URL(url).pathname);
  return fromUrl ? fromUrl[1].toLowerCase() : 'bin';
}

export async function hashBlob(blob) {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(digest).slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function toDataUrl(blob, type) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${type};base64,${btoa(binary)}`;
}

function limiter(max) {
  let active = 0;
  const waiting = [];
  return async (task) => {
    if (active >= max) await new Promise((resolve) => waiting.push(resolve));
    active++;
    try {
      return await task();
    } finally {
      active--;
      waiting.shift()?.();
    }
  };
}

/**
 * @param frames results of __snapsite.snapshot(), top frame first
 * @param config merged settings
 * @param fetchFromPage (url) => data URL or null, used when the direct fetch fails
 * @param onProgress ({ done, total }) => void
 * @param known Map of URL to { name, uses, fonts } for assets an earlier page of the crawl stored
 */
export async function assemble(frames, config, fetchFromPage, onProgress = () => {}, known = new Map()) {
  const [top] = frames;
  const assets = new Map();
  const used = new Set();
  const stored = new Map();
  const downloads = new Map();
  const styles = new Map();
  const imports = new Map(); // stylesheet URL -> URLs it waits for
  const declaredFonts = new Set();
  // Frames share stylesheets, so a font used by any frame is kept. null: a frame's list was incomplete.
  const loaded = frames.every((frame) => frame.loaded) ? new Set(frames.flatMap((frame) => frame.loaded)) : null;
  const limit = limiter(config.concurrency);
  const deadline = Date.now() + config.maxMillis;
  const maxBytes = config.maxZipMB * 1024 * 1024;
  let bytes = 0;
  let downloaded = frames.reduce((sum, frame) => sum + frame.html.length, 0);
  let done = 0;
  let failed = 0;

  async function store(blob, url) {
    const name = `${await hashBlob(blob)}.${extensionFor(blob, url)}`;
    used.add(name);
    if (!assets.has(name)) {
      assets.set(name, blob);
      bytes += blob.size;
    }
    return name;
  }

  async function request(url, accept) {
    if (url.startsWith('data:')) return (await fetch(url)).blob();
    if (!url.startsWith('blob:')) {
      try {
        const sameOrigin = new URL(url).origin === new URL(top.url).origin;
        const response = await fetch(url, {
          credentials: sameOrigin ? 'include' : 'omit',
          headers: { accept },
          signal: AbortSignal.timeout(config.requestTimeoutMs),
        });
        if (response.ok) return await response.blob();
        if (response.status === 404 || response.status === 410) return null;
      } catch { /* the page may still be able to read it */ }
    }
    const dataUrl = await fetchFromPage(url);
    return dataUrl ? (await fetch(dataUrl)).blob() : null;
  }

  function download(url, maxSize = Infinity, accept = ACCEPT_IMAGE) {
    if (!downloads.has(url)) {
      const overLimit = downloads.size >= config.maxAssets;
      downloads.set(url, limit(async () => {
        let blob = null;
        if (!overLimit && Date.now() < deadline && downloaded < maxBytes) {
          blob = await request(url, accept).catch(() => null);
          if (blob && (blob.size > maxSize || downloaded + blob.size > maxBytes)) blob = null;
          downloaded += blob?.size ?? 0;
        }
        if (!blob?.size) failed++;
        onProgress({ done: ++done, total: downloads.size });
        return blob?.size ? blob : null;
      }));
    }
    return downloads.get(url);
  }

  function reuse(url) {
    const entry = known.get(url);
    entry?.uses.forEach((name) => used.add(name));
    entry?.fonts?.forEach((font) => declaredFonts.add(font));
    return entry?.name;
  }

  async function asset(url, kind) {
    if (known.has(url)) return reuse(url);
    const blob = await download(url, kind === 'media' ? config.maxMediaMB * 1024 * 1024 : undefined);
    if (!blob) return null;
    if (kind !== 'media' && kind !== 'script' && blob.type.startsWith('text/html')) return null;
    const name = await store(blob, url);
    if (url.startsWith('http')) stored.set(url, { name, uses: [name] });
    return name;
  }

  const waitsFor = (url, target) => url === target || [...(imports.get(url) ?? [])].some((next) => waitsFor(next, target));

  // Browsers refuse to load captions from file: pages, so they are embedded.
  async function captions(url) {
    const blob = await download(url);
    if (!blob) return MISSING;
    const text = await blob.text();
    return `data:text/vtt;charset=utf-8,${encodeURIComponent(config.redact ? globalThis.SnapSiteSanitize.redactText(text) : text)}`;
  }

  // Icons often reach a mask through a stylesheet's own properties, so every small SVG is embedded.
  // An address in a custom property is read from the file that uses it, which may be in another folder.
  async function embedded(url, property = '') {
    const mask = NEEDS_EMBEDDING.test(property);
    const variable = property.startsWith('--');
    if (!mask && !variable && known.has(url) && !known.get(url).name.endsWith('.svg')) return null;
    const blob = await download(url);
    if (!blob || blob.type.startsWith('text/html')) return null;
    const svg = extensionFor(blob, url) === 'svg';
    if (!mask && blob.size > (variable ? MAX_EMBEDDED_VARIABLE : svg ? MAX_EMBEDDED_SVG : 0)) return null;
    return (await toDataUrl(blob, svg ? 'image/svg+xml' : blob.type || 'image/png')) + new URL(url).hash;
  }

  // Returns the stored file name of a stylesheet, or null. An import that closes a cycle is dropped.
  function stylesheet(url, importer) {
    if (known.has(url)) return Promise.resolve(reuse(url));
    if (importer) {
      if (waitsFor(url, importer)) return Promise.resolve(null);
      imports.set(importer, (imports.get(importer) ?? new Set()).add(url));
    }
    if (!styles.has(url)) {
      styles.set(url, (async () => {
        const blob = await download(url, Infinity, ACCEPT_STYLE);
        if (!blob) return null;
        const css = await processCss(await blob.text(), url, '', url);
        const name = await store(new Blob([css], { type: 'text/css' }), url);
        const uses = [name, ...[...css.matchAll(/[0-9a-f]{32}\.\w+/g)].map(([file]) => file)];
        for (const file of uses) for (const entry of stored.values()) if (entry.name === file) entry.uses.forEach((n) => uses.includes(n) || uses.push(n));
        stored.set(url, { name, uses, fonts: [...declaredFonts] });
        return name;
      })());
    }
    return styles.get(url);
  }

  async function processCss(css, base, prefix, importer) {
    return rewriteCss(css, async ({ url, type, property }) => {
      let full;
      try {
        full = new URL(url, base).href;
      } catch {
        return MISSING;
      }
      if (full.startsWith('data:')) return full;
      if (!/^(https?|blob):/.test(full)) return MISSING;
      if (type === 'import') {
        const name = await stylesheet(full, importer);
        return name ? prefix + name : MISSING;
      }
      if (type === 'font') declaredFonts.add(full);
      // Pages declare many font files and use few of them. A crawl shares stylesheets
      // between pages, so it needs them all.
      if (type === 'font' && !config.allFonts && loaded && !loaded.has(full)) return MISSING;
      const data = type === 'image' && await embedded(full, property);
      if (data) return data;
      const name = await asset(full, 'image');
      return name ? prefix + name : MISSING;
    });
  }

  // Fonts added with `new FontFace()` hide their URL. document.fonts lists them after the
  // fonts from stylesheets, so they line up with downloaded fonts no stylesheet mentions.
  async function scriptFonts(frame) {
    const urls = (frame.loaded ?? []).filter((url) => /\.(woff2?|ttf|otf)(\?|$)/i.test(url) && !declaredFonts.has(url));
    if (!urls.length || urls.length > frame.fonts.length) return '';
    const names = await Promise.all(urls.map((url) => asset(url, 'image')));
    return frame.fonts.slice(-urls.length).map((font, i) => names[i] && `@font-face{font-family:${JSON.stringify(font.family.replace(/^["']|["']$/g, ''))};`
      + `font-weight:${font.weight};font-style:${font.style};font-stretch:${font.stretch};unicode-range:${font.unicodeRange};`
      + `src:url("assets/${names[i]}")}`).filter(Boolean).join('').replace(/<\//g, '<\\/');
  }

  async function resolveFrame(frame) {
    const values = await Promise.all(frame.refs.map(async (ref) => {
      if (ref.kind === 'css') {
        const css = await processCss(ref.text, ref.base, 'assets/');
        return css.replace(/<\/(style)/gi, '<\\/$1');
      }
      if (ref.kind === 'track') return captions(ref.url);
      const data = ref.property && await embedded(ref.url, ref.property);
      if (data) return data;
      const name = ref.kind === 'style' ? await stylesheet(ref.url) : await asset(ref.url, ref.kind);
      return name ? `assets/${name}` : MISSING;
    }));
    const html = frame.html.replace(REF, (_, index) => values[index]);
    const fonts = await scriptFonts(frame);
    return fonts ? html.replace('</head>', () => `<style>${fonts}</style></head>`) : html;
  }

  const resolved = await Promise.all(frames.map(resolveFrame));
  const htmlByToken = new Map(frames.map((frame, i) => [frame.token, resolved[i]]).filter(([token]) => token));

  function fillFrames(html, depth = 0) {
    return html.replace(FRAME, (_, token) => {
      const child = htmlByToken.get(token);
      if (!child || depth > 5) return '';
      return escapeAttribute(`<!DOCTYPE html>${fillFrames(child, depth + 1)}`);
    });
  }

  const scripts = config.interactive && !config.redact ? "'unsafe-inline' 'unsafe-eval' 'self' file: data: blob:" : "'none'";
  const policy = `default-src 'self' file: data: blob: 'unsafe-inline'; script-src ${scripts}; connect-src 'none'`;
  const capturedAt = new Date().toISOString();
  const address = config.redact ? globalThis.SnapSiteSanitize.redactUrl(top.url) : top.url;
  const head = '<meta charset="utf-8">'
    + `<meta http-equiv="Content-Security-Policy" content="${policy}">`
    + `<meta name="snapsite-source" content="${escapeAttribute(address)}">`
    + `<meta name="snapsite-date" content="${capturedAt}">`;
  const html = top.doctype + fillFrames(resolved[0]).replace(/<head(\s[^>]*)?>/i, (tag) => tag + head);

  return {
    page: {
      url: top.url,
      title: top.title || address,
      redacted: Boolean(config.redact),
      capturedAt,
      html,
      text: frames.map((frame) => frame.text).filter(Boolean).join('\n\n'),
      links: top.links,
      assets: [...used],
      size: bytes + html.length,
      failedAssets: failed,
    },
    assets,
    stored,
    status: top.status,
  };
}
