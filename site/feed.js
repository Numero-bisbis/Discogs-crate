/* Feed: digging the way you scroll a reels feed. One record fills the screen and its tracks play as stories:
   swipe up for the next record, tap the right of the cover for the next track and the left for the one before,
   hold to pause, double-tap to keep it (a heart, like a like). Kept records go into the same pile as Dig, so they
   can be blended, loaded on the decks, played or saved as a mix from there.
   Scrolling is the browser's own snap scrolling, so it feels like any feed on the phone. Crate and Dig stay as they are. */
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
  // the pile is Dig's (crate.digPile): [{id: release id, k: chosen track}]
  const pile = () => store.get('digPile', []);
  const kept = (r) => pile().some((p) => p.id === r.id);

  const FD = { list: [], i: -1, t: 0, keys: [], sound: false, paused: false, hold: 0, tapT: 0, raf: 0, sess: 0, wait: 0, still: 0 };
  let root = null, scroller = null, bgA = null, bgB = null;
  const audio = document.createElement('audio');
  audio.setAttribute('playsinline', '');
  audio.preload = 'auto';
  const SILENT = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';

  const X_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  const HEART = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.3s-7.6-4.6-9.2-9.3C1.7 7.6 3.8 4.3 7.2 4.3c2 0 3.6 1.1 4.8 2.8 1.2-1.7 2.8-2.8 4.8-2.8 3.4 0 5.5 3.3 4.4 6.7-1.6 4.7-9.2 9.3-9.2 9.3z"/></svg>';
  const PILE = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="9" width="16" height="11" rx="2"/><path d="M6.5 6h11M9 3.2h6"/></svg>';
  const SOUND_ON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11"/></svg>';
  const SOUND_OFF = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/></svg>';

  // ---------- building the view ----------
  function build() {
    root = document.createElement('div');
    root.id = 'feed';
    root.className = 'crate feed';
    root.hidden = true;
    root.innerHTML = `<div class="fd-bg"><img alt="" aria-hidden="true"><img alt="" aria-hidden="true"></div>
      <div class="cf-bar"><button class="cf-close" aria-label="Close">${X_SVG}</button>${APP.orderBtn()}<span class="cf-count"></span>${APP.viewSwitch()}</div>
      <label class="fd-scroll" aria-label="Records, swipe up for the next one"></label>
      <div class="fd-rail">
        <button class="fd-keep" aria-label="Keep">${HEART}<small>Keep</small></button>
        <button class="fd-pile" aria-label="Kept records">${PILE}<small>Pile</small><i class="fd-badge" hidden></i></button>
        <button class="fd-sound" aria-label="Sound">${SOUND_OFF}<small>Sound</small></button>
      </div>
      <button class="fd-unmute">${SOUND_OFF}<span>Tap for sound</span></button>`;
    document.body.appendChild(root);
    scroller = $('.fd-scroll', root);
    [bgA, bgB] = $$('.fd-bg img', root);
    wire();
  }

  // ---------- the vinyl's own colour ----------
  // Discogs keeps a pressing's colour in the format's free text ("Orange Translucent", "Blue / White Marble",
  // "Transparent Orange & Black Dust"). The disc that slides out wears it; plain black when nothing says otherwise.
  const COLOURS = [
    [/crystal clear|clear|transparent(?! \w)/, 'clear'], [/milky/, '#f1efe8'], [/glow in the dark/, '#c9f5b4'],
    [/ruby|burgundy|maroon|oxblood/, '#9b1b30'], [/red/, '#d62c2c'], [/coral|salmon|peach/, '#ff7f66'], [/orange|tangerine/, '#ff8a1f'],
    [/gold/, '#d4a72c'], [/yellow|mustard|lemon/, '#f6d21e'], [/neon green|lime/, '#8ef02c'], [/olive/, '#808a3a'],
    [/green|emerald|mint|teal/, '#2fa35c'], [/turquoise|aqua|cyan/, '#2cc6c9'], [/navy/, '#1f2f6b'], [/blue|cobalt|sky/, '#2f6fd6'],
    [/violet|purple|lilac|lavender|magenta/, '#7b4bd6'], [/pink|rose/, '#f27bb5'], [/brown|chocolate|coffee/, '#6b4429'],
    [/bone|cream|beige|sand/, '#e7dcc3'], [/silver/, '#bfc4cc'], [/grey|gray|smoke/, '#8a8d93'], [/white/, '#f4f4f2'], [/black/, '#111'],
  ];
  const discCache = new Map();
  function discLook(r) {
    if (discCache.has(r.id)) return discCache.get(r.id);
    // the edition notes, minus bits about the sleeve, print or labels; a title only counts if it says "… vinyl"
    const bits = (r.edition || '').toLowerCase().replace(/\[.*?\]/g, ' ').split(/[;,]/).filter((b) => !/sleeve|print|cover|label|stamp|insert|poster|obi|edition|press/.test(b));
    const tv = /\b([a-z ]+?) (vinyl|wax|lp)\b/i.exec(r.title || '');
    if (tv) bits.push(tv[1].toLowerCase());
    let text = bits.join(' / ');
    const cols = [];
    let clear = false;
    // read left to right so "blue / white marble" keeps blue first
    const found = [];
    for (const [re, c] of COLOURS) {
      const g = new RegExp(re.source, 'g');
      let m;
      while ((m = g.exec(text))) { found.push([m.index, c]); text = text.slice(0, m.index) + ' '.repeat(m[0].length) + text.slice(m.index + m[0].length); g.lastIndex = m.index + m[0].length; }
    }
    found.sort((a, b) => a[0] - b[0]).forEach(([, c]) => { if (c === 'clear') clear = true; else if (!cols.includes(c)) cols.push(c); });
    const src = bits.join(' ');
    const look = {
      cols, clear,
      see: clear || /translucent|transparent|see.?through/.test(src),
      marble: /marble|swirl|galaxy|vortex/.test(src), splatter: /splatter|splash|dust|speck|starburst/.test(src), dust: /dust|speck/.test(src),
      rainbow: /rainbow|multi.?colou?r/.test(src),
    };
    look.css = discCss(look);
    discCache.set(r.id, look);
    return look;
  }
  const hexA = (h, a) => { const n = parseInt(h.slice(1).padEnd(6, h.slice(1)), 16); return `rgb(${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255} / ${a})`; };
  function discCss(L) {
    const grooves = 'repeating-radial-gradient(circle, rgb(0 0 0 / .16) 0 1px, transparent 1px 3px)';
    if (!L.cols.length && !L.clear && !L.rainbow) return '';
    if (L.rainbow) return `${grooves}, conic-gradient(#ff5a5a, #ffb13b, #f6e13a, #4fd66b, #3ba6ff, #8a5bff, #ff5aa8, #ff5a5a)`;
    const a = L.see ? 0.55 : 1;
    const base = L.cols[0] ? hexA(L.cols[0], a) : 'rgb(255 255 255 / .16)';
    const second = L.cols[1] || (L.cols[0] ? null : null);
    let layers = [grooves];
    if (L.splatter) {
      // flecks of the other colours (or black dust) thrown over the base
      const fl = (L.cols.slice(1).length ? L.cols.slice(1) : ['#111']).map((c) => hexA(c, 0.9));
      const spots = [[22, 30, 5], [70, 24, 4], [36, 72, 6], [78, 64, 4], [55, 44, 3], [16, 58, 3], [62, 84, 4], [44, 14, 3], [86, 44, 3], [30, 46, 2.5]];
      // dust is fine specks, splatter is blobs
      const dust = L.dust ? spots.concat(spots.map(([x, y]) => [100 - y, x, 0])).map(([x, y], n) => [x, y, 0.7 + (n % 3) * 0.35]) : spots;
      layers = layers.concat(dust.map(([x, y, s], n) => `radial-gradient(circle at ${x}% ${y}%, ${fl[n % fl.length]} 0 ${s}%, transparent ${s + 0.6}%)`));
    }
    if (L.marble && (second || L.cols[0])) {
      const c2 = hexA(second || '#ffffff', L.see ? 0.5 : 0.85);
      layers.push(`radial-gradient(ellipse 60% 30% at 30% 35%, ${c2}, transparent 70%)`,
        `radial-gradient(ellipse 40% 55% at 72% 62%, ${c2}, transparent 70%)`,
        `conic-gradient(from 40deg at 45% 55%, transparent 0 15%, ${c2} 22%, transparent 32% 58%, ${c2} 66%, transparent 76%)`);
    } else if (second && !L.splatter) {
      // two colours, no pattern named: a split, like a half-and-half pressing
      layers.push(`linear-gradient(115deg, transparent 50%, ${hexA(second, a)} 50%)`);
    }
    layers.push(base);
    return layers.join(', ');
  }

  const tracksOf = (r) => r.tracks.map((t) => APP.track(t.k) || t);
  // the track a record opens on: the first one with a tempo and something to play, like a pulled record in Dig
  function firstTrack(r) {
    const ts = tracksOf(r);
    const n = ts.findIndex((t) => t.bpm && (t.dz || t.yt));
    return n >= 0 ? n : Math.max(0, ts.findIndex((t) => t.bpm));
  }
  function card(r, n) {
    const u = APP.cover(r);
    const segs = r.tracks.map(() => '<i><b></b></i>').join('');
    const L = discLook(r);
    const disc = L.css ? ` style="background:${L.css}"` : '';
    return `<section class="fd-card" data-i="${n}">
      <div class="fd-segs">${segs}</div>
      <div class="fd-art"><div class="fd-disc${L.see ? ' see' : ''}${L.css ? ' tint' : ''}"${disc}><i></i></div>
        <div class="fd-cover">${u ? `<img alt="" loading="lazy" decoding="async" draggable="false" src="${esc(u)}">` : `<span class="fd-noimg">${esc(r.title)}</span>`}</div>
        <div class="fd-heart">${HEART}</div></div>
      <div class="fd-cap"></div>
    </section>`;
  }
  function caption(c, r, ti) {
    const t = tracksOf(r)[ti] || {};
    const style = (r.styles && r.styles[0]) || (r.genres && r.genres[0]);
    const chips = [
      t.bpm ? `<span class="fd-chip"><b>${Math.round(t.bpm)}</b> BPM</span>` : '',
      t.cam ? `<span class="fd-chip"><b>${esc(t.cam)}</b>${t.key ? ' ' + esc(t.key) : ''}</span>` : '',
      style ? `<span class="fd-chip">${esc(style)}</span>` : '',
      r.year ? `<span class="fd-chip">${esc(String(r.year))}</span>` : '',
    ].join('');
    $('.fd-cap', c).innerHTML = `<div class="fd-who" role="button" title="Open the record"><b>${esc(r.artist)}</b><span>${esc(r.title)}</span></div>
      <div class="fd-track"><em>${esc(t.pos || '•')}</em> ${esc(t.title || '')}<small class="fd-src"></small></div>
      <div class="fd-chips">${chips}</div>`;
  }

  // ---------- open / close ----------
  function open() {
    if (!root) build();
    const list = APP.list();
    if (!list.length) { toast('Nothing to scroll through. Clear a filter or the search.'); APP.modeChanged(); return; }
    root.hidden = false;
    document.body.classList.add('crate-on', 'feed-on');
    FD.tickI = -1;
    if (list !== FD.list) {
      const was = FD.list[FD.i];
      FD.list = list;
      scroller.innerHTML = list.map(card).join('');
      if (window.CrateTick) window.CrateTick.attach(scroller); // taps (next track, keep) give a light tap back, also on iPhone
      FD.i = -1;
      const back = was ? list.indexOf(was) : -1;
      scroller.scrollTop = Math.max(0, back) * scroller.clientHeight;
    } else FD.i = -1;
    paintRail();
    settle();
    APP.modeChanged();
  }
  function close() {
    if (!root || root.hidden) return;
    stopSound();
    root.hidden = true;
    document.body.classList.remove('feed-on');
    if ((!$('#crate') || $('#crate').hidden) && !(window.CrateDig && window.CrateDig.isOpen())) document.body.classList.remove('crate-on');
    APP.modeChanged();
  }
  const isOpen = () => !!root && !root.hidden;
  const cardAt = (i) => scroller.children[i];

  // ---------- which record is on screen ----------
  function settle() {
    const h = scroller.clientHeight || 1;
    const i = Math.max(0, Math.min(FD.list.length - 1, Math.round(scroller.scrollTop / h)));
    if (i === FD.i) return;
    FD.i = i;
    const r = FD.list[i];
    $('.cf-count', root).textContent = APP.count(i, FD.list);
    backdrop(APP.cover(r));
    // the neighbours fetch their covers ahead of time, so a flick never lands on a blank square
    for (const j of [i - 1, i + 1, i + 2]) { const im = cardAt(j) && $('img', cardAt(j)); if (im) im.loading = 'eager'; }
    $$('.fd-card.on', scroller).forEach((c) => c.classList.remove('on', 'playing'));
    cardAt(i).classList.add('on');
    paintRail();
    setTrack(firstTrack(r));
  }
  let bgOn = 0;
  function backdrop(u) {
    const [show, hide] = bgOn ? [bgA, bgB] : [bgB, bgA];
    bgOn ^= 1;
    if (u) show.src = u; else show.removeAttribute('src');
    show.classList.add('on'); hide.classList.remove('on');
  }

  // ---------- tracks as stories ----------
  function setTrack(ti) {
    const r = FD.list[FD.i], c = cardAt(FD.i);
    if (!r || !c) return;
    const n = r.tracks.length;
    if (ti >= n) { if (FD.i < FD.list.length - 1) return go(FD.i + 1); ti = n - 1; }
    if (ti < 0) { if (FD.i > 0 && FD.t === 0) return go(FD.i - 1); ti = 0; }
    FD.t = ti;
    $$('.fd-segs i', c).forEach((s, j) => { s.className = j < ti ? 'done' : ''; $('b', s).style.transform = ''; });
    caption(c, r, ti);
    play();
  }
  function go(i) {
    i = Math.max(0, Math.min(FD.list.length - 1, i));
    scroller.scrollTo({ top: i * scroller.clientHeight, behavior: 'smooth' });
  }
  async function play() {
    const sess = ++FD.sess;
    clearTimeout(FD.wait);
    const r = FD.list[FD.i], c = cardAt(FD.i), t = tracksOf(r)[FD.t];
    if (!FD.sound || !t) { audio.pause(); c.classList.remove('playing'); return; }
    audio.src = SILENT;
    audio.play().catch(() => {});
    const src = $('.fd-src', c);
    if (src) src.textContent = ' · finding a preview…';
    const found = await APP.preview(t.k).catch(() => null);
    if (sess !== FD.sess) return;
    if (found) {
      if (src) src.textContent = ` · ${found.from}`;
      audio.src = found.url;
      if (!FD.paused) audio.play().catch(() => {});
      c.classList.add('playing');
      tick();
    } else {
      // nothing to hear: show it for a moment, then carry on like a story would
      if (src) src.textContent = ' · no preview';
      audio.pause();
      c.classList.remove('playing');
      FD.wait = setTimeout(() => { if (sess === FD.sess) setTrack(FD.t + 1); }, 2200);
    }
  }
  function tick() {
    cancelAnimationFrame(FD.raf);
    const step = () => {
      if (!isOpen()) return;
      const c = cardAt(FD.i), s = c && $$('.fd-segs i', c)[FD.t];
      if (s && audio.duration) $('b', s).style.transform = `scaleX(${Math.min(1, audio.currentTime / audio.duration)})`;
      FD.raf = requestAnimationFrame(step);
    };
    FD.raf = requestAnimationFrame(step);
  }
  audio.addEventListener('ended', () => { if (isOpen() && FD.sound && /^https?:/.test(audio.src)) setTrack(FD.t + 1); });
  function setSound(on) {
    FD.sound = on;
    FD.paused = false;
    if (on) {
      APP.stopPlayer();
      // started inside the tap, so iOS lets the previews play from here on
      audio.src = SILENT;
      audio.play().catch(() => {});
    }
    $('.fd-unmute', root).hidden = on;
    const b = $('.fd-sound', root);
    b.innerHTML = `${on ? SOUND_ON : SOUND_OFF}<small>Sound</small>`;
    b.classList.toggle('on', on);
    play();
  }
  function stopSound() { FD.sess++; clearTimeout(FD.wait); audio.pause(); cancelAnimationFrame(FD.raf); }

  // ---------- keeping ----------
  function paintRail() {
    const r = FD.list[FD.i], k = !!r && kept(r), n = pile().length;
    const b = $('.fd-keep', root);
    b.classList.toggle('on', k);
    $('small', b).textContent = k ? 'Kept' : 'Keep';
    const badge = $('.fd-badge', root);
    badge.hidden = !n; badge.textContent = n;
  }
  function keep(toggle) {
    const r = FD.list[FD.i];
    if (!r) return;
    let p = pile();
    const has = p.some((x) => x.id === r.id);
    const t = tracksOf(r)[FD.t];
    if (has && toggle) { p = p.filter((x) => x.id !== r.id); toast('Put back'); }
    else if (has) p = p.map((x) => (x.id === r.id ? { id: r.id, k: t ? t.k : x.k } : x)); // a double-tap again picks this track
    else p.push({ id: r.id, k: t ? t.k : null });
    store.set('digPile', p);
    paintRail();
    if (!has || !toggle) {
      const h = $('.fd-heart', cardAt(FD.i));
      h.classList.remove('pop'); void h.offsetWidth; h.classList.add('pop');
      $('.fd-keep', root).animate([{ transform: 'scale(1)' }, { transform: 'scale(1.25)' }, { transform: 'scale(1)' }], { duration: 300, easing: 'ease-out' });
    }
  }
  function openPile() {
    stopSound();
    if (!pile().length) return toast('Double-tap a record to keep it');
    const D = window.CrateDig;
    if (D && D.openPile) { APP.setMode('dig'); D.openPile(); }
  }

  // ---------- touch ----------
  function wire() {
    let st = 0;
    FD.touchT = 0;
    for (const ev of ['touchstart', 'touchmove', 'pointerdown', 'wheel', 'keydown']) (ev === 'keydown' ? document : scroller).addEventListener(ev, () => (FD.touchT = performance.now()), { passive: true });
    scroller.addEventListener('scroll', () => {
      clearTimeout(st); st = setTimeout(settle, 90);
      const j = Math.round(scroller.scrollTop / (scroller.clientHeight || 1));
      if (FD.tickI == null || FD.tickI < 0) FD.tickI = j;
      // only when your finger moved it: a story running on to the next record stays quiet
      else if (j !== FD.tickI) { if (performance.now() - FD.touchT < 1500) APP.tick(FD.list, FD.tickI, j); FD.tickI = j; }
    }, { passive: true });
    if ('onscrollend' in window) scroller.addEventListener('scrollend', settle);
    // taps on a card: left of the cover goes back a track, the rest goes forward; two quick taps keep it;
    // holding pauses, like a story
    let down = null;
    scroller.addEventListener('pointerdown', (e) => {
      if (!e.target.closest('.fd-card') || e.target.closest('.fd-who')) return;
      down = { x: e.clientX, y: e.clientY, t: performance.now(), held: false };
      clearTimeout(FD.hold);
      FD.hold = setTimeout(() => { if (down && FD.sound && !audio.paused) { down.held = true; audio.pause(); root.classList.add('held'); } }, 320);
    });
    const up = (e) => {
      clearTimeout(FD.hold);
      const d = down; down = null;
      if (!d) return;
      if (d.held) { root.classList.remove('held'); if (FD.sound && !FD.paused) audio.play().catch(() => {}); return; }
      if (e.type === 'pointercancel' || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 10) return;
      if (!FD.sound) { setSound(true); return; }
      if (FD.tapT) { clearTimeout(FD.tapT); FD.tapT = 0; keep(false); return; }
      const left = e.clientX < scroller.clientWidth * 0.33;
      FD.tapT = setTimeout(() => { FD.tapT = 0; setTrack(FD.t + (left ? -1 : 1)); }, 230);
    };
    // the artist and title open the record's page, like tapping the name on a post
    scroller.addEventListener('click', (e) => {
      if (!e.target.closest('.fd-who')) return;
      const r = FD.list[FD.i];
      if (r) { FD.paused = true; audio.pause(); APP.openRecord(r); }
    });
    scroller.addEventListener('pointerup', up);
    scroller.addEventListener('pointercancel', up);
    scroller.addEventListener('dblclick', (e) => e.preventDefault());
    $('.cf-close', root).onclick = () => { close(); APP.setMode('list'); };
    $('.fd-unmute', root).onclick = () => setSound(true);
    $('.fd-sound', root).onclick = () => setSound(!FD.sound);
    $('.fd-keep', root).onclick = () => keep(true);
    $('.fd-pile', root).onclick = openPile;
    document.addEventListener('keydown', (e) => {
      if (!isOpen() || $('#drawer').classList.contains('open')) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); go(FD.i + 1); }
      if (e.key === 'ArrowUp') { e.preventDefault(); go(FD.i - 1); }
      if (e.key === 'ArrowRight') setTrack(FD.t + 1);
      if (e.key === 'ArrowLeft') setTrack(FD.t - 1);
      if (e.key === 'l' || e.key === 'L') keep(true);
      if (e.key === ' ') { e.preventDefault(); if (!FD.sound) setSound(true); else { FD.paused = !FD.paused; FD.paused ? audio.pause() : audio.play().catch(() => {}); } }
      if (e.key === 'Escape') { close(); APP.setMode('list'); }
    });
    window.addEventListener('resize', () => { if (isOpen()) scroller.scrollTop = FD.i * scroller.clientHeight; });
    // back from the record's page: pick the sound up where it was
    new MutationObserver(() => {
      if (isOpen() && FD.paused && FD.sound && !$('#drawer').classList.contains('open')) { FD.paused = false; audio.play().catch(() => {}); }
    }).observe($('#drawer'), { attributes: true, attributeFilter: ['class'] });
  }

  // Records or Tracks re-filtered while the feed is up: follow the new list
  function refresh() { if (isOpen() && APP.list() !== FD.list) open(); }

  window.CrateFeed = { open, close, isOpen, refresh };
})();
