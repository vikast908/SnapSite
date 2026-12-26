// Privacy and content filters applied to a captured document before it is saved.
(function () {
  const MASK = '[redacted]';
  const EMAIL = /[\w.+-]+(?:@|%40)[\w-]+(?:\.[\w-]+)+/gi;
  const PHONE = /(?<![\w.])\+?\(?\d{1,4}\)?(?:[\s.-]\(?\d{2,5}\)?){2,4}(?!\w|\.\d)/g;
  const INTERNATIONAL_PHONE = /(?<![\w+])\+\d{9,15}(?!\d)/g;
  const CARD = /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g;
  const TOKEN = /\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}\b/g;
  const SECRET_META = /csrf|xsrf|token|nonce/i;
  const TEXT_ATTRIBUTES = ['title', 'alt', 'placeholder', 'aria-label', 'content', 'value'];

  function passesLuhn(digits) {
    let sum = 0;
    for (let i = 0; i < digits.length; i++) {
      let d = Number(digits[digits.length - 1 - i]);
      if (i % 2) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
      sum += d;
    }
    return sum % 10 === 0;
  }

  function redactText(text) {
    return text
      .replace(EMAIL, MASK)
      .replace(CARD, (m) => (passesLuhn(m.replace(/\D/g, '')) ? MASK : m))
      .replace(PHONE, (m) => {
        const digits = m.replace(/\D/g, '').length;
        return digits >= 9 && digits <= 15 && !/^\d{4}-\d{2}-\d{2}/.test(m) ? MASK : m;
      })
      .replace(INTERNATIONAL_PHONE, MASK)
      .replace(TOKEN, MASK);
  }

  // The address of a saved page. Its host stays, so the address remains valid.
  function redactUrl(url) {
    const { origin, pathname, search, hash } = new URL(url);
    return origin + redactText(pathname + search + hash);
  }

  // Includes <template> contents, which querySelectorAll does not reach.
  function eachRoot(root, visit) {
    visit(root);
    root.querySelectorAll('template').forEach((t) => eachRoot(t.content, visit));
  }

  function removeSecrets(root) {
    root.querySelectorAll('input[type="hidden" i], input[type="password" i]').forEach((el) => el.removeAttribute('value'));
    root.querySelectorAll('meta[name]').forEach((el) => {
      if (SECRET_META.test(el.getAttribute('name'))) el.remove();
    });
  }

  function removeScripts(root) {
    root.querySelectorAll('script, link[rel="modulepreload" i], link[as="script" i]').forEach((el) => el.remove());
    root.querySelectorAll('*').forEach((el) => {
      for (const { name, value } of [...el.attributes]) {
        if (/^on/i.test(name) || (/^(href|src|action|formaction)$/i.test(name) && /^\s*javascript:/i.test(value))) {
          el.removeAttribute(name);
        }
      }
    });
  }

  function redact(root) {
    root.querySelectorAll('[contenteditable]:not([contenteditable="false" i])').forEach((el) => { el.textContent = ''; });
    root.querySelectorAll('[data-gi-content]').forEach((el) => el.removeAttribute('data-gi-content'));
    root.querySelectorAll('input, textarea').forEach((el) => {
      if (el.matches('[type="submit" i], [type="button" i], [type="reset" i]')) return;
      el.removeAttribute('value');
      if (el.localName === 'textarea') el.textContent = '';
    });
    root.querySelectorAll('[checked]').forEach((el) => el.removeAttribute('checked'));
    root.querySelectorAll('option[selected]').forEach((el) => el.removeAttribute('selected'));
    const doc = root.ownerDocument || root;
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_COMMENT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.parentNode?.localName === 'style') continue;
      const clean = redactText(node.data);
      if (clean !== node.data) node.data = clean;
    }
    root.querySelectorAll('*').forEach((el) => {
      for (const name of TEXT_ATTRIBUTES) {
        const value = el.getAttribute(name);
        if (value && !value.startsWith('data:')) el.setAttribute(name, redactText(value));
      }
      for (const { name, value } of [...el.attributes]) {
        if (/^(href|action|formaction|data-snapsite-src)$/i.test(name)) {
          if (/^(mailto|tel):/i.test(value)) el.removeAttribute(name);
          // Paths stay readable, because long page names look like tokens.
          else if (!value.startsWith('data:')) el.setAttribute(name, value.replace(/[?#].*$/s, redactText));
        } else if (/^data-(?!gi-|snapsite-)/i.test(name) && !/^(data:|assets\/)/.test(value)) {
          el.setAttribute(name, redactText(value));
        }
      }
    });
  }

  function sanitizeFrames(root, options) {
    root.querySelectorAll('iframe, frame').forEach((el) => {
      if (el.hasAttribute('srcdoc')) el.setAttribute('srcdoc', sanitizeHtml(el.getAttribute('srcdoc'), options));
      // Frames saved from a URL are cleaned when downloaded; the sandbox covers documents written into data: URLs.
      if (options.stripScripts || options.redact) el.setAttribute('sandbox', '');
      if (options.redact && /^data:text\/html(?!;base64)/i.test(el.getAttribute('src') || '')) el.removeAttribute('src');
    });
  }

  function sanitizeDocument(doc, options = {}) {
    eachRoot(doc, (root) => {
      removeSecrets(root);
      // Page scripts often carry account data as inline JSON, so redaction removes them too.
      if (options.stripScripts || options.redact) removeScripts(root);
      if (options.skipVideo) root.querySelectorAll('video source, video track').forEach((el) => el.remove());
      if (options.skipVideo) root.querySelectorAll('video').forEach((el) => el.removeAttribute('src'));
      if (options.redact) redact(root);
    });
    return doc;
  }

  function sanitizeHtml(html, options) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    eachRoot(doc, (root) => sanitizeFrames(root, options));
    sanitizeDocument(doc, options);
    const type = doc.doctype ? new XMLSerializer().serializeToString(doc.doctype) : '<!DOCTYPE html>';
    return `${type}\n${doc.documentElement.outerHTML}`;
  }

  globalThis.SnapSiteSanitize = { redactText, redactUrl, sanitizeDocument, sanitizeHtml };
})();
