import { assemble } from './assemble.js';

const FILES = ['src/sanitize.js', 'src/capture/animations.js', 'src/capture/snapshot.js'];
const api = typeof browser !== 'undefined' ? browser : chrome;

// Captures the page in a tab. Resolves with { page, assets, stored }; see assemble().
export async function capturePage(tabId, config, { report = () => {}, known } = {}) {
  const run = async (method, args = [], allFrames = false) => {
    const results = await api.scripting.executeScript({
      target: allFrames ? { tabId, allFrames } : { tabId },
      func: (name, params) => globalThis.__snapsite?.[name](...params),
      args: [method, args],
    });
    return results.map(({ frameId, result }) => ({ frameId, result }));
  };

  report({ phase: 'scrolling', status: 'Loading the full page' });
  await api.scripting.executeScript({ target: { tabId, allFrames: true }, files: FILES });
  await run('prepare', [{ maxScrollIterations: config.maxScrollIterations, interactive: config.interactive && !config.redact }]);
  // Frames may have been added while scrolling.
  await api.scripting.executeScript({ target: { tabId, allFrames: true }, files: FILES });
  await run('labelFrames', [], true);

  report({ phase: 'collecting', status: 'Copying the page' });
  const { interactive, redact, skipVideo } = config;
  const frames = (await run('snapshot', [{ interactive: interactive && !redact, redact, skipVideo }], true))
    .filter(({ result }) => result)
    .sort((a, b) => a.frameId - b.frameId);
  if (!frames.length || frames[0].frameId !== 0) throw new Error('This page cannot be captured.');

  // Only the frame that created a blob: URL can read it.
  const fetchFromPage = async (url) => (await run('fetchFromPage', [url], url.startsWith('blob:')).catch(() => []))
    .find(({ result }) => result)?.result ?? null;
  return assemble(frames.map(({ result }) => result), config, fetchFromPage, ({ done, total }) => {
    report({ phase: 'downloading', status: `${done} of ${total} files`, done, total });
  }, known);
}
