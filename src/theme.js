// Applies the saved theme on load. Shared by the popup and settings pages.
(function () {
  const browserAPI = typeof browser !== 'undefined' ? browser : chrome;
  const KEY = 'snapsiteTheme';
  const current = () => document.documentElement.getAttribute('data-theme');

  const ready = browserAPI.storage.sync.get([KEY]).then((result) => {
    document.documentElement.setAttribute('data-theme', result[KEY] === 'light' ? 'light' : 'dark');
  });

  async function toggle() {
    const next = current() === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    await browserAPI.storage.sync.set({ [KEY]: next });
  }

  window.snapsiteTheme = { ready, current, toggle };
})();
