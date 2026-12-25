// 電視播放頁：跟 server 嘅狀態播歌，播完／出錯就話返 server 知
const socket = io();
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let player = null;
let playerReady = false;
let state = null;
let loadedKey = null;     // 播放器而家載入咗邊一次（nowPlaying.loadKey）
let loadedUid = null;
let autoplayTimer = null;
let bannerTimer = null;

let phoneUrl = '';

// ---- QR code ----
fetch('/api/info').then((r) => r.json()).then(({ url, qr }) => {
  phoneUrl = url.replace('http://', '');
  document.querySelectorAll('.qr').forEach((img) => (img.src = qr));
  document.querySelectorAll('.url').forEach((el) => (el.textContent = phoneUrl));
  if (state) renderTicker(state);
});

// ---- 滑鼠：郁先出現，靜止 3 秒收埋（工具列一齊收） ----
let cursorTimer;
function wakeCursor() {
  document.body.classList.remove('cursor-hidden');
  clearTimeout(cursorTimer);
  cursorTimer = setTimeout(() => {
    if (!document.querySelector('.tvbar:hover')) document.body.classList.add('cursor-hidden');
  }, 3000);
}
['mousemove', 'mousedown', 'wheel'].forEach((ev) => document.addEventListener(ev, wakeCursor, { passive: true }));
wakeCursor();

// ---- 全螢幕 ／ 視窗 ----
const browserFullscreen = () => matchMedia('(display-mode: fullscreen)').matches && !document.fullscreenElement;
function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else if (browserFullscreen()) showToast('撳 F11 返去視窗模式');
  else document.documentElement.requestFullscreen().catch(() => showToast('瀏覽器唔俾轉全螢幕，試吓撳 F11'));
}
function updateFullBtn() {
  const full = !!document.fullscreenElement || browserFullscreen();
  $('btnFull').textContent = full ? '🗗 視窗' : '⛶ 全螢幕';
  setTimeout(() => state && renderTicker(state, true), 300); // 闊度變咗，走馬燈重新計
}
document.addEventListener('fullscreenchange', updateFullBtn);
window.addEventListener('resize', updateFullBtn);
$('btnFull').addEventListener('click', toggleFullscreen);
document.querySelector('.video-wrap').addEventListener('dblclick', toggleFullscreen);

// ---- MV 模式 ／ 側欄模式 ----
function setMode(mode) { socket.emit('tvMode', { mode }); }
$('btnLayout').addEventListener('click', () => setMode(state?.tvMode === 'mv' ? 'side' : 'mv'));

document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'f' || e.key === 'F') toggleFullscreen();
  if (e.key === 'm' || e.key === 'M') setMode(state?.tvMode === 'mv' ? 'side' : 'mv');
});

function applyMode(s) {
  const mv = s.tvMode !== 'side';
  if (document.body.classList.contains('mode-mv') !== mv) {
    document.body.classList.toggle('mode-mv', mv);
    setTimeout(() => renderTicker(s, true), 50);
  }
  $('btnLayout').textContent = mv ? '▤ 顯示歌單' : '🎬 MV 模式';
}

// ---- 走馬燈（MV 模式先有） ----
let tickerHtml = '';
function tickerContent(s) {
  const q = s.queue;
  const sep = '<span class="sep">◆</span>';
  const song = (x) => `〈${esc(x.title)}〉<small> 🎤${esc(x.by)}</small>`;
  const parts = [];
  if (!q.length && s.nowPlaying?.auto) {
    parts.push('📻 <b>自動播歌中</b>　想唱就用手機掃 QR code 點歌，點咗即刻播！');
  } else if (!q.length) {
    parts.push('<b>下一首</b>　歌單係空嘅，快啲用手機點歌！');
  } else if (s.random) {
    const pri = q.filter((x) => x.priority);
    if (pri.length) parts.push(`<b>下一首</b>　${song(pri[0])}`);
    parts.push(`🎲 <b>隨機模式</b>　歌單仲有 ${q.length} 首`);
  } else {
    parts.push(`<b>下一首</b>　${song(q[0])}`);
    if (q.length > 1) parts.push(`<b>之後</b>　${q.slice(1, 4).map((x) => `〈${esc(x.title)}〉`).join('、')}${q.length > 4 ? `　等 ${q.length} 首` : ''}`);
  }
  if (phoneUrl) parts.push(`📱 <b>點歌</b>　${esc(phoneUrl)}`);
  return parts.join(sep);
}

function renderTicker(s, force = false) {
  const show = s.tvMode !== 'side' && !!s.nowPlaying;
  $('ticker').hidden = !show;
  if (!show) return;
  const html = tickerContent(s);
  if (html === tickerHtml && !force) return;
  tickerHtml = html;
  const track = $('tickerTrack');
  track.innerHTML = html;
  // 由右邊入，捲到完全離開左邊；速度固定，大約 12 秒行完一個畫面闊
  const boxW = $('ticker').clientWidth || innerWidth;
  const textW = track.scrollWidth;
  track.style.setProperty('--from', `${boxW}px`);
  track.style.setProperty('--to', `${-textW}px`);
  track.style.setProperty('--dur', `${((boxW + textW) / boxW) * 12}s`);
  track.style.animation = 'none';
  void track.offsetWidth;
  track.style.animation = '';
}

// ---- YouTube 播放器 ----
window.onYouTubeIframeAPIReady = () => {
  player = new YT.Player('player', {
    width: '100%',
    height: '100%',
    playerVars: {
      autoplay: 1, controls: 0, rel: 0, playsinline: 1, fs: 0,
      iv_load_policy: 3, disablekb: 1, origin: location.origin,
    },
    events: {
      onReady: () => { playerReady = true; if (state) apply(state); },
      onStateChange: onPlayerState,
      onError: (e) => {
        console.warn('YouTube error', e.data);
        if (loadedUid) socket.emit('tv:error', { uid: loadedUid, code: e.data });
      },
    },
  });
};

function onPlayerState(e) {
  const S = YT.PlayerState;
  if (e.data === S.PLAYING) {
    clearTimeout(autoplayTimer);
    $('startBtn').hidden = true;
    // 有人撳咗暫停，但播放器自己播返
    if (state?.playState === 'paused') player.pauseVideo();
  }
  if (e.data === S.ENDED && loadedUid) socket.emit('tv:ended', { uid: loadedUid });
}

// 播緊嘅時候每秒回報進度（用嚟顯示進度條、計排行、復原時由原位置繼續）
setInterval(() => {
  if (!playerReady || !loadedUid || !player.getCurrentTime) return;
  const playing = player.getPlayerState() === YT.PlayerState.PLAYING;
  const time = player.getCurrentTime() || 0;
  const duration = player.getDuration() || 0;
  socket.emit('tv:progress', { uid: loadedUid, time, duration, playing });
  $('bar').style.width = duration ? `${(time / duration) * 100}%` : '0';
}, 1000);

// ---- 跟 server 狀態 ----
socket.on('state', (s) => { state = s; apply(s); });
socket.on('toast', ({ msg }) => showToast(msg));
socket.on('connect', () => document.title = 'Home KTV — 電視');
socket.on('disconnect', () => showToast('⚠ 同 server 斷咗線，重新連接緊…'));

function apply(s) {
  document.body.classList.toggle('is-idle', !s.nowPlaying); // 待機畫面已經有大 QR code
  applyMode(s);
  renderSide(s);
  renderTicker(s);
  if (!playerReady) return;

  const np = s.nowPlaying;
  if (!np) {
    if (loadedUid) { player.stopVideo(); loadedUid = null; loadedKey = null; }
    showIdle(s.playState === 'stopped' ? 'stopped' : 'idle', s);
    return;
  }

  $('idle').classList.add('hide');

  if (np.loadKey !== loadedKey) {
    loadedKey = np.loadKey;
    loadedUid = np.uid;
    $('bar').style.width = '0';
    if (s.playState === 'paused') player.cueVideoById({ videoId: np.videoId, startSeconds: np.startSeconds || 0 });
    else player.loadVideoById({ videoId: np.videoId, startSeconds: np.startSeconds || 0 });
    showBanner(np);
    watchAutoplay();
    return;
  }

  const ps = player.getPlayerState();
  if (s.playState === 'paused' && ps === YT.PlayerState.PLAYING) player.pauseVideo();
  if (s.playState === 'playing' && ps !== YT.PlayerState.PLAYING && ps !== YT.PlayerState.BUFFERING) {
    player.playVideo();
    watchAutoplay();
  }
}

// 瀏覽器可能會擋自動播放：幾秒後都未播到就出個掣俾人撳
function watchAutoplay() {
  clearTimeout(autoplayTimer);
  autoplayTimer = setTimeout(() => {
    if (state?.playState !== 'playing') return;
    const ps = player.getPlayerState();
    if (ps !== YT.PlayerState.PLAYING && ps !== YT.PlayerState.BUFFERING) $('startBtn').hidden = false;
  }, 3500);
}

$('startBtn').addEventListener('click', () => {
  $('startBtn').hidden = true;
  player.unMute();
  player.playVideo();
});

function showIdle(kind, s) {
  $('idle').classList.remove('hide');
  if (kind === 'stopped') {
    $('idleTitle').textContent = '⏹ 已停唱';
    $('idleSub').textContent = s.queue.length ? `仲有 ${s.queue.length} 首等緊，用手機撳 ▶ 繼續` : '用手機掃 QR code 點歌';
  } else {
    $('idleTitle').textContent = '🎤 Home KTV';
    $('idleSub').textContent = '用手機掃 QR code 點歌';
  }
}

function renderSide(s) {
  const np = s.nowPlaying;
  $('nowTitle').textContent = np ? np.title : s.playState === 'stopped' ? '已停唱' : '未有歌';
  $('nowBy').textContent = np ? `${np.auto ? np.by : `🎤 ${np.by}`}${s.playState === 'paused' ? '　⏸ 暫停中' : ''}` : '';
  if (!np) $('bar').style.width = '0';

  $('count').textContent = s.queue.length ? `(${s.queue.length})` : '';
  $('modeTag').hidden = !s.random;
  // 隨機模式：插隊嘅歌標 ⚡（一定先播），其他標 🎲
  const cls = (q) => (!s.random ? '' : q.priority ? 'pri' : 'rand');
  $('queue').innerHTML = s.queue.length
    ? s.queue.slice(0, 12).map((q) => `<li class="${cls(q)}"><span class="t">${esc(q.title)}</span><span class="b">${esc(q.by)}</span></li>`).join('')
    : '<li class="empty">歌單係空嘅，快啲點歌！</li>';
}

// ---- 彈幕 ----
// 畫面上半部分成幾條「行」，每句揀最快有位嘅一行，唔會疊埋一齊；避開底部歌詞位
const DM_LANES = 7;
const laneFreeAt = new Array(DM_LANES).fill(0);
socket.on('danmaku', ({ text, by }) => {
  const layer = $('danmaku');
  if (layer.childElementCount > 40) return;
  const el = document.createElement('div');
  el.className = 'dm';
  el.innerHTML = `${by ? `<span class="dm-by">${esc(by)}</span>` : ''}${esc(text)}`;
  layer.appendChild(el);

  // 視窗喺背景／啱啱切返嚟嗰陣可能量唔到闊度（0）：用視窗闊度頂住，唔係會計出無限長嘅動畫，彈幕一出即刻冇咗
  const W = layer.clientWidth || innerWidth || screen.width || 1280;
  const w = el.offsetWidth || Array.from(el.textContent).length * 30;
  const speed = W / 9;                       // 9 秒飛過成個畫面
  let duration = (W + w) / speed;
  if (!Number.isFinite(duration) || duration <= 0) duration = 10;
  const now = performance.now();
  for (let i = 0; i < DM_LANES; i++) if (!Number.isFinite(laneFreeAt[i])) laneFreeAt[i] = 0; // 以防之前計壞咗
  let lane = laneFreeAt.indexOf(Math.min(...laneFreeAt));
  const free = laneFreeAt.findIndex((t) => t <= now);
  if (free >= 0) lane = free;
  // 全部行都有人用緊：喺畫面右邊外面等，前面嗰句條尾入晒嚟先出發，唔係會疊埋一齊
  const startAt = Math.max(now, laneFreeAt[lane]);
  const delay = (startAt - now) / 1000;
  laneFreeAt[lane] = startAt + ((w + 40) / speed) * 1000;

  el.style.top = `calc(var(--dm-top) + ${lane} * var(--dm-lane))`;
  el.style.setProperty('--dm-dist', `${-(W + w)}px`);
  el.style.animation = `dmFly ${duration}s linear ${delay}s forwards`; // 一次過設定，唔好先有 0 秒動畫
  el.addEventListener('animationend', () => el.remove());
  setTimeout(() => el.remove(), (delay + duration + 2) * 1000); // 後備：萬一收唔到 animationend，都唔會塞滿個畫面
});

// ---- 音效板 ----
// 播音效嗰陣將首歌細聲少少，聽得清楚啲；幾個音效重疊都只會調一次，最後一個完咗先調返
let duckCount = 0;
let duckRestore = null;
function duck(sec) {
  if (!playerReady || !player.getVolume) return;
  if (duckCount++ === 0) {
    duckRestore = player.getVolume();
    player.setVolume(Math.round(duckRestore * 0.55));
  }
  setTimeout(() => {
    if (--duckCount === 0 && duckRestore != null) player.setVolume(duckRestore);
  }, (sec + 0.3) * 1000);
}

let warnedNoVoice = false;
socket.on('sfx', ({ kind, id, emoji, label, text, url, dur, by }) => {
  duck(dur || 2);
  if (kind === 'synth') Sfx.play(id);
  else if (kind === 'file') Sfx.file(url);
  else if (kind === 'tts' && !Sfx.speak(text) && !warnedNoVoice) {
    warnedNoVoice = true;
    showToast('呢部電腦冇中文語音，人聲音效改咗用「叮」聲（Windows 設定 → 語音 → 加入廣東話語音就有）');
  }

  const layer = $('sfxPop');
  while (layer.childElementCount >= 3) layer.firstElementChild.remove();
  const el = document.createElement('div');
  el.className = 'sfx';
  el.innerHTML = `<span class="e">${esc(emoji)}</span><span class="t"><b>${esc(kind === 'tts' ? text : label)}</b>${by ? `<small>${esc(by)}</small>` : ''}</span>`;
  el.style.setProperty('--life', `${Math.max(1.8, Math.min(4, (dur || 2) + 0.6))}s`);
  el.addEventListener('animationend', () => el.remove());
  layer.appendChild(el);
});

// ---- Emoji 飄字 ----
socket.on('react', ({ emoji, by }) => {
  const layer = $('reactions');
  if (layer.childElementCount > 60) return;
  const el = document.createElement('div');
  el.className = 'react';
  el.style.left = `${4 + Math.random() * 84}%`;
  el.style.setProperty('--drift', `${(Math.random() - 0.5) * 16}vw`);
  el.style.setProperty('--size', `${0.85 + Math.random() * 0.6}`);
  el.style.animationDuration = `${3.2 + Math.random() * 1.6}s`;
  el.innerHTML = `<span class="e">${esc(emoji)}</span>${by ? `<span class="n">${esc(by)}</span>` : ''}`;
  el.addEventListener('animationend', () => el.remove());
  layer.appendChild(el);
});

function showBanner(np) {
  const el = $('banner');
  el.innerHTML = `${esc(np.title)}<small>${np.auto ? '📻 自動播歌 · 掃 QR code 點歌，點咗即刻播' : `🎤 ${esc(np.by)} 點唱`}</small>`;
  el.classList.add('show');
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => el.classList.remove('show'), 7000);
}

function showToast(msg) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  $('toasts').appendChild(el);
  setTimeout(() => el.remove(), 5000);
}
