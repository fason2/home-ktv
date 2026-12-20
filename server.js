// Home KTV — 區網 YouTube 點歌系統
// 播歌電腦行呢個 server，電視開 /tv，手機 scan QR code 開 / 點歌。

import express from 'express';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { Innertube } from 'youtubei.js';
import QRCode from 'qrcode';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(ROOT, 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const STATS_FILE = path.join(DATA_DIR, 'stats.json');
const CONFIG_FILE = path.join(ROOT, 'config.json');

fs.mkdirSync(DATA_DIR, { recursive: true });

// ---------- 設定 ----------
const config = { port: 3000, host: '', ...loadJson(CONFIG_FILE, {}) };
const PORT = Number(process.env.PORT || config.port);
const LAN_IP = process.env.KTV_HOST || config.host || detectLanIp();
const PHONE_URL = `http://${LAN_IP}:${PORT}`;

const UNDO_MS = 6000;           // 「復原」掣維持幾耐
const COUNT_AFTER_SEC = 30;     // 播咗幾多秒先計入排行榜
const TONIGHT_HOURS = 12;       // 「今晚」排行 = 最近幾多個鐘
const HISTORY_MAX = 50;

// ---------- 狀態 ----------
// playState: idle（冇歌）| playing | paused（暫停）| stopped（停唱，等人撳繼續）
const state = loadJson(STATE_FILE, { nowPlaying: null, queue: [], history: [], playState: 'idle' });
const stats = loadJson(STATS_FILE, { songs: {}, plays: [] });
let position = { uid: null, time: 0, duration: 0 };
let lastUndo = null;

// 重開 server 時：由上次播到嘅位置繼續，但先暫停，等人撳繼續
if (state.nowPlaying) {
  state.nowPlaying.startSeconds = Math.max(0, Math.floor(state.nowPlaying.lastTime || 0) - 2);
  state.nowPlaying.loadKey = rid();
  state.playState = 'paused';
} else if (state.playState !== 'stopped') {
  state.playState = 'idle';
}

// ---------- 工具 ----------
function rid() { return crypto.randomBytes(6).toString('hex'); }

function loadJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return structuredClone(fallback); }
}

const saveTimers = {};
function saveLater(file, data) {
  clearTimeout(saveTimers[file]);
  saveTimers[file] = setTimeout(() => {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
    fs.renameSync(tmp, file);
  }, 500);
}

function detectLanIp() {
  const bad = /(vEthernet|WSL|VirtualBox|VMware|Hyper-V|Loopback|utun|bridge|docker|vboxnet|tailscale|zerotier|awdl|llw|Bluetooth)/i;
  const good = /^(en\d|eth\d|wlan\d|wl|Wi-?Fi|WLAN|Ethernet|乙太網路|以太网)/i;
  const candidates = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal || a.address.startsWith('169.254.')) continue;
      let score = 0;
      if (good.test(name)) score += 10;
      if (bad.test(name)) score -= 20;
      if (a.address.startsWith('192.168.')) score += 5;
      else if (a.address.startsWith('10.')) score += 3;
      else if (/^172\.(1[6-9]|2\d|3[01])\./.test(a.address)) score += 1;
      candidates.push({ name, address: a.address, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  if (candidates.length > 1) {
    console.log('偵測到多個網絡介面（揀咗第一個）：');
    for (const c of candidates) console.log(`   ${c.address}  (${c.name})`);
  }
  return candidates[0]?.address || 'localhost';
}

function publicState() {
  return {
    nowPlaying: state.nowPlaying,
    queue: state.queue,
    history: state.history.slice(0, 30),
    playState: state.playState,
    position,
  };
}

function broadcast() {
  io.emit('state', publicState());
  saveLater(STATE_FILE, state);
}

function toast(msg, { undo = false } = {}) {
  io.emit('toast', { msg, undoId: undo && lastUndo ? lastUndo.id : null, ms: UNDO_MS });
}

function snapshot(label) {
  lastUndo = {
    id: rid(),
    label,
    expires: Date.now() + UNDO_MS,
    data: structuredClone({ nowPlaying: state.nowPlaying, queue: state.queue, history: state.history, playState: state.playState }),
    time: position.uid === state.nowPlaying?.uid ? position.time : 0,
  };
}

const short = (t, n = 26) => (t.length > n ? t.slice(0, n) + '…' : t);

function startSong(item) {
  state.nowPlaying = { ...item, loadKey: rid(), startSeconds: 0, lastTime: 0, counted: false, startedAt: Date.now() };
  state.playState = 'playing';
  position = { uid: item.uid, time: 0, duration: 0 };
}

function finishCurrent() {
  if (!state.nowPlaying) return;
  const { loadKey, startSeconds, lastTime, counted, startedAt, ...item } = state.nowPlaying;
  state.history.unshift({ ...item, playedAt: Date.now() });
  state.history.length = Math.min(state.history.length, HISTORY_MAX);
  state.nowPlaying = null;
}

function advance() {
  finishCurrent();
  const next = state.queue.shift();
  if (next) startSong(next);
  else { state.playState = 'idle'; position = { uid: null, time: 0, duration: 0 }; }
}

function recordPlay(item) {
  const s = stats.songs[item.videoId] ||= { videoId: item.videoId, title: item.title, channel: item.channel, duration: item.duration, thumb: item.thumb, total: 0 };
  s.title = item.title;
  s.total++;
  stats.plays.push({ videoId: item.videoId, at: Date.now() });
  if (stats.plays.length > 5000) stats.plays.splice(0, stats.plays.length - 5000);
  saveLater(STATS_FILE, stats);
  io.emit('statsChanged');
}

function ranking() {
  const since = Date.now() - TONIGHT_HOURS * 3600 * 1000;
  const tonightCount = {};
  for (const p of stats.plays) if (p.at >= since) tonightCount[p.videoId] = (tonightCount[p.videoId] || 0) + 1;
  const tonight = Object.entries(tonightCount)
    .map(([id, n]) => ({ ...stats.songs[id], count: n }))
    .filter((s) => s.videoId)
    .sort((a, b) => b.count - a.count)
    .slice(0, 50);
  const allTime = Object.values(stats.songs)
    .map((s) => ({ ...s, count: s.total }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 50);
  return { tonight, allTime };
}

function cleanItem(v, by) {
  const videoId = String(v?.videoId || '');
  if (!/^[\w-]{11}$/.test(videoId)) return null;
  return {
    uid: rid(),
    videoId,
    title: String(v.title || videoId).slice(0, 200),
    channel: String(v.channel || '').slice(0, 100),
    duration: String(v.duration || '').slice(0, 12),
    thumb: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
    by: String(by || '無名氏').trim().slice(0, 20) || '無名氏',
    addedAt: Date.now(),
  };
}

// ---------- YouTube 搜尋 ----------
let yt = null;
async function getYt(fresh = false) {
  if (!yt || fresh) yt = await Innertube.create({ lang: 'zh-HK', location: 'HK', retrieve_player: false });
  return yt;
}

const searchCache = new Map();
const KTV_WORDS = /(ktv|karaoke|卡拉|伴奏|伴唱|純音樂|instrumental)/i;

function parseVideoId(q) {
  const m = q.match(/(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/|\/live\/)([\w-]{11})/);
  return m ? m[1] : null;
}

async function searchYoutube(q, ktv) {
  const query = ktv && !KTV_WORDS.test(q) ? `${q} KTV` : q;
  const cached = searchCache.get(query);
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.results;

  let res;
  try { res = await (await getYt()).search(query, { type: 'video' }); }
  catch { res = await (await getYt(true)).search(query, { type: 'video' }); }

  const results = (res.results || [])
    .filter((v) => v.type === 'Video' && v.id)
    .map((v) => ({
      videoId: v.id,
      title: v.title?.toString() || '',
      channel: v.author?.name || '',
      duration: v.duration?.text || '',
      thumb: `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`,
    }));
  searchCache.set(query, { at: Date.now(), results });
  return results;
}

async function lookupLink(videoId) {
  const base = { videoId, title: videoId, channel: '', duration: '', thumb: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg` };
  try {
    const r = await fetch(`https://www.youtube.com/oembed?format=json&url=https://www.youtube.com/watch?v=${videoId}`);
    if (r.ok) {
      const j = await r.json();
      return { ...base, title: j.title, channel: j.author_name };
    }
    if (r.status === 401 || r.status === 403) return { ...base, title: '（呢條片唔俾嵌入播放，可能播唔到）', blocked: true };
  } catch {}
  return base;
}

// ---------- HTTP ----------
const app = express();
const server = createServer(app);
const io = new Server(server);

app.use(express.static(path.join(ROOT, 'public')));
app.get('/tv', (_req, res) => res.sendFile(path.join(ROOT, 'public', 'tv.html')));

app.get('/api/info', async (_req, res) => {
  const qr = await QRCode.toDataURL(PHONE_URL, { margin: 1, width: 512, color: { dark: '#000000', light: '#ffffff' } });
  res.json({ url: PHONE_URL, qr });
});

app.get('/api/search', async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 200);
  if (!q) return res.json({ results: [] });
  try {
    const id = parseVideoId(q);
    if (id) return res.json({ results: [await lookupLink(id)] });
    res.json({ results: await searchYoutube(q, req.query.ktv === '1') });
  } catch (e) {
    console.error('搜尋出錯：', e.message);
    res.status(502).json({ error: '搜尋失敗，請再試一次，或者直接貼 YouTube 連結' });
  }
});

app.get('/api/ranking', (_req, res) => res.json(ranking()));

// ---------- Socket（手機同電視嘅指令） ----------
io.on('connection', (socket) => {
  socket.emit('state', publicState());

  const on = (event, handler) =>
    socket.on(event, (payload, cb) => {
      try {
        const result = handler(payload || {}) || { ok: true };
        if (typeof cb === 'function') cb(result);
      } catch (e) {
        console.error(event, e);
        if (typeof cb === 'function') cb({ ok: false, error: '出錯，請再試' });
      }
    });

  // 點歌 / 插隊
  on('add', ({ video, by, next }) => {
    const item = cleanItem(video, by);
    if (!item) return { ok: false, error: '唔係有效嘅 YouTube 片' };
    if (state.nowPlaying?.videoId === item.videoId) return { ok: false, error: '呢首而家播緊' };
    if (state.queue.some((q) => q.videoId === item.videoId)) return { ok: false, error: '已經有人點咗呢首' };

    if (!state.nowPlaying && state.playState === 'idle') {
      startSong(item);
      toast(`▶ ${item.by} 點咗〈${short(item.title)}〉`);
    } else if (next) {
      state.queue.unshift(item);
      toast(`⚡ ${item.by} 插隊：〈${short(item.title)}〉`);
    } else {
      state.queue.push(item);
      toast(`＋ ${item.by} 點咗〈${short(item.title)}〉`);
    }
    broadcast();
    return { ok: true, position: state.queue.indexOf(item) + 1 };
  });

  on('remove', ({ uid, by }) => {
    const i = state.queue.findIndex((q) => q.uid === uid);
    if (i < 0) return { ok: false, error: '首歌已經唔喺歌單' };
    snapshot('remove');
    const [item] = state.queue.splice(i, 1);
    lastUndo.removed = { item, index: i };
    toast(`✕ ${by || '有人'} 刪咗〈${short(item.title)}〉`, { undo: true });
    broadcast();
  });

  on('move', ({ uid, to }) => {
    const i = state.queue.findIndex((q) => q.uid === uid);
    if (i < 0) return { ok: false, error: '首歌已經唔喺歌單' };
    const [item] = state.queue.splice(i, 1);
    const j = to === 'top' ? 0 : to === 'up' ? Math.max(0, i - 1) : to === 'down' ? Math.min(state.queue.length, i + 1) : i;
    state.queue.splice(j, 0, item);
    broadcast();
  });

  on('skip', ({ by }) => {
    if (!state.nowPlaying) return { ok: false, error: '而家冇歌播緊' };
    snapshot('skip');
    const title = state.nowPlaying.title;
    advance();
    toast(`⏭ ${by || '有人'} 切咗〈${short(title)}〉`, { undo: true });
    broadcast();
  });

  on('stop', ({ by }) => {
    if (!state.nowPlaying) return { ok: false, error: '而家冇歌播緊' };
    snapshot('stop');
    finishCurrent();
    state.playState = 'stopped';
    position = { uid: null, time: 0, duration: 0 };
    toast(`⏹ ${by || '有人'} 停唱咗，撳 ▶ 繼續`, { undo: true });
    broadcast();
  });

  on('toggle', () => {
    if (state.playState === 'playing') state.playState = 'paused';
    else if (state.playState === 'paused') state.playState = 'playing';
    else if (state.playState === 'stopped' || (state.playState === 'idle' && state.queue.length)) {
      advance();
      if (!state.nowPlaying) state.playState = 'idle';
    } else return { ok: false, error: '歌單係空嘅，先點歌啦' };
    broadcast();
  });

  on('undo', ({ undoId }) => {
    if (!lastUndo || lastUndo.id !== undoId || Date.now() > lastUndo.expires) return { ok: false, error: '太遲喇，復原唔到' };
    if (lastUndo.label === 'remove') {
      const { item, index } = lastUndo.removed;
      if (!state.queue.some((q) => q.videoId === item.videoId)) state.queue.splice(Math.min(index, state.queue.length), 0, item);
      lastUndo = null;
      toast('↩ 已復原');
      broadcast();
      return;
    }
    const snap = lastUndo.data;
    const keep = new Set([...snap.queue.map((q) => q.uid), snap.nowPlaying?.uid]);
    // 期間其他人新點嘅歌保留，排喺最尾
    const addedSince = state.queue.filter((q) => !keep.has(q.uid));
    const sameSong = snap.nowPlaying && snap.nowPlaying.uid === state.nowPlaying?.uid;
    state.queue = [...snap.queue, ...addedSince];
    state.history = snap.history;
    state.playState = snap.playState;
    if (snap.nowPlaying && !sameSong) {
      state.nowPlaying = { ...snap.nowPlaying, loadKey: rid(), startSeconds: Math.floor(lastUndo.time) };
      position = { uid: snap.nowPlaying.uid, time: lastUndo.time, duration: 0 };
    } else if (!snap.nowPlaying) {
      state.nowPlaying = null;
    }
    lastUndo = null;
    toast('↩ 已復原');
    broadcast();
  });

  // ---- 電視回報 ----
  on('tv:ended', ({ uid }) => {
    if (!state.nowPlaying || state.nowPlaying.uid !== uid) return;
    advance();
    broadcast();
  });

  on('tv:error', ({ uid, code }) => {
    if (!state.nowPlaying || state.nowPlaying.uid !== uid) return;
    const why = code === 101 || code === 150 || code === 153 ? 'YouTube 唔俾嵌入播放' : code === 100 ? '片已被刪除' : `錯誤 ${code}`;
    const title = state.nowPlaying.title;
    advance();
    toast(`⚠ 〈${short(title)}〉播唔到（${why}），請揀第二個版本`);
    broadcast();
  });

  on('tv:progress', ({ uid, time, duration, playing }) => {
    if (!state.nowPlaying || state.nowPlaying.uid !== uid) return;
    position = { uid, time: Number(time) || 0, duration: Number(duration) || 0 };
    state.nowPlaying.lastTime = position.time;
    if (playing && !state.nowPlaying.counted && position.time >= COUNT_AFTER_SEC) {
      state.nowPlaying.counted = true;
      recordPlay(state.nowPlaying);
    }
    io.volatile.emit('progress', position);
    saveLater(STATE_FILE, state);
  });
});

// ---------- 開機 ----------
function findBrowser() {
  const env = process.env;
  const list =
    process.platform === 'win32'
      ? [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(Boolean).flatMap((base) => [
          path.join(base, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
          path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        ])
      : process.platform === 'darwin'
        ? [
            '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
            path.join(os.homedir(), 'Applications/Brave Browser.app/Contents/MacOS/Brave Browser'),
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          ]
        : ['/usr/bin/brave-browser', '/usr/bin/google-chrome'];
  // Brave 優先
  list.sort((a, b) => /brave/i.test(b) - /brave/i.test(a));
  return list.find((p) => fs.existsSync(p));
}

function openTv(kiosk) {
  const url = `http://localhost:${PORT}/tv`;
  const browser = findBrowser();
  if (!browser) {
    console.log(`搵唔到 Brave / Chrome，請自己用瀏覽器開：${url}`);
    const cmd = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['open', [url]];
    spawn(cmd[0], cmd[1], { detached: true, stdio: 'ignore' }).unref();
    return;
  }
  // 用獨立 profile：唔會同你平時開住嘅 Brave 撞，kiosk 同自動播放設定先會生效
  const args = [
    `--user-data-dir=${path.join(ROOT, '.browser-profile')}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required',
    kiosk ? '--kiosk' : '--start-maximized',
    url,
  ];
  spawn(browser, args, { detached: true, stdio: 'ignore' }).unref();
  console.log(`已開 ${path.basename(browser)}${kiosk ? '（全螢幕）' : ''}`);
}

server.listen(PORT, '0.0.0.0', () => {
  console.log('');
  console.log('  🎤 Home KTV 已開');
  console.log(`  電視播放頁： http://localhost:${PORT}/tv`);
  console.log(`  手機點歌：   ${PHONE_URL}`);
  console.log('');
  console.log('  關閉：閂咗呢個視窗（或者 Ctrl+C）');
  console.log('');
  const arg = process.argv.find((a) => a.startsWith('--open'));
  if (arg) openTv(arg !== '--open=window');
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`\n  Port ${PORT} 已經被佔用，可能 KTV 已經開緊？\n`);
  else console.error(e);
  process.exitCode = 1;
});
