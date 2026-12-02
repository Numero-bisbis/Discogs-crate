/* Crate · Find on Discogs: look a record up in the Discogs database by typing, by scanning its barcode,
   or from a photo of the sleeve or label (the text on it is read on this phone, nothing is uploaded),
   then add it to your Discogs collection or wantlist.
   Calls api.discogs.com straight from the browser with your Discogs personal token, which stays in
   this browser. The token goes in the query string so searches need no CORS preflight. */
(function () {
  'use strict';
  const A = window.CrateApp;
  const $ = (sel, el = document) => el.querySelector(sel);
  const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
  const esc = A.esc;
  const store = {
    get(k, d) { try { const v = localStorage.getItem('crate.' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem('crate.' + k, JSON.stringify(v)); } catch { /* blocked */ } },
  };
  const API = 'https://api.discogs.com';
  const ZXING = 'https://cdn.jsdelivr.net/npm/@zxing/browser@0.1.5/umd/zxing-browser.min.js';
  const TESSERACT = 'https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/tesseract.min.js';

  const acct = store.get('discogs', { token: '', user: '' });
  const F = { // what the Find sheet shows
    q: '', how: 'text', vinyl: store.get('findVinyl', true), results: null, busy: false, err: '', note: '',
    lines: [], photo: '', added: 0, armed: '', seq: 0,
  };

  // ---------- Discogs API ----------
  class DgError extends Error { constructor(msg, status) { super(msg); this.status = status; } }
  async function dg(path, params = {}, method = 'GET') {
    if (!acct.token) throw new DgError('no token', 0);
    const u = new URL(API + path);
    Object.entries(params).forEach(([k, v]) => { if (v !== '' && v != null) u.searchParams.set(k, v); });
    u.searchParams.set('token', acct.token);
    let r;
    try { r = await fetch(u, { method, cache: 'no-store' }); }
    catch { throw new DgError('Discogs didn\'t answer. Check your connection and try again.', 0); }
    if (r.status === 204) return {};
    let j = null;
    try { j = await r.json(); } catch { /* empty or not JSON */ }
    if (!r.ok) {
      const why = (j && j.message) || r.statusText;
      if (r.status === 401) throw new DgError('Discogs didn\'t accept the token. Paste it again in Settings › Discogs account.', 401);
      if (r.status === 429) throw new DgError('Discogs asks to slow down for a minute (60 requests a minute). Try again shortly.', 429);
      throw new DgError(why || `Discogs answered ${r.status}`, r.status);
    }
    return j || {};
  }
  async function identity(token) {
    const r = await fetch(`${API}/oauth/identity?token=${encodeURIComponent(token)}`, { cache: 'no-store' }).catch(() => null);
    if (!r) throw new Error('Discogs didn\'t answer. Check your connection.');
    if (r.status === 401) throw new Error('Discogs didn\'t accept that token. Copy it again from Discogs › Settings › Developers.');
    if (!r.ok) throw new Error(`Discogs answered ${r.status}`);
    return r.json();
  }

  // ---------- search ----------
  const owned = () => new Set(A.releases().map((r) => r.id));
  function split(title) { const i = title.indexOf(' - '); return i < 0 ? ['', title] : [title.slice(0, i), title.slice(i + 3)]; }

  async function search(params) {
    const base = { type: 'release', per_page: 30, ...(F.vinyl ? { format: 'Vinyl' } : {}) };
    const j = await dg('/database/search', { ...base, ...params });
    return j.results || [];
  }
  function merge(...lists) {
    const seen = new Set(), out = [];
    lists.flat().forEach((r) => { if (r && !seen.has(r.id)) { seen.add(r.id); out.push(r); } });
    return out;
  }
  // Runs one search for the sheet: the newest call wins, older answers are dropped.
  async function run(fn, how) {
    const seq = ++F.seq;
    const qi = $('#fd-q');
    if (qi && how !== 'text') qi.value = F.q;
    F.busy = true; F.err = ''; F.how = how; F.results = null; F.armed = '';
    paint();
    try {
      const res = await fn();
      if (seq !== F.seq) return;
      F.results = res;
    } catch (e) {
      if (seq !== F.seq) return;
      F.err = e.status === 0 && !acct.token ? '' : e.message;
      F.results = F.err ? null : [];
    }
    F.busy = false;
    paint();
  }
  function textSearch(q) {
    F.q = q.trim(); F.lines = []; F.photo = ''; F.note = '';
    if (!F.q) return;
    run(async () => {
      const looksCat = /^[a-z]{1,8}[\s.-]?\d{1,6}[a-z]?$/i.test(F.q);
      const digits = F.q.replace(/[\s-]/g, '');
      if (/^\d{8,14}$/.test(digits)) return merge(await search({ barcode: digits }), await search({ q: F.q }));
      const [a, b] = await Promise.all([search({ q: F.q }), looksCat ? search({ catno: F.q }) : []]);
      return merge(b, a);
    }, 'text');
  }
  function barcodeSearch(code) {
    F.q = code; F.lines = []; F.photo = '';
    F.note = `Barcode ${code}`;
    run(async () => {
      let res = await search({ barcode: code });
      if (!res.length && F.vinyl) { res = await search({ barcode: code, format: '' }); if (res.length) F.note += ' · no vinyl pressing has it, showing other formats'; }
      if (!res.length) res = await search({ q: code });
      return res;
    }, 'barcode');
  }

  // ---------- photo: read the text on a sleeve or label, on this device ----------
  const NOISE = /^(stereo|mono|side|rpm|33|45|78|a|b|c|d|aa|lp|ep|made in.*|all rights reserved.*|unauthori[sz]ed.*|.*copying.*|.*broadcasting.*|.*public performance.*|.*prohibited.*|produced by.*|written by.*|published by.*|mixed by.*|mastered (by|at).*|www\..*|.*\.com|distributed by.*|manufactured.*|printed in.*|℗.*|©.*|\(c\).*|\(p\).*|gema|biem|sacem|stemra|mcps|prs|jasrac)$/i;
  const NOT_CATNO = /^(LC|RPM|SIDE|ISBN|GEMA|BIEM|ISRC|CD|LP|EP|NO|VOL|PART|TRACK)$/;
  function catnos(text) {
    const out = [];
    const re = /\b([A-Z]{2,8})[\s.-]?(\d{2,6}[A-Z]?)\b/g;
    let m;
    while ((m = re.exec(text.toUpperCase()))) if (!NOT_CATNO.test(m[1]) && !out.includes(m[1] + ' ' + m[2])) out.push(m[1] + ' ' + m[2]);
    return out.slice(0, 3);
  }
  // Keeps the lines worth searching with, biggest type first (on a sleeve that is usually artist and title).
  function cleanLines(data) {
    const lines = [];
    (data.blocks || []).forEach((b) => (b.paragraphs || []).forEach((p) => (p.lines || []).forEach((l) => {
      const words = (l.words || []).filter((w) => w.confidence >= 55).map((w) => w.text.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')).filter(Boolean);
      const text = words.join(' ').replace(/\s+/g, ' ').trim();
      const letters = (text.match(/\p{L}/gu) || []).length;
      if (letters < 3 && !/\d{3,}/.test(text)) return;
      if (NOISE.test(text)) return;
      if (words.every((w) => w.length < 2)) return;
      lines.push({ text, h: l.bbox ? l.bbox.y1 - l.bbox.y0 : 0, conf: l.confidence || 0 });
    })));
    if (!lines.length && data.text) data.text.split('\n').map((t) => t.trim()).filter((t) => t.length > 2 && !NOISE.test(t)).forEach((text) => lines.push({ text, h: 0, conf: 0 }));
    const seen = new Set();
    return lines.filter((l) => { const k = l.text.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; })
      .sort((a, b) => b.h - a.h || b.conf - a.conf).slice(0, 8)
      .map((l, i) => ({ text: l.text.split(' ').slice(0, 8).join(' '), on: i < 2 }));
  }
  function photoQuery() { return F.lines.filter((l) => l.on).map((l) => l.text).join(' ').split(' ').slice(0, 10).join(' '); }
  function photoSearch() {
    const q = photoQuery();
    F.q = q;
    const cats = catnos(F.lines.map((l) => l.text).join('\n'));
    run(async () => {
      const lists = await Promise.all([
        ...cats.slice(0, 2).map((c) => search({ catno: c }).catch(() => [])),
        q ? search({ q }) : [],
      ]);
      let res = merge(...lists);
      // Long OCR queries often match nothing: drop words from the end until something does.
      const words = q.split(' ');
      while (!res.length && words.length > 2) { words.splice(-Math.max(1, Math.floor(words.length / 3))); res = await search({ q: words.join(' ') }); }
      F.note = cats.length ? `Catalogue number${cats.length > 1 ? 's' : ''} spotted: ${cats.slice(0, 2).join(', ')}` : '';
      return res;
    }, 'photo');
  }

  let tess = null;
  const loaded = {};
  function loadScript(src) {
    if (!loaded[src]) loaded[src] = new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => { delete loaded[src]; no(new Error('Couldn\'t load the reader. Check your connection.')); }; document.head.appendChild(s); });
    return loaded[src];
  }
  async function shrink(file, max = 1800) {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => createImageBitmap(file));
    const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return c;
  }
  async function readPhoto(file) {
    F.how = 'photo'; F.results = null; F.err = ''; F.lines = []; F.note = ''; F.busy = true; F.armed = '';
    const seq = ++F.seq;
    try {
      const canvas = await shrink(file);
      F.photo = canvas.toDataURL('image/jpeg', 0.7);
      // A barcode in the photo beats any amount of text.
      const code = await barcodeFromImage(canvas).catch(() => '');
      if (seq !== F.seq) return;
      if (code) { barcodeSearch(code); return; }
      F.status = tess ? 'Reading the text…' : 'Getting the text reader ready (first time only, about 5 MB)…';
      paint();
      await loadScript(TESSERACT);
      if (!tess) tess = window.Tesseract.createWorker('eng', 1, { logger: (m) => { if (m.status === 'recognizing text' && seq === F.seq) { F.status = `Reading the text… ${Math.round(m.progress * 100)}%`; const s = $('#fd-status'); if (s) s.textContent = F.status; } } });
      // If the reader's files can't be fetched the worker can stall instead of failing, so give up after a while.
      const slow = (p, s) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('The text reader took too long. Check your connection and try again.')), s * 1000))]);
      const w = await slow(tess, 120);
      const { data } = await slow(w.recognize(canvas, {}, { blocks: true, text: true }), 90);
      if (seq !== F.seq) return;
      F.lines = cleanLines(data);
      F.status = '';
      if (!F.lines.length) { F.busy = false; F.err = 'No readable text in that photo. Try closer, flatter and with more light, or type what you see.'; paint(); return; }
      photoSearch();
    } catch (e) {
      if (seq !== F.seq) return;
      tess = null;
      F.busy = false; F.status = ''; F.err = e.message || String(e); paint();
    }
  }

  // ---------- barcode: live camera ----------
  const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39'];
  const nativeOk = async () => { try { return 'BarcodeDetector' in window && (await window.BarcodeDetector.getSupportedFormats()).includes('ean_13'); } catch { return false; } };
  async function barcodeFromImage(canvas) {
    if (await nativeOk()) {
      const hits = await new window.BarcodeDetector({ formats: FORMATS }).detect(canvas);
      return hits.length ? hits[0].rawValue : '';
    }
    await loadScript(ZXING);
    try { return new window.ZXingBrowser.BrowserMultiFormatReader().decodeFromCanvas(canvas).getText(); } catch { return ''; }
  }
  const CAM = { stream: null, stop: null, raf: 0 };
  function camClose() {
    cancelAnimationFrame(CAM.raf);
    if (CAM.stop) { try { CAM.stop(); } catch { /* already stopped */ } }
    if (CAM.stream) CAM.stream.getTracks().forEach((t) => t.stop());
    CAM.stream = CAM.stop = null;
    const el = $('#fd-cam');
    if (el) el.remove();
  }
  async function scan() {
    camClose();
    const el = document.createElement('div');
    el.id = 'fd-cam'; el.className = 'fd-cam';
    el.innerHTML = `<video playsinline muted autoplay></video><div class="fd-aim"><i></i></div>
      <div class="fd-cam-bar"><button class="fd-cam-x">Cancel</button><span id="fd-cam-msg">Point the camera at the barcode on the back of the sleeve</span>
      <label class="button fd-cam-photo">Use a photo<input type="file" accept="image/*" hidden></label></div>`;
    document.body.appendChild(el);
    $('.fd-cam-x', el).onclick = camClose;
    $('.fd-cam-photo input', el).onchange = (e) => { const f = e.target.files[0]; camClose(); if (f) readPhoto(f); };
    const video = $('video', el);
    let done = false;
    const found = (code) => { if (done) return; done = true; if (navigator.vibrate) navigator.vibrate(40); camClose(); barcodeSearch(code); };
    const msg = (t) => { const m = $('#fd-cam-msg'); if (m) m.textContent = t; };
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('This browser can\'t open the camera here. Use a photo instead.');
      if (await nativeOk()) {
        CAM.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } }, audio: false });
        if (!$('#fd-cam')) { camClose(); return; }
        video.srcObject = CAM.stream;
        await video.play().catch(() => {});
        const det = new window.BarcodeDetector({ formats: FORMATS });
        let busy = false;
        const tick = async () => {
          if (!CAM.stream) return;
          if (!busy && video.readyState >= 2) {
            busy = true;
            try { const hits = await det.detect(video); if (hits.length) { found(hits[0].rawValue); return; } } catch { /* next frame */ }
            busy = false;
          }
          CAM.raf = requestAnimationFrame(tick);
        };
        tick();
      } else {
        msg('Starting the camera…');
        await loadScript(ZXING);
        if (!$('#fd-cam')) return;
        const reader = new window.ZXingBrowser.BrowserMultiFormatReader();
        const ctl = await reader.decodeFromConstraints({ video: { facingMode: 'environment', width: { ideal: 1280 } }, audio: false }, video, (res) => { if (res) found(res.getText()); });
        CAM.stop = () => ctl.stop();
        if (!$('#fd-cam')) { camClose(); return; }
        msg('Point the camera at the barcode on the back of the sleeve');
      }
    } catch (e) {
      const denied = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
      msg(denied ? 'Crate isn\'t allowed to use the camera. Allow it for this site in your browser settings, or use a photo.' : (e.message || 'The camera didn\'t start. Use a photo instead.'));
      if (CAM.stream) CAM.stream.getTracks().forEach((t) => t.stop());
      CAM.stream = null;
    }
  }

  // ---------- add to collection / wantlist ----------
  async function addCollection(id) {
    await dg(`/users/${encodeURIComponent(acct.user)}/collection/folders/1/releases/${id}`, {}, 'POST');
  }
  async function setWant(id, on) {
    await dg(`/users/${encodeURIComponent(acct.user)}/wants/${id}`, {}, on ? 'PUT' : 'DELETE');
  }
  async function act(btn) {
    const id = +btn.closest('[data-id]').dataset.id;
    const r = (F.results || []).find((x) => x.id === id);
    if (!r) return;
    const ud = r.user_data = r.user_data || {};
    const what = btn.dataset.act;
    const inCol = ud.in_collection || owned().has(id);
    // Second copies and removals take a second tap.
    if ((what === 'col' && inCol) || (what === 'want' && ud.in_wantlist)) {
      const key = what + id;
      if (F.armed !== key) { F.armed = key; paint(); return; }
    }
    F.armed = '';
    btn.disabled = true;
    btn.classList.add('busy');
    try {
      if (what === 'col') {
        await addCollection(id);
        ud.in_collection = true; ud.copies = (ud.copies || (inCol ? 1 : 0)) + 1;
        F.added++;
        A.toast(`Added ${split(r.title)[1]} to your Discogs collection`);
      } else {
        await setWant(id, !ud.in_wantlist);
        ud.in_wantlist = !ud.in_wantlist;
        A.toast(ud.in_wantlist ? 'Added to your wantlist' : 'Taken off your wantlist');
      }
    } catch (e) {
      A.toast(e.message || 'That didn\'t work');
    }
    paint();
  }

  // ---------- the sheet ----------
  const ICON = {
    scan: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16"/><path d="M8 8v8M11 8v8M13.5 8v8M16 8v8"/></svg>',
    photo: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8.5A1.5 1.5 0 0 1 5.5 7h2l1.5-2h6l1.5 2h2A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z"/><circle cx="12" cy="13" r="3.5"/></svg>',
    plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
    check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    heart: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.2a4.3 4.3 0 0 1 7.5 2.6C19.5 15.4 12 20 12 20z"/></svg>',
  };
  function resultHtml(r, mine) {
    const ud = r.user_data || {};
    const inCol = ud.in_collection || mine.has(r.id);
    const [artist, title] = split(r.title);
    const fmt = (r.format || []).filter((f) => !/^(Vinyl|All Media)$/.test(f) || !F.vinyl).slice(0, 4).join(', ');
    const meta = [(r.label || [])[0], r.catno && r.catno !== 'none' ? r.catno : '', r.year, r.country].filter(Boolean).join(' · ');
    const armedCol = F.armed === 'col' + r.id, armedWant = F.armed === 'want' + r.id;
    const have = r.community ? `${r.community.have} have · ${r.community.want} want` : '';
    return `<li class="fd-hit" data-id="${r.id}">
      <a class="fd-thumb" href="https://www.discogs.com${esc(r.uri || '/release/' + r.id)}" target="_blank" rel="noopener">${r.thumb && !/spacer\.gif/.test(r.thumb) ? `<img loading="lazy" src="${esc(r.thumb)}" alt="">` : '<div class="nocover"></div>'}</a>
      <div class="fd-info"><b>${esc(title)}</b><span>${esc(artist)}</span><small>${esc(meta)}</small>${fmt ? `<small>${esc(fmt)}</small>` : ''}${have ? `<small class="fd-have">${esc(have)}</small>` : ''}
        <div class="fd-acts">
          <button class="small fd-col${inCol ? ' on' : ''}${armedCol ? ' armed' : ''}" data-act="col">${inCol ? (armedCol ? ICON.plus + 'Add another copy?' : ICON.check + 'In collection') : ICON.plus + 'Collection'}</button>
          <button class="small fd-want${ud.in_wantlist ? ' on' : ''}${armedWant ? ' armed' : ''}" data-act="want">${ICON.heart}${ud.in_wantlist ? (armedWant ? 'Take off wantlist?' : 'In wantlist') : 'Wantlist'}</button>
          <a class="small ext" href="https://www.discogs.com${esc(r.uri || '/release/' + r.id)}" target="_blank" rel="noopener">Discogs ↗</a>
        </div></div></li>`;
  }
  function paint() {
    const body = $('#drawer-body');
    if (!body || !body.querySelector('.fd')) return;
    const box = $('#fd-out', body);
    const mine = owned();
    let html = '';
    if (!acct.token) {
      html = `<div class="fd-setup"><p><b>Connect your Discogs account first.</b> Searching the Discogs database and adding records needs your Discogs personal token. It takes a minute and is done once on this device.</p>
        <button class="primary" id="fd-go-settings">Set it up in Settings</button></div>`;
    } else {
      if (F.photo || F.lines.length) {
        html += `<div class="fd-read">${F.photo ? `<img src="${F.photo}" alt="Your photo">` : ''}<div>
          ${F.lines.length ? `<p class="sub">Text read from the photo. Tap to choose what to search with.</p><div class="fd-lines">${F.lines.map((l, i) => `<button class="fd-line${l.on ? ' on' : ''}" data-line="${i}" aria-pressed="${l.on}">${esc(l.text)}</button>`).join('')}</div>` : ''}
        </div></div>`;
      }
      if (F.busy) html += `<p class="fd-wait"><span class="fd-spin"></span><span id="fd-status">${esc(F.status || 'Searching Discogs…')}</span></p>`;
      else if (F.err) html += `<p class="fd-err">${esc(F.err)}</p>`;
      if (F.note && !F.busy) html += `<p class="sub fd-note">${esc(F.note)}</p>`;
      if (F.results && !F.busy) {
        html += F.results.length
          ? `<p class="sub">${F.results.length === 30 ? 'Top 30 matches' : `${F.results.length} match${F.results.length === 1 ? '' : 'es'}`}${F.vinyl ? ' on vinyl' : ''}. Tap a cover to open it on Discogs.</p><ul class="fd-list">${F.results.map((r) => resultHtml(r, mine)).join('')}</ul>`
          : `<p class="fd-err">Nothing on Discogs matches${F.vinyl ? ' on vinyl' : ''}. ${F.vinyl ? 'Try all formats, or ' : 'Try '}fewer words${F.how === 'photo' ? ' (tap the lines above to turn some off)' : ''}.</p>`;
      }
      if (!F.results && !F.busy && !F.err && !F.lines.length) {
        html += `<div class="fd-tips"><p><b>Three ways to find a record</b></p><ul>
          <li><b>Type</b> artist, title, label or catalogue number (the code on the spine, like <i>WARP 12</i>).</li>
          <li><b>Scan</b> the barcode on the back of the sleeve. Records from before the 80s often have none.</li>
          <li><b>Photo</b> of the front, the label or the spine. Crate reads the words on it on this phone and searches with them. It doesn't recognise pictures, so the more text in the shot, the better.</li></ul></div>`;
      }
      if (F.added) {
        html += `<div class="fd-added"><p>${F.added} record${F.added === 1 ? '' : 's'} added to Discogs. ${A.canRefresh() ? 'Refresh to bring tracks, BPM and key into Crate.' : 'They show up in Crate after the nightly refresh.'}</p>${A.canRefresh() ? '<button class="small" id="fd-refresh">Refresh now</button>' : ''}</div>`;
      }
    }
    box.innerHTML = html;
    $('#fd-vinyl', body).setAttribute('aria-pressed', F.vinyl);
    const go = $('#fd-go-settings', box);
    if (go) go.onclick = () => { A.closeDrawer(); setTimeout(() => { A.setView('settings'); const c = $('#discogs-card'); if (c) c.scrollIntoView({ block: 'start' }); }, 300); };
    $$('.fd-line', box).forEach((b) => (b.onclick = () => { const l = F.lines[+b.dataset.line]; l.on = !l.on; $('#fd-q').value = photoQuery(); photoSearch(); }));
    $$('.fd-acts button', box).forEach((b) => (b.onclick = () => act(b)));
    const rf = $('#fd-refresh', box);
    if (rf) rf.onclick = () => { F.added = 0; A.refresh(); A.closeDrawer(); setTimeout(() => A.setView('settings'), 300); };
  }

  function open(q) {
    camClose();
    const body = $('#drawer-body');
    body.innerHTML = `<div class="fd">
      <form class="fd-bar" id="fd-form"><input id="fd-q" type="search" enterkeyhint="search" placeholder="Artist, title, label or cat. no." autocomplete="off" value="${esc(q != null ? q : F.q)}"><button class="primary" type="submit">Search</button></form>
      <div class="fd-ways">
        <button id="fd-scan">${ICON.scan}Scan barcode</button>
        <label class="button" id="fd-photo">${ICON.photo}Photo of sleeve<input type="file" accept="image/*" hidden></label>
        <button id="fd-vinyl" class="fd-toggle" aria-pressed="${F.vinyl}" title="Only show vinyl pressings">Vinyl only</button>
      </div>
      <div id="fd-out" aria-live="polite"></div></div>`;
    A.openDrawer('Find on Discogs');
    $('#fd-form').onsubmit = (e) => { e.preventDefault(); $('#fd-q').blur(); textSearch($('#fd-q').value); };
    $('#fd-scan').onclick = () => { if (!acct.token) { paint(); return; } scan(); };
    $('#fd-photo input').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f && acct.token) readPhoto(f); else paint(); };
    $('#fd-vinyl').onclick = () => {
      F.vinyl = !F.vinyl; store.set('findVinyl', F.vinyl);
      if (F.how === 'photo' && F.lines.length) photoSearch();
      else if (F.how === 'barcode' && F.q) barcodeSearch(F.q);
      else if (F.q) textSearch(F.q);
      else paint();
    };
    paint();
    if (q && acct.token) textSearch(q);
  }

  // ---------- Settings card ----------
  function settingsCard(el) {
    if (!el) return;
    const other = acct.user && A.username() && acct.user.toLowerCase() !== A.username().toLowerCase();
    el.innerHTML = `<h2>Discogs account <small>(to find and add records)</small></h2>
      ${acct.token ? `<p>Connected as <b>${esc(acct.user)}</b>. Records tab › <b>Find on Discogs</b> searches the whole Discogs database and adds records to your collection or wantlist.</p>
        ${other ? `<p class="fd-err">This isn't the account Crate shows (${esc(A.username())}). Records you add go to ${esc(acct.user)}.</p>` : ''}
        <div class="row"><button id="dg-find">Find a record</button><button id="dg-out" class="danger">Disconnect</button></div>`
      : `<p>Lets Crate search the Discogs database (by typing, barcode or a photo of the sleeve) and add records to your Discogs collection or wantlist. The token stays in this browser.</p>
        <ol class="steps"><li>Open <a href="https://www.discogs.com/settings/developers" target="_blank" rel="noopener">Discogs › Settings › Developers</a>.</li>
        <li>If a personal access token is shown, copy it. If there is none, tap <b>Generate new token</b> and copy that.</li>
        <li>Paste it below. If you made a new one and Crate's repository already has a <code>DISCOGS_TOKEN</code> secret, paste the new one there too (GitHub › Settings › Secrets and variables › Actions), because Discogs keeps only one token per account.</li></ol>
        <label class="f"><span>Discogs token</span><input id="dg-token" type="password" placeholder="40 letters and numbers" autocomplete="off" spellcheck="false"></label>
        <div class="row"><button id="dg-save" class="primary">Connect</button><span id="dg-status" class="sub" aria-live="polite"></span></div>`}`;
    if ($('#dg-find', el)) $('#dg-find', el).onclick = () => open('');
    if ($('#dg-out', el)) $('#dg-out', el).onclick = () => { acct.token = ''; acct.user = ''; store.set('discogs', acct); settingsCard(el); };
    if ($('#dg-save', el)) $('#dg-save', el).onclick = async () => {
      const t = $('#dg-token', el).value.trim();
      if (!t) return;
      $('#dg-status', el).textContent = 'Checking with Discogs…';
      try {
        const me = await identity(t);
        acct.token = t; acct.user = me.username; store.set('discogs', acct);
        A.toast(`Discogs connected as ${me.username}`);
        settingsCard(el);
      } catch (e) { $('#dg-status', el).textContent = e.message; }
    };
  }

  window.CrateFind = { open, settingsCard, connected: () => !!acct.token, close: camClose };
})();
