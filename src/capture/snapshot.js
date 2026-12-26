// Injected into every frame. Copies the rendered document, without changing it,
// into HTML whose asset URLs are placeholders that assemble.js fills in.
(function () {
  if (globalThis.__snapsite) return;

  const extensionApi = typeof browser !== 'undefined' ? browser : chrome;
  const SVG = 'http://www.w3.org/2000/svg';
  const URL_IN_CSS = /url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^)"'\s]+))\s*\)/gi;
  const KEPT_LINKS = /(^|\s)(stylesheet|icon|canonical)(\s|$)/i;
  const VALUE_INPUTS = /^(password|hidden|file|submit|button|reset|image|checkbox|radio)$/;

  let frameToken = null;
  window.addEventListener('message', (event) => {
    if (event.source === window.parent && event.data?.snapsiteFrame) {
      frameToken = event.data.snapsiteFrame;
      event.stopImmediatePropagation();
    }
  }, true);

  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function shadowRootOf(element) {
    if (element.shadowRoot) return element.shadowRoot;
    try {
      return element.openOrClosedShadowRoot ?? extensionApi.dom?.openOrClosedShadowRoot(element) ?? null;
    } catch {
      return null;
    }
  }

  // Scrolls through the page so lazy content loads, then restores the position.
  async function prepare({ maxScrollIterations = 50, interactive = false } = {}) {
    if (document.hidden) return prepareHidden();
    const animations = globalThis.__snapsiteAnimations;
    const settleBy = Date.now() + 15_000;
    if (!interactive) {
      animations.start(allRoots());
      await pause(150);
      await animations.settle(settleBy);
    }
    const start = [scrollX, scrollY];
    for (let i = 0, y = 0; i < maxScrollIterations; i++) {
      y += innerHeight;
      if (y >= document.documentElement.scrollHeight) break;
      window.scrollTo({ top: y, behavior: 'instant' });
      await pause(60);
      if (!interactive) await animations.settle(settleBy);
    }
    window.scrollTo({ left: start[0], top: start[1], behavior: 'instant' });
    const deadline = Date.now() + 4000;
    const pending = () => [...document.images].some((img) => img.currentSrc && !img.complete && img.getClientRects().length);
    while (pending() && Date.now() < deadline) await pause(100);
    await Promise.race([document.fonts.ready, pause(1000)]);
    await pause(200);
    // Last, because some demos only start a moment after they were on screen.
    if (!interactive && await animations.reveal(Date.now() + 10_000)) {
      window.scrollTo({ left: start[0], top: start[1], behavior: 'instant' });
      await pause(200);
    }
  }

  // Background tabs are never drawn, so scrolling loads nothing and timers run once a second.
  // Reading a size makes the browser compute layout, which requests fonts and CSS images.
  async function prepareHidden() {
    void document.body?.offsetHeight;
    await Promise.race([document.fonts.ready, pause(3000)]);
  }

  function allRoots(root = document) {
    return [root, ...[...root.querySelectorAll('*')].flatMap((element) => {
      const shadow = shadowRootOf(element);
      return shadow ? allRoots(shadow) : [];
    })];
  }

  // Tells each child frame which <iframe> element holds it.
  function labelFrames(root = document) {
    for (const element of root.querySelectorAll('*')) {
      if (element.localName === 'iframe' || element.localName === 'frame') {
        element.__snapsiteToken ??= Math.random().toString(36).slice(2, 12);
        element.contentWindow?.postMessage({ snapsiteFrame: element.__snapsiteToken }, '*');
      }
      const shadow = shadowRootOf(element);
      if (shadow) labelFrames(shadow);
    }
  }

  function parseSrcset(value) {
    return [...value.matchAll(/([^\s,]\S*[^\s,]|[^\s,])(?:\s+([\d.]+)([wx]))?\s*(?:,|$)/g)]
      .map(([, url, size, unit]) => ({ url, size: Number(size) || 1, unit: unit || 'x' }));
  }

  function allCanvases(root = document) {
    return [...root.querySelectorAll('*')].flatMap((element) => {
      if (element.localName === 'canvas') return element.width && element.height ? [element] : [];
      const shadow = shadowRootOf(element);
      return shadow ? allCanvases(shadow) : [];
    });
  }

  // WebGL clears its buffer once a frame is shown, so it is only readable right after
  // the page draws. Registering from a timer puts our callback after the page's own.
  async function readCanvases() {
    const images = new Map();
    const canvases = allCanvases();
    const read = () => {
      for (const canvas of canvases) {
        try {
          const copy = document.createElement('canvas');
          copy.width = canvas.width;
          copy.height = canvas.height;
          copy.getContext('2d').drawImage(canvas, 0, 0);
          images.set(canvas, copy.toDataURL());
        } catch { /* drawn from another origin's images */ }
      }
    };
    if (document.hidden) read();
    else if (canvases.length) {
      await Promise.race([
        new Promise((resolve) => {
          requestAnimationFrame(() => setTimeout(() => requestAnimationFrame(() => resolve(read()))));
        }),
        pause(1000),
      ]);
    }
    return images;
  }

  async function snapshot(options = {}) {
    const canvases = await readCanvases();
    const recorded = globalThis.__snapsiteAnimations.finish();
    const doc = document.implementation.createHTMLDocument('');
    const base = document.baseURI;
    const refs = [];
    const refByKey = new Map();
    const sprites = [];
    const rootSprites = new Map();

    function absolute(url) {
      try {
        return new URL(url, base).href;
      } catch {
        return null;
      }
    }

    function addRef(ref) {
      const key = ref.url && `${ref.kind} ${ref.property ?? ''} ${ref.url}`;
      if (key && refByKey.has(key)) return refByKey.get(key);
      const placeholder = `snapsite-ref-${refs.length}-end`;
      refs.push(ref);
      if (key) refByKey.set(key, placeholder);
      return placeholder;
    }

    function assetRef(url, kind = 'image', property = undefined) {
      const full = absolute(url?.trim());
      if (!full || !/^(https?|blob|data|file):/.test(full)) return 'data:,';
      if (full.startsWith('data:') && full.length < 2048) return full;
      return addRef({ kind, url: full, property });
    }

    function rewriteInlineCss(css) {
      return css.replace(URL_IN_CSS, (match, a, b, c, index) => {
        const url = (a ?? b ?? c).trim();
        if (!url || url.startsWith('#')) return match;
        // Some properties cannot use files; see embedded() in assemble.js.
        const property = /([\w-]+)\s*:[^;]*$/.exec(css.slice(0, index))?.[1].toLowerCase();
        return `url("${assetRef(url, 'image', property)}")`;
      });
    }

    function sheetText(sheet) {
      try {
        return [...sheet.cssRules].map((rule) => rule.cssText).join('\n');
      } catch {
        return '';
      }
    }

    function styleText(element) {
      const text = element.textContent;
      const sheet = element.sheet;
      if (!sheet || text.includes('@import')) return text;
      try {
        // Libraries such as styled-components insert rules that never appear in the text.
        const parsed = new CSSStyleSheet();
        parsed.replaceSync(text);
        return parsed.cssRules.length === sheet.cssRules.length ? text : sheetText(sheet);
      } catch {
        return text;
      }
    }

    function makeStyle(text, media) {
      const style = doc.createElement('style');
      if (media) style.setAttribute('media', media);
      style.textContent = addRef({ kind: 'css', text, base });
      return style;
    }

    function copyLink(element, copy) {
      if (!KEPT_LINKS.test(element.rel)) return null;
      if (element.relList.contains('stylesheet')) {
        if (element.disabled || element.relList.contains('alternate') || !element.href) return null;
        if (element.href.startsWith('blob:')) return makeStyle(sheetText(element.sheet), element.media);
        copy.setAttribute('href', addRef({ kind: 'style', url: element.href }));
      } else if (element.relList.contains('icon')) {
        copy.setAttribute('href', assetRef(element.href));
      } else {
        copy.setAttribute('href', element.href);
      }
      return copy;
    }

    function copyImage(element, copy) {
      const pending = !element.complete || !element.naturalWidth;
      const lazy = pending && ['data-src', 'data-lazy-src', 'data-original'].map((name) => element.getAttribute(name)).find(Boolean);
      const lazySet = pending && element.getAttribute('data-srcset');
      const srcset = element.getAttribute('srcset') || '';
      const inPicture = element.parentElement?.localName === 'picture';
      ['srcset', 'sizes', 'loading'].forEach((name) => copy.removeAttribute(name));
      const url = lazy || (lazySet && parseSrcset(lazySet)[0]?.url) || element.currentSrc || element.getAttribute('src') || parseSrcset(srcset)[0]?.url;
      if (!url) return;
      let density = 1;
      if (srcset || inPicture) {
        const sets = [srcset];
        if (inPicture) element.parentElement.querySelectorAll('source').forEach((s) => sets.push(s.getAttribute('srcset') || ''));
        const chosen = sets.flatMap(parseSrcset).find((c) => absolute(c.url) === url);
        if (chosen?.unit === 'x') density = chosen.size;
        else if (chosen && element.naturalWidth) density = chosen.size / element.naturalWidth;
      }
      const ref = assetRef(url);
      if (Math.abs(density - 1) < 0.01) {
        copy.setAttribute('src', ref);
      } else {
        // Keeps the image's natural size, which layout may depend on.
        copy.removeAttribute('src');
        copy.setAttribute('srcset', `${ref} ${density.toFixed(4)}x`);
      }
    }

    function drawFrame(source, width, height) {
      if (!width || !height) return null;
      try {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        canvas.getContext('2d').drawImage(source, 0, 0, width, height);
        return assetRef(canvas.toDataURL('image/jpeg', 0.85));
      } catch {
        return null;
      }
    }

    function copyMedia(element, copy) {
      const isVideo = element.localName === 'video';
      const url = element.currentSrc || element.src;
      copy.removeAttribute('src');
      copy.removeAttribute('preload');
      if (element.muted) copy.setAttribute('muted', '');
      if (isVideo) {
        const poster = element.getAttribute('poster');
        const frame = element.readyState >= 2 && drawFrame(element, element.videoWidth, element.videoHeight);
        if (frame) copy.setAttribute('poster', frame);
        else if (poster) copy.setAttribute('poster', assetRef(poster));
      }
      if (/^https?:/.test(url) && !(isVideo && options.skipVideo)) copy.setAttribute('src', assetRef(url, 'media'));
    }

    function copyCanvas(element, copy) {
      const url = canvases.get(element);
      if (!url) return;
      const style = copy.getAttribute('style');
      copy.setAttribute('style', `${style ? `${style};` : ''}background:url("${assetRef(url)}") 0 0/100% 100% no-repeat`);
    }

    function copyFrame(element, copy) {
      // Scripts of a frame from another site must not reach the saved page around it.
      const sameSite = Boolean(element.contentDocument);
      const runsScripts = options.interactive && (!element.hasAttribute('sandbox') || element.sandbox.contains('allow-scripts'));
      ['src', 'loading', 'sandbox', 'allow'].forEach((name) => copy.removeAttribute(name));
      const token = element.__snapsiteToken;
      const rect = element.getBoundingClientRect();
      if (!token || rect.width < 2 || rect.height < 2) {
        copy.removeAttribute('srcdoc');
        return;
      }
      copy.setAttribute('srcdoc', `snapsite-frame-${token}-end`);
      copy.setAttribute('data-snapsite-src', element.src);
      copy.setAttribute('sandbox', `allow-popups${sameSite || !runsScripts ? ' allow-same-origin' : ''}${runsScripts ? ' allow-scripts' : ''}`);
    }

    function copyFormState(element, copy) {
      if (element.localName === 'input') {
        if (element.type === 'checkbox' || element.type === 'radio') copy.toggleAttribute('checked', element.checked);
        else if (element.type === 'image') copy.setAttribute('src', assetRef(element.src));
        else if (!VALUE_INPUTS.test(element.type)) copy.setAttribute('value', element.value);
      } else if (element.localName === 'option') {
        copy.toggleAttribute('selected', element.selected);
      }
    }

    function copyUse(element, copy, root) {
      const href = element.href?.baseVal;
      if (!href || href.startsWith('#')) return;
      const full = absolute(href);
      const [file, id] = full?.split('#') ?? [];
      if (!id) return;
      copy.removeAttribute('xlink:href');
      if (file === location.href.split('#')[0]) copy.setAttribute('href', `#${id}`);
      else sprites.push({ file, id, copy, root });
    }

    // Styles set through element.animate() exist only while scripts run.
    const animated = new Map();
    for (const animation of document.getAnimations()) {
      if (animation instanceof CSSAnimation || animation instanceof CSSTransition) continue;
      const target = animation.effect?.target;
      if (!target || animation.effect.pseudoElement) continue;
      const names = animated.get(target) ?? new Set();
      for (const frame of animation.effect.getKeyframes()) {
        Object.keys(frame).forEach((name) => /^(offset|computedOffset|easing|composite)$/.test(name) || names.add(name));
      }
      animated.set(target, names);
    }

    function copyAttributes(element, copy) {
      for (const { name, value } of element.attributes) {
        if (/^(nonce|integrity|crossorigin|ping)$/i.test(name)) continue;
        try {
          copy.setAttribute(name, name === 'style' ? rewriteInlineCss(value) : value);
        } catch { /* attribute names that only a parser can create */ }
      }
      if (animated.has(element)) {
        const computed = getComputedStyle(element);
        const frozen = [...animated.get(element)].map((name) => {
          const property = name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
          return `${property}:${computed.getPropertyValue(property)}`;
        });
        copy.setAttribute('style', `${copy.getAttribute('style') || ''};${rewriteInlineCss(frozen.join(';'))}`);
      }
      if (recorded.styles.has(element)) copy.setAttribute('style', `${copy.getAttribute('style') || ''};${recorded.styles.get(element)}`);
      if (copy.hasAttribute('background')) copy.setAttribute('background', assetRef(copy.getAttribute('background')));
    }

    function copyChildren(source, target, root) {
      for (const child of recorded.contents.get(source) ?? source.childNodes) {
        const copy = copyNode(child, root);
        if (copy) target.appendChild(copy);
      }
    }

    function appendAdoptedStyles(scope, target) {
      for (const sheet of scope.adoptedStyleSheets ?? []) {
        if (!sheet.disabled) target.appendChild(makeStyle(sheetText(sheet), sheet.media.mediaText));
      }
    }

    function copyNode(node, root) {
      if (node.nodeType === Node.TEXT_NODE) return doc.createTextNode(node.data);
      if (node.nodeType !== Node.ELEMENT_NODE) return null;
      const tag = node.localName;
      const isHtml = node.namespaceURI === 'http://www.w3.org/1999/xhtml';
      if (tag === 'noscript' || tag === 'base') return null;
      if (tag === 'script' && (!options.interactive || /json|speculationrules/.test(node.type))) return null;
      if (tag === 'meta' && /^(content-security-policy|refresh|x-frame-options)$/i.test(node.httpEquiv)) return null;
      if (tag === 'meta' && node.hasAttribute('charset')) return null;
      if (tag === 'source' && node.parentElement?.localName !== 'audio') return null;

      const copy = doc.createElementNS(node.namespaceURI, node.nodeName.includes(':') ? node.nodeName : tag);
      copyAttributes(node, copy);

      if (isHtml) {
        switch (tag) {
          case 'style':
            return node.sheet?.disabled ? null : makeStyle(styleText(node), node.media);
          case 'link':
            return copyLink(node, copy);
          case 'script':
            if (node.src) copy.setAttribute('src', assetRef(node.src, 'script'));
            else copy.textContent = node.textContent;
            return copy;
          case 'textarea':
            copy.textContent = node.value;
            return copy;
          case 'template':
            copy.content.append(...[...node.content.childNodes].map((n) => copyNode(n, root)).filter(Boolean));
            return copy;
          case 'img': copyImage(node, copy); break;
          case 'video':
          case 'audio': copyMedia(node, copy); break;
          case 'source': return null;
          case 'track':
            if (!node.src) return null;
            // Always a reference, even for data: URLs, so captions can be redacted.
            copy.setAttribute('src', addRef({ kind: 'track', url: node.src }));
            return copy;
          case 'canvas': copyCanvas(node, copy); break;
          case 'iframe':
          case 'frame': copyFrame(node, copy); break;
          case 'input':
          case 'option': copyFormState(node, copy); break;
          case 'object': if (node.data) copy.setAttribute('data', assetRef(node.data, 'media')); break;
          case 'embed': if (node.src) copy.setAttribute('src', assetRef(node.src, 'media')); break;
          case 'a':
          case 'area': {
            const href = node.getAttribute('href');
            if (href && !href.startsWith('#') && !/^javascript:/i.test(href.trim())) copy.setAttribute('href', node.href);
            break;
          }
          case 'form': if (node.getAttribute('action')) copy.setAttribute('action', absolute(node.getAttribute('action')) || ''); break;
        }
      } else if (node.namespaceURI === SVG) {
        if (tag === 'use') copyUse(node, copy, root);
        if ((tag === 'image' || tag === 'feImage') && node.href?.baseVal) {
          copy.removeAttribute('xlink:href');
          copy.setAttribute('href', assetRef(node.href.baseVal));
        }
        if (tag === 'style') copy.textContent = addRef({ kind: 'css', text: node.textContent, base });
        if (tag === 'style') return copy;
      }

      const shadow = shadowRootOf(node);
      if (shadow) {
        const template = doc.createElement('template');
        template.setAttribute('shadowrootmode', shadow.mode === 'closed' ? 'closed' : 'open');
        copyChildren(shadow, template.content, template.content);
        appendAdoptedStyles(shadow, template.content);
        copy.appendChild(template);
      }
      if (/^(pre|listing)$/.test(tag) && node.firstChild?.data?.startsWith('\n')) copy.appendChild(doc.createTextNode('\n'));
      copyChildren(node, copy, root);
      if (recorded.sheets.has(node)) {
        const style = doc.createElementNS(SVG, 'style');
        style.textContent = recorded.sheets.get(node);
        copy.setAttribute('data-snapsite-loop', '');
        copy.prepend(style);
      }
      return copy;
    }

    const html = doc.importNode(document.documentElement, false);
    [...html.attributes].forEach((a) => html.removeAttribute(a.name));
    copyAttributes(document.documentElement, html);
    copyChildren(document.documentElement, html, doc);
    doc.replaceChild(html, doc.documentElement);
    appendAdoptedStyles(document, doc.head ?? html);

    // Files only allow <use> to reach symbols in the same document.
    const spriteFiles = new Map();
    for (const { file, id, copy, root } of sprites) {
      if (!spriteFiles.has(file)) {
        spriteFiles.set(file, fetch(file).then((r) => (r.ok ? r.text() : ''))
          .then((text) => new DOMParser().parseFromString(text, 'image/svg+xml')).catch(() => null));
      }
      const symbol = (await spriteFiles.get(file))?.getElementById(id);
      if (!symbol) continue;
      const target = root === doc ? (doc.body ?? html) : root;
      if (!rootSprites.has(target)) {
        const holder = doc.createElementNS(SVG, 'svg');
        holder.setAttribute('style', 'position:absolute;width:0;height:0;overflow:hidden');
        target.appendChild(holder);
        rootSprites.set(target, new Map([['', holder]]));
      }
      const added = rootSprites.get(target);
      const key = `${file}#${id}`;
      if (!added.has(key)) {
        const local = `snapsite-sprite-${added.size}`;
        const imported = doc.importNode(symbol, true);
        imported.id = local;
        added.get('').appendChild(imported);
        added.set(key, local);
      }
      copy.setAttribute('href', `#${added.get(key)}`);
    }

    globalThis.SnapSiteSanitize.sanitizeDocument(doc, {
      stripScripts: !options.interactive, redact: options.redact, skipVideo: options.skipVideo,
    });

    const clean = options.redact ? globalThis.SnapSiteSanitize.redactText : (text) => text;
    const entries = performance.getEntriesByType('resource');
    return {
      token: frameToken,
      status: performance.getEntriesByType('navigation')[0]?.responseStatus ?? 0,
      url: location.href,
      title: clean(document.title),
      text: clean(document.body?.innerText ?? '').slice(0, 2_000_000),
      links: [...new Set([...document.links].map((a) => a.href.split('#')[0]).filter((href) => /^https?:/.test(href)))],
      doctype: document.doctype ? new XMLSerializer().serializeToString(document.doctype) : '',
      html: doc.documentElement.outerHTML,
      refs,
      fonts: [...document.fonts].filter((f) => f.status === 'loaded')
        .map(({ family, weight, style, stretch, unicodeRange }) => ({ family, weight, style, stretch, unicodeRange })),
      // The browser stops recording at 250 entries, so a full list proves nothing.
      loaded: entries.length < 250 ? entries.map((e) => e.name) : null,
    };
  }

  // Last resort for hosts that reject requests without the page's referrer, and for blob: URLs.
  async function fetchFromPage(url) {
    try {
      const response = await fetch(url);
      if (!response.ok) return null;
      const blob = await response.blob();
      if (blob.size > 20_000_000) return null;
      return await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(blob);
      });
    } catch {
      return null;
    }
  }

  globalThis.__snapsite = { prepare, labelFrames, snapshot, fetchFromPage };
})();
