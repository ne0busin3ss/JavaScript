// Font Darkener — service worker
importScripts('color.js');

async function init() {
  const cur = await chrome.storage.sync.get(FD.DEFAULTS);
  await chrome.storage.sync.set(cur); // materialize defaults
  updateBadge(cur.enabled);
}

function updateBadge(on) {
  chrome.action.setBadgeText({ text: on ? '' : 'OFF' });
  chrome.action.setBadgeBackgroundColor({ color: '#6b7280' });
}

chrome.runtime.onInstalled.addListener(async ({ reason, previousVersion }) => {
  // v1.0 default (60 → #323232) barely touched typical #222–#333 body text; move to the new default
  if (reason === 'update' && previousVersion === '1.0.0') {
    const { strength } = await chrome.storage.sync.get({ strength: 60 });
    if (strength === 60) await chrome.storage.sync.set({ strength: FD.DEFAULTS.strength });
  }
  init();
});
chrome.runtime.onStartup.addListener(init);

chrome.commands.onCommand.addListener(async cmd => {
  if (cmd !== 'toggle-darkening') return;
  const { enabled } = await chrome.storage.sync.get({ enabled: true });
  await chrome.storage.sync.set({ enabled: !enabled });
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && changes.enabled) updateBadge(changes.enabled.newValue);
});
