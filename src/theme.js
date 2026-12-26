// Applies the saved theme on load. Without one, the page follows the system. Shared by the popup and settings pages.
(function () {
  const browserAPI = typeof browser !== 'undefined' ? browser : chrome;
  const KEY = 'snapsiteTheme';

  function apply(theme) {
    if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
    else delete document.documentElement.dataset.theme;
  }

  const ready = browserAPI.storage.sync.get([KEY]).then((result) => apply(result[KEY]));

  async function set(theme) {
    apply(theme);
    await browserAPI.storage.sync.set({ [KEY]: theme });
  }

  window.snapsiteTheme = { ready, set, current: () => document.documentElement.dataset.theme ?? 'system' };
})();
