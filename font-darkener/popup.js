// Font Darkener — popup
const $ = id => document.getElementById(id);
const SAMPLES = [
  ['Light gray', '#999999'],
  ['WCAG-min gray', '#767676'],
  ['Material 54%', 'rgba(0, 0, 0, 0.54)'],
  ['Body #333', '#333333'],
  ['Link blue', '#1a73e8']
];

let cfg = { ...FD.DEFAULTS };
let host = null;
let tabId = null;
let statsTimer = null;
let pending = {};
let timer = null;

function save(patch) {
  Object.assign(cfg, patch);
  Object.assign(pending, patch);
  render();
  clearTimeout(statsTimer);
  statsTimer = setTimeout(refreshStats, 700);
  clearTimeout(timer);
  timer = setTimeout(() => { chrome.storage.sync.set(pending); pending = {}; }, 200);
}

function renderPreview() {
  const ceiling = FD.maxLum(cfg.strength);
  const rows = SAMPLES.map(([name, col]) => {
    const before = FD.blend(FD.parse(col), FD.WHITE);
    const after = FD.darken(before, ceiling, cfg.darkenColored) || before;
    const c0 = FD.contrast(before, FD.WHITE), c1 = FD.contrast(after, FD.WHITE);
    return `<tr><td>${name}</td>
      <td class="s" style="color:${col}">Aa</td>
      <td class="s" style="color:${FD.css(after)}">Aa</td>
      <td class="c">${after === before ? '<span class="sub">no change</span> ' : ''}${c0.toFixed(1)} → <span class="${c1 >= 7 ? 'pass' : ''}">${c1.toFixed(1)}:1</span></td></tr>`;
  });
  document.querySelector('#preview tbody').innerHTML = rows.join('');
}

function render() {
  const disabled = (cfg.disabledHosts || []);
  $('enabled').checked = cfg.enabled;
  $('site').checked = host ? !disabled.includes(host) : false;
  $('site').disabled = !host || !cfg.enabled;
  $('host').textContent = host || 'Not available on this page';
  $('strength').value = cfg.strength;
  $('strengthOut').textContent = `${cfg.strength}% · ${FD.ceilingHex(cfg.strength)}`;
  $('minWeight').value = String(cfg.minWeight);
  $('stroke').value = cfg.stroke;
  $('strokeOut').textContent = cfg.stroke ? `${Number(cfg.stroke).toFixed(2)} px` : 'Off';
  $('darkenColored').checked = !!cfg.darkenColored;
  $('font').value = cfg.font || '';
  const sample = $('fontSample');
  sample.style.fontFamily = cfg.font ? `"${FD.fontFamilyName(cfg.font)}", system-ui` : 'system-ui, sans-serif';
  sample.style.fontWeight = cfg.minWeight || 400;
  sample.style.color = FD.css(FD.darken(FD.parse('#777777'), FD.maxLum(cfg.strength)) || FD.parse('#777777'));
  sample.style.webkitTextStroke = cfg.stroke ? `${cfg.stroke}px currentColor` : '';
  document.querySelectorAll('.presets button').forEach(b => {
    const p = FD.PRESETS[b.dataset.p];
    b.classList.toggle('on', Object.keys(p).every(k => cfg[k] === p[k]));
  });
  document.querySelectorAll('.dep').forEach(s => s.classList.toggle('disabled', !cfg.enabled));
  renderPreview();
}

async function init() {
  cfg = await chrome.storage.sync.get(FD.DEFAULTS);
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    tabId = tab?.id ?? null;
    const u = new URL(tab?.url || '');
    if (/^(https?|file):$/.test(u.protocol)) host = u.hostname || null;
  } catch { host = null; }
  render();
  refreshStats();

  $('enabled').addEventListener('change', e => save({ enabled: e.target.checked }));
  $('site').addEventListener('change', e => {
    const set = new Set(cfg.disabledHosts || []);
    e.target.checked ? set.delete(host) : set.add(host);
    save({ disabledHosts: [...set] });
  });
  $('strength').addEventListener('input', e => save({ strength: Number(e.target.value) }));
  $('minWeight').addEventListener('change', e => save({ minWeight: Number(e.target.value) }));
  $('stroke').addEventListener('input', e => save({ stroke: Number(e.target.value) }));
  for (const [k, f] of Object.entries(FD.FONTS)) $('font').add(new Option(f.short || f.label, k));
  $('font').value = cfg.font || '';
  $('font').addEventListener('change', e => save({ font: e.target.value }));
  $('darkenColored').addEventListener('change', e => save({ darkenColored: e.target.checked }));
  document.querySelectorAll('.presets button').forEach(b =>
    b.addEventListener('click', () => save({ ...FD.PRESETS[b.dataset.p] })));
  $('reset').addEventListener('click', e => {
    e.preventDefault();
    save({ strength: FD.DEFAULTS.strength, minWeight: 0, stroke: 0, font: '', darkenColored: false });
  });
}

async function refreshStats() {
  const el = $('stats');
  if (tabId == null || !host) { el.textContent = ''; return; }
  try {
    const s = await chrome.tabs.sendMessage(tabId, { q: 'fd-stats' }, { frameId: 0 });
    el.textContent = !s ? '' : s.active
      ? `Darkened ${s.changed.toLocaleString()} of ${s.scanned.toLocaleString()} text blocks`
      : 'Not running on this page';
  } catch {
    el.textContent = 'Reload this tab to activate';
  }
}

init();
