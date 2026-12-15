/* Crate: the feel of flicking. A soft click and a tap on the phone for every record that goes past in the digging
   modes (Crate, Dig, Feed), like the click wheel on an old iPod. The click is made right here with Web Audio,
   no sound file. Settings › Flicking turns either one off. */
(function () {
  'use strict';
  const KEY = 'crate.feel';
  const read = () => { try { return Object.assign({ sound: true, haptic: true }, JSON.parse(localStorage.getItem(KEY) || '{}')); } catch { return { sound: true, haptic: true }; } };
  let feel = read();

  // ---------- the click ----------
  // A very short, bright tick: a burst of noise that dies in about a millisecond, plus a little ring around 2.6 kHz
  // like the piezo in an iPod. Each one is played a hair higher or lower so a fast riffle doesn't sound like a machine gun.
  let ctx = null, buf = null, bufHeavy = null, out = null;
  function make(c, ring, body, len) {
    const sr = c.sampleRate, n = Math.round(sr * len), b = c.createBuffer(1, n, sr), d = b.getChannelData(0);
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      d[i] = rnd() * Math.exp(-t / 0.00045) * 0.9 // the snap
        + Math.sin(2 * Math.PI * ring * t) * Math.exp(-t / 0.0016) * 0.55 // the ring
        + Math.sin(2 * Math.PI * body * t) * Math.exp(-t / 0.003) * 0.3; // a bit of body, so it's soft rather than sharp
    }
    return b;
  }
  function audio() {
    if (ctx) return ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try { ctx = new AC({ latencyHint: 'interactive' }); } catch { return null; }
    out = ctx.createGain();
    out.gain.value = 0.16; // quiet: something you feel more than hear
    const hp = ctx.createBiquadFilter(); // no low thump through phone speakers
    hp.type = 'highpass'; hp.frequency.value = 700;
    out.connect(hp).connect(ctx.destination);
    buf = make(ctx, 2600, 1150, 0.014);
    bufHeavy = make(ctx, 1900, 820, 0.02); // the first record of a new year, letter or genre: a slightly deeper clack
    return ctx;
  }
  // Phones only allow sound after a touch, so the audio wakes on the first touch inside a digging mode
  function wake() {
    if (!feel.sound) return;
    const c = audio();
    if (c && c.state !== 'running') c.resume().catch(() => {});
  }
  function click(heavy) {
    const c = ctx;
    if (!c || c.state !== 'running') return;
    const s = c.createBufferSource();
    s.buffer = heavy ? bufHeavy : buf;
    s.playbackRate.value = 0.96 + Math.random() * 0.08;
    const g = c.createGain();
    g.gain.value = heavy ? 1.25 : 0.75 + Math.random() * 0.25;
    s.connect(g).connect(out);
    s.start();
  }

  // ---------- the tap ----------
  // Android: the Vibration API. iPhone Safari has no Vibration API; since iOS 18 a switch control
  // (<input type=checkbox switch>) gives a light tap when it's toggled, and a hidden one is toggled through its label.
  // iOS only does that while the finger is on the glass or just after (it counts as part of the touch),
  // so on an iPhone the taps come while you drag and during the glide right after you let go.
  const canVibrate = typeof navigator.vibrate === 'function';
  const ios = (() => {
    const i = document.createElement('input');
    return 'switch' in i || /iP(hone|ad|od)/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  })();
  let lab = null;
  const iosSwitch = () => {
    if (lab || !ios) return lab;
    const i = document.createElement('input');
    i.type = 'checkbox';
    i.setAttribute('switch', '');
    lab = document.createElement('label');
    lab.setAttribute('aria-hidden', 'true');
    lab.style.display = 'none';
    lab.appendChild(i);
    lab.addEventListener('click', (e) => e.stopPropagation()); // nobody else needs to hear about these clicks
    document.head.appendChild(lab);
    return lab;
  };
  function tap(heavy) {
    if (canVibrate) { try { navigator.vibrate(heavy ? [10, 30, 10] : 8); } catch { /* blocked in a frame */ } return; }
    const l = iosSwitch();
    if (l) l.click();
  }

  // ---------- one record went past ----------
  let last = 0;
  function tick(heavy) {
    const now = performance.now();
    // a fast flick can pass several records in one frame: one tick per 30 ms is about what a finger can feel
    if (now - last < 30) return;
    last = now;
    if (feel.sound) click(heavy);
    if (feel.haptic) tap(heavy);
  }

  function set(k, v) {
    feel[k] = !!v;
    try { localStorage.setItem(KEY, JSON.stringify(feel)); } catch { /* storage blocked */ }
    if (k === 'sound' && v) wake();
  }
  // What this phone can do, said plainly in Settings
  function support() {
    return canVibrate ? 'vibrate' : ios ? 'ios' : 'none';
  }

  // (iOS Safari only lets audio start on some of these, so all of them try)
  for (const ev of ['pointerdown', 'touchend', 'click']) document.addEventListener(ev, (e) => {
    if (e.target.closest && e.target.closest('.crate, #settings')) wake();
  }, { capture: true, passive: true });

  window.CrateTick = { tick, wake, set, feel: () => ({ ...feel }), support };
})();
