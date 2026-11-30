// Font Darkener — content script
(() => {
  'use strict';
  if (window.__fontDarkenerLoaded) return;
  window.__fontDarkenerLoaded = true;

  const FD = globalThis.FD;
  const HOST = location.hostname;
  const STYLE_ID = 'font-darkener-style';
  const MARK = 'data-fd';
  const BG_LIGHT = 0.35;   // background luminance above which we treat the page area as "light"
  const ICON_FONT = /awesome|icon|symbol|glyph|material symbols/i;
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'TITLE', 'CANVAS', 'VIDEO', 'AUDIO', 'IFRAME', 'OBJECT', 'EMBED']);

  let cfg = { ...FD.DEFAULTS };
  let active = false;
  let observer = null;
  let scheduled = false;
  let scanned = 0;
  let queue = new Set();
  let seen = new WeakSet();
  let bgCache = new WeakMap();
  const original = new WeakMap(); // el -> { prop: [value, priority] }

  // ---------- background detection ----------
  const STOP_RE = /(?:rgba?|hsla?|oklch|oklab|lch|lab|color)\([^()]*\)/g;
  function gradientColor(img) {
    const stops = (img.match(STOP_RE) || []).map(s => FD.parse(s)).filter(c => c && c.a >= 0.5);
    if (!stops.length) return null;
    const n = stops.length;
    return {
      r: stops.reduce((s, c) => s + c.r, 0) / n,
      g: stops.reduce((s, c) => s + c.g, 0) / n,
      b: stops.reduce((s, c) => s + c.b, 0) / n,
      a: 1
    };
  }

  function effectiveBg(el) {
    const chain = [];
    let node = el;
    let result;
    while (node && node.nodeType === 1) {
      if (bgCache.has(node)) { result = bgCache.get(node); break; }
      chain.push(node);
      const cs = getComputedStyle(node);
      const bg = FD.parse(cs.backgroundColor);
      const opaque = bg && bg.a >= 0.5;
      const img = cs.backgroundImage;
      const isRoot = node === document.body || node === document.documentElement;
      if (img && img !== 'none') {
        if (opaque) { result = bg; break; }
        if (/url\(/.test(img)) {
          // Photo/bitmap background: text may sit on anything → unknown (except decorative page backgrounds)
          if (!isRoot) { result = null; break; }
        } else {
          // CSS gradient: average its opaque stops; fully transparent gradients fall through
          const g = gradientColor(img);
          if (g) { result = g; break; }
        }
      } else if (opaque) { result = bg; break; }
      node = node.parentElement;
    }
    if (result === undefined) result = FD.WHITE; // nothing painted → browser default canvas
    for (const n of chain) bgCache.set(n, result);
    return result;
  }

  // ---------- per-element processing ----------
  function remember(el, prop, saved) {
    saved[prop] = [el.style.getPropertyValue(prop), el.style.getPropertyPriority(prop)];
  }

  const MONO_FONT = /mono|courier|consolas|menlo|monaco|code|fixed/i;
  function isCode(el, cs) {
    return MONO_FONT.test(cs.fontFamily) || !!el.closest('pre, code, kbd, samp, tt, textarea[class*="code"], .CodeMirror, .monaco-editor, .cm-editor');
  }

  function processEl(el) {
    if (!el || !el.isConnected || seen.has(el) || SKIP.has(el.tagName)) return;
    seen.add(el);
    scanned++;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return;

    const saved = {};
    const isIcon = ICON_FONT.test(cs.fontFamily);

    // 1) Darken text color on light backgrounds
    const fg = FD.parse(cs.color);
    const fill = cs.webkitTextFillColor;
    const gradientText = fill && fill !== cs.color; // background-clip:text tricks etc.
    if (fg && fg.a >= 0.1 && !gradientText) {
      const bg = effectiveBg(el);
      if (bg && FD.lum(bg) >= BG_LIGHT) {
        const out = FD.darken(FD.blend(fg, bg), FD.maxLum(cfg.strength), cfg.darkenColored);
        if (out) {
          remember(el, 'color', saved);
          el.style.setProperty('color', FD.css(out), 'important');
        }
      }
    }

    // Gradient / clipped text: keep glyph thickening off so it doesn't get a black outline
    if (gradientText && cfg.stroke) {
      remember(el, '-webkit-text-stroke', saved);
      el.style.setProperty('-webkit-text-stroke', '0px', 'important');
    }

    // 2) Minimum weight floor (skips icon fonts so outline icons don't flip to solid)
    if (cfg.minWeight && !isIcon) {
      const fw = parseInt(cs.fontWeight, 10) || 400;
      if (fw < cfg.minWeight) {
        remember(el, 'font-weight', saved);
        el.style.setProperty('font-weight', String(cfg.minWeight), 'important');
      }
    }

    // 3) Font replacement (keeps site font as fallback for non-Latin; skips icons and code)
    if (cfg.font && FD.FONTS[cfg.font] && !isIcon && !isCode(el, cs)) {
      const fam = `"${FD.fontFamilyName(cfg.font)}"`;
      if (!cs.fontFamily.startsWith(fam)) {
        remember(el, 'font-family', saved);
        el.style.setProperty('font-family', `${fam}, ${cs.fontFamily}`, 'important');
      }
    }

    if (Object.keys(saved).length) {
      original.set(el, saved);
      el.setAttribute(MARK, '');
    }
  }

  // ---------- collection & scheduling ----------
  function collect(root) {
    if (!active || !root) return;
    if (root.nodeType === 3) {
      const p = root.parentElement;
      if (p && root.nodeValue.trim() && !(p instanceof SVGElement)) queue.add(p);
    } else if (root.nodeType === 1) {
      if (SKIP.has(root.tagName)) return;
      if (/^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(root.tagName)) queue.add(root);
      root.querySelectorAll?.('input, textarea, select, button').forEach(e => queue.add(e));
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode: n => {
          const p = n.parentElement;
          return p && n.nodeValue.trim() && !SKIP.has(p.tagName) && !(p instanceof SVGElement)
            ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
        }
      });
      let n;
      while ((n = walker.nextNode())) queue.add(n.parentElement);
    } else return;
    schedule();
  }

  function schedule() {
    if (scheduled || !active || !queue.size) return;
    scheduled = true;
    requestIdleCallback(flush, { timeout: 150 });
  }

  function flush(deadline) {
    scheduled = false;
    if (!active) return;
    bgCache = new WeakMap(); // backgrounds may have changed since last batch
    let n = 0;
    for (const el of queue) {
      queue.delete(el);
      try { processEl(el); } catch { /* never break the page */ }
      n++;
      if (n >= 2000 || (n % 50 === 0 && !deadline.didTimeout && deadline.timeRemaining() < 2)) break;
    }
    if (queue.size) schedule();
  }

  // ---------- page stylesheet: glyph thickening + replacement @font-face ----------
  function setStyles(px, fontKey) {
    let st = document.getElementById(STYLE_ID);
    const rules = [];
    if (fontKey && FD.FONTS[fontKey]) {
      rules.push(FD.fontFaceCss(fontKey, chrome.runtime.getURL(FD.FONTS[fontKey].file)));
    }
    if (px) rules.push(`body *:not(svg):not(svg *) { -webkit-text-stroke: ${px}px currentColor !important; }`);
    if (!rules.length) { st?.remove(); return; }
    if (!st) {
      st = document.createElement('style');
      st.id = STYLE_ID;
      (document.head || document.documentElement).appendChild(st);
    }
    st.textContent = rules.join('\n');
  }

  // ---------- lifecycle ----------
  function teardown() {
    active = false;
    observer?.disconnect();
    observer = null;
    queue = new Set();
    seen = new WeakSet();
    scanned = 0;
    bgCache = new WeakMap();
    setStyles(0, '');
    document.querySelectorAll(`[${MARK}]`).forEach(el => {
      const o = original.get(el);
      if (o) {
        for (const [prop, [val, pri]] of Object.entries(o)) {
          if (val) el.style.setProperty(prop, val, pri); else el.style.removeProperty(prop);
        }
        original.delete(el);
      }
      el.removeAttribute(MARK);
    });
  }

  function apply() {
    teardown();
    if (!cfg.enabled || (cfg.disabledHosts || []).includes(HOST)) return;
    active = true;
    setStyles(cfg.stroke, cfg.font);
    collect(document.body || document.documentElement);
    observer = new MutationObserver(muts => {
      for (const m of muts) {
        if (m.type === 'characterData') collect(m.target);
        else for (const node of m.addedNodes) collect(node);
      }
    });
    observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  }

  chrome.storage.sync.get(FD.DEFAULTS).then(v => { cfg = v; apply(); });

  // Popup asks the top frame how much it changed
  if (window === window.top) {
    chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
      if (msg?.q !== 'fd-stats') return;
      reply({ active, scanned, changed: document.querySelectorAll(`[${MARK}]`).length });
    });
  }

  let pending = null;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    for (const [k, { newValue }] of Object.entries(changes)) cfg[k] = newValue;
    clearTimeout(pending);
    pending = setTimeout(apply, 50);
  });
})();
