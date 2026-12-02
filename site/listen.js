/* Listen mode: the phone's mic hears the record playing and measures its BPM and key, for tracks that no
   database or preview covers. Measured values only fill what is missing (or replace a preview estimate if you
   choose), are tagged "mic" so you can tell them apart, and typing over one makes it your own edit.

   Analysis runs in the browser on what the mic picked up, nothing is uploaded:
   - BPM: the same onset/beat-comb search the Blend player uses (beats.js), on up to the last 30 seconds.
   - Key: a chromagram (spectral peaks from about 55 Hz to 2 kHz folded onto the 12 notes, after correcting for
     a turntable that runs slightly sharp or flat), matched against 24 major and minor key profiles. */
(function (global) {
  'use strict';

  // ---------- analysis (pure functions, also run by the tests in Node) ----------

  // In-place radix-2 FFT.
  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang), half = len >> 1;
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let k = 0; k < half; k++) {
          const a = i + k, b = a + half;
          const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
          re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
          const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
        }
      }
    }
  }

  // Low-pass (two cascaded biquads) then keep every d-th sample: the key only needs up to about 2 kHz.
  function decimate(x, sr, d) {
    if (d <= 1) return x;
    const fc = (sr / d) * 0.4, w = (2 * Math.PI * fc) / sr, q = Math.SQRT1_2;
    const al = Math.sin(w) / (2 * q), cw = Math.cos(w), a0 = 1 + al;
    const b0 = (1 - cw) / 2 / a0, b1 = (1 - cw) / a0, b2 = b0, a1 = (-2 * cw) / a0, a2 = (1 - al) / a0;
    let y = Float32Array.from(x);
    for (let pass = 0; pass < 2; pass++) {
      let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
      for (let i = 0; i < y.length; i++) {
        const v = y[i], o = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
        x2 = x1; x1 = v; y2 = y1; y1 = o; y[i] = o;
      }
    }
    const out = new Float32Array(Math.floor(y.length / d));
    for (let i = 0; i < out.length; i++) out[i] = y[i * d];
    return out;
  }

  const BASS = 300, BASS_W = 1.5; // the bass line names the key more often than not, so notes under 300 Hz count 1.5×
  // 12-bin pitch-class profile of the clip, plus the tuning offset (in semitones) it was corrected by.
  function chroma(x, sr) {
    const d = Math.max(1, Math.floor(sr / 11025)), fs = sr / d, y = decimate(x, sr, d);
    const N = 8192, HOP = 2048, kMin = Math.ceil((55 * N) / fs), kMax = Math.floor((2000 * N) / fs);
    const win = new Float32Array(N);
    for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
    const re = new Float32Array(N), im = new Float32Array(N), mag = new Float32Array(N / 2);
    const frames = [];
    for (let s = 0; s + N <= y.length; s += HOP) {
      for (let i = 0; i < N; i++) { re[i] = y[s + i] * win[i]; im[i] = 0; }
      fft(re, im);
      let max = 0;
      for (let k = 0; k < N / 2; k++) { mag[k] = Math.hypot(re[k], im[k]); if (k >= kMin && k <= kMax && mag[k] > max) max = mag[k]; }
      if (!(max > 1e-6)) continue;
      const peaks = [];
      for (let k = kMin; k <= kMax; k++) {
        const m = mag[k];
        if (m < max * 0.02 || m <= mag[k - 1] || m < mag[k + 1]) continue;
        // Parabolic interpolation on log magnitude for the true peak frequency.
        const l = Math.log(mag[k - 1] + 1e-12), c = Math.log(m + 1e-12), r = Math.log(mag[k + 1] + 1e-12);
        const den = l - 2 * c + r, off = den ? (0.5 * (l - r)) / den : 0;
        const f = ((k + off) * fs) / N;
        const midi = 69 + 12 * Math.log2(f / 440);
        // High partials say less about the key than the fundamentals, so they count less above 1 kHz.
        const w = Math.sqrt(m) * (f > 1000 ? 1000 / f : f < BASS ? BASS_W : 1);
        peaks.push([midi, w]);
      }
      if (peaks.length) frames.push(peaks);
    }
    // A turntable a little off speed shifts every note by the same fraction of a semitone: find that shift.
    let sx = 0, sy = 0;
    for (const p of frames) for (const [m, w] of p) { const a = 2 * Math.PI * (m - Math.round(m)); sx += w * Math.cos(a); sy += w * Math.sin(a); }
    const tune = Math.atan2(sy, sx) / (2 * Math.PI);
    const total = new Float64Array(12);
    for (const p of frames) {
      const c = new Float64Array(12);
      let sum = 0;
      for (const [m, w] of p) { const pc = ((Math.round(m - tune) % 12) + 12) % 12; c[pc] += w; sum += w; }
      if (sum) for (let i = 0; i < 12; i++) total[i] += c[i] / sum; // each moment counts the same, loud or quiet
    }
    return { chroma: Array.from(total), tune, frames: frames.length };
  }

  // Key profiles tuned on electronic dance music (Essentia's "edma" set, Faraldo 2016), index 0 = tonic.
  // They tell a minor key from its relative major better than the classical Krumhansl ones on club records.
  const MAJOR = [0.16519551, 0.04749026, 0.08293076, 0.06687112, 0.09994645, 0.09274123, 0.05294487, 0.13159476, 0.05218171, 0.07443653, 0.06940723, 0.0642595];
  const MINOR = [0.17235606, 0.04943134, 0.07605936, 0.10418002, 0.05736504, 0.09535853, 0.05522112, 0.12280655, 0.08229475, 0.06063611, 0.06520569, 0.0596002];
  const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
  function pearson(a, b) {
    const n = a.length;
    let ma = 0, mb = 0;
    for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
    ma /= n; mb /= n;
    let sab = 0, sa = 0, sb = 0;
    for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; sab += x * y; sa += x * x; sb += y * y; }
    return sa && sb ? sab / Math.sqrt(sa * sb) : 0;
  }
  // Best of the 24 keys for a chroma vector: { name ('F#m'), pc, minor, score, margin }.
  function keyOf(ch) {
    const all = [];
    for (let pc = 0; pc < 12; pc++) {
      const rot = ch.map((_, i) => ch[(i + pc) % 12]);
      all.push({ pc, minor: false, score: pearson(rot, MAJOR) }, { pc, minor: true, score: pearson(rot, MINOR) });
    }
    all.sort((a, b) => b.score - a.score);
    const [b, s] = all;
    return { name: NAMES[b.pc] + (b.minor ? 'm' : ''), pc: b.pc, minor: b.minor, score: b.score, margin: b.score - s.score };
  }

  // Everything Listen shows, from mono samples. Returns null until there is enough sound to say anything.
  function analyze(x, sr) {
    if (x.length < sr * 4) return null;
    let e = 0;
    for (let i = 0; i < x.length; i += 7) e += x[i] * x[i];
    if (Math.sqrt(e / (x.length / 7)) < 0.002) return { quiet: true };
    const B = global.CrateBeats;
    const tail = x.length > sr * 30 ? x.subarray(x.length - sr * 30) : x; // the tempo of the last 30 s
    const beat = B ? B.detect(tail, sr) : null;
    const ch = chroma(x, sr);
    const key = ch.frames >= 4 ? keyOf(ch.chroma) : null;
    return {
      bpm: beat ? beat.bpm : null,
      bpmConf: beat ? beat.conf : 0,
      key: key ? key.name : null,
      keyScore: key ? key.score : 0,
      keyMargin: key ? key.margin : 0,
      tune: ch.tune,
    };
  }

  const api = { fft, chroma, keyOf, analyze };
  global.CrateListen = api;
  if (typeof document === 'undefined') return;

  // ---------- the Listen sheet ----------
  const APP = () => global.CrateApp;
  const $ = (s, el = document) => el.querySelector(s);
  const MIC = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7"/></svg>';
  const MAX_S = 45, MIN_S = 8;
  const L = { el: null, keys: [], i: 0, rec: null, res: null, hist: [], mult: 1 };

  // Missing = no value at all, or only a 30-second-preview estimate.
  const need = (e) => ({ bpm: !e.bpm, key: !e.cam, estB: !!e.bpm && e.src === 'deezer-preview', estK: !!e.cam && e.src === 'deezer-preview' });
  const wants = (e) => !e.bpm || !e.cam;
  api.wants = (e) => wants(e);
  api.button = (k, label) => `<button type="button" class="small listen-btn" data-listen="${k}" title="Listen: measure BPM and key from the record playing" aria-label="Listen for BPM and key">${MIC}${label ? `<span>${label}</span>` : ''}</button>`;

  function sheet() {
    if (L.el) return L.el;
    const el = document.createElement('div');
    el.className = 'ls';
    el.hidden = true;
    el.innerHTML = `<div class="ls-back"></div>
      <div class="ls-card" role="dialog" aria-modal="true" aria-labelledby="ls-title">
        <div class="ls-head">
          <button type="button" class="ls-nav ls-prev" aria-label="Previous track"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></button>
          <div class="ls-track"><small class="ls-pos"></small><b id="ls-title"></b><span class="ls-artist"></span></div>
          <button type="button" class="ls-nav ls-next" aria-label="Next track"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg></button>
          <button type="button" class="ls-x" aria-label="Close">Done</button>
        </div>
        <button type="button" class="ls-mic" aria-pressed="false"><span class="ls-ring"></span><span class="ls-ring2"></span>${MIC}</button>
        <p class="ls-msg" aria-live="polite"></p>
        <div class="ls-res">
          <div class="ls-tile" data-f="bpm"><small>BPM</small><b class="ls-v">–</b><span class="ls-sure"></span>
            <span class="ls-oct" role="group" aria-label="Fix a doubled or halved tempo"><button type="button" class="small" data-m="0.5">½</button><button type="button" class="small" data-m="2">×2</button></span>
            <label class="switch"><input type="checkbox"><span></span><small class="ls-was"></small></label></div>
          <div class="ls-tile" data-f="key"><small>Key</small><b class="ls-v">–</b><span class="ls-sure"></span>
            <label class="switch"><input type="checkbox"><span></span><small class="ls-was"></small></label></div>
        </div>
        <button type="button" class="primary ls-save" disabled>Save</button>
      </div>`;
    document.body.appendChild(el);
    $('.ls-back', el).onclick = close;
    $('.ls-x', el).onclick = close;
    $('.ls-prev', el).onclick = () => go(L.i - 1);
    $('.ls-next', el).onclick = () => go(L.i + 1);
    $('.ls-mic', el).onclick = () => (L.cap ? stop(true) : start());
    $('.ls-save', el).onclick = save;
    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-m]');
      if (b && L.res && L.res.bpm) { L.mult *= +b.dataset.m; show(); }
    });
    el.addEventListener('change', updateSave);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !el.hidden) close(); });
    return (L.el = el);
  }

  // Open for one track; the arrows step through the other tracks of its record.
  function open(k) {
    const A = APP(), t = A && A.raw(k);
    if (!t) return;
    sheet();
    L.rec = t.r;
    L.keys = t.r.tracks.map((x) => x.k);
    L.el.hidden = false;
    document.body.classList.add('ls-on');
    requestAnimationFrame(() => requestAnimationFrame(() => L.el.classList.add('in')));
    go(L.keys.indexOf(k));
  }

  function go(i) {
    if (i < 0 || i >= L.keys.length) return;
    stop(false);
    L.i = i; L.res = null; L.hist = []; L.mult = 1;
    const A = APP(), t = A.raw(L.keys[i]), e = A.eff(t.k);
    const left = L.keys.filter((k) => wants(A.eff(k))).length;
    $('.ls-pos', L.el).textContent = `${t.pos}${left ? ` · ${left} to measure on this record` : ' · record done'}`;
    $('#ls-title', L.el).textContent = t.title;
    $('.ls-artist', L.el).textContent = t.artist;
    $('.ls-prev', L.el).disabled = i === 0;
    $('.ls-next', L.el).disabled = i === L.keys.length - 1;
    const n = need(e);
    // Fill what's missing by default; a preview estimate can be replaced by choice; a database value or your own edit stays.
    for (const [f, has, miss, est, cur] of [['bpm', e.bpm, n.bpm, n.estB, e.bpm], ['key', e.cam, n.key, n.estK, e.cam && `${e.cam} · ${e.key}`]]) {
      const tile = $(`.ls-tile[data-f="${f}"]`, L.el), cb = $('input', tile);
      cb.checked = miss;
      $('.ls-was', tile).textContent = miss ? 'Missing: save it' : est ? `Replace the estimate (${cur})` : `Keep: has ${cur} (${A.srcName(e.src)})`;
      tile.classList.toggle('has', !!has && !est);
    }
    msg('Play this track at 0% pitch, then tap the mic. Hold the phone near a speaker.');
    show();
  }

  function msg(s) { $('.ls-msg', L.el).textContent = s; }

  async function start() {
    const md = navigator.mediaDevices;
    if (!md || !md.getUserMedia) { msg('This browser can’t use the microphone here. Open Crate in Safari or Chrome over https.'); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = new AC(); // made inside the tap, so iOS lets it run
    const A = APP();
    if (A.stopPlayer) A.stopPlayer();
    let stream;
    try {
      stream = await md.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    } catch (err) {
      ctx.close();
      msg(err && err.name === 'NotAllowedError' ? 'Crate isn’t allowed to use the microphone. Allow it in the browser’s site settings and try again.' : 'Couldn’t open the microphone.');
      return;
    }
    if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    const mute = ctx.createGain();
    mute.gain.value = 0;
    const sr = ctx.sampleRate, cap = { ctx, stream, src, proc, mute, sr, chunks: [], n: 0, t0: performance.now(), level: 0, timer: 0 };
    proc.onaudioprocess = (ev) => {
      const d = ev.inputBuffer.getChannelData(0);
      cap.chunks.push(Float32Array.from(d));
      cap.n += d.length;
      while (cap.n > sr * MAX_S && cap.chunks.length > 1) cap.n -= cap.chunks.shift().length;
      let s = 0;
      for (let i = 0; i < d.length; i += 4) s += d[i] * d[i];
      cap.level = Math.max(cap.level * 0.85, Math.min(1, Math.sqrt(s / (d.length / 4)) * 6));
    };
    src.connect(proc); proc.connect(mute); mute.connect(ctx.destination);
    L.cap = cap;
    $('.ls-mic', L.el).setAttribute('aria-pressed', 'true');
    L.el.classList.add('live');
    msg('Listening…');
    const tick = () => {
      if (L.cap !== cap) return;
      $('.ls-ring', L.el).style.transform = `scale(${1 + cap.level * 0.6})`;
      cap.raf = requestAnimationFrame(tick);
    };
    tick();
    cap.timer = setInterval(() => step(cap), 3000);
  }

  function samples(cap) {
    const x = new Float32Array(cap.n);
    let o = 0;
    for (const c of cap.chunks) { x.set(c.subarray(0, Math.min(c.length, x.length - o)), o); o += c.length; if (o >= x.length) break; }
    return x;
  }

  function step(cap) {
    const secs = (performance.now() - cap.t0) / 1000;
    if (secs < MIN_S - 0.5) { msg(`Listening… ${Math.round(secs)} s`); return; }
    const r = analyze(samples(cap), cap.sr);
    if (!r) return;
    if (r.quiet) { msg('It’s very quiet: turn it up or move the phone closer to a speaker.'); return; }
    L.res = r;
    L.hist.push(r);
    const st = steady();
    msg(st.bpm && st.key ? `Steady after ${Math.round(secs)} s. Tap Save, or keep listening.` : `Listening… ${Math.round(secs)} s`);
    show();
    if (secs >= MAX_S || (st.bpm && st.key && secs >= 20)) stop(true);
  }

  // The last three readings agree: the BPM within half a beat, the same key.
  function steady() {
    const h = L.hist.slice(-3);
    if (h.length < 3) return { bpm: false, key: false };
    return {
      bpm: h.every((r) => r.bpm && Math.abs(r.bpm - h[2].bpm) < 0.6),
      key: h.every((r) => r.key && r.key === h[2].key),
    };
  }

  function stop(done) {
    const cap = L.cap;
    if (!cap) return;
    L.cap = null;
    clearInterval(cap.timer);
    cancelAnimationFrame(cap.raf);
    if (done && (performance.now() - cap.t0) / 1000 >= MIN_S - 0.5) {
      const r = analyze(samples(cap), cap.sr);
      if (r && !r.quiet) { L.res = r; L.hist.push(r); }
    }
    try { cap.src.disconnect(); cap.proc.disconnect(); cap.mute.disconnect(); } catch { /* already gone */ }
    cap.stream.getTracks().forEach((t) => t.stop());
    cap.ctx.close().catch(() => {});
    if (!L.el) return;
    $('.ls-mic', L.el).setAttribute('aria-pressed', 'false');
    $('.ls-ring', L.el).style.transform = '';
    L.el.classList.remove('live');
    if (done) msg(L.res && L.res.bpm ? 'Done. Check the numbers, then Save.' : 'Not enough to go on yet: let it play a little longer.');
    show();
  }

  const bpmNow = () => (L.res && L.res.bpm ? L.res.bpm * L.mult : null);
  const keyNow = () => (L.res && L.res.key ? global.Camelot.parseKey(L.res.key) : null);

  function show() {
    if (!L.el) return;
    const st = steady(), b = bpmNow(), k = keyNow();
    const bt = $('.ls-tile[data-f="bpm"]', L.el), kt = $('.ls-tile[data-f="key"]', L.el);
    $('.ls-v', bt).textContent = b ? b.toFixed(1) : '–';
    $('.ls-v', kt).textContent = k ? `${k.cam} · ${k.key}` : '–';
    const sureB = !L.res || !b ? '' : st.bpm ? 'steady' : L.res.bpmConf > 2.2 ? 'likely' : 'unsure';
    const sureK = !L.res || !k ? '' : st.key && L.res.keyMargin > 0.03 ? 'steady' : L.res.keyMargin > 0.06 ? 'likely' : 'unsure';
    $('.ls-sure', bt).textContent = sureB; $('.ls-sure', bt).dataset.s = sureB;
    $('.ls-sure', kt).textContent = sureK; $('.ls-sure', kt).dataset.s = sureK;
    $('.ls-oct', bt).hidden = !b;
    updateSave();
  }

  function updateSave() {
    if (!L.el) return;
    const wB = $('.ls-tile[data-f="bpm"] input', L.el).checked && bpmNow();
    const wK = $('.ls-tile[data-f="key"] input', L.el).checked && keyNow();
    const btn = $('.ls-save', L.el);
    btn.disabled = !(wB || wK);
    btn.textContent = wB && wK ? 'Save BPM and key' : wB ? 'Save BPM' : wK ? 'Save key' : 'Save';
  }

  function save() {
    const A = APP(), k = L.keys[L.i];
    const vals = {};
    if ($('.ls-tile[data-f="bpm"] input', L.el).checked && bpmNow()) vals.bpm = Math.round(bpmNow());
    if ($('.ls-tile[data-f="key"] input', L.el).checked && keyNow()) vals.cam = keyNow().cam;
    if (!A.heard(k, vals)) return;
    stop(false);
    // On to the next track on the record that still needs something, if there is one.
    const after = L.keys.findIndex((x, j) => j > L.i && wants(A.eff(x)));
    const any = after >= 0 ? after : L.keys.findIndex((x) => wants(A.eff(x)));
    if (any >= 0 && any !== L.i) { go(any); msg('Saved. Next up: drop the needle on this one and tap the mic.'); }
    else { go(L.i); msg('Saved. Every track on this record has a BPM and key now.'); }
  }

  function close() {
    if (!L.el || L.el.hidden) return;
    stop(false);
    L.el.classList.remove('in');
    document.body.classList.remove('ls-on');
    setTimeout(() => { if (!L.el.classList.contains('in')) L.el.hidden = true; }, 260);
  }

  api.open = open;
  api.close = close;
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-listen]');
    if (!b) return;
    e.preventDefault();
    e.stopPropagation();
    open(b.dataset.listen);
  });
})(typeof window !== 'undefined' ? window : globalThis);
if (typeof module !== 'undefined') module.exports = globalThis.CrateListen;
