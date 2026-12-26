import { exportPage } from './export.js';

const api = typeof browser !== 'undefined' ? browser : chrome;
const hasDocument = typeof document !== 'undefined';
let creating;

async function openOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  creating ??= chrome.offscreen.createDocument({
    url: 'src/offscreen.html', reasons: ['BLOBS'], justification: 'Build the exported file',
  }).finally(() => { creating = null; });
  await creating;
}

async function build(id, format) {
  if (hasDocument) {
    const { blob, name } = await exportPage(id, format);
    return { url: URL.createObjectURL(blob), name };
  }
  await openOffscreen();
  const built = await api.runtime.sendMessage({ target: 'offscreen', type: 'EXPORT', id, format });
  if (built.error) throw new Error(built.error);
  return built;
}

function finished(downloadId) {
  return new Promise((resolve, reject) => {
    const listener = ({ id, state, error }) => {
      if (id !== downloadId || !state || state.current === 'in_progress') return;
      api.downloads.onChanged.removeListener(listener);
      if (state.current === 'complete') resolve();
      else reject(new Error(error?.current === 'USER_CANCELED' ? 'Download canceled' : `Download failed: ${error?.current}`));
    };
    api.downloads.onChanged.addListener(listener);
    api.downloads.search({ id: downloadId }).then(([item]) => {
      if (item && item.state !== 'in_progress') listener({ id: downloadId, state: { current: item.state }, error: { current: item.error } });
    });
  });
}

/** Exports a stored page and resolves once the file is on disk. */
export async function downloadPage(id, format) {
  const { url, name } = await build(id, format);
  try {
    await finished(await api.downloads.download({ url, filename: name }));
  } finally {
    if (hasDocument) URL.revokeObjectURL(url);
    else api.runtime.sendMessage({ target: 'offscreen', type: 'REVOKE', url }).catch(() => {});
  }
}
