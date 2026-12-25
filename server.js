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
const DEVICES_FILE = path.join(DATA_DIR, 'devices.json');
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
const state = loadJson(STATE_FILE, { nowPlaying: null, queue: [], history: [], playState: 'idle', random: false, tvMode: 'mv', autoplay: true });
if (typeof state.autoplay !== 'boolean') state.autoplay = true; // 冇人點歌時自動隨機播歌
if (!['mv', 'side'].includes(state.tvMode)) state.tvMode = 'mv'; // mv：淨係播 MV + 走馬燈；side：右邊有歌單 bar
const stats = loadJson(STATS_FILE, { songs: {}, plays: [] });
// 記住每部手機叫咩名：byDevice 用手機自己嘅 device id；byIp 係後備（scan app 內置瀏覽器乜都唔記嘅時候）
const devices = loadJson(DEVICES_FILE, { byDevice: {}, byIp: {} });
const IP_NAME_TTL = 24 * 3600 * 1000;
let position = { uid: null, time: 0, duration: 0 };
let lastUndo = null;

// 重開 server 時：由上次播到嘅位置繼續播（自動播嘅歌就唔理，重新揀過）
if (state.nowPlaying?.auto) state.nowPlaying = null;
if (state.nowPlaying) {
  state.nowPlaying.startSeconds = Math.max(0, Math.floor(state.nowPlaying.lastTime || 0) - 2);
  state.nowPlaying.loadKey = rid();
  state.playState = 'playing';
} else if (state.playState !== 'stopped') {
  state.playState = 'idle';
}

// ---------- 工具 ----------
function rid() { return crypto.randomBytes(6).toString('hex'); }

function loadJson(file, fallback) {
  // 去走 BOM：Windows PowerShell 5 嘅 Set-Content -Encoding utf8 會加 BOM
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return structuredClone(fallback); }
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
    random: !!state.random,
    tvMode: state.tvMode,
    autoplay: state.autoplay,
    position,
  };
}

function broadcast() {
  io.emit('state', publicState());
  saveLater(STATE_FILE, state);
  maybeAutoplay();
}

// 訊息同時帶中英兩個版本，手機按自己揀嘅語言顯示；電視用中文
const fail = (error, errorEn, extra = {}) => ({ ok: false, error, errorEn, ...extra });
const who = (by) => by || 'Someone';

function toast(msg, en, { undo = false } = {}) {
  io.emit('toast', { msg, en, undoId: undo && lastUndo ? lastUndo.id : null, ms: UNDO_MS });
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
  if (item.auto) { state.nowPlaying = null; return; } // 自動播嘅歌唔入「已唱」
  state.history.unshift({ ...item, playedAt: Date.now() });
  state.history.length = Math.min(state.history.length, HISTORY_MAX);
  state.nowPlaying = null;
}

// 下一首：普通模式攞第一首；隨機模式先播插隊嘅歌，冇就喺歌單隨機揀
function takeNext() {
  if (!state.queue.length) return null;
  let i = 0;
  if (state.random) {
    const p = state.queue.findIndex((q) => q.priority);
    i = p >= 0 ? p : Math.floor(Math.random() * state.queue.length);
  }
  return state.queue.splice(i, 1)[0];
}

function advance() {
  finishCurrent();
  const next = takeNext();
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

const KTV_WORDS = /(ktv|karaoke|卡拉|伴奏|伴唱|純音樂|instrumental)/i;

function parseVideoId(q) {
  const m = q.match(/(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/|\/live\/)([\w-]{11})/);
  return m ? m[1] : null;
}

// 搜尋結果分頁快取：同一個搜尋字 30 分鐘內唔會再問 YouTube；碌到底就用 continuation 攞下一頁
const SEARCH_TTL = 30 * 60 * 1000;
const SEARCH_MAX_PAGES = 15;     // 每個搜尋最多 15 頁（大約 300 首）
const searchSessions = new Map(); // query → { at, pages: [[...]], seen: Set, cursor, pending }

const ktvQuery = (q, ktv) => (ktv && !KTV_WORDS.test(q) ? `${q} KTV` : q);

function toResult(v) {
  return {
    videoId: v.id,
    title: v.title?.toString() || '',
    channel: v.author?.name || '',
    duration: v.duration?.text || '',
    thumb: `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`,
  };
}

function takeNew(session, res) {
  const out = [];
  for (const v of res.results || []) {
    if (v.type !== 'Video' || !v.id || session.seen.has(v.id)) continue;
    session.seen.add(v.id);
    out.push(toResult(v));
  }
  return out;
}

// 攞某個搜尋字嘅第 page 頁（由 0 開始）；回傳 { results, hasMore }
async function searchPage(query, page = 0) {
  let session = searchSessions.get(query);
  if (!session || Date.now() - session.at > SEARCH_TTL) {
    session = { at: Date.now(), pages: [], seen: new Set(), cursor: null, done: false, pending: null };
    searchSessions.set(query, session);
    if (searchSessions.size > 200) searchSessions.delete(searchSessions.keys().next().value);
  }
  // 逐頁補到要嘅嗰頁（通常只係下一頁）
  while (session.pages.length <= page && !session.done) {
    if (!session.pending) {
      session.pending = (async () => {
        let res;
        if (!session.cursor) {
          try { res = await (await getYt()).search(query, { type: 'video' }); }
          catch { res = await (await getYt(true)).search(query, { type: 'video' }); }
        } else {
          res = await session.cursor.getContinuation();
        }
        session.pages.push(takeNew(session, res));
        session.cursor = res.has_continuation ? res : null;
        session.done = !session.cursor || session.pages.length >= SEARCH_MAX_PAGES;
      })().finally(() => { session.pending = null; });
    }
    await session.pending;
  }
  return { results: session.pages[page] || [], hasMore: session.pages.length > page + 1 || !session.done };
}

async function searchYoutube(q, ktv) {
  return (await searchPage(ktvQuery(q, ktv), 0)).results;
}

// ---------- 檢查片可唔可以喺嵌入播放器播 ----------
// 用 YouTube 網頁版嘅播放資料：status 唔係 OK（有年齡限制、私人、已刪除）或者 embeddable=false 都播唔到。
// 檢查唔到（網絡問題、YouTube 改版）就當播得，電視頁出錯時仍然會自動跳歌。
let ytPlayer = null;
async function getYtPlayer(fresh = false) {
  if (!ytPlayer || fresh) ytPlayer = Innertube.create({ lang: 'zh-HK', location: 'HK' }).catch((e) => { ytPlayer = null; throw e; });
  return ytPlayer;
}

const playableCache = new Map();
const PLAYABLE_TTL = 6 * 3600 * 1000;

// 播唔到嘅原因（中 → 英），手機都有同一份（public/i18n.js）
const REASON_EN = {
  '有年齡限制，嵌入播唔到': 'age-restricted, can’t be embedded',
  '片已刪除或者唔公開': 'deleted or private',
  '上載者唔俾喺其他地方播': 'uploader doesn’t allow embedding',
};

function blockReason(p) {
  if (p?.status === 'LOGIN_REQUIRED') return '有年齡限制，嵌入播唔到';
  if (p?.status && p.status !== 'OK') return '片已刪除或者唔公開';
  if (p?.embeddable === false) return '上載者唔俾喺其他地方播';
  return null;
}

async function checkPlayable(videoId) {
  const cached = playableCache.get(videoId);
  if (cached && Date.now() - cached.at < PLAYABLE_TTL) return cached;
  let result = { videoId, ok: true, unknown: true };
  for (const fresh of [false, true]) {
    try {
      const info = await (await getYtPlayer(fresh)).getBasicInfo(videoId, { client: 'WEB' });
      const reason = blockReason(info.playability_status);
      result = {
        videoId,
        ok: !reason,
        reason,
        title: info.basic_info?.title,
        channel: info.basic_info?.author,
        seconds: info.basic_info?.duration,
      };
      break;
    } catch (e) {
      if (/unavailable|not available/i.test(e.message)) { result = { videoId, ok: false, reason: '片已刪除或者唔公開' }; break; }
    }
  }
  result.at = Date.now();
  if (!result.unknown) playableCache.set(videoId, result);
  return result;
}

const fmtDuration = (s) => (s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : '');

async function lookupLink(videoId) {
  const c = await checkPlayable(videoId);
  return {
    videoId,
    title: c.title || videoId,
    channel: c.channel || '',
    duration: fmtDuration(c.seconds),
    thumb: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
    blocked: c.ok ? undefined : c.reason,
  };
}

// ---------- 自動播歌：冇人點歌時隨機播 ----------
// 由排行榜同已唱過嘅歌揀；紀錄唔夠就用預設歌單（喺 YouTube 搜「歌名 KTV」）。
// 可以喺 config.json 用 "autoplaySongs": ["歌手 歌名", ...] 換走預設歌單。
const DEFAULT_SONGS = Array.isArray(config.autoplaySongs) && config.autoplaySongs.length ? config.autoplaySongs : [
  '陳奕迅 富士山下', '陳奕迅 K歌之王', '陳奕迅 單車', '陳奕迅 明年今日', '陳奕迅 浮誇',
  '張學友 吻別', '張學友 一千個傷心的理由', '張學友 只想一生跟你走', '劉德華 忘情水', '黎明 那有一天不想你',
  'Beyond 海闊天空', 'Beyond 真的愛你', 'Beyond 光輝歲月', '張國榮 風繼續吹', '張國榮 當年情',
  '梅艷芳 似水流年', '王菲 紅豆', '王菲 容易受傷的女人', '容祖兒 我的驕傲', '容祖兒 揮着翅膀的女孩',
  '古巨基 愛與誠', '楊千嬅 少女的祈禱', '楊千嬅 再見二丁目', '謝安琪 囍帖街', '衛蘭 殘酷遊戲',
  '周杰倫 晴天', '周杰倫 告白氣球', '五月天 倔強', '林俊傑 江南', '鄧紫棋 泡沫',
  'MC張天賦 記憶棉', 'MC張天賦 老派約會之必要', 'Mirror 鏡中鏡', '姜濤 蒲公英一樣的你', 'Supper Moment 無盡',
  '林子祥 真的漢子', '許冠傑 半斤八両', '譚詠麟 愛在深秋', '李克勤 紅日', '張敬軒 櫻花樹下',
];
const AUTO_MAX_SECONDS = 8 * 60;  // 太長嘅片（演唱會全場之類）唔揀
let recentAuto = [];
let autoToken = 0;
let autoRetryTimer = null;

const toSeconds = (t) => String(t || '').split(':').reduce((acc, n) => acc * 60 + (Number(n) || 0), 0);
const pickOne = (arr) => arr[Math.floor(Math.random() * arr.length)];

async function pickFromDefaults(avoid) {
  for (let tries = 0; tries < 4; tries++) {
    const results = await searchYoutube(pickOne(DEFAULT_SONGS), true).catch(() => []);
    // 淨係揀標題似伴唱版嘅片（有 KTV／伴奏／卡拉OK 等字眼），避免揀中 MV 或者翻唱
    const cands = results.slice(0, 6).filter((r) => !avoid.has(r.videoId) && toSeconds(r.duration) <= AUTO_MAX_SECONDS && KTV_WORDS.test(r.title));
    for (const c of cands) if ((await checkPlayable(c.videoId)).ok) return c;
  }
  return null;
}

async function pickAutoSong() {
  const avoid = new Set([...recentAuto, ...state.history.slice(0, 15).map((h) => h.videoId)]);
  const known = new Map();
  for (const s of Object.values(stats.songs)) known.set(s.videoId, s);
  for (const h of state.history) if (!known.has(h.videoId)) known.set(h.videoId, h);
  const pool = [...known.values()].filter((s) => !avoid.has(s.videoId) && toSeconds(s.duration) <= AUTO_MAX_SECONDS);

  // 紀錄多就多數揀大家唱過嘅歌，間中揀預設歌單；紀錄少就主要用預設歌單
  const preferKnown = pool.length >= 8 ? Math.random() < 0.75 : Math.random() < 0.3;
  if (preferKnown && pool.length) {
    for (let i = 0; i < 3; i++) {
      const s = pickOne(pool);
      if ((await checkPlayable(s.videoId)).ok) return s;
    }
  }
  return (await pickFromDefaults(avoid)) || (pool.length ? pickOne(pool) : null);
}

function maybeAutoplay() {
  if (!state.autoplay || state.nowPlaying || state.queue.length || state.playState !== 'idle') return;
  const token = ++autoToken;
  clearTimeout(autoRetryTimer);
  pickAutoSong()
    .catch((e) => { console.error('自動播歌揀唔到歌：', e.message); return null; })
    .then((pick) => {
      // 揀歌期間有人點咗歌、停咗唱或者熄咗自動播 → 唔使播
      if (token !== autoToken || !state.autoplay || state.nowPlaying || state.queue.length || state.playState !== 'idle') return;
      if (!pick) { autoRetryTimer = setTimeout(maybeAutoplay, 20000); return; }
      const item = cleanItem(pick, '📻 自動播歌');
      item.auto = true;
      recentAuto = [...recentAuto, item.videoId].slice(-40);
      startSong(item);
      broadcast();
    });
}

// ---------- HTTP ----------
const app = express();
const server = createServer(app);
const io = new Server(server);

// no-cache：手機／電視每次都會問 server 有冇新版本（冇改就 304，好快）。費事更新完之後有部機用住舊 file，新舊夾埋出事
app.use(express.static(path.join(ROOT, 'public'), { setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') }));
app.use(express.json({ limit: '2kb' }));
app.get('/tv', (_req, res) => res.sendFile(path.join(ROOT, 'public', 'tv.html'), { cacheControl: false, headers: { 'Cache-Control': 'no-cache' } }));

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
    const ktv = req.query.ktv === '1';
    const page = Math.max(0, Math.min(SEARCH_MAX_PAGES - 1, Number(req.query.page) || 0));
    const first = await searchPage(ktvQuery(q, ktv), page);
    // 第一頁搵唔到 KTV 版 → 改搜一般結果（手機之後用 ktv=0 攞下一頁）
    if (page === 0 && !first.results.length && ktv) return res.json({ ...(await searchPage(q, 0)), noKtv: true });
    res.json(first);
  } catch (e) {
    console.error('搜尋出錯：', e.message);
    res.status(502).json({ error: '搜尋失敗，請再試一次，或者直接貼 YouTube 連結', errorEn: 'Search failed. Try again, or paste a YouTube link' });
  }
});

app.get('/api/ranking', (_req, res) => res.json(ranking()));

// ---- 音效板 ----
// synth：電視頁用 Web Audio 即場合成；tts：用電腦嘅語音讀出嚟；file：sounds/ 資料夾入面自己放嘅聲
const BUILTIN_SFX = [
  { id: 'applause', kind: 'synth', emoji: '👏', label: '掌聲', en: 'Applause', dur: 3 },
  { id: 'drumroll', kind: 'synth', emoji: '🥁', label: '鼓聲', en: 'Drum roll', dur: 3.2, loud: true },
  { id: 'rimshot', kind: 'synth', emoji: '🤣', label: '嘭嚓', en: 'Ba-dum-tss', dur: 1.4 },
  { id: 'airhorn', kind: 'synth', emoji: '📯', label: '氣笛', en: 'Air horn', dur: 1.6, loud: true },
  { id: 'ding', kind: 'synth', emoji: '🔔', label: '叮', en: 'Ding', dur: 1.5 },
  { id: 'wrong', kind: 'synth', emoji: '❌', label: '錯', en: 'Wrong', dur: 1 },
  { id: 'sad', kind: 'synth', emoji: '😢', label: '失望', en: 'Sad', dur: 2.4 },
  { id: 'tada', kind: 'synth', emoji: '🎺', label: 'Ta-da', dur: 1.6 },
  { id: 'encore', kind: 'tts', emoji: '🙌', label: '安哥！', en: 'Encore!', text: '安哥！安哥！', dur: 2 },
  { id: 'good', kind: 'tts', emoji: '👍', label: '好嘢！', en: 'Nice!', text: '好嘢！', dur: 1.2 },
  { id: 'haha', kind: 'tts', emoji: '😆', label: '哈哈哈', en: 'Hahaha', text: '哈哈哈哈哈', dur: 1.8 },
  { id: 'more', kind: 'tts', emoji: '🎤', label: '再嚟一首！', en: 'One more!', text: '再嚟一首！', dur: 1.6 },
];
const SOUNDS_DIR = path.join(ROOT, 'sounds');
const SOUND_EXT = /\.(mp3|m4a|aac|wav|ogg|oga|webm)$/i;
const SFX_COOLDOWN_MS = 3000;
const SFX_LOUD_COOLDOWN_MS = 10000;
const SFX_FILE_MAX_SEC = 8;
let sfxPlaying = [];          // 每個播緊嘅聲幾時完
const sfxLoudLast = {};

// sounds/ 入面嘅聲音檔：檔名就係掣嘅名，開頭可以加 emoji，例如「🙌 阿明口頭禪.mp3」
let customCache = { at: 0, list: [] };
function customSounds() {
  if (Date.now() - customCache.at < 5000) return customCache.list;
  let list = [];
  try {
    list = fs.readdirSync(SOUNDS_DIR)
      .filter((f) => SOUND_EXT.test(f) && fs.statSync(path.join(SOUNDS_DIR, f)).size <= 3 * 1024 * 1024)
      .sort((a, b) => a.localeCompare(b, 'zh-HK'))
      .slice(0, 24)
      .map((f) => {
        const name = f.replace(SOUND_EXT, '').trim();
        const m = name.match(/^(\p{Extended_Pictographic}[\p{Extended_Pictographic}\uFE0F\u200D]*)\s*(.+)$/u);
        return {
          id: `f:${f}`, kind: 'file', emoji: m ? m[1] : '🔊', label: (m ? m[2] : name).slice(0, 12),
          url: `/sounds/${encodeURIComponent(f)}`, dur: 4,
        };
      });
  } catch {}
  customCache = { at: Date.now(), list };
  return list;
}
const sfxList = () => [...BUILTIN_SFX, ...customSounds()];
app.use('/sounds', express.static(SOUNDS_DIR));

// ---- 歌手瀏覽：唔知唱咩就揀歌手。可以喺 config.json 用 "artists" 換走 ----
const DEFAULT_ARTISTS = [
  { group: '🔥 廣東歌', groupEn: '🔥 Cantopop', names: ['陳奕迅', '張學友', '劉德華', '黎明', '郭富城', '容祖兒', '楊千嬅', '鄭秀文', '古巨基', '李克勤', '張敬軒', '謝安琪', '衛蘭', '側田', '周柏豪', '吳雨霏', '薛凱琪', '陳慧琳', '林峯', '方大同'] },
  { group: '✨ 新一代', groupEn: '✨ New generation', names: ['MC張天賦', '姜濤', '盧瀚霆', '林家謙', '炎明熹', 'Gareth.T', '陳卓賢', 'Serrini', '馮允謙', '洪嘉豪', '吳林峰', '陳蕾'] },
  { group: '🎸 樂隊組合', groupEn: '🎸 Bands & groups', names: ['Beyond', 'MIRROR', 'Twins', 'Dear Jane', 'RubberBand', 'Supper Moment', 'ERROR', '達明一派', '太極', 'C AllStar'] },
  { group: '🎤 國語歌', groupEn: '🎤 Mandopop', names: ['周杰倫', '林俊傑', '五月天', '鄧紫棋', '蔡依林', '孫燕姿', '王力宏', '張惠妹', '梁靜茹', '田馥甄', '李榮浩', '薛之謙', '周興哲', '毛不易'] },
  { group: '📼 經典金曲', groupEn: '📼 Classics', names: ['張國榮', '梅艷芳', '王菲', '譚詠麟', '許冠傑', '林子祥', '葉蒨文', '陳百強', '徐小鳳', '羅文', '甄妮', '關正傑', '王傑', '劉美君'] },
];
const ARTISTS = Array.isArray(config.artists) && config.artists.length ? config.artists : DEFAULT_ARTISTS;
app.get('/api/artists', (_req, res) => res.json({ groups: ARTISTS }));
app.get('/api/sfx', (_req, res) => res.json({ list: sfxList().map(({ id, emoji, label, en }) => ({ id, emoji, label, en })) }));

// ---- 搜尋建議（打字時用） ----
const suggestCache = new Map();
app.get('/api/suggest', async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 100);
  if (!q || parseVideoId(q) || /^https?:/i.test(q)) return res.json({ suggestions: [] });
  const cached = suggestCache.get(q);
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) return res.json({ suggestions: cached.list });
  try {
    let list;
    try { list = await (await getYt()).getSearchSuggestions(q); }
    catch { list = await (await getYt(true)).getSearchSuggestions(q); }
    list = [...new Set((list || []).map((x) => String(x).trim()).filter(Boolean))].slice(0, 8);
    suggestCache.set(q, { at: Date.now(), list });
    if (suggestCache.size > 500) suggestCache.delete(suggestCache.keys().next().value);
    res.json({ suggestions: list });
  } catch {
    res.json({ suggestions: [] });
  }
});

// ---- 記名 ----
const clientIp = (req) => String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
const cleanName = (n) => String(n || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 20);
const validDevice = (d) => /^[a-z0-9]{8,40}$/i.test(String(d || ''));

app.get('/api/me', (req, res) => {
  const d = String(req.query.device || '');
  const byDevice = validDevice(d) ? devices.byDevice[d] : null;
  const byIp = devices.byIp[clientIp(req)];
  const me = byDevice?.name ? byDevice : byIp && Date.now() - byIp.at < IP_NAME_TTL ? byIp : null;
  res.json({ name: me?.name || '', lang: me?.lang || '' });
});

app.post('/api/me', (req, res) => {
  const name = cleanName(req.body?.name);
  const d = String(req.body?.device || '');
  if (!name) return res.status(400).json({ ok: false });
  const at = Date.now();
  const lang = req.body?.lang === 'en' ? 'en' : 'zh';
  if (validDevice(d)) devices.byDevice[d] = { name, lang, at };
  devices.byIp[clientIp(req)] = { name, lang, at };
  // 唔好無限增長
  for (const key of ['byDevice', 'byIp']) {
    const entries = Object.entries(devices[key]);
    if (entries.length > 500) devices[key] = Object.fromEntries(entries.sort((a, b) => b[1].at - a[1].at).slice(0, 400));
  }
  saveLater(DEVICES_FILE, devices);
  res.json({ ok: true, name });
});

// 搜尋結果出咗之後，手機再問邊幾條播唔到（唔會拖慢搜尋）
app.get('/api/playable', async (req, res) => {
  const ids = String(req.query.ids || '').split(',').filter((id) => /^[\w-]{11}$/.test(id)).slice(0, 30);
  const checks = await Promise.all(ids.map(checkPlayable));
  res.json(Object.fromEntries(checks.map((c) => [c.videoId, c.ok ? null : c.reason])));
});

// ---------- Socket（手機同電視嘅指令） ----------
io.on('connection', (socket) => {
  socket.emit('state', publicState());

  const on = (event, handler) =>
    socket.on(event, async (payload, cb) => {
      try {
        const result = (await handler(payload || {})) || { ok: true };
        if (typeof cb === 'function') cb(result);
      } catch (e) {
        console.error(event, e);
        if (typeof cb === 'function') cb(fail('出錯，請再試', 'Something went wrong, please try again'));
      }
    });

  // 點歌 / 插隊
  on('add', async ({ video, by, next }) => {
    const item = cleanItem(video, by);
    if (!item) return fail('唔係有效嘅 YouTube 片', 'Not a valid YouTube video');
    const dup = () =>
      state.nowPlaying?.videoId === item.videoId && !state.nowPlaying.auto ? ['呢首而家播緊', 'This song is playing now']
      : state.queue.some((q) => q.videoId === item.videoId) ? ['已經有人點咗呢首', 'This song is already in the queue'] : null;
    if (dup()) return fail(...dup());

    const check = await checkPlayable(item.videoId);
    if (!check.ok) return fail(`播唔到（${check.reason}），揀第二個版本啦`, `Can’t play this one (${REASON_EN[check.reason] || 'unavailable'}). Try another version`, { blocked: check.reason });
    if (dup()) return fail(...dup()); // 檢查期間有人點咗
    if (next) item.priority = true;

    if (state.nowPlaying?.auto || (!state.nowPlaying && state.playState === 'idle')) {
      // 自動播緊嘅歌即刻讓位
      finishCurrent();
      startSong(item);
      toast(`▶ ${item.by} 點咗〈${short(item.title)}〉，即刻播`, `▶ ${item.by} added “${short(item.title)}”, playing now`);
    } else if (next) {
      state.queue.unshift(item);
      toast(`⚡ ${item.by} 插隊：〈${short(item.title)}〉`, `⚡ ${item.by} jumped the queue: “${short(item.title)}”`);
    } else {
      state.queue.push(item);
      toast(`＋ ${item.by} 點咗〈${short(item.title)}〉`, `＋ ${item.by} added “${short(item.title)}”`);
    }
    broadcast();
    return { ok: true, position: state.queue.indexOf(item) + 1, random: !!state.random && !next && state.queue.includes(item) };
  });

  on('remove', ({ uid, by }) => {
    const i = state.queue.findIndex((q) => q.uid === uid);
    if (i < 0) return fail('首歌已經唔喺歌單', 'That song is no longer in the queue');
    snapshot('remove');
    const [item] = state.queue.splice(i, 1);
    lastUndo.removed = { item, index: i };
    toast(`✕ ${by || '有人'} 刪咗〈${short(item.title)}〉`, `✕ ${who(by)} removed “${short(item.title)}”`, { undo: true });
    broadcast();
  });

  on('move', ({ uid, to }) => {
    const i = state.queue.findIndex((q) => q.uid === uid);
    if (i < 0) return fail('首歌已經唔喺歌單', 'That song is no longer in the queue');
    const [item] = state.queue.splice(i, 1);
    if (to === 'top') item.priority = true;
    const j = to === 'top' ? 0 : to === 'up' ? Math.max(0, i - 1) : to === 'down' ? Math.min(state.queue.length, i + 1) : i;
    state.queue.splice(j, 0, item);
    broadcast();
  });

  on('skip', ({ by }) => {
    if (!state.nowPlaying) return fail('而家冇歌播緊', 'Nothing is playing');
    snapshot('skip');
    const title = state.nowPlaying.title;
    advance();
    toast(`⏭ ${by || '有人'} 切咗〈${short(title)}〉`, `⏭ ${who(by)} skipped “${short(title)}”`, { undo: true });
    broadcast();
  });

  // 電視顯示：MV 模式／側欄模式（電視頁同手機都可以轉）
  on('tvMode', ({ mode }) => {
    if (!['mv', 'side'].includes(mode)) return fail('唔識呢個模式', 'Unknown mode');
    state.tvMode = mode;
    broadcast();
  });

  on('autoplay', ({ by }) => {
    state.autoplay = !state.autoplay;
    if (!state.autoplay && state.nowPlaying?.auto) advance(); // 熄咗就停埋而家自動播緊嗰首
    toast(state.autoplay ? `📻 ${by || '有人'} 開咗自動播歌` : `📻 ${by || '有人'} 熄咗自動播歌`,
      `📻 ${who(by)} turned auto-play ${state.autoplay ? 'on' : 'off'}`);
    broadcast();
    return { ok: true, autoplay: state.autoplay };
  });

  on('random', ({ by }) => {
    state.random = !state.random;
    toast(state.random ? `🎲 ${by || '有人'} 開咗隨機模式` : `📋 ${by || '有人'} 熄咗隨機模式，跟返次序播`,
      state.random ? `🎲 ${who(by)} turned shuffle on` : `📋 ${who(by)} turned shuffle off, back to queue order`);
    broadcast();
    return { ok: true, random: state.random };
  });

  // 彈幕：手機打字 → 電視由右飛去左（每部手機每 10 秒最多 3 句，每句最多 30 個字）
  let danmakuTimes = [];
  on('danmaku', ({ text, by }) => {
    const clean = Array.from(String(text || '').replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, 30).join('');
    if (!clean) return fail('打咗嘢先送啦', 'Type something first');
    const now = Date.now();
    danmakuTimes = danmakuTimes.filter((t) => now - t < 10000);
    if (danmakuTimes.length >= 3) return fail('送得太快喇，等幾秒先', 'Too fast, wait a few seconds');
    danmakuTimes.push(now);
    io.emit('danmaku', { id: rid(), text: clean, by: cleanName(by) });
  });

  // 音效板：手機撳 → 電視播聲。每部手機 3 秒一次；全場同時最多 2 個聲；大聲嘅（氣笛等）全場 10 秒一次
  let sfxLast = 0;
  on('sfx', ({ id, by }) => {
    const sfx = sfxList().find((x) => x.id === id);
    if (!sfx) return fail('冇呢個音效', 'Sound not found');
    const now = Date.now();
    if (now - sfxLast < SFX_COOLDOWN_MS) return fail('慢啲，3 秒先撳得一次', 'Slow down, one sound every 3 seconds');
    sfxPlaying = sfxPlaying.filter((t) => t > now);
    if (sfxPlaying.length >= 2) return fail('太多聲喇，等一陣先', 'Too many sounds, wait a moment');
    if (sfx.loud && now - (sfxLoudLast[id] || 0) < SFX_LOUD_COOLDOWN_MS) {
      const sec = Math.ceil((SFX_LOUD_COOLDOWN_MS - (now - sfxLoudLast[id])) / 1000);
      return fail(`${sfx.emoji} ${sfx.label} 要等 ${sec} 秒先用得`, `${sfx.emoji} ${sfx.en || sfx.label} is ready again in ${sec}s`);
    }
    sfxLast = now;
    if (sfx.loud) sfxLoudLast[id] = now;
    sfxPlaying.push(now + sfx.dur * 1000);
    io.emit('sfx', { id: sfx.id, kind: sfx.kind, emoji: sfx.emoji, label: sfx.label, text: sfx.text, url: sfx.url, dur: sfx.dur, by: cleanName(by) });
    return { ok: true };
  });

  // 手機撳 emoji → 電視飄出嚟（每部手機每 2 秒最多 8 個）
  const REACTIONS = new Set(['👏', '🔥', '❤️', '😂', '🎉', '💯', '🍻', '😭']);
  let reactTimes = [];
  socket.on('react', ({ emoji, by } = {}) => {
    if (!REACTIONS.has(emoji)) return;
    const now = Date.now();
    reactTimes = reactTimes.filter((t) => now - t < 2000);
    if (reactTimes.length >= 8) return;
    reactTimes.push(now);
    io.emit('react', { emoji, by: String(by || '').slice(0, 20) });
  });

  on('stop', ({ by }) => {
    if (!state.nowPlaying) return fail('而家冇歌播緊', 'Nothing is playing');
    snapshot('stop');
    finishCurrent();
    state.playState = 'stopped';
    position = { uid: null, time: 0, duration: 0 };
    toast(`⏹ ${by || '有人'} 停唱咗，撳 ▶ 繼續`, `⏹ ${who(by)} stopped the music, tap ▶ to resume`, { undo: true });
    broadcast();
  });

  on('toggle', () => {
    if (state.playState === 'playing') state.playState = 'paused';
    else if (state.playState === 'paused') state.playState = 'playing';
    else if (state.playState === 'stopped' || state.playState === 'idle') {
      advance();
      if (!state.nowPlaying) state.playState = 'idle'; // 歌單空 → 自動播歌（如果開咗）
      if (!state.nowPlaying && !state.autoplay) return fail('歌單係空嘅，先點歌啦', 'The queue is empty, add a song first');
    }
    broadcast();
  });

  on('undo', ({ undoId }) => {
    if (!lastUndo || lastUndo.id !== undoId || Date.now() > lastUndo.expires) return fail('太遲喇，復原唔到', 'Too late to undo');
    if (lastUndo.label === 'remove') {
      const { item, index } = lastUndo.removed;
      if (!state.queue.some((q) => q.videoId === item.videoId)) state.queue.splice(Math.min(index, state.queue.length), 0, item);
      lastUndo = null;
      toast('↩ 已復原', '↩ Undone');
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
    toast('↩ 已復原', '↩ Undone');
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
    const whyEn = code === 101 || code === 150 || code === 153 ? 'YouTube doesn’t allow embedding' : code === 100 ? 'video deleted' : `error ${code}`;
    const title = state.nowPlaying.title;
    advance();
    toast(`⚠ 〈${short(title)}〉播唔到（${why}），請揀第二個版本`, `⚠ “${short(title)}” can’t play (${whyEn}). Try another version`);
    broadcast();
  });

  on('tv:progress', ({ uid, time, duration, playing }) => {
    if (!state.nowPlaying || state.nowPlaying.uid !== uid) return;
    position = { uid, time: Number(time) || 0, duration: Number(duration) || 0 };
    state.nowPlaying.lastTime = position.time;
    if (playing && !state.nowPlaying.auto && !state.nowPlaying.counted && position.time >= COUNT_AFTER_SEC) {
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

function openTv(fullscreen) {
  const url = `http://localhost:${PORT}/tv`;
  const browser = findBrowser();
  if (!browser) {
    console.log(`搵唔到 Brave / Chrome，請自己用瀏覽器開：${url}`);
    const cmd = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['open', [url]];
    spawn(cmd[0], cmd[1], { detached: true, stdio: 'ignore' }).unref();
    return;
  }
  // 用獨立 profile：唔會同你平時開住嘅 Brave 撞，自動播放設定先會生效
  // --app：冇網址列、冇分頁嘅獨立視窗；全螢幕喺電視頁撳 F／⛶ 掣／double-click 切換
  const args = [
    `--user-data-dir=${path.join(ROOT, '.browser-profile')}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required',
    `--app=${url}`,
    fullscreen ? '--start-fullscreen' : '--start-maximized',
  ];
  spawn(browser, args, { detached: true, stdio: 'ignore' }).unref();
  console.log(`已開 ${path.basename(browser)}（${fullscreen ? '全螢幕，撳 F11 返視窗' : '視窗，撳 F 或者 double-click 轉全螢幕'}）`);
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
  if (arg) openTv(arg === '--open=fullscreen');
  maybeAutoplay();
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`\n  Port ${PORT} 已經被佔用，可能 KTV 已經開緊？\n`);
  else console.error(e);
  process.exitCode = 1;
});
