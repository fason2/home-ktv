// 手機點歌頁
const socket = io();
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let state = { nowPlaying: null, queue: [], history: [], playState: 'idle', random: false };
let results = [];
let searched = false;      // 未搜尋／清咗搜尋 → 顯示熱門歌
const blocked = {};        // videoId → 播唔到嘅原因
let rankData = null;
let rankKind = 'tonight';
// ---------- 名：記喺部手機度 ----------
// 三重保險：localStorage、cookie（唔理 port）、server 記住呢部手機（device id／IP）
const getCookie = (k) => decodeURIComponent((document.cookie.match(new RegExp(`(?:^|; )${k}=([^;]*)`)) || [])[1] || '');
const setCookie = (k, v) => { document.cookie = `${k}=${encodeURIComponent(v)}; max-age=31536000; path=/; SameSite=Lax`; };
const store = {
  get(k) { try { return localStorage.getItem(k) || getCookie(k); } catch { return getCookie(k); } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} setCookie(k, v); },
};

let deviceId = store.get('ktvDevice');
if (!/^[a-z0-9]{8,40}$/i.test(deviceId)) deviceId = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
store.set('ktvDevice', deviceId);

let myName = store.get('ktvName');
const dlg = $('nameDlg');

function saveName(name) {
  myName = name;
  store.set('ktvName', name);
  $('meName').textContent = name;
  fetch('/api/me', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device: deviceId, name }) }).catch(() => {});
}

function askName(rename = false) {
  $('nameTitle').textContent = rename ? '✎ 改名' : '🎤 你叫咩名？';
  $('nameInput').value = rename ? myName : '';
  $('nameCancel').hidden = !rename;
  $('nameSave').textContent = rename ? '儲存' : '開始點歌';
  dlg.showModal();
}

$('nameForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('nameInput').value.trim();
  if (!name) return;
  const renamed = myName && myName !== name;
  saveName(name);
  dlg.close();
  if (renamed) toast(`✓ 改咗名做「${name}」`);
});
$('nameCancel').addEventListener('click', () => dlg.close());
dlg.addEventListener('cancel', (e) => { if (!myName) e.preventDefault(); }); // 第一次一定要打名
$('btnRename').addEventListener('click', () => askName(true));

if (myName) saveName(myName); // 同步返去 server／cookie
else {
  // 呢部手機之前喺呢度打過名？（例如 scan app 嘅瀏覽器冇記低）
  fetch(`/api/me?device=${deviceId}`).then((r) => r.json()).then(({ name }) => {
    if (name) { saveName(name); toast(`👋 歡迎返嚟，${name}`); } else askName();
  }).catch(() => askName());
}

// ---------- 分頁 ----------
document.querySelectorAll('.tabs button').forEach((b) =>
  b.addEventListener('click', () => {
    document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('active', x === b));
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === `tab-${b.dataset.tab}`));
    if (b.dataset.tab === 'rank') loadRank();
    window.scrollTo({ top: 0 });
  })
);
document.querySelectorAll('.seg button').forEach((b) =>
  b.addEventListener('click', () => {
    rankKind = b.dataset.rank;
    document.querySelectorAll('.seg button').forEach((x) => x.classList.toggle('active', x === b));
    renderRank();
  })
);

// ---------- 指令 ----------
function send(event, payload = {}) {
  return new Promise((resolve) => {
    socket.timeout(8000).emit(event, { ...payload, by: myName }, (err, res) => {
      if (err) { toast('⚠ 連唔到 server，檢查吓 Wi-Fi'); return resolve({ ok: false }); }
      if (!res?.ok && res?.error) toast(`⚠ ${res.error}`);
      resolve(res || { ok: false });
    });
  });
}

async function addSong(video, next) {
  const res = await send('add', { video, next });
  if (res.blocked) { blocked[video.videoId] = res.blocked; renderResults(); renderRank(); renderHistory(); }
  if (res.ok) toast(next ? '⚡ 已插隊，下一首就到你' : res.random ? '✓ 已點歌（🎲 隨機模式）' : res.position ? `✓ 已點歌，排第 ${res.position}` : '✓ 而家即刻播');
}

$('btnToggle').addEventListener('click', () => send('toggle'));
$('btnSkip').addEventListener('click', () => {
  if (!state.nowPlaying) return toast('而家冇歌播緊');
  if (confirm(`確定切走〈${state.nowPlaying.title}〉？`)) send('skip');
});
$('btnStop').addEventListener('click', () => {
  if (!state.nowPlaying) return toast('而家冇歌播緊');
  if (confirm('確定停唱？（歌單會保留，撳 ▶ 可以繼續）')) send('stop');
});

// ---------- 搜尋 ----------
$('searchForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = $('q').value.trim();
  if (!q) return;
  $('q').blur();
  hideSuggest();
  searched = true;
  $('results').innerHTML = '<div class="loading">搜尋緊…</div>';
  try {
    const r = await fetch(`/api/search?q=${encodeURIComponent(q)}&ktv=${$('ktvOnly').checked ? 1 : 0}`);
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    results = j.results;
    noKtvNote = !!j.noKtv && results.length > 0;
    for (const v of results) if (v.blocked) blocked[v.videoId] = v.blocked;
    renderResults();
    checkPlayable(results);
  } catch (err) {
    $('results').innerHTML = `<div class="empty">${esc(err.message || '搜尋失敗')}</div>`;
  }
});

// 清空搜尋框 → 返去熱門歌
$('q').addEventListener('input', () => {
  if (!$('q').value.trim() && searched) { searched = false; results = []; renderResults(); }
});

// ---------- 搜尋建議 ----------
let suggestTimer;
let suggestSeq = 0;
function hideSuggest() { $('suggest').hidden = true; suggestSeq++; }
$('q').addEventListener('input', () => {
  clearTimeout(suggestTimer);
  const q = $('q').value.trim();
  if (!q || /^https?:/i.test(q)) return hideSuggest();
  const seq = ++suggestSeq;
  suggestTimer = setTimeout(async () => {
    const { suggestions } = await fetch(`/api/suggest?q=${encodeURIComponent(q)}`).then((r) => r.json()).catch(() => ({ suggestions: [] }));
    if (seq !== suggestSeq || document.activeElement !== $('q')) return; // 打咗新嘢或者已經搜尋咗
    $('suggest').innerHTML = suggestions.map((s) => `<li><button type="button" data-s="${esc(s)}">🔍 ${esc(s)}</button></li>`).join('');
    $('suggest').hidden = !suggestions.length;
  }, 180);
});
// 用 pointerdown：喺輸入框失去焦點之前就揀到
$('suggest').addEventListener('pointerdown', (e) => {
  const b = e.target.closest('[data-s]');
  if (!b) return;
  e.preventDefault();
  $('q').value = b.dataset.s;
  hideSuggest();
  $('searchForm').requestSubmit();
});
$('q').addEventListener('blur', () => setTimeout(hideSuggest, 150));

// 搜尋結果出咗之後，問 server 邊幾條播唔到，標出嚟
async function checkPlayable(list) {
  const ids = list.map((v) => v.videoId).filter((id) => !(id in blocked));
  if (!ids.length) return;
  try {
    const map = await fetch(`/api/playable?ids=${ids.join(',')}`).then((r) => r.json());
    let changed = false;
    for (const [id, reason] of Object.entries(map)) if (reason) { blocked[id] = reason; changed = true; }
    if (changed) renderResults();
  } catch {}
}

function inQueue(videoId) {
  if (state.nowPlaying?.videoId === videoId && !state.nowPlaying.auto) return '播緊';
  const i = state.queue.findIndex((q) => q.videoId === videoId);
  return i >= 0 ? (state.random ? '已點' : `已點（第 ${i + 1}）`) : null;
}

function songRow(v, { extra = '', showAdd = true } = {}) {
  const status = inQueue(v.videoId);
  const bad = blocked[v.videoId];
  const btns = !showAdd
    ? ''
    : status
      ? `<button class="done" disabled>${status}</button>`
      : bad
      ? `<button class="done" disabled>⚠ 播唔到</button>`
      : `<button class="main" data-add="${v.videoId}">點歌</button><button data-next="${v.videoId}">⚡ 插隊</button>`;
  return `<div class="item">
    <div class="thumb"><img loading="lazy" src="${esc(v.thumb)}" alt="">${v.duration ? `<span>${esc(v.duration)}</span>` : ''}</div>
    <div>
      <div class="title">${esc(v.title)}</div>
      <div class="meta">${extra || esc(v.channel)}</div>
      ${bad && !status ? `<div class="meta bad">⚠ ${esc(bad)}</div>` : ''}
      <div class="acts">${btns}</div>
    </div>
  </div>`;
}

let noKtvNote = false;
function renderResults() {
  if (!searched) return renderHot();
  $('results').innerHTML = results.length
    ? (noKtvNote ? '<div class="section-title"><small>搵唔到 KTV 版，以下係一般結果</small></div>' : '') + results.map((v) => songRow(v)).join('')
    : '<div class="empty">搵唔到，試吓第二啲字眼<br>或者喺 YouTube app 撳「分享 → 複製連結」再貼入嚟</div>';
}

// 點歌／插隊掣（搜尋、排行、已唱都用）
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-add],[data-next]');
  if (!b) return;
  const id = b.dataset.add || b.dataset.next;
  const pool = [...results, ...(rankData?.tonight || []), ...(rankData?.allTime || []), ...state.history];
  const v = pool.find((x) => x.videoId === id);
  if (v) { b.disabled = true; addSong(v, !!b.dataset.next); }
});

// 搜尋頁未打字時：熱門歌
function renderHot() {
  const list = (rankData?.allTime || []).slice(0, 20);
  $('results').innerHTML = list.length
    ? `<div class="section-title">🔥 熱門歌 <small>（最多人唱，一撳就點）</small></div>` +
      list.map((s, i) => songRow(s, { extra: `${i < 3 ? ['🥇', '🥈', '🥉'][i] : `#${i + 1}`} · 唱咗 ${s.count} 次` })).join('')
    : rankData
      ? '<div class="empty">打歌名或者歌手搜尋 🎶<br>唱多幾首，呢度就會出熱門歌</div>'
      : '';
}

// ---------- 歌單 ----------
function renderQueue() {
  const q = state.queue;
  const rnd = state.random;
  $('qCount').textContent = q.length || '';
  $('btnRandom').setAttribute('aria-pressed', String(rnd));
  $('randomHint').textContent = rnd ? '開：隨機揀下一首（插隊嘅歌照樣最先播）' : '關：跟歌單次序播';
  $('btnAutoplay').setAttribute('aria-pressed', String(!!state.autoplay));
  $('autoplayHint').textContent = state.autoplay ? '開：冇人點歌時隨機播，有人點歌即刻讓位' : '關：歌單播完就停';
  const mv = state.tvMode !== 'side';
  $('btnTvMode').setAttribute('aria-pressed', String(mv));
  $('tvModeHint').textContent = mv ? '開：全畫面 MV，頂部走馬燈顯示下一首' : '關：電視右邊顯示歌單同 QR code';
  $('queue').innerHTML = q.length
    ? q.map((s, i) => {
        // 隨機模式：插隊嘅歌標 ⚡，其他標 🎲，唔使上下移
        const mark = !rnd ? i + 1 : s.priority ? '⚡' : '🎲';
        const canMove = !rnd || s.priority;
        return `<div class="item compact">
        <div class="num">${mark}</div>
        <div>
          <div class="title">${esc(s.title)}</div>
          <div class="meta">🎤 ${esc(s.by)}${s.duration ? ` · ${esc(s.duration)}` : ''}</div>
          <div class="acts">
            ${i > 0 && !(rnd && s.priority) ? `<button data-move="top" data-uid="${s.uid}">⚡ 插隊</button>` : ''}
            ${canMove ? `<button data-move="up" data-uid="${s.uid}" ${i === 0 ? 'disabled' : ''}>↑</button>
            <button data-move="down" data-uid="${s.uid}" ${i === q.length - 1 ? 'disabled' : ''}>↓</button>` : ''}
            <button class="warn" data-remove="${s.uid}">✕ 刪除</button>
          </div>
        </div>
      </div>`;
      }).join('')
    : `<div class="empty">歌單係空嘅<br>${state.nowPlaying?.auto ? '而家自動播緊歌，你點歌會即刻播 🎶' : '去「搜尋」點歌啦 🎶'}</div>`;
}

$('btnRandom').addEventListener('click', () => send('random'));
$('btnAutoplay').addEventListener('click', () => send('autoplay'));
$('btnTvMode').addEventListener('click', () => send('tvMode', { mode: state.tvMode === 'side' ? 'mv' : 'side' }));

$('queue').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || b.disabled) return;
  if (b.dataset.move) send('move', { uid: b.dataset.uid, to: b.dataset.move });
  if (b.dataset.remove) send('remove', { uid: b.dataset.remove });
});

// ---------- 排行 ----------
async function loadRank() {
  if (!rankData) $('rank').innerHTML = '<div class="loading">載入緊…</div>';
  rankData = await fetch('/api/ranking').then((r) => r.json()).catch(() => ({ tonight: [], allTime: [] }));
  renderRank();
  if (!searched) renderHot();
}
function renderRank() {
  if (!rankData) return;
  const list = rankData[rankKind];
  $('rank').innerHTML = list.length
    ? list.map((s, i) => songRow(s, { extra: `${i < 3 ? ['🥇', '🥈', '🥉'][i] : `#${i + 1}`} · 唱咗 ${s.count} 次` })).join('')
    : `<div class="empty">${rankKind === 'tonight' ? '今晚仲未有人唱完歌' : '未有紀錄'}<br>（每首唱過 30 秒先計）</div>`;
}
socket.on('statsChanged', loadRank);
loadRank(); // 一開就載入，搜尋頁要用嚟顯示熱門歌

// ---------- 已唱 ----------
function renderHistory() {
  $('history').innerHTML = state.history.length
    ? state.history.map((s) => songRow(s, { extra: `🎤 ${esc(s.by)} · ${new Date(s.playedAt).toLocaleTimeString('zh-HK', { hour: '2-digit', minute: '2-digit' })}` })).join('')
        .replaceAll('>點歌<', '>🔁 重唱<')
    : '<div class="empty">仲未唱過歌</div>';
}

// ---------- 正在播 ----------
function renderNow() {
  const np = state.nowPlaying;
  const ps = state.playState;
  $('npTitle').textContent = np ? np.title : ps === 'stopped' ? '⏹ 已停唱' : '未有歌';
  $('npBy').textContent = np
    ? `${np.auto ? `${np.by} · 點歌會即刻播` : `🎤 ${np.by}`}${ps === 'paused' ? ' · ⏸ 暫停中' : ''}`
    : ps === 'stopped' && state.queue.length ? `仲有 ${state.queue.length} 首，撳 ▶ 繼續` : '';
  $('npThumb').src = np ? np.thumb : '';
  $('btnToggle').textContent = ps === 'playing' ? '⏸' : '▶';
  if (!np) $('npBar').style.width = '0';
}

socket.on('progress', (p) => {
  if (p.uid === state.nowPlaying?.uid && p.duration) $('npBar').style.width = `${(p.time / p.duration) * 100}%`;
});

socket.on('state', (s) => {
  state = s;
  renderNow();
  renderQueue();
  renderHistory();
  renderResults();
  if (rankData) renderRank();
});

// ---------- 彈幕 ----------
$('dmForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('dmText').value.trim();
  if (!text) return;
  const res = await send('danmaku', { text });
  if (res.ok) { $('dmText').value = ''; toast('💬 已送出，睇電視！', null, 1500); }
});

// ---------- Emoji ----------
$('reactBar').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  socket.emit('react', { emoji: b.textContent, by: myName });
  b.classList.remove('pop');
  void b.offsetWidth; // 重新觸發動畫
  b.classList.add('pop');
  navigator.vibrate?.(12);
});

// ---------- 通知 + 復原 ----------
let toastTimer;
function toast(msg, undoId = null, ms = 3000) {
  $('toastMsg').textContent = msg;
  $('toastUndo').hidden = !undoId;
  $('toastUndo').onclick = async () => {
    $('toast').hidden = true;
    await send('undo', { undoId });
  };
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('toast').hidden = true), ms);
}
socket.on('toast', ({ msg, undoId, ms }) => toast(msg, undoId, undoId ? ms : 3000));
socket.on('disconnect', () => toast('⚠ 斷咗線，重新連接緊…'));
socket.on('connect', () => { if (!$('toast').hidden && $('toastMsg').textContent.includes('斷咗線')) $('toast').hidden = true; });
