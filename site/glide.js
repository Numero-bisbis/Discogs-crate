/* Glide: iOS 26 micro-interactions for every segmented control and toggle in the app (styles in glide.css).
   - Segmented controls (.tabs, .vswitch, .seg): one pill sits behind the buttons and glides, with a little squash,
     to whichever is selected. Selection is read from .active / aria-pressed / aria-checked / aria-selected, so the
     code that picks things doesn't change. Some views redraw their control on every tap (Generate, Value): the pill's
     last spot is remembered for a moment so the new control's pill glides from there instead of jumping.
   - Toggles (.switch): the thumb stretches while your finger is on it, then springs across and squashes as it lands. */
(() => {
  const GROUPS = '.tabs, .vswitch, .seg';
  const SEL = 'button.active, button[aria-pressed="true"], button[aria-checked="true"], button[aria-selected="true"]';
  const state = new WeakMap(); // group -> { pill, x, y, w, h }
  const recent = new Map(); // key -> { x, y, w, h, t } for controls that are redrawn after a tap
  const ro = 'ResizeObserver' in window ? new ResizeObserver((es) => es.forEach((e) => {
    // only when the control's size really changes (shown, rotated, resized); not for the first report after observe()
    const s = state.get(e.target), w = e.target.offsetWidth;
    if (s && w !== s.gw) { s.gw = w; place(e.target, false); }
  })) : null;

  const keyOf = (g) => [g.className.replace(/\bglides\b/, '').trim(), g.getAttribute('aria-label') || '', g.dataset.seg || ''].join('|');
  const selected = (g) => [...g.children].find((b) => b.matches(SEL));

  function init(g) {
    if (state.has(g)) return;
    const pill = document.createElement('i');
    pill.className = 'glide-pill off';
    pill.setAttribute('aria-hidden', 'true');
    g.prepend(pill);
    if (getComputedStyle(g).position === 'static') g.style.position = 'relative';
    g.classList.add('glides');
    state.set(g, { pill, gw: g.offsetWidth });
    // A control that was just redrawn after a tap starts where the old one's pill was.
    const r = recent.get(keyOf(g));
    if (r && performance.now() - r.t < 900) { set(g, r, false); requestAnimationFrame(() => place(g, true)); }
    else place(g, false);
    if (ro) ro.observe(g);
  }

  function set(g, p, animate) {
    const s = state.get(g);
    const { pill } = s;
    if (!animate) pill.style.transition = 'none';
    pill.style.transform = `translate(${p.x}px, ${p.y}px)`;
    pill.style.width = p.w + 'px';
    pill.style.height = p.h + 'px';
    pill.classList.remove('off');
    if (!animate) { void pill.offsetWidth; pill.style.transition = ''; }
    Object.assign(s, { x: p.x, y: p.y, w: p.w, h: p.h });
  }

  function place(g, animate = true) {
    const s = state.get(g);
    if (!s) return;
    const b = selected(g);
    if (!b) { s.pill.classList.add('off'); return; }
    if (!g.offsetWidth || !b.offsetWidth) return; // hidden for now; the ResizeObserver places it once it shows
    const p = { x: b.offsetLeft, y: b.offsetTop, w: b.offsetWidth, h: b.offsetHeight };
    if (s.pill.classList.contains('off') || s.w == null) animate = false;
    const dist = Math.abs(p.x - (s.x || 0)) + Math.abs(p.y - (s.y || 0));
    if (dist < 1 && Math.abs(p.w - s.w) < 1) return;
    set(g, p, animate);
    if (animate && dist > 4 && s.pill.animate) {
      // stretch along the way, squash as it lands
      s.pill.animate([{ scale: '1 1' }, { scale: '1.08 .88', offset: .35 }, { scale: '.98 1.04', offset: .7 }, { scale: '1 1' }],
        { duration: 480, easing: 'ease-out' });
    }
  }

  // Remember where the pill was when a control is tapped, for controls that get redrawn.
  document.addEventListener('pointerdown', (e) => {
    const g = e.target.closest && e.target.closest('.glides');
    const s = g && state.get(g);
    if (s && s.w != null) recent.set(keyOf(g), { x: s.x, y: s.y, w: s.w, h: s.h, t: performance.now() });
  }, true);

  const pending = new Set();
  let raf = 0;
  const queue = (g) => { pending.add(g); if (!raf) raf = requestAnimationFrame(flush); };
  function flush() {
    raf = 0;
    pending.forEach((g) => (g.isConnected ? (state.has(g) ? place(g) : init(g)) : null));
    pending.clear();
  }
  const scan = (root) => {
    if (root.nodeType !== 1) return;
    if (root.matches(GROUPS)) queue(root);
    root.querySelectorAll(GROUPS).forEach(queue);
  };

  new MutationObserver((ms) => {
    for (const m of ms) {
      if (m.type === 'childList') m.addedNodes.forEach(scan);
      else {
        const p = m.target.parentElement;
        if (p && state.has(p) && m.target.tagName === 'BUTTON') queue(p);
      }
    }
  }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'aria-pressed', 'aria-checked', 'aria-selected'] });
  scan(document.body);

  // ---------- Toggles ----------
  let pressed = null;
  const release = () => { if (pressed) { pressed.classList.remove('press'); pressed = null; } };
  document.addEventListener('pointerdown', (e) => {
    if (!e.target.closest) return;
    const row = e.target.closest('label');
    const sw = e.target.closest('.switch') || (row && row.querySelector('.switch'));
    if (!sw || !sw.querySelector('input:not(:disabled)')) return;
    release();
    pressed = sw;
    sw.classList.add('press');
  }, true);
  for (const ev of ['pointerup', 'pointercancel', 'dragstart']) document.addEventListener(ev, () => setTimeout(release, 30), true);
  window.addEventListener('blur', release);
  document.addEventListener('change', (e) => {
    const sw = e.target.closest && e.target.closest('.switch');
    if (!sw) return;
    sw.classList.remove('sq');
    void sw.offsetWidth;
    sw.classList.add('sq');
    setTimeout(() => sw.classList.remove('sq'), 520);
  }, true);
  // Lets :active styles show on an iPhone too.
  document.addEventListener('touchstart', () => {}, { passive: true });
})();
