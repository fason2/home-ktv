// 音效板（電視頁用）：全部聲都用 Web Audio 即場合成，唔使任何聲音檔，冇版權問題
// 用法：Sfx.play('applause')；Sfx.speak('安哥！')；Sfx.file('/sounds/x.mp3')
window.Sfx = (() => {
  let ctx = null;
  let out = null;
  let noise = null;

  function audio() {
    if (!ctx) {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      // 全部聲經過壓縮器，疊埋都唔會爆咪
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -12;
      comp.ratio.value = 12;
      comp.attack.value = 0.001;
      out = ctx.createGain();
      out.gain.value = 0.9;
      out.connect(comp).connect(ctx.destination);
      // 2 秒白噪音，掌聲、鼓、鑔都用佢
      noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const d = noise.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }
  // 瀏覽器要人撳過先俾出聲：一撳／一按就解鎖
  const unlock = () => audio();
  addEventListener('pointerdown', unlock);
  addEventListener('keydown', unlock);

  // ---- 基本零件 ----
  function env(g, t, peak, attack, decay) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  }
  function burst(t, { type = 'bandpass', freq = 1500, q = 1, peak = 0.5, attack = 0.002, decay = 0.1, dest = out }) {
    const src = ctx.createBufferSource();
    src.buffer = noise;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    env(g, t, peak, attack, decay);
    src.connect(f).connect(g).connect(dest);
    src.start(t, Math.random() * 1.5);
    src.stop(t + attack + decay + 0.05);
  }
  function tone(t, { type = 'sine', freq = 440, to = null, peak = 0.3, attack = 0.005, decay = 0.3, hold = 0, dest = out, detune = 0, vibrato = 0 }) {
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (to) o.frequency.exponentialRampToValueAtTime(to, t + attack + hold + decay);
    o.detune.value = detune;
    if (vibrato) {
      const lfo = ctx.createOscillator();
      const lg = ctx.createGain();
      lfo.frequency.value = 5.5;
      lg.gain.value = vibrato;
      lfo.connect(lg).connect(o.frequency);
      lfo.start(t);
      lfo.stop(t + attack + hold + decay + 0.1);
    }
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + attack);
    g.gain.setValueAtTime(peak, t + attack + hold);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + hold + decay);
    o.connect(g).connect(dest);
    o.start(t);
    o.stop(t + attack + hold + decay + 0.1);
  }
  function lowpass(freq, q = 0.7) {
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = freq;
    f.Q.value = q;
    f.connect(out);
    return f;
  }
  const clap = (t, peak) => {
    // 一下拍手其實係幾下好快嘅爆聲
    const freq = 900 + Math.random() * 900;
    for (let k = 0; k < 3; k++) burst(t + k * 0.009, { freq, q: 0.9, peak: peak * (k === 2 ? 1 : 0.6), decay: k === 2 ? 0.09 : 0.012 });
  };
  const snare = (t, peak) => {
    burst(t, { type: 'highpass', freq: 1800, q: 0.5, peak, decay: 0.12 });
    tone(t, { type: 'triangle', freq: 190, to: 140, peak: peak * 0.5, decay: 0.08 });
  };
  const kick = (t, peak = 0.9) => tone(t, { freq: 130, to: 45, peak, attack: 0.003, decay: 0.35 });
  const cymbal = (t, peak = 0.35, decay = 1.2) => burst(t, { type: 'highpass', freq: 6500, q: 0.3, peak, decay });

  // ---- 每個音效 ----
  const SOUNDS = {
    applause() {
      const t0 = ctx.currentTime + 0.02;
      const D = 2.8;
      for (let i = 0; i < 150; i++) {
        const x = Math.random();
        const t = t0 + x * D;
        const shape = Math.min(1, x / 0.12) * Math.min(1, (1 - x) / 0.35); // 快快起，慢慢收
        if (Math.random() < shape) clap(t, 0.3 + Math.random() * 0.4);
      }
      burst(t0, { freq: 2200, q: 0.4, peak: 0.16, attack: 0.25, decay: D }); // 底噪，似多人
    },
    drumroll() {
      const t0 = ctx.currentTime + 0.02;
      const n = 40;
      for (let i = 0; i < n; i++) snare(t0 + i * 0.045, 0.08 + (i / n) * 0.35);
      const hit = t0 + n * 0.045 + 0.05;
      kick(hit, 0.55);
      snare(hit, 0.3);
      cymbal(hit, 0.3, 1.4);
    },
    rimshot() {
      const t0 = ctx.currentTime + 0.02;
      tone(t0, { freq: 210, to: 150, peak: 0.55, decay: 0.22 });
      tone(t0 + 0.17, { freq: 150, to: 100, peak: 0.6, decay: 0.28 });
      kick(t0 + 0.42, 0.45);
      snare(t0 + 0.42, 0.2);
      cymbal(t0 + 0.42, 0.35, 0.9);
    },
    airhorn() {
      const t0 = ctx.currentTime + 0.02;
      const shaper = ctx.createWaveShaper();
      const curve = new Float32Array(1024);
      for (let i = 0; i < 1024; i++) { const x = i / 512 - 1; curve[i] = Math.tanh(3 * x); }
      shaper.curve = curve;
      const lp = lowpass(3200);
      shaper.connect(lp);
      const blasts = [[0, 0.18], [0.27, 0.18], [0.54, 0.85]];
      for (const [s, len] of blasts) {
        for (const [f, d] of [[440, 0], [554, 6], [659, -5], [220, 3]]) {
          tone(t0 + s, { type: 'sawtooth', freq: f, peak: 0.12, attack: 0.02, hold: len, decay: 0.08, detune: d, dest: shaper });
        }
      }
    },
    ding() {
      const t0 = ctx.currentTime + 0.02;
      for (const [f, p] of [[1318.5, 0.35], [2637, 0.1], [3951, 0.04]]) tone(t0, { freq: f, peak: p, decay: 1.4 });
      for (const [f, p] of [[1046.5, 0.3], [2093, 0.08]]) tone(t0 + 0.28, { freq: f, peak: p, decay: 1.1 });
    },
    wrong() {
      const t0 = ctx.currentTime + 0.02;
      const lp = lowpass(1400);
      for (const [s, len] of [[0, 0.16], [0.24, 0.5]]) {
        tone(t0 + s, { type: 'square', freq: 116, peak: 0.25, attack: 0.01, hold: len, decay: 0.05, dest: lp });
        tone(t0 + s, { type: 'square', freq: 119, peak: 0.2, attack: 0.01, hold: len, decay: 0.05, dest: lp });
      }
    },
    sad() {
      const t0 = ctx.currentTime + 0.02;
      const lp = lowpass(1300, 2);
      const notes = [[293.7, 0.32], [277.2, 0.32], [261.6, 0.32], [246.9, 1.1]];
      let t = t0;
      notes.forEach(([f, len], i) => {
        const last = i === notes.length - 1;
        tone(t, { type: 'sawtooth', freq: f, peak: 0.3, attack: 0.04, hold: len - 0.1, decay: 0.12, dest: lp, vibrato: last ? 6 : 0 });
        t += len + 0.03;
      });
    },
    tada() {
      const t0 = ctx.currentTime + 0.02;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(900, t0);
      lp.frequency.exponentialRampToValueAtTime(4000, t0 + 0.35);
      lp.connect(out);
      tone(t0, { type: 'sawtooth', freq: 523.3, peak: 0.18, attack: 0.01, hold: 0.06, decay: 0.05, dest: lp });
      for (const f of [523.3, 659.3, 784, 1046.5]) {
        tone(t0 + 0.16, { type: 'sawtooth', freq: f, peak: 0.12, attack: 0.03, hold: 0.9, decay: 0.4, dest: lp, vibrato: 3 });
      }
      cymbal(t0 + 0.16, 0.2, 1);
    },
  };

  // ---- 語音：揀廣東話 > 台灣／大陸中文；完全冇中文聲就用「叮」代替 ----
  let voice = null;
  function pickVoice() {
    const vs = speechSynthesis.getVoices();
    const by = (re) => vs.find((v) => re.test(v.lang) || re.test(v.name));
    voice = by(/zh[-_]HK|yue|Cantonese|粵|廣東/i) || by(/zh[-_]TW|zh[-_]Hant/i) || by(/^zh/i) || null;
    return voice;
  }
  if ('speechSynthesis' in window) {
    pickVoice();
    speechSynthesis.addEventListener?.('voiceschanged', pickVoice);
  }

  return {
    play(id) {
      if (!SOUNDS[id]) return false;
      audio();
      SOUNDS[id]();
      return true;
    },
    // 回傳 false 代表呢部電腦冇中文語音
    speak(text) {
      if (!('speechSynthesis' in window) || !(voice || pickVoice())) {
        this.play('ding');
        return false;
      }
      const u = new SpeechSynthesisUtterance(text);
      u.voice = voice;
      u.lang = voice.lang;
      u.rate = 1.05;
      u.pitch = 1.15;
      speechSynthesis.speak(u);
      return true;
    },
    file(url, maxSec = 8) {
      const a = new Audio(url);
      a.volume = 1;
      a.play().catch(() => {});
      setTimeout(() => a.pause(), maxSec * 1000);
    },
    voiceName: () => (voice || pickVoice())?.name || null,
  };
})();
