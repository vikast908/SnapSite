// Chrome service workers cannot create object URLs, so exports are built here.
import { exportPage } from './lib/export.js';

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.target !== 'offscreen') return undefined;
  if (message.type === 'REVOKE') {
    URL.revokeObjectURL(message.url);
    return undefined;
  }
  exportPage(message.id, message.format)
    .then(({ blob, name }) => sendResponse({ url: URL.createObjectURL(blob), name }))
    .catch((error) => sendResponse({ error: error.message }));
  return true;
});
