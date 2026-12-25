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

// ---------- 語言 ----------
// 預設中文，撳「EN」轉英文；同個名一樣記喺部手機同 server
let lang = store.get('ktvLang') === 'en' ? 'en' : 'zh';
const t = (key, vars = {}) => (I18N[lang][key] ?? I18N.zh[key] ?? key).replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
const tServer = (s) => (lang === 'en' && I18N.server[s]) || s;             // server 傳嚟嘅固定字
const pick = (zh, en) => (lang === 'en' && en) || zh;                       // server 同時俾咗中英文
const artistName = (n) => (lang === 'en' && I18N.artists[n]) || n;

function applyLang() {
  document.documentElement.lang = lang === 'en' ? 'en' : 'zh-HK';
  document.title = t('title');
  document.querySelectorAll('[data-i18n]').forEach((el) => (el.textContent = t(el.dataset.i18n)));
  document.querySelectorAll('[data-i18n-ph]').forEach((el) => (el.placeholder = t(el.dataset.i18nPh)));
  document.querySelectorAll('[data-i18n-aria]').forEach((el) => el.setAttribute('aria-label', t(el.dataset.i18nAria)));
}
function setLang(next) {
  lang = next === 'en' ? 'en' : 'zh';
  store.set('ktvLang', lang);
  if (myName) saveName(myName); // server 都記埋語言
  applyLang();
  nameDlgText();
  $('toast').hidden = true;
  renderNow();
  renderQueue();
  renderHistory();
  renderResults();
  renderRank();
  if (!$('sfxPanel').hidden) loadSfx();
}
document.querySelectorAll('.lang-btn').forEach((b) => b.addEventListener('click', () => setLang(lang === 'en' ? 'zh' : 'en')));
applyLang();

let myName = store.get('ktvName');
const dlg = $('nameDlg');

function saveName(name) {
  myName = name;
  store.set('ktvName', name);
  $('meName').textContent = name;
  fetch('/api/me', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device: deviceId, name, lang }) }).catch(() => {});
}

let renaming = false;
function nameDlgText() {
  $('nameTitle').textContent = t(renaming ? 'renameTitle' : 'nameTitle');
  $('nameSave').textContent = t(renaming ? 'save' : 'nameStart');
}
function askName(rename = false) {
  renaming = rename;
  nameDlgText();
  $('nameInput').value = rename ? myName : '';
  $('nameCancel').hidden = !rename;
  dlg.showModal();
}

$('nameForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('nameInput').value.trim();
  if (!name) return;
  const renamed = myName && myName !== name;
  saveName(name);
  dlg.close();
  if (renamed) toast(t('renamed', { name }));
});
$('nameCancel').addEventListener('click', () => dlg.close());
dlg.addEventListener('cancel', (e) => { if (!myName) e.preventDefault(); }); // 第一次一定要打名
$('btnRename').addEventListener('click', () => askName(true));

if (myName) saveName(myName); // 同步返去 server／cookie
else {
  // 呢部手機之前喺呢度打過名？（例如 scan app 嘅瀏覽器冇記低）
  fetch(`/api/me?device=${deviceId}`).then((r) => r.json()).then(({ name, lang: savedLang }) => {
    if (name) {
      const wanted = store.get('ktvLang') || savedLang; // 呢部機自己揀過嘅語言優先
      myName = name;
      $('meName').textContent = name;
      setLang(wanted);
      toast(t('welcomeBack', { name }));
    } else askName();
  }).catch(() => askName());
}

// ---------- 分頁 ----------
const tabScroll = {};
document.querySelectorAll('.tabs button').forEach((b) =>
  b.addEventListener('click', () => {
    // 每個分頁記住碌到邊，返嚟唔使由頭碌過
    const prev = document.querySelector('.tabs button.active')?.dataset.tab;
    if (prev) tabScroll[prev] = window.scrollY;
    document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('active', x === b));
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === `tab-${b.dataset.tab}`));
    if (b.dataset.tab === 'rank') loadRank();
    window.scrollTo({ top: tabScroll[b.dataset.tab] || 0 });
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
      if (err) { toast(t('offline')); return resolve({ ok: false }); }
      if (!res?.ok && res?.error) toast(`⚠ ${pick(res.error, res.errorEn)}`);
      resolve(res || { ok: false });
    });
  });
}

async function addSong(video, next) {
  const res = await send('add', { video, next });
  if (res.blocked) { blocked[video.videoId] = res.blocked; renderResults(); renderRank(); renderHistory(); }
  if (res.ok) toast(next ? t('addedNext') : res.random ? t('addedRandom') : res.position ? t('addedPos', { n: res.position }) : t('addedNow'));
}

$('btnToggle').addEventListener('click', () => send('toggle'));
$('btnSkip').addEventListener('click', () => {
  if (!state.nowPlaying) return toast(t('nothingPlaying'));
  if (confirm(t('confirmSkip', { title: state.nowPlaying.title }))) send('skip');
});
$('btnStop').addEventListener('click', () => {
  if (!state.nowPlaying) return toast(t('nothingPlaying'));
  if (confirm(t('confirmStop'))) send('stop');
});

// ---------- 搜尋（碌到底自動載入更多；結果會記住） ----------
// search：而家顯示緊嘅搜尋。ktv = 實際有冇加「KTV」（搵唔到 KTV 版會變 false）
let search = { q: '', ktv: true, artist: false, page: 0, hasMore: false, loading: false, noKtv: false, error: '' };
const searchMemo = new Map(); // 「搜尋字|ktv」→ 已經載入咗嘅結果，再搜即刻出
const memoKey = (q, ktv) => `${q}|${ktv ? 1 : 0}`;

function saveSearch() {
  if (search.q) searchMemo.set(memoKey(search.q, search.ktvAsked), { ...search, results: [...results] });
  try {
    sessionStorage.setItem('ktvSearch', JSON.stringify(searched ? { ...search, loading: false, results } : null));
  } catch {}
}

async function fetchPage(page) {
  const r = await fetch(`/api/search?q=${encodeURIComponent(search.q)}&ktv=${search.ktv ? 1 : 0}&page=${page}`);
  const j = await r.json();
  if (!r.ok) throw Object.assign(new Error(j.error || I18N.zh.searchFail), { en: j.errorEn });
  return j;
}

async function runSearch(q, { artist = false } = {}) {
  q = q.trim();
  if (!q) return;
  $('q').value = q;
  $('q').blur();
  hideSuggest();
  searched = true;
  const ktvAsked = $('ktvOnly').checked;
  window.scrollTo({ top: 0 });

  // 之前搜過：即刻顯示
  const memo = searchMemo.get(memoKey(q, ktvAsked));
  if (memo) {
    search = { ...memo, artist, loading: false };
    results = [...memo.results];
    renderResults();
    saveSearch();
    return;
  }

  search = { q, ktv: ktvAsked, ktvAsked, artist, page: 0, hasMore: false, loading: true, noKtv: false, error: '' };
  results = [];
  $('results').innerHTML = '<div class="loading">' + t('searching') + '</div>';
  renderMore();
  const mine = search;
  try {
    const j = await fetchPage(0);
    if (search !== mine) return; // 期間搜咗第二樣
    if (j.noKtv) { search.ktv = false; search.noKtv = j.results.length > 0; }
    results = j.results;
    search.hasMore = !!j.hasMore;
    for (const v of results) if (v.blocked) blocked[v.videoId] = v.blocked;
    checkPlayable(results);
  } catch (err) {
    if (search !== mine) return;
    search.error = err.en || err instanceof TypeError ? { zh: err.en ? err.message : I18N.zh.offline, en: err.en || I18N.en.offline } : { zh: I18N.zh.searchFail, en: I18N.en.searchFail };
  }
  search.loading = false;
  renderResults();
  saveSearch();
}

async function loadMore() {
  if (!searched || search.loading || !search.hasMore || search.error) return;
  search.loading = true;
  renderMore();
  const mine = search;
  try {
    const j = await fetchPage(search.page + 1);
    if (search !== mine) return;
    search.page += 1;
    search.hasMore = !!j.hasMore;
    const have = new Set(results.map((v) => v.videoId));
    const fresh = j.results.filter((v) => !have.has(v.videoId));
    results.push(...fresh);
    checkPlayable(fresh);
  } catch {
    if (search !== mine) return;
    toast(t('loadMoreFail'));
  }
  search.loading = false;
  renderResults();
  saveSearch();
  keepFilling();
}

// 載完一頁之後，如果仲見到底（例如部機好高），就繼續載，直至填滿畫面
function keepFilling() {
  requestAnimationFrame(() => {
    if ($('tab-search').classList.contains('active') && $('more').getBoundingClientRect().top < innerHeight + 600) loadMore();
  });
}

// 碌到差唔多底就自動載入下一頁
new IntersectionObserver((entries) => {
  if (entries.some((en) => en.isIntersecting) && $('tab-search').classList.contains('active')) loadMore();
}, { rootMargin: '600px 0px' }).observe($('more'));

function renderMore() {
  const el = $('more');
  if (!searched || search.error || (!results.length && !search.loading)) { el.innerHTML = ''; return; }
  el.innerHTML = search.loading
    ? `<div class="loading">${t('loading')}</div>`
    : search.hasMore
      ? `<button id="btnMore" class="more-btn" type="button">${t('loadMore')}</button>`
      : `<div class="end">${t('end', { n: results.length })}</div>`;
}
$('more').addEventListener('click', (e) => { if (e.target.id === 'btnMore') loadMore(); });

$('searchForm').addEventListener('submit', (e) => {
  e.preventDefault();
  runSearch($('q').value);
});

function backToHome() {
  searched = false;
  results = [];
  search = { ...search, q: '', artist: false };
  $('q').value = '';
  renderResults();
  saveSearch();
}

// 清空搜尋框 → 返去歌手同熱門歌
$('q').addEventListener('input', () => {
  if (!$('q').value.trim() && searched) backToHome();
});

// 揀歌手
$('results').addEventListener('click', (e) => {
  const a = e.target.closest('[data-artist]');
  if (a) return runSearch(a.dataset.artist, { artist: true });
  if (e.target.closest('#backHome')) backToHome();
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
  if (state.nowPlaying?.videoId === videoId && !state.nowPlaying.auto) return t('playing');
  const i = state.queue.findIndex((q) => q.videoId === videoId);
  return i >= 0 ? (state.random ? t('queued') : t('queuedPos', { n: i + 1 })) : null;
}

function songRow(v, { extra = '', showAdd = true, addLabel = t('add') } = {}) {
  const status = inQueue(v.videoId);
  const bad = blocked[v.videoId];
  const btns = !showAdd
    ? ''
    : status
      ? `<button class="done" disabled>${status}</button>`
      : bad
      ? `<button class="done" disabled>${t('cantPlay')}</button>`
      : `<button class="main" data-add="${v.videoId}">${addLabel}</button><button data-next="${v.videoId}">${t('next')}</button>`;
  return `<div class="item">
    <div class="thumb"><img loading="lazy" src="${esc(v.thumb)}" alt="">${v.duration ? `<span>${esc(v.duration)}</span>` : ''}</div>
    <div>
      <div class="title">${esc(v.title)}</div>
      <div class="meta">${extra || esc(v.channel)}</div>
      ${bad && !status ? `<div class="meta bad">⚠ ${esc(tServer(bad))}</div>` : ''}
      <div class="acts">${btns}</div>
    </div>
  </div>`;
}

function renderResults() {
  renderMore();
  if (!searched) return renderHot();
  if (search.loading && !results.length) return;
  const head = search.artist
    ? `<div class="result-head"><button id="backHome" type="button">${t('backArtists')}</button><span>🎤 ${t(search.ktv ? 'artistKtv' : 'artistAll', { artist: `<b>${esc(artistName(search.q))}</b>` })}</span></div>`
    : '';
  $('results').innerHTML = search.error
    ? `<div class="empty">${esc(search.error[lang])}</div>`
    : results.length
      ? head + (search.noKtv ? `<div class="section-title"><small>${t('noKtv')}</small></div>` : '') + results.map((v) => songRow(v)).join('')
      : head + `<div class="empty">${t('noResults')}<br>${t('noResultsHint')}</div>`;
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

// ---------- 搜尋頁未打字時：歌手瀏覽 + 熱門歌 ----------
const sungText = (n) => t(n === 1 ? 'sungOnce' : 'sungTimes', { n });
let artistGroups = [];
fetch('/api/artists').then((r) => r.json()).then((j) => { artistGroups = j.groups || []; if (!searched) renderHot(); }).catch(() => {});

function renderHot() {
  const artists = artistGroups.length
    ? `<div class="section-title">${t('pickArtist')}</div>` +
      artistGroups.map((g) => `<div class="artist-group">
        <div class="ag-title">${esc(pick(g.group, g.groupEn))}</div>
        <div class="chips">${g.names.map((n) => `<button type="button" data-artist="${esc(n)}">${esc(artistName(n))}</button>`).join('')}</div>
      </div>`).join('')
    : '';
  const list = (rankData?.allTime || []).slice(0, 20);
  const hot = list.length
    ? `<div class="section-title">${t('hot')} <small>${t('hotHint')}</small></div>` +
      list.map((s, i) => songRow(s, { extra: `${i < 3 ? ['🥇', '🥈', '🥉'][i] : `#${i + 1}`} · ${sungText(s.count)}` })).join('')
    : rankData
      ? `<div class="empty small">${t('hotEmpty')}</div>`
      : '';
  $('results').innerHTML = artists + hot;
}

// 重新開頁面：還原上次嘅搜尋結果
try {
  const saved = JSON.parse(sessionStorage.getItem('ktvSearch') || 'null');
  if (saved?.q && Array.isArray(saved.results)) {
    search = { ...saved, loading: false };
    results = saved.results;
    searched = true;
    $('q').value = saved.q;
    searchMemo.set(memoKey(saved.q, saved.ktvAsked), { ...search, results: [...results] });
  }
} catch {}

// ---------- 歌單 ----------
function renderQueue() {
  const q = state.queue;
  const rnd = state.random;
  $('qCount').textContent = q.length || '';
  $('btnRandom').setAttribute('aria-pressed', String(rnd));
  $('randomHint').textContent = t(rnd ? 'randomOn' : 'randomOff');
  $('btnAutoplay').setAttribute('aria-pressed', String(!!state.autoplay));
  $('autoplayHint').textContent = t(state.autoplay ? 'autoplayOn' : 'autoplayOff');
  const mv = state.tvMode !== 'side';
  $('btnTvMode').setAttribute('aria-pressed', String(mv));
  $('tvModeHint').textContent = t(mv ? 'tvModeOn' : 'tvModeOff');
  $('queue').innerHTML = q.length
    ? q.map((s, i) => {
        // 隨機模式：插隊嘅歌標 ⚡，其他標 🎲，唔使上下移
        const mark = !rnd ? i + 1 : s.priority ? '⚡' : '🎲';
        const canMove = !rnd || s.priority;
        return `<div class="item compact">
        <div class="num">${mark}</div>
        <div>
          <div class="title">${esc(s.title)}</div>
          <div class="meta">🎤 ${esc(tServer(s.by))}${s.duration ? ` · ${esc(s.duration)}` : ''}</div>
          <div class="acts">
            ${i > 0 && !(rnd && s.priority) ? `<button data-move="top" data-uid="${s.uid}">${t('next')}</button>` : ''}
            ${canMove ? `<button data-move="up" data-uid="${s.uid}" ${i === 0 ? 'disabled' : ''}>↑</button>
            <button data-move="down" data-uid="${s.uid}" ${i === q.length - 1 ? 'disabled' : ''}>↓</button>` : ''}
            <button class="warn" data-remove="${s.uid}">${t('remove')}</button>
          </div>
        </div>
      </div>`;
      }).join('')
    : `<div class="empty">${t('queueEmpty')}<br>${t(state.nowPlaying?.auto ? 'queueEmptyAuto' : 'queueEmptyHint')}</div>`;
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
  if (!rankData) $('rank').innerHTML = `<div class="loading">${t('loading')}</div>`;
  rankData = await fetch('/api/ranking').then((r) => r.json()).catch(() => ({ tonight: [], allTime: [] }));
  renderRank();
  if (!searched) renderHot();
}
function renderRank() {
  if (!rankData) return;
  const list = rankData[rankKind];
  $('rank').innerHTML = list.length
    ? list.map((s, i) => songRow(s, { extra: `${i < 3 ? ['🥇', '🥈', '🥉'][i] : `#${i + 1}`} · ${sungText(s.count)}` })).join('')
    : `<div class="empty">${t(rankKind === 'tonight' ? 'rankEmptyTonight' : 'rankEmptyAll')}<br>${t('rankHint')}</div>`;
}
socket.on('statsChanged', loadRank);
loadRank(); // 一開就載入，搜尋頁要用嚟顯示熱門歌

// ---------- 已唱 ----------
function renderHistory() {
  $('history').innerHTML = state.history.length
    ? state.history.map((s) => songRow(s, { addLabel: t('again'), extra: `🎤 ${esc(tServer(s.by))} · ${new Date(s.playedAt).toLocaleTimeString(lang === 'en' ? 'en-HK' : 'zh-HK', { hour: '2-digit', minute: '2-digit' })}` })).join('')
    : `<div class="empty">${t('historyEmpty')}</div>`;
}

// ---------- 正在播 ----------
function renderNow() {
  const np = state.nowPlaying;
  const ps = state.playState;
  $('npTitle').textContent = np ? np.title : t(ps === 'stopped' ? 'stopped' : 'noSong');
  $('npBy').textContent = np
    ? `${np.auto ? t('autoNow') : `🎤 ${tServer(np.by)}`}${ps === 'paused' ? ` · ${t('paused')}` : ''}`
    : ps === 'stopped' && state.queue.length ? t('resumeHint', { n: state.queue.length }) : '';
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
  if (res.ok) { $('dmText').value = ''; toast(t('dmSent'), null, 1500); }
});

// ---------- 音效板 ----------
let sfxLoaded = false;
async function loadSfx() {
  try {
    const { list } = await fetch('/api/sfx').then((r) => r.json());
    $('sfxGrid').innerHTML = list.map((s) =>
      `<button type="button" data-sfx="${esc(s.id)}"><span class="e">${esc(s.emoji)}</span><span class="l">${esc(pick(s.label, s.en))}</span></button>`).join('');
    sfxLoaded = true;
  } catch {
    $('sfxGrid').innerHTML = `<div class="empty small">${t('sfxFail')}</div>`;
  }
}
function toggleSfx(open = $('sfxPanel').hidden) {
  $('sfxPanel').hidden = !open;
  $('btnSfx').setAttribute('aria-expanded', open);
  $('btnSfx').classList.toggle('on', open);
  if (open) loadSfx(); // 每次打開都攞過，sounds 資料夾加咗新聲都即刻見到
}
$('btnSfx').addEventListener('click', () => toggleSfx());
$('sfxClose').addEventListener('click', () => toggleSfx(false));

let sfxCooldown = null;
$('sfxGrid').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-sfx]');
  if (!b || $('sfxGrid').classList.contains('cool')) return;
  navigator.vibrate?.(15);
  b.classList.add('hit');
  setTimeout(() => b.classList.remove('hit'), 300);
  const res = await send('sfx', { id: b.dataset.sfx });
  if (!res.ok) return;
  // 3 秒冷卻，掣會變暗，底下條 bar 慢慢縮
  $('sfxGrid').classList.add('cool');
  clearTimeout(sfxCooldown);
  sfxCooldown = setTimeout(() => $('sfxGrid').classList.remove('cool'), 3000);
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
socket.on('toast', ({ msg, en, undoId, ms }) => toast(pick(msg, en), undoId, undoId ? ms : 3000));
socket.on('disconnect', () => toast(t('lost')));
socket.on('connect', () => { if (!$('toast').hidden && [I18N.zh.lost, I18N.en.lost].includes($('toastMsg').textContent)) $('toast').hidden = true; });
