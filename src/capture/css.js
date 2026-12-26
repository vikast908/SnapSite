// Finds every URL in a stylesheet and replaces it with the value `resolve({ url, type, property })` returns.
const TOKEN = new RegExp([
  /\/\*[\s\S]*?\*\//.source,
  /@import\s+(?:url\(\s*)?(?:"([^"]*)"|'([^']*)'|([^\s;"')]+))(?:\s*\))?/.source,
  /url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^)"'\s]+))\s*\)/.source,
  /(@font-face)\s*\{/.source,
  /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/.source,
  /\}/.source,
].join('|'), 'gi');

const unescape = (url) => url.replace(/\\([0-9a-f]{1,6})\s?|\\(.)/gi, (_, hex, char) => (hex ? String.fromCodePoint(parseInt(hex, 16)) : char));

export async function rewriteCss(css, resolve) {
  const parts = [];
  let last = 0;
  let inFontFace = false;
  for (const match of css.matchAll(TOKEN)) {
    const [text, i1, i2, i3, u1, u2, u3, fontFace] = match;
    if (fontFace) inFontFace = true;
    else if (text === '}') inFontFace = false;
    const importUrl = i1 ?? i2 ?? i3;
    const url = importUrl ?? u1 ?? u2 ?? u3;
    if (url === undefined || url === '' || url.startsWith('#')) continue;
    parts.push(css.slice(last, match.index));
    last = match.index + text.length;
    const type = importUrl !== undefined ? 'import' : inFontFace ? 'font' : 'image';
    const property = /(?:^|[;{}])\s*([\w-]+)\s*:[^;{}]*$/.exec(css.slice(Math.max(0, match.index - 500), match.index))?.[1].toLowerCase();
    parts.push(Promise.resolve(resolve({ url: unescape(url), type, property }))
      .then((value) => `${type === 'import' ? '@import ' : ''}url("${value.replace(/["\\\n]/g, '\\$&')}")`));
  }
  parts.push(css.slice(last));
  // Without scripts no custom element is ever defined, so pages that hide undefined ones would stay blank.
  return (await Promise.all(parts)).join('').replace(/:defined\b/g, ':not(snapsite-undefined)');
}
