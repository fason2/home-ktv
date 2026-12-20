// 手機點歌頁
const socket = io();
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let state = { nowPlaying: null, queue: [], history: [], playState: 'idle' };
let results = [];
let rankData = null;
let rankKind = 'tonight';
let myName = localStorage.getItem('ktvName') || '';

// ---------- 名 ----------
const dlg = $('nameDlg');
if (!myName) dlg.showModal();
dlg.addEventListener('close', () => {
  myName = $('nameInput').value.trim() || '無名氏';
  localStorage.setItem('ktvName', myName);
});
dlg.addEventListener('cancel', (e) => e.preventDefault());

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
  if (res.ok) toast(next ? '⚡ 已插隊，下一首就到你' : res.position ? `✓ 已點歌，排第 ${res.position}` : '✓ 而家即刻播');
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
  $('results').innerHTML = '<div class="loading">搜尋緊…</div>';
  try {
    const r = await fetch(`/api/search?q=${encodeURIComponent(q)}&ktv=${$('ktvOnly').checked ? 1 : 0}`);
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    results = j.results;
    renderResults();
  } catch (err) {
    $('results').innerHTML = `<div class="empty">${esc(err.message || '搜尋失敗')}</div>`;
  }
});

function inQueue(videoId) {
  if (state.nowPlaying?.videoId === videoId) return '播緊';
  const i = state.queue.findIndex((q) => q.videoId === videoId);
  return i >= 0 ? `已點（第 ${i + 1}）` : null;
}

function songRow(v, { extra = '', showAdd = true } = {}) {
  const status = inQueue(v.videoId);
  const btns = !showAdd
    ? ''
    : status
      ? `<button class="done" disabled>${status}</button>`
      : `<button class="main" data-add="${v.videoId}">點歌</button><button data-next="${v.videoId}">⚡ 插隊</button>`;
  return `<div class="item">
    <div class="thumb"><img loading="lazy" src="${esc(v.thumb)}" alt="">${v.duration ? `<span>${esc(v.duration)}</span>` : ''}</div>
    <div>
      <div class="title">${esc(v.title)}</div>
      <div class="meta">${extra || esc(v.channel)}</div>
      <div class="acts">${btns}</div>
    </div>
  </div>`;
}

function renderResults() {
  $('results').innerHTML = results.length
    ? results.map((v) => songRow(v)).join('')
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

// ---------- 歌單 ----------
function renderQueue() {
  const q = state.queue;
  $('qCount').textContent = q.length || '';
  $('queue').innerHTML = q.length
    ? q.map((s, i) => `<div class="item compact">
        <div class="num">${i + 1}</div>
        <div>
          <div class="title">${esc(s.title)}</div>
          <div class="meta">🎤 ${esc(s.by)}${s.duration ? ` · ${esc(s.duration)}` : ''}</div>
          <div class="acts">
            ${i > 0 ? `<button data-move="top" data-uid="${s.uid}">⚡ 插隊</button>` : ''}
            <button data-move="up" data-uid="${s.uid}" ${i === 0 ? 'disabled' : ''}>↑</button>
            <button data-move="down" data-uid="${s.uid}" ${i === q.length - 1 ? 'disabled' : ''}>↓</button>
            <button class="warn" data-remove="${s.uid}">✕ 刪除</button>
          </div>
        </div>
      </div>`).join('')
    : '<div class="empty">歌單係空嘅<br>去「搜尋」點歌啦 🎶</div>';
}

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
}
function renderRank() {
  if (!rankData) return;
  const list = rankData[rankKind];
  $('rank').innerHTML = list.length
    ? list.map((s, i) => songRow(s, { extra: `${i < 3 ? ['🥇', '🥈', '🥉'][i] : `#${i + 1}`} · 唱咗 ${s.count} 次` })).join('')
    : `<div class="empty">${rankKind === 'tonight' ? '今晚仲未有人唱完歌' : '未有紀錄'}<br>（每首唱過 30 秒先計）</div>`;
}
socket.on('statsChanged', () => { if ($('tab-rank').classList.contains('active')) loadRank(); else rankData = null; });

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
    ? `🎤 ${np.by}${ps === 'paused' ? ' · ⏸ 暫停中' : ''}`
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
  if (results.length) renderResults();
  if (rankData) renderRank();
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
