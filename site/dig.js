/* Dig: an experimental way through the records, like thumbing through a real crate.
   The records stand in a row with their spines (top edges) towards you. The one you're on tips forward so you see
   its cover, and the spines lean a little as you riffle past. Swipe a record sideways to pull it out of the crate:
   pulled records wait in a pile at the bottom, ready to blend, load on the decks, play as a playlist or save as a mix.
   It sits next to Crate mode (app.js) and leaves it as it was. */
(function () {
  'use strict';
  const APP = window.CrateApp;
  if (!APP) return;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const { esc, toast } = APP;
  const store = {
    get(k, d) { try { const v = localStorage.getItem('crate.' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem('crate.' + k, JSON.stringify(v)); } catch { /* storage full or blocked */ } },
  };

  const POOL = 24;
  const DG = { pos: 0, target: 0, raf: 0, last: 0, prev: 0, vel: 0, lean: 0, drag: null, pull: null, slots: [], shown: -1,
    list: [], C: 300, T: 34, Y0: 0, H: 0, W: 0 };
  let root = null, stage = null;
  // The pile: [{id: release id, k: chosen track}]. Kept between visits.
  let pile = store.get('digPile', []);
  const savePile = () => store.set('digPile', pile);
  const byId = () => new Map(APP.releases().map((r) => [r.id, r]));

  // A record's own little wobble in the crate, so the row doesn't look machine-stacked
  const jitter = (id) => { const h = Math.sin(id * 12.9898) * 43758.5453; const f = h - Math.floor(h); return f * 2 - 1; };
  const hue = (id) => Math.abs(Math.round(jitter(id) * 360));

  // The track a pulled record brings along: the first one with a tempo and something to play, else the first one
  function pickTrack(r) {
    const ts = r.tracks.map((t) => APP.track(t.k)).filter(Boolean);
    return (ts.find((t) => t.bpm && (t.dz || t.yt)) || ts.find((t) => t.bpm) || ts[0] || {}).k || null;
  }
  const pulled = (r) => pile.some((p) => p.id === r.id);

  // ---------- building the view ----------
  const PULL_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 6h9M5 12h6M5 18h9"/><path d="M15 9l4 3-4 3"/></svg>';
  const X_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  function build() {
    root = document.createElement('div');
    root.id = 'dig';
    root.className = 'crate dig';
    root.hidden = true;
    root.innerHTML = `<div class="cf-bar"><button class="cf-close" aria-label="Close">${X_SVG}</button><span class="cf-count"></span>${APP.viewSwitch()}</div>
      <div class="dg-stage" aria-label="Records, swipe up and down to flip through, sideways to pull one out"></div>
      <div class="dg-foot"><div class="dg-info"></div><button class="dg-tray"></button></div>
      <div class="dg-sheet" hidden><div class="dg-sheet-in" role="dialog" aria-label="Pulled records"></div></div>`;
    document.body.appendChild(root);
    stage = $('.dg-stage', root);
    stage.innerHTML = Array.from({ length: POOL }, () => `<div class="dg-rec"><div class="dg-edge"><span class="dg-e-t"><b></b><span></span></span><small></small><i class="dg-dot"></i></div><div class="dg-face"><img alt="" decoding="async" draggable="false"><i class="dg-shade"></i></div></div>`).join('');
    DG.slots = [...stage.children];
    // each slot keeps handles on its parts and the last values written, so a frame only touches what changed
    DG.slots.forEach((c) => { c._img = $('img', c); c._edge = $('.dg-edge', c); c._a = $('.dg-e-t b', c); c._t = $('.dg-e-t span', c); c._c = $('small', c); c._sh = $('.dg-shade', c); c._w = {}; });
    wire();
  }
  function paintSlot(c, r) {
    const url = APP.cover(r), thumb = r.thumb && !/spacer\.gif/.test(r.thumb) ? r.thumb : url;
    c._img.removeAttribute('src'); c.dataset.cv = ''; // the big cover loads only once the record comes near the front (render)
    const e = c._edge;
    // The spine takes its colour from a blown-up corner of the artwork, like a sleeve printed in the same colours
    e.style.backgroundImage = thumb ? `url("${thumb.replace(/"/g, '%22')}")` : '';
    e.style.backgroundColor = `hsl(${hue(r.id)} 28% 30%)`;
    e.style.backgroundPosition = `${50 + jitter(r.id) * 35}% ${50 + jitter(r.id + 7) * 35}%`;
    c._a.textContent = r.artist; c._t.textContent = r.title;
    c._c.textContent = r.labels[0]?.catno && r.labels[0].catno !== 'none' ? r.labels[0].catno : r.year || '';
    c.classList.toggle('pulled', pulled(r));
  }
  // write a style only when it changed: most of a frame's cost was rewriting the same values on every record
  const put = (c, k, v, set) => { if (c._w[k] !== v) { c._w[k] = v; set(v); } };

  // ---------- open / close ----------
  function open() {
    if (!root) build();
    const list = APP.list();
    if (!list.length) { toast('Nothing to dig through. Clear a filter or the search.'); APP.modeChanged(); return; }
    const same = DG.list === list;
    DG.list = list;
    root.hidden = false;
    document.body.classList.add('crate-on', 'dig-on');
    if (!same) DG.pos = DG.target = Math.min(Math.round(DG.pos), list.length - 1);
    DG.slots.forEach((c) => { c.dataset.i = ''; });
    DG.shown = -1;
    measure();
    render();
    paintTray();
    APP.modeChanged();
  }
  function close() {
    if (!root || root.hidden) return;
    closeSheet();
    root.hidden = true;
    document.body.classList.remove('dig-on');
    if (!$('#crate') || $('#crate').hidden) document.body.classList.remove('crate-on');
    cancelAnimationFrame(DG.raf); DG.raf = 0;
    APP.modeChanged();
  }
  const isOpen = () => !!root && !root.hidden;

  // ---------- layout ----------
  function measure() {
    DG.W = stage.clientWidth; DG.H = stage.clientHeight;
    const side = DG.W > DG.H * 1.3; // a phone on its side: smaller cover, so the spines still show
    DG.C = Math.round(Math.max(150, Math.min(DG.W - 56, DG.H * (side ? 0.5 : 0.46), 360)));
    DG.T = DG.C < 220 ? 13 : 14; // about as thin as a real sleeve's edge
    root.style.setProperty('--dg-c', DG.C + 'px');
    root.style.setProperty('--dg-t', DG.T + 'px');
    // The cover sits low, with the records still to come stacked above it and a few you've passed below
    DG.Y0 = Math.round(DG.H - DG.C - (DG.T * 2.2 + 18));
  }
  const G1 = () => DG.T + 12, G2 = () => DG.T + 1.5;
  function place(d) {
    const { C, T, Y0 } = DG;
    let y, a, s = 1;
    if (d >= 0) {
      if (d <= 1) y = Y0 - G1() * d;
      else { s = Math.max(0.72, 1 - 0.022 * (d - 1)); y = Y0 - G1() - (d - 1) * G2() * (1 - 0.011 * (d - 1)); }
    } else {
      const u = -d;
      y = u <= 1 ? Y0 + (C + 10 + T) * u : Y0 + C + 10 + T + (u - 1) * (T + 5);
    }
    const k = Math.min(1, Math.abs(d));
    // Facing you at 0, standing edge-on at 1; the ones still to come lean back a touch so a sliver of cover shows
    a = -(k * k * (3 - 2 * k)) * (d > 0 ? 86 : 89);
    return { y, a, s, k };
  }

  // ---------- motion ----------
  function kick() { if (!DG.raf) { DG.last = DG.prev = performance.now(); DG.raf = requestAnimationFrame(tick); } }
  // Every move is one critically damped spring that keeps the finger's speed: a flick glides out and lands exactly on
  // a record with no change of pace in between (the same feel as Crate mode, which glides to its record)
  function go(i, w) { DG.w = w || 1 / 85; DG.target = Math.max(0, Math.min(DG.list.length - 1, i)); kick(); }
  function fling(v) { // v: records per ms
    const W = 1 / 260, n = DG.list.length - 1;
    DG.sv = v;
    go(Math.max(0, Math.min(n, Math.round(DG.pos + v / W))), W); // where friction alone would stop it, rounded to a record
  }
  function tick(now) {
    const dt = Math.max(1, Math.min(64, now - DG.last)); DG.last = now;
    const before = DG.pos;
    if (!DG.drag && DG.pos !== DG.target) {
      const w = DG.w || 1 / 85;
      // exact step of x'' = -w²(x - target) - 2w x', so it can't overshoot or wobble at any frame rate
      const x0 = DG.pos - DG.target, v0 = DG.sv || 0, e = Math.exp(-w * dt), c2 = v0 + w * x0;
      DG.pos = DG.target + (x0 + c2 * dt) * e;
      DG.sv = (c2 - w * (x0 + c2 * dt)) * e;
      if (Math.abs(DG.pos - DG.target) < 0.0008 && Math.abs(DG.sv) < 0.00005) { DG.pos = DG.target; DG.sv = 0; }
    }
    DG.vel += ((DG.pos - before) / dt - DG.vel) * 0.35;
    // The spines lean the way you riffle, then settle back upright
    const want = Math.max(-14, Math.min(14, DG.vel * 900));
    DG.lean += (want - DG.lean) * (1 - Math.exp(-dt / 70));
    const P = DG.pull;
    if (P && !P.drag && !P.fly) {
      const to = P.out ? P.to : 0;
      P.dx += (to - P.dx) * (1 - Math.exp(-dt / (P.out ? 55 : 80)));
      if (P.out && Math.abs(P.to - P.dx) < 4) { landed(P); }
      else if (!P.out && P.back == null && Math.abs(P.dx) < 0.5) DG.pull = null;
    }
    if (P && P.back != null && !P.fly) { P.back = Math.min(1, P.back + dt / 260); if (P.back >= 1) DG.pull = null; }
    render();
    const busy = DG.drag || DG.pos !== DG.target || Math.abs(DG.lean) > 0.05 || Math.abs(DG.vel) > 1e-5 || DG.pull;
    DG.raf = busy ? requestAnimationFrame(tick) : 0;
    if (!busy) DG.lean = DG.vel = 0;
  }
  function render() {
    const n = DG.list.length, base = Math.round(DG.pos), P = DG.pull;
    const up = Math.ceil(Math.max(0, DG.Y0 - DG.T) / (G2() * 0.85)) + 2;
    const lo = base - 3, hi = Math.min(n - 1, base + up);
    // keep slots on the records they already show, so covers don't reload as you scroll
    const want = new Set(); for (let i = Math.max(0, lo); i <= hi; i++) want.add(i);
    const free = DG.slots.filter((c) => !want.has(+c.dataset.i) || c.dataset.i === '');
    const have = new Map(DG.slots.filter((c) => c.dataset.i !== '' && want.has(+c.dataset.i)).map((c) => [+c.dataset.i, c]));
    want.forEach((i) => { if (!have.has(i) && free.length) { const c = free.pop(); c.dataset.i = i; paintSlot(c, DG.list[i]); have.set(i, c); } });
    free.forEach((c) => { c.dataset.i = ''; put(c, 'v', 'hidden', (v) => (c.style.visibility = v)); });
    have.forEach((c, i) => {
      const d = i - DG.pos, { y, a, s, k } = place(d), id = DG.list[i].id;
      put(c, 'sh', (Math.round(k * 40) / 40 * 0.75).toFixed(3), (v) => (c._sh.style.opacity = v)); // a cover turned away from the light goes dark
      // Spines far back only need their edge: loading every cover while you riffle is what made flicking stutter
      if (Math.abs(d) < 2.5 && !c.dataset.cv) { const u = APP.cover(DG.list[i]); c.dataset.cv = '1'; if (u) c._img.src = u; }
      const lean = Math.abs(d) > 0.5 ? DG.lean * Math.min(1, Math.abs(d) - 0.5) : 0;
      const jx = jitter(id) * 3 * Math.min(1, Math.abs(d)), jr = jitter(id + 3) * 0.7 * Math.min(1, Math.abs(d));
      let pre = '', op = 1;
      if (d < -2.2) op = Math.max(0, 3.2 - -d);
      if (y < -DG.T * 1.5) op = 0;
      if (P && P.i === i) {
        pre = `translate3d(${P.dx.toFixed(1)}px,${(-Math.abs(P.dx) * 0.06).toFixed(1)}px,0) rotateZ(${(P.dx * 0.025).toFixed(2)}deg) `;
        if (P.fly) op = 0; else if (P.back != null) op = P.back;
      }
      put(c, 'v', op <= 0 ? 'hidden' : '', (v) => (c.style.visibility = v));
      put(c, 'o', op < 1 ? op.toFixed(2) : '', (v) => (c.style.opacity = v));
      put(c, 'z', String((P && P.i === i ? 2000 : 1000) - Math.round(Math.abs(d) * 20) + (d > 0 ? 1 : 0)), (v) => (c.style.zIndex = v));
      const tf = `${pre}translate3d(${jx.toFixed(1)}px,${y.toFixed(1)}px,0) perspective(1100px) rotateX(${(Math.abs(d) >= 1.35 && !(P && P.i === i) ? lean : a + lean).toFixed(2)}deg) rotateZ(${jr.toFixed(2)}deg) scale(${s.toFixed(4)})`;
      put(c, 't', tf, (v) => (c.style.transform = v));
      // Records standing edge-on further back are drawn as a flat spine: one layer each instead of a 3D box,
      // which is what keeps a long riffle as light as Crate mode
      put(c, 'f', Math.abs(d) >= 1.35 && !(P && P.i === i), (v) => c.classList.toggle('flat', v));
    });
    const i = Math.max(0, Math.min(n - 1, Math.round(DG.pos)));
    if (i !== DG.shown) { DG.shown = i; paintInfo(); }
  }
  function paintInfo() {
    const r = DG.list[DG.shown];
    if (!r) return;
    const ts = r.tracks.map((t) => APP.track(t.k)).filter((t) => t && t.bpm);
    const bpms = ts.map((t) => Math.round(t.bpm)), lo = Math.min(...bpms), hi = Math.max(...bpms);
    const keys = [...new Set(ts.map((t) => t.cam).filter(Boolean))].slice(0, 3);
    const meta = [ts.length ? (lo === hi ? `${lo} BPM` : `${lo}–${hi} BPM`) : '', keys.join(' '), r.year].filter(Boolean).join(' · ');
    $('.dg-info', root).innerHTML = `<b>${esc(r.title)}</b><span>${esc(r.artist)}</span><small>${esc(meta)}${pulled(r) ? ' · <em>pulled</em>' : ''}</small>`;
    $('.cf-count', root).textContent = `${DG.shown + 1} of ${DG.list.length}`;
  }

  // ---------- pulling a record out ----------
  function pullOut(i, dir) {
    const r = DG.list[i];
    if (!r) return;
    DG.pull = { i, dx: DG.pull && DG.pull.i === i ? DG.pull.dx : 0, drag: false, out: true, to: dir * Math.min(DG.C * 0.62, DG.W * 0.5 - 10), back: null };
    kick();
  }
  // Pulled half out of the row, the record then lifts away and drops onto the pile at the bottom
  function landed(P) {
    const r = DG.list[P.i];
    P.out = false;
    if (!r) { DG.pull = null; return; }
    if (pulled(r)) { toast('Already in your pile'); P.out = false; return; } // slides back into the row
    const slot = DG.slots.find((c) => c.dataset.i === String(P.i));
    pile.push({ id: r.id, k: pickTrack(r) });
    savePile();
    if (navigator.vibrate) navigator.vibrate(12);
    const done = () => {
      if (slot) slot.classList.add('pulled');
      paintTray(true);
      P.fly = false; P.dx = 0; P.back = 0; // the spine fades back in its place, marked as pulled
      DG.shown = -1; kick();
    };
    if (!slot) return done();
    flyToPile(slot, r).then(done);
    P.fly = true;
  }
  // The pulled record is held up big in front of you for a moment, then racked into the pile at the bottom
  function flyToPile(slot, r) {
    const face = $('.dg-face', slot).getBoundingClientRect(), edge = $('.dg-edge', slot).getBoundingClientRect();
    const from = face.height > 60 ? face : { left: edge.left, top: edge.top - edge.width / 2, width: edge.width, height: edge.width };
    const tray = $('.dg-tray', root), stack = $('.dg-stack', tray);
    const tb = (stack || tray).getBoundingClientRect(), sb = stage.getBoundingClientRect();
    const size = 38, tx = stack && pile.length < 5 ? tb.right - 16 : stack ? tb.right - size : tb.left + 14, ty = tb.top + (tb.height - size) / 2;
    const big = Math.min(sb.width - 40, DG.C * 1.22, 440), bx = sb.left + (sb.width - big) / 2, by = sb.top + Math.max(60, (sb.height - big) / 2 - 10);
    const scrim = document.createElement('div');
    scrim.className = 'dg-scrim';
    scrim.innerHTML = `<div class="dg-held" style="top:${(by + big + 14).toFixed(0)}px"><b>${esc(r.title)}</b><span>${esc(r.artist)}</span></div>`;
    const el = document.createElement('div');
    el.className = 'dg-fly';
    const url = APP.cover(r);
    el.innerHTML = url ? `<img src="${esc(url)}" alt="">` : '';
    el.style.background = `hsl(${hue(r.id)} 28% 34%)`;
    Object.assign(el.style, { left: from.left + 'px', top: from.top + 'px', width: from.width + 'px', height: from.height + 'px' });
    root.append(scrim, el);
    const k = (w) => w / from.width;
    const t = (x, y, sc, rot) => `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) rotate(${rot}deg) scale(${sc.toFixed(4)})`;
    const r0 = P0rot(slot), dur = 1250;
    const a = el.animate([
      { transform: t(0, 0, 1, r0), offset: 0, easing: 'cubic-bezier(.2,.7,.2,1)' },
      { transform: t(bx - from.left, by - from.top, k(big), 0), offset: 0.32 },
      { transform: t(bx - from.left, by - from.top - 4, k(big), 0), offset: 0.6, easing: 'cubic-bezier(.5,0,.75,0)' },
      { transform: t(tx - from.left, ty - from.top, k(size), -3), offset: 1 },
    ], { duration: dur, fill: 'forwards' });
    scrim.animate([{ opacity: 0 }, { opacity: 1, offset: 0.28 }, { opacity: 1, offset: 0.6 }, { opacity: 0, offset: 0.85 }], { duration: dur, fill: 'forwards' });
    return new Promise((ok) => { a.onfinish = () => { el.remove(); scrim.remove(); ok(); }; a.oncancel = a.onfinish; });
  }
  const P0rot = (slot) => { const m = /rotateZ\((-?[\d.]+)deg\)/.exec(slot.style.transform); return m ? +m[1] : 0; };
  function paintTray(bump) {
    const t = $('.dg-tray', root), recs = byId();
    pile = pile.filter((p) => recs.has(p.id));
    if (!pile.length) {
      t.className = 'dg-tray empty';
      t.innerHTML = `${PULL_SVG}<span>Swipe the front cover sideways to pull it out</span>`;
      return;
    }
    const thumbs = pile.slice(-4).map((p) => { const r = recs.get(p.id), u = r.thumb || APP.cover(r); return u ? `<img src="${esc(u)}" alt="">` : `<i style="background:hsl(${hue(r.id)} 28% 34%)"></i>`; }).join('');
    t.className = 'dg-tray';
    t.innerHTML = `<span class="dg-stack">${thumbs}</span><span class="dg-tl"><b>${pile.length} pulled</b><small>Blend, decks, playlist or mix</small></span><span class="dg-go">Open</span>`;
    if (bump) t.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.06)' }, { transform: 'scale(1)' }], { duration: 320, easing: 'ease-out' });
  }

  // ---------- the pile ----------
  function openSheet() {
    const sh = $('.dg-sheet', root);
    sh.hidden = false;
    document.body.classList.add('dg-sheet-on');
    paintSheet();
    requestAnimationFrame(() => sh.classList.add('on'));
  }
  function closeSheet() {
    const sh = root && $('.dg-sheet', root);
    if (!sh || sh.hidden) return;
    sh.classList.remove('on');
    document.body.classList.remove('dg-sheet-on');
    setTimeout(() => { if (!sh.classList.contains('on')) sh.hidden = true; }, 260);
  }
  const keysOf = () => pile.map((p) => p.k).filter(Boolean);
  function paintSheet() {
    const recs = byId(), keys = keysOf();
    const ts = keys.map((k) => APP.track(k)).filter(Boolean);
    const rows = pile.map((p, n) => {
      const r = recs.get(p.id), u = APP.cover(r);
      const chips = r.tracks.map((t) => {
        const e = APP.track(t.k) || t;
        return `<button class="dg-chip${t.k === p.k ? ' on' : ''}" data-n="${n}" data-k="${esc(t.k)}" title="${esc(t.title)}"><b>${esc(t.pos || '•')}</b>${e.bpm ? `<small>${Math.round(e.bpm)}${e.cam ? ' ' + esc(e.cam) : ''}</small>` : ''}</button>`;
      }).join('');
      const t = p.k && APP.track(p.k);
      return `<li data-n="${n}">${u ? `<img src="${esc(u)}" alt="">` : '<span class="noimg"></span>'}
        <div class="dg-row"><div class="dg-rt"><b>${esc(t ? t.title : r.title)}</b><small>${esc(r.artist)} · ${esc(r.title)}</small></div>
        <div class="dg-chips">${chips}</div></div>
        <div class="dg-rb">${p.k ? `<button class="play" data-play="${esc(p.k)}" aria-label="Preview">${'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/></svg>'}</button>` : ''}<button class="dg-rm" data-rm="${n}" aria-label="Put back">${X_SVG}</button></div></li>`;
    }).join('');
    const yt = ts.some((t) => t.yt), many = keys.length > 1;
    $('.dg-sheet-in', root).innerHTML = `<div class="dg-sh-head"><span class="grab"></span><h2>Pulled <small>${pile.length}</small></h2>
        ${pile.length > 1 ? '<button class="dg-sort small">Order by tempo</button>' : ''}<button class="dg-done small">Done</button></div>
      ${pile.length ? `<p class="dg-sh-sub">Pick the track each record brings along. Tap a record's ⨯ to put it back.</p><ol class="dg-pile">${rows}</ol>
      <div class="dg-acts">
        <button class="primary" data-act="blend" ${many ? '' : 'disabled'}>Blend the previews</button>
        <button data-act="decks">Load on the decks</button>
        ${yt ? '<button data-act="videos">Play the videos</button>' : ''}
        ${APP.spOn() ? '<button data-act="spotify">Play on Spotify</button>' : ''}
        <button data-act="save">Save as a mix</button>
        <button data-act="clear" class="dg-clear">Put them all back</button>
      </div>` : '<p class="dg-sh-sub">Nothing pulled yet. Swipe a record sideways in the crate to pull it out.</p>'}`;
  }
  function act(a) {
    const keys = keysOf(), name = 'Pulled from the crate';
    if (a === 'blend') { closeSheet(); APP.blend(keys, name); }
    else if (a === 'videos') { closeSheet(); APP.videos(keys, name); }
    else if (a === 'spotify') { closeSheet(); APP.spotify(keys); }
    else if (a === 'decks') {
      const D = window.CrateDecks;
      if (!D || !keys.length) return;
      close();
      D.open();
      if (D.load) { D.load(0, keys[0]); if (keys[1]) D.load(1, keys[1]); }
      if (keys.length > 2) toast('The first two are on the decks; the rest wait in your pile');
    } else if (a === 'save') {
      const m = APP.saveMix(keys);
      toast(`Saved as ${m.name} in My mixes`);
    } else if (a === 'clear') {
      pile = []; savePile(); paintTray(); paintSheet();
      DG.slots.forEach((c) => c.classList.remove('pulled')); DG.shown = -1; render();
    }
  }

  // ---------- touch ----------
  function wire() {
    const per = () => 30; // finger travel for one record
    stage.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      stage.setPointerCapture(e.pointerId);
      const hit = e.target.closest('.dg-rec');
      DG.drag = { x: e.clientX, y: e.clientY, pos: DG.pos, axis: null, moved: 0, t0: performance.now(), hit: hit && hit.dataset.i !== '' ? +hit.dataset.i : null, s: [[performance.now(), e.clientX, e.clientY]] };
      DG.sv = 0;
      DG.target = DG.pos;
      kick();
    });
    stage.addEventListener('pointermove', (e) => {
      const g = DG.drag; if (!g) return;
      const dx = e.clientX - g.x, dy = e.clientY - g.y;
      g.moved = Math.max(g.moved, Math.hypot(dx, dy));
      if (!g.axis && g.moved > 9) {
        // Up and down, or sideways on the spines, flips through. Sideways on the cover in front pulls that record out.
        const side = Math.abs(dx) > Math.abs(dy) * 1.2, front = Math.round(DG.pos);
        g.axis = side && g.hit === front && Math.abs(DG.pos - front) < 0.25 ? 'pull' : side ? 'x' : 'y';
        if (g.axis === 'pull') {
          DG.pull = { i: front, dx: 0, drag: true, out: false, to: 0, back: null };
          DG.target = DG.pos = front;
        }
        g.x = e.clientX; g.y = e.clientY; g.pos = DG.pos; // no jump when the drag picks its direction
      }
      const now = performance.now();
      g.s.push([now, e.clientX, e.clientY]);
      while (g.s.length > 2 && now - g.s[0][0] > 100) g.s.shift();
      const mx = e.clientX - g.x, my = e.clientY - g.y;
      if (g.axis === 'y' || g.axis === 'x') {
        let p = g.pos + (g.axis === 'y' ? my : -mx) / per(); // swipe down or left for the next record
        const n = DG.list.length - 1;
        if (p < 0) p /= 3; else if (p > n) p = n + (p - n) / 3; // rubber band at the ends
        DG.pos = p;
      } else if (g.axis === 'pull' && DG.pull) DG.pull.dx = mx;
    });
    const end = (e) => {
      const g = DG.drag; if (!g) return;
      DG.drag = null;
      const [t0, x0, y0] = g.s[0], [t1, x1, y1] = g.s[g.s.length - 1], ms = Math.max(1, t1 - t0);
      if (!g.axis) {
        if (g.moved < 9 && performance.now() - g.t0 < 450) {
          const hit = document.elementFromPoint(e.clientX, e.clientY), c = hit && hit.closest('.dg-rec');
          const i = c && c.dataset.i !== '' ? +c.dataset.i : null;
          if (i != null && i === Math.round(DG.pos)) APP.openRecord(DG.list[i]); else if (i != null) go(i);
          else go(Math.round(DG.pos));
        } else go(Math.round(DG.pos));
        return;
      }
      if (g.axis === 'y' || g.axis === 'x') {
        const v = (g.axis === 'y' ? y1 - y0 : x0 - x1) / ms / per(); // records per ms
        if (performance.now() - t1 > 80 || Math.abs(v) < 0.003) { DG.sv = 0; go(Math.round(DG.pos)); return; } // let go without a flick
        fling(Math.max(-0.1, Math.min(0.1, v)));
        return;
      }
      const P = DG.pull; if (!P) return;
      P.drag = false;
      const vx = (x1 - x0) / ms;
      if (Math.abs(P.dx) > DG.W * 0.26 || (Math.abs(vx) > 0.55 && Math.abs(P.dx) > 30)) pullOut(P.i, Math.sign(P.dx || vx));
      kick();
    };
    stage.addEventListener('pointerup', end);
    stage.addEventListener('pointercancel', end);
    let wheelT = 0;
    stage.addEventListener('wheel', (e) => {
      e.preventDefault();
      DG.sv = 0;
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : -e.deltaY;
      DG.pos = Math.max(0, Math.min(DG.list.length - 1, DG.pos + d / per() / 1.5));
      DG.target = DG.pos;
      kick();
      clearTimeout(wheelT);
      wheelT = setTimeout(() => go(Math.round(DG.pos)), 120);
    }, { passive: false });
    $('.cf-close', root).onclick = () => { if (!$('.dg-sheet', root).hidden) closeSheet(); else { close(); APP.setMode('list'); } };
    $('.dg-tray', root).onclick = () => (pile.length ? openSheet() : toast('Swipe the front cover left or right to pull it out of the crate'));
    $('.dg-sheet', root).addEventListener('click', (e) => {
      if (e.target === e.currentTarget || e.target.closest('.dg-done')) return closeSheet();
      const chip = e.target.closest('.dg-chip');
      if (chip) { pile[+chip.dataset.n].k = chip.dataset.k; savePile(); paintSheet(); return; }
      const rm = e.target.closest('[data-rm]');
      if (rm) {
        pile.splice(+rm.dataset.rm, 1); savePile(); paintSheet(); paintTray();
        DG.slots.forEach((c) => c.dataset.i !== '' && c.classList.toggle('pulled', pulled(DG.list[+c.dataset.i]))); DG.shown = -1; render();
        return;
      }
      if (e.target.closest('.dg-sort')) {
        const bpm = (p) => (p.k && APP.track(p.k) && APP.track(p.k).bpm) || 999;
        pile.sort((a, b) => bpm(a) - bpm(b)); savePile(); paintSheet(); return;
      }
      const b = e.target.closest('[data-act]');
      if (b) act(b.dataset.act);
    });
    document.addEventListener('keydown', (e) => {
      if (!isOpen() || $('#drawer').classList.contains('open') || !$('.dg-sheet', root).hidden) { if (isOpen() && e.key === 'Escape') closeSheet(); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); go(Math.round(DG.target) + 1); }
      if (e.key === 'ArrowDown') { e.preventDefault(); go(Math.round(DG.target) - 1); }
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') pullOut(Math.round(DG.pos), e.key === 'ArrowRight' ? 1 : -1);
      if (e.key === 'Enter') APP.openRecord(DG.list[Math.round(DG.pos)]);
      if (e.key === 'Escape') { close(); APP.setMode('list'); }
    });
    window.addEventListener('resize', () => { if (isOpen()) { measure(); render(); } });
  }

  // Records or Tracks re-filtered while Dig is up: follow the new list
  function refresh() { if (isOpen() && APP.list() !== DG.list) { DG.list = []; open(); } }

  window.CrateDig = { open, close, isOpen, refresh };
})();
