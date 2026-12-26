// Records SVGs that scripts redraw, such as Lottie animations, so a copy without scripts still plays them.
// A loop becomes CSS keyframes. When no loop is found, the fullest frame seen is kept.
// Also notices content that scripts empty while the page is scrolled, such as a chat demo that starts again.
(function () {
  if (globalThis.__snapsiteAnimations) return;

  const PROPERTIES = ['transform', 'opacity', 'display', 'visibility', 'd', 'fill', 'fill-opacity', 'stroke', 'stroke-opacity',
    'stroke-width', 'stroke-dasharray', 'stroke-dashoffset'];
  const INTERVAL = 66; // ms between samples
  const SETTLED = 1500; // ms without a change
  const OVERLAP = 15; // samples that must repeat before a loop is believed
  const EVIDENCE = 45; // samples needed before looking for one
  const SHORTEST_LOOP = 6; // samples
  const MAX_POINTS = 400_000;
  const MAX_CSS = 4_000_000;

  const drawings = new Map(); // outermost <svg> -> its recording
  const pending = new Map(); // element -> Map(attribute -> value before its first change since the last sample)
  const emptied = new Map(); // element -> the nodes it lost
  const touched = new Set(); // HTML elements whose class or style a script changed
  let observer = null;
  let lastSample = 0;

  const numbers = (value) => (value === 'none' ? [0] : value.match(/-?[\d.]+(?:e-?\d+)?/g)?.slice(0, 6).map(Number) ?? [1]);
  const round = (value) => value.replace(/-?\d*\.\d{5,}(?:e-?\d+)?/g, (n) => String(Number(Number(n).toFixed(4))));

  function outermost(element) {
    let svg = element.ownerSVGElement ?? (element.localName === 'svg' ? element : null);
    while (svg?.ownerSVGElement) svg = svg.ownerSVGElement;
    return svg;
  }

  function before(property, attribute, old) {
    if (attribute !== 'style') return old;
    return new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`).exec(old ?? '')?.[1].trim() ?? null;
  }

  function sample(now) {
    lastSample = now;
    const changed = new Map();
    for (const [element, attributes] of pending) {
      const svg = element.isConnected && outermost(element);
      if (!svg) continue;
      if (!changed.has(svg)) changed.set(svg, []);
      changed.get(svg).push([element, attributes]);
    }
    pending.clear();
    for (const [svg, elements] of changed) {
      if (!drawings.has(svg)) drawings.set(svg, { times: [], tracks: new Map(), points: 0, last: now, done: false, loop: null });
      const drawing = drawings.get(svg);
      if (drawing.done) continue;
      drawing.last = now;
      const index = drawing.times.push(now) - 1;
      for (const [element, attributes] of elements) {
        const computed = getComputedStyle(element);
        const known = drawing.tracks.get(element) ?? new Map();
        drawing.tracks.set(element, known);
        for (const [attribute, old] of attributes) {
          const names = attribute === 'style' ? PROPERTIES.filter((name) => known.has(name) || element.style.getPropertyValue(name)) : [attribute];
          for (const name of names) {
            const value = round(computed.getPropertyValue(name));
            if (!value || value.includes('url(')) continue;
            if (!known.has(name)) known.set(name, { first: round(before(name, attribute, old) ?? value), points: [] });
            const track = known.get(name);
            if ((track.points.at(-1)?.value ?? track.first) === value) continue;
            track.points.push({ index, value });
            drawing.points++;
          }
        }
      }
      if (drawing.points > MAX_POINTS) drawing.done = true;
    }
    // Drawings that hold still get samples too, so time passes at the same rate for all.
    for (const [svg, drawing] of drawings) if (!drawing.done && !changed.has(svg)) drawing.times.push(now);
  }

  function tick(now) {
    if (!observer) return;
    if (now - lastSample >= INTERVAL - 4) sample(now);
    requestAnimationFrame(tick);
  }

  // Busy pages are sampled unevenly, so everything is read on an even grid: the sample to use at each step.
  function gridOf({ times }) {
    const grid = [];
    for (let at = times[0], index = 0; at <= times.at(-1); at += INTERVAL) {
      while (times[index + 1] <= at) index++;
      grid.push(index);
    }
    return grid;
  }

  function valuesOf(track, grid) {
    let next = 0;
    let value = track.first;
    return grid.map((index) => {
      while (track.points[next]?.index <= index) value = track.points[next++].value;
      return value;
    });
  }

  const allTracks = (drawing) => [...drawing.tracks.values()].flatMap((known) => [...known.values()]);

  // The number of grid steps after which the drawing repeats, or null. Compares movements rather than
  // positions, because a drawing that holds still for a while looks the same at any distance.
  function findLoop(drawing) {
    const grid = gridOf(drawing);
    const count = grid.length;
    if (count < EVIDENCE) return null;
    const rows = [];
    for (const track of allTracks(drawing).sort((a, b) => b.points.length - a.points.length).slice(0, 150)) {
      const vectors = valuesOf(track, grid).map(numbers);
      for (let n = 0; n < Math.min(...vectors.map((v) => v.length)); n++) {
        const row = Float64Array.from(vectors, (v) => v[n]);
        const range = row.reduce((a, b) => Math.max(a, b)) - row.reduce((a, b) => Math.min(a, b));
        // The change across five steps, so a movement seen one step late still matches.
        if (range > 1e-3) rows.push(row.map((x, i) => (row[Math.min(count - 1, i + 2)] - row[Math.max(0, i - 3)]) / range));
      }
    }
    const moved = new Float64Array(count + 1); // running total of all movement
    for (let i = 0; i < count; i++) moved[i + 1] = moved[i] + rows.reduce((sum, row) => sum + Math.abs(row[i]), 0);
    // 0 when every movement happens again after `lag` steps, 1 when none does.
    const mismatch = (lag) => {
      const compared = moved[count - lag] + moved[count] - moved[lag];
      if (moved[count - lag] < moved[count] * 0.05) return 1;
      let sum = 0;
      for (const row of rows) for (let i = lag; i < count; i++) sum += Math.abs(row[i] - row[i - lag]);
      return sum / compared;
    };
    let previous = 1;
    for (let lag = SHORTEST_LOOP; count - lag >= Math.max(OVERLAP, lag / 4); lag++) {
      const score = mismatch(lag);
      if (previous < 0.4 && score >= previous) return lag - 1;
      previous = score;
    }
    return null;
  }

  function check() {
    for (const drawing of drawings.values()) {
      if (drawing.done) continue;
      drawing.loop = findLoop(drawing);
      if (drawing.loop || performance.now() - drawing.last > SETTLED) drawing.done = true;
    }
  }

  const textIn = (nodes) => nodes.reduce((sum, node) => sum + (node.textContent?.length ?? 0), 0);

  const SEEN = { opacityProperty: true, visibilityProperty: true };

  function visibleText(element) {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let length = 0;
    while (walker.nextNode()) if (walker.currentNode.parentElement.checkVisibility(SEEN)) length += walker.currentNode.length;
    return length;
  }

  function noteRemovals(records) {
    const removed = new Map();
    for (const { type, target, removedNodes } of records) {
      if (type !== 'childList' || !removedNodes.length || !(target instanceof HTMLElement) || target === document.body) continue;
      removed.set(target, [...(removed.get(target) ?? []), ...removedNodes]);
    }
    for (const [target, nodes] of removed) {
      const gone = nodes.filter((node) => node.parentNode !== target);
      if (textIn(gone) > textIn(emptied.get(target) ?? [])) emptied.set(target, gone);
    }
  }

  // The removed content of elements that kept their size but lost most of their text.
  function restored() {
    const contents = new Map();
    for (const [element, nodes] of emptied) {
      if (!element.isConnected || visibleText(element) >= textIn(nodes) * 0.6) continue;
      // Something else took its place, such as pictures after a loading message.
      if (element.querySelector('img, picture, svg, canvas, video, iframe') && !nodes.some((node) => node.querySelector?.('img, picture, svg, canvas, video, iframe'))) continue;
      const { width, height } = element.getBoundingClientRect();
      if (width > 40 && height > 40) contents.set(element, nodes);
    }
    emptied.clear();
    return contents;
  }

  // Has a place on the page but cannot be seen yet. Menus and banners that float over the page do not count.
  function awaitsReveal(element) {
    if (!element.isConnected || !element.checkVisibility()) return false;
    if (element.checkVisibility(SEEN)) return false;
    const { left, right, width, height } = element.getBoundingClientRect();
    if (width < 40 || height < 10 || right < 0 || left > innerWidth) return false;
    for (let e = element; e; e = e.parentElement) if (getComputedStyle(e).position === 'fixed') return false;
    return true;
  }

  /** Returns to content that only appears while it is on screen, and gives it time to. True if it scrolled. */
  async function reveal(deadline) {
    const waiting = new Set([...touched].filter(awaitsReveal));
    const moved = waiting.size > 0;
    while (waiting.size && Date.now() < deadline && !document.hidden) {
      const { top, height } = waiting.values().next().value.getBoundingClientRect();
      window.scrollTo({ top: scrollY + top - (innerHeight - height) / 2, behavior: 'instant' });
      await new Promise((resolve) => setTimeout(resolve, 100));
      const here = [...waiting].filter((element, i) => {
        const box = element.getBoundingClientRect();
        return i === 0 || (box.bottom > 0 && box.top < innerHeight);
      });
      const until = Math.min(deadline, Date.now() + 3500);
      while (here.some(awaitsReveal) && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 150));
      await new Promise((resolve) => setTimeout(resolve, 400)); // the rest of a fade
      here.forEach((element) => waiting.delete(element));
    }
    return moved;
  }

  /** Watches the page. `roots` are the document and its shadow roots. */
  function start(roots) {
    drawings.clear();
    emptied.clear();
    touched.clear();
    observer = new MutationObserver((records) => {
      noteRemovals(records);
      for (const { target, attributeName, oldValue } of records) {
        if (attributeName && target instanceof HTMLElement && touched.size < 5000) touched.add(target);
        if (!attributeName || attributeName === 'class' || !(target instanceof SVGElement)) continue;
        if (!pending.has(target)) pending.set(target, new Map());
        const attributes = pending.get(target);
        if (!attributes.has(attributeName)) attributes.set(attributeName, oldValue);
      }
    });
    for (const root of roots) observer.observe(root, { subtree: true, childList: true, attributes: true, attributeOldValue: true, attributeFilter: ['class', 'style', ...PROPERTIES] });
    requestAnimationFrame(tick);
  }

  /** Waits while drawings on screen are still being recorded. */
  async function settle(deadline) {
    const onScreen = (svg) => {
      const { top, bottom, width } = svg.getBoundingClientRect();
      return width && bottom > 0 && top < innerHeight;
    };
    for (;;) {
      check();
      if (Date.now() > deadline || document.hidden) return;
      if (![...drawings].some(([svg, drawing]) => !drawing.done && svg.isConnected && onScreen(svg))) return;
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }

  // Leaves out points that lie on a straight line between their neighbours.
  function simplify(points) {
    const kept = [points[0]];
    let from = 0;
    const fits = (a, b) => {
      const start = numbers(points[a].value);
      const end = numbers(points[b].value);
      if (start.length < 6 && points[a].value.length > 24) return false;
      for (let i = a + 1; i < b; i++) {
        const share = (points[i].at - points[a].at) / (points[b].at - points[a].at);
        const value = numbers(points[i].value);
        if (value.length !== start.length || value.length !== end.length) return false;
        if (value.some((n, k) => Math.abs(n - start[k] - (end[k] - start[k]) * share) > (value.length === 6 && k > 3 ? 0.08 : 0.004))) return false;
      }
      return true;
    };
    for (let i = 2; i < points.length; i++) {
      if (fits(from, i)) continue;
      from = i - 1;
      kept.push(points[from]);
    }
    kept.push(points.at(-1));
    return kept;
  }

  /** Stops watching. Returns the inline style and the emptied content each element needs, and the stylesheet each <svg> needs. */
  function finish() {
    const styles = new Map();
    const sheets = new Map();
    const contents = observer ? restored() : new Map();
    if (!observer) return { styles, sheets, contents };
    check();
    observer.disconnect();
    observer = null;
    pending.clear();
    let id = 0;
    for (const [svg, drawing] of drawings) {
      const { loop, tracks, times } = drawing;
      // A drawing that came to rest already shows its last frame.
      if (!loop && (!times.length || performance.now() - drawing.last > SETTLED)) continue;
      const grid = gridOf(drawing);
      const count = grid.length;
      const start = loop ? count - 1 - loop : 0;

      const shown = new Float64Array(count);
      const timelines = new Map();
      for (const [element, known] of tracks) {
        const own = new Map([...known].map(([name, track]) => [name, valuesOf(track, grid)]));
        timelines.set(element, own);
        for (let i = start; i < count; i++) {
          const visible = own.get('display')?.[i] !== 'none' && own.get('visibility')?.[i] !== 'hidden';
          shown[i] += visible ? Number(own.get('opacity')?.[i] ?? 1) : 0;
        }
      }
      let best = start;
      for (let i = start; i < count; i++) if (shown[i] >= shown[best]) best = i;

      const names = new Map();
      const inline = new Map();
      let size = 0;
      for (const [element, own] of timelines) {
        const still = [];
        const moving = [];
        for (const [name, values] of own) {
          still.push(`${name}:${values[best]}`);
          if (!loop) continue;
          const points = [];
          for (let i = start; i < count; i++) {
            const edge = i === start || i === count - 1;
            if (edge || values[i] !== values[i - 1] || values[i] !== values[i + 1]) points.push({ at: (i - start) / loop, value: values[i] });
          }
          if (points.every(({ value }) => value === points[0].value)) continue;
          const body = simplify(points).map(({ at, value }) => `${Number((at * 100).toFixed(2))}%{${name}:${value}}`).join('');
          if (!names.has(body)) {
            names.set(body, `snapsite-${id++}`);
            size += body.length;
          }
          moving.push(names.get(body));
        }
        inline.set(element, { still, moving });
      }
      const plays = loop && size < MAX_CSS;
      const length = loop * INTERVAL;
      const offset = (best - start) * INTERVAL;
      for (const [element, { still, moving }] of inline) {
        if (plays && moving.length) still.push(`animation:${moving.map((name) => `${name} ${length}ms linear -${offset}ms infinite`).join(',')}`);
        styles.set(element, still.join(';'));
      }
      if (plays) {
        sheets.set(svg, `${[...names].map(([body, name]) => `@keyframes ${name}{${body}}`).join('\n')}
@media (prefers-reduced-motion:reduce){[data-snapsite-loop],[data-snapsite-loop] *{animation:none!important}}`);
      }
    }
    drawings.clear();
    return { styles, sheets, contents };
  }

  globalThis.__snapsiteAnimations = { start, settle, reveal, finish };
})();
