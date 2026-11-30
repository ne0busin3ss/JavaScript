// Shared color math for content script, popup, and background.
(() => {
  if (globalThis.FD) return;

  const DEFAULTS = {
    enabled: true,
    strength: 85,      // 0–100: ceiling on text lightness (100 = pure black)
    minWeight: 0,      // 0 = off, otherwise 400 / 500 / 600 floor
    stroke: 0,         // px of -webkit-text-stroke (glyph thickening)
    font: '',          // '' = keep site fonts, otherwise a key of FONTS
    darkenColored: false, // true = links/colored text go as dark as gray text
    disabledHosts: []  // per-site exclusions
  };

  // Bundled replacement fonts (OFL-1.1, Latin subset, variable weight). Non-Latin text falls back to the site's font.
  const UNICODE = 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD';
  const FONTS = {
    atkinson: { label: 'Atkinson Hyperlegible Next', short: 'Atkinson Hyperlegible', file: 'fonts/atkinson-hyperlegible-next.woff2', weights: '200 800' },
    inter:    { label: 'Inter',                      file: 'fonts/inter.woff2',                      weights: '100 900' },
    lexend:   { label: 'Lexend',                     file: 'fonts/lexend.woff2',                     weights: '100 900' },
    noto:     { label: 'Noto Sans',                  file: 'fonts/noto-sans.woff2',                  weights: '100 900' }
  };
  const fontFamilyName = key => `FD ${FONTS[key].label}`;
  const fontFaceCss = (key, url) =>
    `@font-face{font-family:"${fontFamilyName(key)}";src:url("${url}") format("woff2");` +
    `font-weight:${FONTS[key].weights};font-style:normal;font-display:swap;unicode-range:${UNICODE};}`;

  // sRGB <-> linear-light
  const toLin = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const toByte = l => {
    l = Math.min(1, Math.max(0, l));
    const v = l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055;
    return Math.round(v * 255);
  };

  const cache = new Map();
  let ctx = null;

  // Parse any computed CSS color (rgb/rgba fast path; oklch/lab/color() via 1px canvas).
  function parse(str) {
    if (!str) return null;
    const hit = cache.get(str);
    if (hit !== undefined) return hit;
    let c = null;
    const m = /^rgba?\(([^)]+)\)$/.exec(str.trim());
    if (m) {
      const p = m[1].split(/[\s,/]+/).filter(Boolean);
      const num = (s, max) => (s.endsWith('%') ? (parseFloat(s) / 100) * max : parseFloat(s));
      c = { r: num(p[0], 255), g: num(p[1], 255), b: num(p[2], 255), a: p[3] !== undefined ? num(p[3], 1) : 1 };
    } else {
      try {
        if (!ctx) {
          const cv = document.createElement('canvas');
          cv.width = cv.height = 1;
          ctx = cv.getContext('2d', { willReadFrequently: true });
        }
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = '#000';
        ctx.fillStyle = str;
        ctx.fillRect(0, 0, 1, 1);
        const d = ctx.getImageData(0, 0, 1, 1).data;
        c = { r: d[0], g: d[1], b: d[2], a: d[3] / 255 };
      } catch { c = null; }
    }
    if (cache.size > 2000) cache.clear();
    cache.set(str, c);
    return c;
  }

  // WCAG relative luminance
  const lum = c => 0.2126 * toLin(c.r) + 0.7152 * toLin(c.g) + 0.0722 * toLin(c.b);

  // Composite a (possibly translucent) foreground over an opaque background.
  const blend = (fg, bg) => {
    const a = fg.a ?? 1;
    return { r: fg.r * a + bg.r * (1 - a), g: fg.g * a + bg.g * (1 - a), b: fg.b * a + bg.b * (1 - a), a: 1 };
  };

  // Darkness maps linearly to a target gray: 0 → #7c7c7c, 60 → #323232, 85 → #131313, 100 → #000000.
  const ceilingByte = strength => Math.round(124 * (1 - strength / 100));
  const maxLum = strength => toLin(ceilingByte(strength));
  const ceilingHex = strength => '#' + ceilingByte(strength).toString(16).padStart(2, '0').repeat(3);

  // Saturated text (links, badges) never goes darker than this, so it stays recognizably colored.
  const COLOR_FLOOR = 0.03;

  // Idempotent: if text is lighter than the ceiling, scale linear RGB down to hit it exactly.
  // Hue is preserved (blue links stay blue, just darker). Already-dark text is untouched.
  function darken(c, ceiling, fullColor = false) {
    const chroma = Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b);
    if (chroma > 40 && !fullColor) ceiling = Math.max(ceiling, COLOR_FLOOR);
    const L = lum(c);
    if (L <= ceiling + 1e-4) return null;
    const k = ceiling / L;
    return { r: toByte(toLin(c.r) * k), g: toByte(toLin(c.g) * k), b: toByte(toLin(c.b) * k), a: 1 };
  }

  const contrast = (a, b) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };

  const css = c => `rgb(${c.r}, ${c.g}, ${c.b})`;

  // One-click presets used by the popup
  const PRESETS = {
    gentle: { strength: 60,  minWeight: 0,   stroke: 0,    darkenColored: false },
    dark:   { strength: 85,  minWeight: 0,   stroke: 0.15, darkenColored: false },
    black:  { strength: 100, minWeight: 450, stroke: 0.2,  darkenColored: false },
    max:    { strength: 100, minWeight: 500, stroke: 0.3,  darkenColored: true }
  };

  globalThis.FD = { DEFAULTS, FONTS, PRESETS, fontFamilyName, fontFaceCss, parse, lum, blend, maxLum, ceilingHex, darken, contrast, css, WHITE: { r: 255, g: 255, b: 255, a: 1 } };
})();
