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

// ---- QR code ----
fetch('/api/info').then((r) => r.json()).then(({ url, qr }) => {
  document.querySelectorAll('.qr').forEach((img) => (img.src = qr));
  document.querySelectorAll('.url').forEach((el) => (el.textContent = url.replace('http://', '')));
});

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
  renderSide(s);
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
  $('nowBy').textContent = np ? `🎤 ${np.by}${s.playState === 'paused' ? '　⏸ 暫停中' : ''}` : '';
  if (!np) $('bar').style.width = '0';

  $('count').textContent = s.queue.length ? `(${s.queue.length})` : '';
  $('modeTag').hidden = !s.random;
  // 隨機模式：插隊嘅歌標 ⚡（一定先播），其他標 🎲
  const cls = (q) => (!s.random ? '' : q.priority ? 'pri' : 'rand');
  $('queue').innerHTML = s.queue.length
    ? s.queue.slice(0, 12).map((q) => `<li class="${cls(q)}"><span class="t">${esc(q.title)}</span><span class="b">${esc(q.by)}</span></li>`).join('')
    : '<li class="empty">歌單係空嘅，快啲點歌！</li>';
}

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
  el.innerHTML = `${esc(np.title)}<small>🎤 ${esc(np.by)} 點唱</small>`;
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
