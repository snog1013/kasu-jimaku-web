// キャス字幕（スマホ版）
// data/library.json … 動画の一覧、data/subs/<id>.json … 字幕。Mac のアプリが「スマホに送る」で更新する。
'use strict';

const $ = (s) => document.querySelector(s);
const store = {
  get: (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

let library = [];
const subsCache = {};
let query = '';

// ---------- 共通 ----------

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function fmt(t) {
  t = Math.max(0, Math.floor(t || 0));
  const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = t % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}
function rateLabel(r) { return (+r.toFixed(2)).toString() + '×'; }
let toastTimer;
function toast(msg, ms = 4000) {
  const el = $('#toast');
  el.textContent = msg; el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

async function loadLibrary() {
  const res = await fetch(`data/library.json?t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(res.status);
  library = await res.json();
  library.sort((a, b) => (b.updated || '').localeCompare(a.updated || ''));
}

async function loadSubs(item) {
  const key = item.id + '@' + item.updated;
  if (subsCache[key]) return subsCache[key];
  const res = await fetch(`data/subs/${item.id}.json?v=${encodeURIComponent(item.updated || '')}`);
  if (!res.ok) throw new Error(res.status);
  const doc = await res.json();
  return (subsCache[key] = doc.segments || []);
}

// ---------- ライブラリ ----------

function matches(seg, q) {
  return seg.ko.toLowerCase().includes(q) || (seg.ja || '').toLowerCase().includes(q) || (seg.note || '').toLowerCase().includes(q);
}

function renderLibrary() {
  $('#count').textContent = library.length ? `${library.length}本` : '';
  const q = query.trim().toLowerCase();
  const rows = [];
  for (const item of library) {
    let hits = [];
    if (q) {
      const segs = subsCache[item.id + '@' + item.updated];
      hits = segs ? segs.filter((s) => matches(s, q)).slice(0, 3) : [];
      if (!item.title.toLowerCase().includes(q) && !hits.length) continue;
    }
    const pos = store.get('pos:' + item.id, 0);
    const prog = item.duration > 0 && pos > 5 ? Math.min(100, (pos / item.duration) * 100) : 0;
    const done = item.translatedCount >= item.lineCount;
    rows.push(`
      <div class="card">
        <a href="#/v/${esc(item.id)}" class="card-link" style="color:inherit;text-decoration:none">
          <div class="thumb">
            <img src="https://i.ytimg.com/vi/${esc(item.youtubeID)}/mqdefault.jpg" alt="" loading="lazy">
            ${item.duration ? `<span class="dur">${fmt(item.duration)}</span>` : ''}
            ${prog ? `<span class="prog" style="width:${prog}%"></span>` : ''}
          </div>
          <h3>${esc(item.title)}</h3>
          <div class="meta">
            <span class="badge ${done ? '' : 'part'}">${done ? `翻訳済み・${item.lineCount}行` : `翻訳 ${item.translatedCount}/${item.lineCount}`}</span>
          </div>
        </a>
        ${hits.map((s) => `
          <a class="hit" href="#/v/${esc(item.id)}/${s.id}" style="color:inherit;text-decoration:none">
            <span class="t">${fmt(s.start)}</span>${esc(s.ko)}
            ${s.ja ? `<span class="ja">${esc(s.ja)}</span>` : ''}
          </a>`).join('')}
      </div>`);
  }
  $('#cards').innerHTML = rows.join('');
  const msg = $('#lib-msg');
  if (!library.length) {
    msg.hidden = false;
    msg.innerHTML = 'まだ動画がありません。<br>Macの「キャス字幕」で、YouTubeのURLを設定した動画を右クリック →「スマホに送る」を選んでください。';
  } else if (!rows.length) {
    msg.hidden = false; msg.textContent = `「${query}」は見つかりませんでした`;
  } else msg.hidden = true;
}

let searchTimer;
$('#q').addEventListener('input', (e) => {
  query = e.target.value;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(async () => {
    if (query.trim()) await Promise.all(library.map((it) => loadSubs(it).catch(() => [])));
    renderLibrary();
  }, 200);
});

// ---------- 再生画面 ----------

const P = {
  item: null, segs: [], cur: -1, repeat: false, hideJa: store.get('hideJa', false), rate: store.get('rate', 1),
  yt: null, ready: false, apiReady: false, pendingOpen: null,
  // YouTube の時刻はとびとびなので、再生中は経過時間で補う
  base: 0, baseAt: 0, state: -1, guardUntil: 0, lastRaw: -1, ytRate: 1,
  lastSave: 0, userScrollAt: 0, revealed: false, startAt: 0, started: false,
};

function now() { return performance.now(); }
function est() { return P.state === 1 ? P.base + Math.min(1.5, ((now() - P.baseAt) / 1000) * P.ytRate) : P.base; }
function accept(raw) {
  if (now() < P.guardUntil && Math.abs(raw - P.base) > 1.0) return; // シーク直後の古い値は無視
  const e = est();
  P.base = P.state === 1 && raw < e && e - raw < 0.35 ? e : raw;
  P.baseAt = now();
}

window.onYouTubeIframeAPIReady = () => {
  P.apiReady = true;
  if (P.pendingOpen) { const a = P.pendingOpen; P.pendingOpen = null; createPlayer(...a); }
};

function createPlayer(videoId, start) {
  if (!P.apiReady) { P.pendingOpen = [videoId, start]; return; }
  if (P.yt) { try { P.yt.destroy(); } catch {} P.yt = null; }
  $('.video').innerHTML = '<div id="yt"></div>';
  P.ready = false; P.state = -1; P.base = start; P.baseAt = now(); P.lastRaw = -1;
  P.startAt = start; P.started = false; P.guardUntil = now() + 1e9;
  P.yt = new YT.Player('yt', {
    videoId, width: '100%', height: '100%',
    playerVars: { playsinline: 1, rel: 0, iv_load_policy: 3, fs: 1, start: Math.floor(start) },
    events: {
      onReady: () => { P.ready = true; setRate(P.rate, true); },
      onStateChange: (e) => {
        if (P.state === 1) { P.base = est(); P.baseAt = now(); }
        P.state = e.data;
        if (e.data === 1 && !P.started) {
          // 初回の再生：YouTube の開始位置は秒単位なので、ぴったりの位置に合わせ直す
          P.started = true;
          if (Math.abs(P.yt.getCurrentTime() - P.startAt) < 2) seek(P.startAt);
          else P.guardUntil = 0;
        }
        accept(P.yt.getCurrentTime());
        updatePlayIcon();
      },
      onPlaybackRateChange: (e) => { P.base = est(); P.baseAt = now(); P.ytRate = e.data; },
      onError: (e) => toast(({
        2: 'YouTubeのURLが正しくないようです',
        100: 'YouTubeの動画が見つかりません（非公開・削除されたかもしれません）',
        101: 'この動画は埋め込み再生が許可されていません（YouTube Studioで「埋め込みを許可」をオンに）',
        150: 'この動画は埋め込み再生が許可されていません（YouTube Studioで「埋め込みを許可」をオンに）',
      })[e.data] || `YouTubeの再生でエラーが起きました（${e.data}）`, 8000),
    },
  });
}

function seek(t) {
  t = Math.max(0, t);
  P.base = t; P.baseAt = now(); P.guardUntil = now() + 1500;
  if (!P.started) { P.startAt = t; P.guardUntil = now() + 1e9; }
  if (P.ready) P.yt.seekTo(t, true);
}
function play() { if (P.ready) P.yt.playVideo(); }
function togglePlay() {
  if (!P.ready) return;
  if (P.state === 1 || P.state === 3) P.yt.pauseVideo(); else P.yt.playVideo();
}
function jump(i) {
  if (i < 0 || i >= P.segs.length) return;
  P.cur = i;
  renderCurrent();
  seek(P.segs[i].start - 0.1);
  play();
}
function step(d) {
  const base = P.cur >= 0 ? P.cur : (d > 0 ? -1 : P.segs.length);
  jump(Math.min(Math.max(0, base + d), P.segs.length - 1));
}

function setRate(r, quiet) {
  r = Math.round(Math.min(1.5, Math.max(0.3, r)) * 20) / 20;
  P.rate = r; store.set('rate', r);
  $('#rate').textContent = rateLabel(r);
  if (!P.ready) return;
  P.yt.setPlaybackRate(r);
  setTimeout(() => {
    if (!P.ready || P.rate !== r) return;
    const got = P.yt.getPlaybackRate();
    if (Math.abs(got - r) > 0.001 && !quiet) toast(`YouTubeでは ${rateLabel(r)} にできず、${rateLabel(got)} で再生しています`);
  }, 600);
}

function updatePlayIcon() {
  const playing = P.state === 1 || P.state === 3;
  $('#play-icon').setAttribute('d', playing ? 'M7 5h3.5v14H7zM13.5 5H17v14h-3.5z' : 'M7 4.5v15L19.5 12z');
  $('#play').setAttribute('aria-label', playing ? '一時停止' : '再生');
}

function renderCurrent() {
  const s = P.segs[P.cur];
  const el = $('#now');
  P.revealed = false;
  if (!s) { el.innerHTML = `<div class="empty">${P.segs.length ? '▶ で再生、または下の行をタップ' : (P.item && P.loading ? '字幕を読み込み中…' : 'まだ字幕がありません')}</div>`; }
  else {
    el.innerHTML = `<div class="ko">${esc(s.ko)}</div>` +
      (P.hideJa ? '<button class="reveal">日本語を見る</button>'
        : (s.ja ? `<div class="ja">${esc(s.ja)}</div>` : '') + (s.note ? `<div class="note">${esc(s.note)}</div>` : ''));
  }
  document.querySelectorAll('#lines li.active').forEach((li) => li.classList.remove('active'));
  const li = document.querySelector(`#lines li[data-i="${P.cur}"]`);
  if (li) {
    li.classList.add('active');
    if (now() - P.userScrollAt > 4000) li.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
}
$('#now').addEventListener('click', (e) => {
  if (!e.target.classList.contains('reveal')) return;
  const s = P.segs[P.cur];
  e.target.outerHTML = (s.ja ? `<div class="ja">${esc(s.ja)}</div>` : '') + (s.note ? `<div class="note">${esc(s.note)}</div>` : '');
});

function renderLines() {
  $('#lines').innerHTML = P.segs.map((s, i) => `
    <li data-i="${i}">
      <span class="t">${fmt(s.start)}</span>
      <div><div class="ko">${esc(s.ko)}</div>
        <div class="ja">${s.ja ? esc(s.ja) : '（未翻訳）'}</div>
        ${s.note ? `<div class="note">${esc(s.note)}</div>` : ''}</div>
    </li>`).join('');
}
$('#lines').addEventListener('click', (e) => {
  const li = e.target.closest('li');
  if (li) { P.userScrollAt = 0; jump(+li.dataset.i); }
});
['touchstart', 'wheel'].forEach((ev) => $('#lines').addEventListener(ev, () => { P.userScrollAt = now(); }, { passive: true }));

function tick() {
  if (!P.item || !P.ready) return;
  const raw = P.yt.getCurrentTime();
  if (raw !== P.lastRaw) { P.lastRaw = raw; accept(raw); }
  const t = est();
  if (P.repeat && P.segs[P.cur]) {
    const s = P.segs[P.cur];
    if (t >= s.end + 0.15 || t < s.start - 1.0) seek(s.start - 0.1);
  } else if (P.started) {
    let i = -1;
    for (let k = P.segs.length - 1; k >= 0; k--) if (P.segs[k].start <= t + 0.15) { i = k; break; }
    if (i !== P.cur) { P.cur = i; renderCurrent(); }
  }
  if (now() - P.lastSave > 5000 && P.state === 1) { P.lastSave = now(); store.set('pos:' + P.item.id, t); }
}
setInterval(tick, 50);

async function openItem(id, segId) {
  const item = library.find((x) => x.id === id);
  if (!item) { location.hash = ''; return; }
  $('#library').hidden = true; $('#player').hidden = false;
  document.body.classList.toggle('hideja', P.hideJa);
  $('#hideja').setAttribute('aria-pressed', P.hideJa);
  $('#rate').textContent = rateLabel(P.rate);
  $('#p-title').textContent = item.title;
  document.title = item.title;
  P.item = item; P.segs = []; P.cur = -1; P.repeat = false;
  $('#repeat').setAttribute('aria-pressed', 'false');
  P.loading = true;
  $('#lines').innerHTML = ''; renderCurrent();
  try { P.segs = await loadSubs(item); } catch { toast('字幕を読み込めませんでした。電波のよいところで開き直してください'); }
  P.loading = false;
  if (P.item !== item) return;  // 読み込み中に戻った
  renderLines(); renderCurrent();
  let start = 0;
  const seg = segId != null ? P.segs.find((s) => s.id === segId) : null;
  if (seg) start = Math.max(0, seg.start - 0.1);
  else {
    const pos = store.get('pos:' + item.id, 0);
    if (pos > 5 && (!item.duration || pos < item.duration - 5)) start = pos - 2;
  }
  createPlayer(item.youtubeID, start);
  if (seg) { P.cur = P.segs.indexOf(seg); renderCurrent(); }
}

function closePlayer() {
  if (P.item && P.ready) store.set('pos:' + P.item.id, est());
  if (P.yt) { try { P.yt.destroy(); } catch {} P.yt = null; }
  P.item = null; P.ready = false;
  $('#player').hidden = true; $('#library').hidden = false;
  document.title = 'キャス字幕';
  renderLibrary();
}

$('#back').addEventListener('click', () => { if (history.length > 1 && location.hash) history.back(); else location.hash = ''; });
$('#play').addEventListener('click', togglePlay);
$('#prev').addEventListener('click', () => step(-1));
$('#next').addEventListener('click', () => step(1));
$('#repeat').addEventListener('click', () => {
  if (!P.repeat && P.cur < 0) return toast('リピートしたい行を再生してから押してください', 2500);
  P.repeat = !P.repeat;
  $('#repeat').setAttribute('aria-pressed', P.repeat);
  if (P.repeat) { seek(P.segs[P.cur].start - 0.1); play(); }
});
$('#slower').addEventListener('click', () => setRate(P.rate - 0.05));
$('#faster').addEventListener('click', () => setRate(P.rate + 0.05));
$('#hideja').addEventListener('click', () => {
  P.hideJa = !P.hideJa; store.set('hideJa', P.hideJa);
  document.body.classList.toggle('hideja', P.hideJa);
  $('#hideja').setAttribute('aria-pressed', P.hideJa);
  renderCurrent();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden && P.item && P.ready) store.set('pos:' + P.item.id, est());
});

// ---------- 画面の切り替え（#/v/<id>/<行ID>） ----------

function route() {
  const m = location.hash.match(/^#\/v\/([^/]+)(?:\/(\d+))?/);
  if (m) openItem(decodeURIComponent(m[1]), m[2] != null ? +m[2] : null);
  else closePlayer();
}
window.addEventListener('hashchange', route);

(async () => {
  try { await loadLibrary(); }
  catch { $('#lib-msg').hidden = false; $('#lib-msg').textContent = '一覧を読み込めませんでした。電波のよいところで開き直してください'; return; }
  renderLibrary();
  route();
})();
