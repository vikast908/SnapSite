import { defaults } from './defaults.js';

const api = typeof browser !== 'undefined' ? browser : chrome;
const $ = (id) => document.getElementById(id);
const SWITCHES = ['redact', 'interactive', 'skipVideo'];
const NUMBERS = { maxMillis: 1000, maxZipMB: 1, maxAssets: 1, concurrency: 1 }; // stored value per unit shown
const PRESETS = {
  presetSocial: [
    'https?://([^/]+\\.)?(twitter\\.com|x\\.com)/',
    'https?://([^/]+\\.)?(facebook\\.com|instagram\\.com|tiktok\\.com)/',
    'https?://([^/]+\\.)?reddit\\.com/',
    'https?://([^/]+\\.)?linkedin\\.com/feed',
  ],
  presetSearch: [
    'https?://(www\\.)?google\\.[^/]+/search',
    'https?://(www\\.)?bing\\.com/search',
    'https?://(www\\.)?duckduckgo\\.com/',
  ],
};
const INTERACTIVE_HINT = $('interactiveHint').textContent;

let hideSaved;
function announce(text) {
  $('saved').textContent = text;
  $('saved').classList.add('show');
  clearTimeout(hideSaved);
  hideSaved = setTimeout(() => $('saved').classList.remove('show'), 1800);
}

// One change at a time, so that quick changes do not overwrite each other.
let saving = Promise.resolve();
function save(patch) {
  saving = saving.then(async () => {
    const { snapsiteOptions = {} } = await api.storage.sync.get(['snapsiteOptions']);
    await api.storage.sync.set({ snapsiteOptions: { ...snapsiteOptions, ...patch } });
    announce('Saved');
  }).catch((error) => announce(`Not saved: ${error.message}`));
  return saving;
}

function setProblem(id, text) {
  $(`${id}Problem`).textContent = text;
  $(id).setAttribute('aria-invalid', String(Boolean(text)));
}

// Redacted pages never keep scripts, which could hold what was redacted.
function updateInteractive() {
  $('interactive').disabled = $('redact').checked;
  $('interactiveHint').textContent = $('redact').checked ? 'Not available while redaction is on, because scripts can contain sensitive text.' : INTERACTIVE_HINT;
}

function saveNumber(id) {
  const { value, min, max } = $(id);
  const number = Number(value);
  const valid = value !== '' && Number.isInteger(number) && number >= Number(min) && number <= Number(max);
  setProblem(id, valid ? '' : `Enter a whole number from ${Number(min).toLocaleString()} to ${Number(max).toLocaleString()}.`);
  if (valid) save({ [id]: number * NUMBERS[id] });
}

const lines = () => $('denylist').value.split('\n').map((line) => line.trim());

function savePatterns() {
  const bad = lines().findIndex((line) => {
    try { return !new RegExp(line); } catch { return true; }
  });
  setProblem('denylist', bad < 0 ? '' : `Line ${bad + 1} is not a valid regular expression, so your changes are not saved yet.`);
  if (bad < 0) save({ denylist: lines().filter(Boolean) });
}

for (const id of SWITCHES) $(id).addEventListener('change', () => { updateInteractive(); save({ [id]: $(id).checked }); });
for (const id of Object.keys(NUMBERS)) $(id).addEventListener('change', () => saveNumber(id));
$('denylist').addEventListener('change', savePatterns);
for (const [id, patterns] of Object.entries(PRESETS)) {
  $(id).addEventListener('click', () => {
    $('denylist').value = [...new Set([...lines().filter(Boolean), ...patterns])].join('\n');
    savePatterns();
  });
}
for (const input of document.querySelectorAll('[name="theme"]')) {
  input.addEventListener('change', () => window.snapsiteTheme.set(input.value).then(() => announce('Saved'), (error) => announce(`Not saved: ${error.message}`)));
}

const { snapsiteOptions = {} } = await api.storage.sync.get(['snapsiteOptions']);
const options = { ...defaults, ...snapsiteOptions };
for (const id of SWITCHES) $(id).checked = options[id];
for (const [id, unit] of Object.entries(NUMBERS)) $(id).value = Math.round(options[id] / unit);
$('denylist').value = options.denylist.join('\n');
$('version').textContent = api.runtime.getManifest().version;
updateInteractive();
await window.snapsiteTheme.ready;
document.querySelector(`[name="theme"][value="${window.snapsiteTheme.current()}"]`).checked = true;
