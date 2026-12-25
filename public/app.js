const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

const state = {
  chats: [],
  messages: [],
  selected: new Set(),
  src: null,
  title: '',
  pendingChat: null,
  tab: 'jobs',
  clipOn: true,
  exportSeq: 0,
  exporting: 0,
  sync: { running: false, newSet: new Set(), newPending: 0, newPendingIds: [], applying: false, chatId: null, title: '', interval: 60, mode: 'notify', count: 200, maxSizeMB: 0 },
};

const opts = {
  dir: localStorage.getItem('tdl.dir') || '',
  threads: localStorage.getItem('tdl.threads') || '4',
  limit: localStorage.getItem('tdl.limit') || '2',
  delay: localStorage.getItem('tdl.delay') || '1s',
};

function fmtSize(n) {
  n = Number(n) || 0;
  if (n < 1024) return n + ' B';
  const u = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
  return n.toFixed(n >= 100 ? 0 : 1) + ' ' + u[i];
}

function fmtDate(ts) {
  if (!ts) return '未知时间';
  const d = new Date(ts * 1000);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return '今天';
  if (new Date(now.getTime() - 86400000).toDateString() === d.toDateString()) return '昨天';
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function fmtDur(s) {
  s = Number(s) || 0;
  if (!s) return '';
  return Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
}

function fmtTime(ts) {
  if (!ts) return '';
  const d = new Date(ts * 1000);
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

let toastEl = null, toastTimer = null;
function toast(msg) {
  if (!toastEl) {
    toastEl = document.createElement('div');
    toastEl.className = 'toast';
    document.body.appendChild(toastEl);
  }
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2800);
}

async function api(url, body) {
  const init = body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {};
  const r = await fetch(url, init);
  try { return await r.json(); } catch (e) { return { ok: false, error: 'bad response' }; }
}

async function loadStatus() {
  try {
    const s = await api('/api/status');
    $('#verLine').textContent = 'tdl ' + s.version + ' · 本机运行';
  } catch (e) {
    $('#verLine').textContent = '服务未响应';
  }
}

async function loadChats(force) {
  const box = $('#chatList');
  box.innerHTML = '<div class="side-empty">读取会话列表…（首次连接约 10～30 秒）</div>';
  const r = await api('/api/chats' + (force ? '?force=1' : ''));
  if (!r.ok) {
    // tdl 报错末尾「- xxx」才是真实原因，前面的 github.com/...(*Client).Run.func3 只是调用栈包装
    const rawErr = String(r.error || '').replace(/\s+/g, ' ').trim();
    const dashIdx = rawErr.lastIndexOf(' - ');
    const brief = (dashIdx >= 0 ? rawErr.slice(dashIdx + 3) : rawErr).slice(0, 120);
    box.innerHTML = '<div class="side-empty">读不到会话。<br>' + (brief ? ('原因：' + brief.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]))) + '<br>' : '多半是 tdl 未登录，或代理不通。<br>') + '<button id="sideLogin">在网页里登录</button></div>';
    const sb = $('#sideLogin');
    if (sb) sb.onclick = openLogin;
    toast(brief ? ('读会话失败：' + brief.slice(0, 60)) : '会话读取失败');
    return;
  }
  state.chats = r.chats || [];
  renderChats();
  // 会话能读出来就说明登录正常，清掉启动早期可能已显示的未登录警告
  if (state.chats.length) showLoggedInHint();
}

function renderChats() {
  const q = ($('#chatFilter').value || '').trim().toLowerCase();
  const list = state.chats.filter((c) => !q || c.title.toLowerCase().includes(q));
  const box = $('#chatList');
  if (!list.length) { box.innerHTML = '<div class="side-empty">没有匹配的会话</div>'; return; }
  box.innerHTML = '';
  list.forEach((c) => {
    const el = document.createElement('div');
    el.className = 'chat-item';
    el.dataset.id = String(c.id);
    el.innerHTML = '<div class="ci-title"></div><div class="ci-sub"></div>';
    el.querySelector('.ci-title').textContent = c.title;
    el.querySelector('.ci-sub').textContent = (c.kind || 'chat') + (c.username ? ' · @' + c.username : '') + ' · ' + c.id;
    el.onclick = () => selectChat(c, el);
    box.appendChild(el);
  });
}

function selectChat(c, el) {
  $$('.chat-item').forEach((n) => n.classList.remove('active'));
  if (el) el.classList.add('active');
  closeViewer();
  state.pendingChat = c;
  state.messages = [];
  state.selected.clear();
  $('#chatTitle').textContent = c.title;
  $('#chatMeta').textContent = '正在载入媒体清单…';
  $('#btnExport').disabled = false;
  const box = $('#stream');
  box.innerHTML = '<div class="empty"><div class="empty-title">正在载入…</div><div class="empty-sub"></div></div>';
  box.querySelector('.empty-sub').textContent = '读取「' + c.title + '」的媒体清单…';
  updateSelbar();
  doExport();
}

// 有些会话（历史消息极多或被限制）导出一条就要几秒，整个过程可能两三分钟。
// 没有反馈用户会以为卡死，所以把已等待秒数实时显示出来。
let exportTimer = null;
let exportT0 = 0;
let exportTitle = '';

function startExportClock(title) {
  stopExportClock();
  exportTitle = title || '会话';
  exportT0 = Date.now();
  const tick = () => {
    const s = Math.round((Date.now() - exportT0) / 1000);
    let msg = '正在读取「' + exportTitle + '」的媒体清单 · 已等待 ' + s + ' 秒';
    if (s >= 60) msg += '（该会话历史消息多，服务端返回慢，请再等等）';
    const meta = $('#chatMeta');
    if (meta) meta.textContent = msg;
    const sub = document.querySelector('#stream .empty-sub');
    if (sub && !state.messages.length) sub.textContent = msg;
  };
  tick();
  exportTimer = setInterval(tick, 1000);
}

function stopExportClock() {
  if (exportTimer) { clearInterval(exportTimer); exportTimer = null; }
}

// 计数器包一层：导出进行中时，自动刷新要避让，别跟手动导出互相覆盖
async function doExport(opt) {
  state.exporting = (state.exporting || 0) + 1;
  try { return await doExportInner(opt); }
  finally { state.exporting = Math.max(0, (state.exporting || 1) - 1); }
}

async function doExportInner(opt) {
  opt = opt || {};
  const c = opt.chat || state.pendingChat;
  if (!c) { toast('请先在左侧选一个会话，再点「载入消息」'); return { ok: false, error: '未选择会话' }; }
  if (opt.chat) state.pendingChat = c;
  // 会话切换竞态：快速连点两个会话时，先发的请求可能后返回并覆盖新内容
  const seq = ++state.exportSeq;
  const btn = $('#btnExport');
  btn.disabled = true;
  btn.textContent = opt.force ? '刷新中…' : '载入中…';
  startExportClock(c.title);
  const mode = $('#rangeSel').value;
  const body = { chatId: c.id, title: c.title };
  if (mode !== 'all') { body.mode = 'last'; body.count = Number(mode); }
  // 手动刷新 / 载入新内容：绕过服务端导出缓存，真正去 Telegram 拉最新清单
  if (opt.force) body.fresh = true;
  let r;
  try {
    r = await api('/api/export', body);
  } catch (e) {
    r = { ok: false, error: '请求失败：' + (e && e.message || e) };
  }
  if (seq !== state.exportSeq) return { ok: false, aborted: true };
  if (!r.ok) {
    stopExportClock();
    btn.disabled = false;
    btn.textContent = '载入消息';
    if (r.aborted) return { ok: false, aborted: true }; // 被更晚的会话切换顶掉，交给那次请求渲染
    toast('导出失败：' + (r.error || '').slice(0, 90));
    $('#chatMeta').textContent = '载入失败';
    const box = $('#stream');
    box.innerHTML = '<div class="empty"><div class="empty-title">载入失败</div><div class="empty-sub"></div></div>';
    box.querySelector('.empty-sub').textContent = String(r.error || '未知错误').slice(0, 300);
    return { ok: false, error: r.error || '导出失败' };
  }

  // 串流进程要连上 Telegram 才能出画面。等它就绪再渲染，
  // 否则图片会全部停在「预览不可用」的占位上，而且不会自己恢复。
  $('#btnExport').textContent = '启动预览…';
  const s = await api('/api/serve', { src: r.src }).catch(() => ({ ok: false }));
  if (seq !== state.exportSeq) return { ok: false, aborted: true };
  stopExportClock();
  btn.disabled = false;
  btn.textContent = '载入消息';
  if (!s.ok) toast('预览服务未启动：' + String(s.error || '').slice(0, 110));

  state.src = r.src;
  state.title = r.title;
  state.peer = String(c.id);
  applyMessages(r.messages, r.title, r.count);
  const stream = $('#stream');
  if (stream) stream.scrollTop = 0;
  return { ok: true, count: r.count, messages: r.messages, cached: !!r.cached };
}

function applyMessages(msgs, title, count) {
  state.messages = msgs || [];
  state.selected.clear();
  state.sync.newSet = new Set((state.sync.newPendingIds || []).map(String));
  $('#chatTitle').textContent = title || '会话';
  const vids = state.messages.filter((m) => m.kind === 'video').length;
  const imgs = state.messages.filter((m) => m.kind === 'image').length;
  const total = state.messages.reduce((a, m) => a + (m.size || 0), 0);
  $('#chatMeta').textContent = count + ' 条媒体 · 视频 ' + vids + ' · 图片 ' + imgs + ' · 合计 ' + fmtSize(total);
  renderStream();
  updateSelbar();
}

function renderStream() {
  const box = $('#stream');
  box.innerHTML = '';
  if (!state.messages.length) {
    box.innerHTML = '<div class="empty"><div class="empty-title">没有媒体</div><div class="empty-sub">该会话在所选范围内没有可下载的视频或图片。</div></div>';
    return;
  }
  let lastDay = '';
  const addDay = (m) => {
    const day = fmtDate(m.date);
    if (day === lastDay) return;
    lastDay = day;
    const d = document.createElement('div');
    d.className = 'date-div';
    d.innerHTML = '<span></span>';
    d.querySelector('span').textContent = day;
    box.appendChild(d);
  };
  // 同一相册（group 相同）的消息合并成一个气泡，按聊天里的相册网格展示
  for (let i = 0; i < state.messages.length;) {
    const m = state.messages[i];
    addDay(m);
    if (m.group && m.groupSize >= 2) {
      const ms = [m];
      let j = i + 1;
      while (j < state.messages.length && state.messages[j].group === m.group) { ms.push(state.messages[j]); j++; }
      box.appendChild(renderAlbum(ms));
      i = j;
    } else {
      box.appendChild(renderMsg(m));
      i++;
    }
  }
}

function mediaUrl(m) {
  const peer = m.dialogId || state.peer || '';
  return '/api/media?peer=' + encodeURIComponent(peer) + '&mid=' + encodeURIComponent(m.id);
}

function renderMsg(m) {
  const wrap = document.createElement('div');
  wrap.className = 'msg';

  const b = document.createElement('div');
  b.className = 'bubble';
  if (state.selected.has(m.id)) b.classList.add('selected');

  const media = document.createElement('div');
  media.className = 'card-media';

  if (m.kind === 'image') {
    media.classList.add('is-image');
    const img = document.createElement('img');
    img.loading = 'lazy';
    img.alt = m.name;
    img.src = mediaUrl(m);
    // 串流刚起、或刚好在取图时被别的请求抢占，都可能一次失败。
    // 无限不重试会让用户看到满屏「预览不可用」且无法自愈。
    let tries = 0;
    img.onerror = () => {
      if (tries < 2) {
        tries++;
        setTimeout(() => { img.src = mediaUrl(m) + '&r=' + Date.now(); }, 1200 * tries);
        return;
      }
      media.innerHTML = '<div class="ph">预览不可用 · 点击重试</div>';
      media.querySelector('.ph').style.cursor = 'pointer';
      media.querySelector('.ph').onclick = async (ev) => {
        ev.stopPropagation();
        const ph = media.querySelector('.ph');
        if (ph) ph.textContent = '重试中…';
        const rs = await api('/api/serve', { src: state.src }).catch(() => ({ ok: false }));
        if (rs && rs.ok) { tries = 0; img.src = mediaUrl(m) + '&r=' + Date.now(); media.prepend(img); ph && ph.remove(); }
        else if (ph) ph.textContent = '预览仍失败：' + String((rs && rs.error) || '服务未就绪').slice(0, 50);
      };
    };
    media.appendChild(img);
    addMediaHint(media, '点击放大');
    media.title = '点击查看大图';
    media.onclick = () => openStreamViewer(m);
  } else if (m.kind === 'video') {
    media.classList.add('is-video');
    const badge = document.createElement('div');
    badge.className = 'play-badge';
    badge.innerHTML = '<i>▶</i>';
    media.appendChild(badge);
    addMediaHint(media, '点击播放');
    media.title = '点击在大屏播放';
    media.onclick = () => openStreamViewer(m);
  }

  b.appendChild(media);

  // 聊天气泡里配文在媒体下方
  if (m.caption) {
    const cap = document.createElement('div');
    cap.className = 'caption';
    cap.textContent = m.caption;
    b.appendChild(cap);
  }

  const foot = document.createElement('div');
  foot.className = 'card-foot';
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = state.selected.has(m.id);
  cb.onchange = () => {
    if (cb.checked) state.selected.add(m.id);
    else state.selected.delete(m.id);
    b.classList.toggle('selected', cb.checked);
    updateSelbar();
  };
  const isNew = state.sync.newSet && state.sync.newSet.has(String(m.id));
  const tag = document.createElement('span');
  tag.className = 'kind-tag';
  tag.textContent = m.kind === 'video' ? '视频' : m.kind === 'image' ? '图片' : m.kind === 'audio' ? '音频' : '文件';
  const name = document.createElement('span');
  name.className = 'fname';
  name.textContent = m.name || '(无名)';
  name.title = m.name;
  const sz = document.createElement('span');
  sz.className = 'fsize';
  const meta = [];
  if (m.size) meta.push(fmtSize(m.size));
  if (m.duration) meta.push(fmtDur(m.duration));
  if (m.date) meta.push(fmtTime(m.date));
  sz.textContent = meta.join(' · ');

  foot.appendChild(cb);
  foot.appendChild(tag);
  if (isNew) {
    const nw = document.createElement('span');
    nw.className = 'newtag';
    nw.textContent = 'NEW';
    foot.appendChild(nw);
  }
  foot.appendChild(name);
  foot.appendChild(sz);

  const saveBtn = document.createElement('button');
  saveBtn.className = 'save-one';
  saveBtn.textContent = '存这份';
  saveBtn.title = '立即把这个文件下载到本地';
  saveBtn.onclick = (e) => {
    e.stopPropagation();
    saveOne(m);
  };
  foot.appendChild(saveBtn);

  b.appendChild(foot);

  wrap.appendChild(b);
  return wrap;
}

/* ---------- 相册（同一组消息合并为一个气泡，还原聊天里的网格） ---------- */
function renderAlbum(ms) {
  const wrap = document.createElement('div');
  wrap.className = 'msg';
  const b = document.createElement('div');
  b.className = 'bubble album-bubble';
  const ids = ms.map((m) => m.id);
  const allSel = ids.length > 0 && ids.every((id) => state.selected.has(id));
  if (allSel) b.classList.add('selected');

  const grid = document.createElement('div');
  const n = ms.length;
  grid.className = 'album-media count-' + (n === 2 ? '2' : n === 3 ? '3' : n === 4 ? '4' : n >= 7 ? 'lots' : 'many');
  ms.forEach((m) => grid.appendChild(buildAlbumTile(m)));
  b.appendChild(grid);

  const capText = ms.map((m) => m.caption).filter(Boolean).join('\n');
  if (capText) {
    const cap = document.createElement('div');
    cap.className = 'caption';
    cap.textContent = capText;
    b.appendChild(cap);
  }

  const foot = document.createElement('div');
  foot.className = 'card-foot';
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = allSel;
  cb.title = '选中整个相册';
  cb.onchange = () => {
    ids.forEach((id) => { if (cb.checked) state.selected.add(id); else state.selected.delete(id); });
    b.classList.toggle('selected', cb.checked);
    updateSelbar();
  };
  foot.appendChild(cb);

  const tag = document.createElement('span');
  tag.className = 'kind-tag';
  tag.textContent = '相册';
  foot.appendChild(tag);

  if (ms.some((m) => state.sync.newSet && state.sync.newSet.has(String(m.id)))) {
    const nw = document.createElement('span');
    nw.className = 'newtag';
    nw.textContent = 'NEW';
    foot.appendChild(nw);
  }

  const vids = ms.filter((m) => m.kind === 'video').length;
  const imgs = ms.filter((m) => m.kind === 'image').length;
  const total = ms.reduce((a, m) => a + (m.size || 0), 0);
  const sum = document.createElement('span');
  sum.className = 'fname album-summary';
  const parts = [n + ' 项'];
  if (vids) parts.push(vids + ' 视频');
  if (imgs) parts.push(imgs + ' 图片');
  if (n - vids - imgs > 0) parts.push((n - vids - imgs) + ' 文件');
  if (total) parts.push(fmtSize(total));
  if (ms[0].date) parts.push(fmtTime(ms[0].date));
  sum.textContent = parts.join(' · ');
  sum.title = ms.map((m) => m.name || '').join('\n');
  foot.appendChild(sum);

  const saveBtn = document.createElement('button');
  saveBtn.className = 'save-one';
  saveBtn.textContent = '存这组';
  saveBtn.title = '一次下载这个相册里的 ' + n + ' 个文件';
  saveBtn.onclick = (e) => {
    e.stopPropagation();
    saveMany(ms, saveBtn);
  };
  foot.appendChild(saveBtn);

  b.appendChild(foot);
  wrap.appendChild(b);
  return wrap;
}

function buildAlbumTile(m) {
  const t = document.createElement('div');
  const cls = m.kind === 'video' ? 'is-video' : m.kind === 'image' ? 'is-image' : 'is-file';
  t.className = 'tile ' + cls;
  t.title = (m.kind === 'video' ? '点击播放：' : '点击查看：') + (m.name || '');
  if (m.kind === 'image') {
    const img = document.createElement('img');
    img.loading = 'lazy';
    img.alt = m.name || '';
    img.src = mediaUrl(m);
    let tries = 0;
    img.onerror = () => {
      if (tries < 2) {
        tries++;
        setTimeout(() => { img.src = mediaUrl(m) + '&r=' + Date.now(); }, 1200 * tries);
        return;
      }
      t.classList.add('broken');
      t.innerHTML = '<span class="tile-ph">预览不可用 · 点击重试</span>';
      const ph = t.querySelector('.tile-ph');
      ph.style.cursor = 'pointer';
      ph.onclick = async (ev) => {
        ev.stopPropagation();
        ph.textContent = '重试中…';
        const rs = await api('/api/serve', { src: state.src }).catch(() => ({ ok: false }));
        if (rs && rs.ok) { tries = 0; t.classList.remove('broken'); t.innerHTML = ''; img.src = mediaUrl(m) + '&r=' + Date.now(); t.prepend(img); }
        else ph.textContent = '预览仍失败';
      };
    };
    t.appendChild(img);
  } else {
    const ic = document.createElement('div');
    ic.className = 'tile-play';
    ic.textContent = m.kind === 'video' ? '▶' : m.kind === 'audio' ? '♪' : '▤';
    t.appendChild(ic);
    if (m.duration) {
      const dur = document.createElement('span');
      dur.className = 'tile-dur';
      dur.textContent = fmtDur(m.duration);
      t.appendChild(dur);
    }
  }
  t.onclick = () => openStreamViewer(m);
  return t;
}

async function saveMany(ms, btn) {
  const label = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '正在加入…'; }
  let r;
  try {
    r = await api('/api/download', {
      src: state.src,
      ids: ms.map((m) => m.id),
      dir: opts.dir,
      threads: opts.threads,
      limit: opts.limit,
      delay: opts.delay,
      title: '相册 · ' + ms.length + ' 项',
    });
  } catch (e) {
    r = { ok: false, error: String(e && e.message || e) };
  }
  if (!r.ok) {
    if (btn) { btn.disabled = false; btn.textContent = label; }
    toast('启动失败：' + (r.error || ''));
    return;
  }
  if (btn) {
    btn.textContent = '已加入下载 ✓';
    btn.title = '已进入右侧「下载队列」，完成后可在「已下载」查看';
    setTimeout(() => { btn.disabled = false; btn.textContent = label; btn.title = '一次下载这个相册里的全部文件'; }, 2200);
  }
  toast('已加入下载队列：相册 ' + ms.length + ' 项（进度见右侧）');
  switchTab('jobs');
  startPolling();
}

async function saveOne(m, btn) {
  const label = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '正在加入…'; }
  let r;
  try {
    r = await api('/api/download', {
      src: state.src,
      ids: [m.id],
      dir: opts.dir,
      threads: opts.threads,
      limit: opts.limit,
      delay: opts.delay,
      title: '单条 · ' + (m.name || m.id),
    });
  } catch (e) {
    r = { ok: false, error: String(e && e.message || e) };
  }
  if (!r.ok) {
    if (btn) { btn.disabled = false; btn.textContent = label; }
    toast('启动失败：' + (r.error || ''));
    return;
  }
  if (btn) {
    btn.textContent = '已加入下载 ✓';
    btn.title = '已进入右侧「下载队列」，完成后可在「已下载」查看';
    setTimeout(() => { btn.disabled = false; btn.textContent = label; btn.title = '立即把这个文件下载到本地'; }, 2200);
  }
  toast('已加入下载队列：' + (m.name || m.id) + '（进度见右侧）');
  switchTab('jobs');
  startPolling();
}

function updateSelbar() {
  const bar = $('#selbar');
  if (!state.messages.length) { bar.classList.add('hidden'); return; }
  bar.classList.remove('hidden');
  $('#selCount').textContent = state.selected.size;
  const total = state.messages.filter((m) => state.selected.has(m.id)).reduce((a, m) => a + (m.size || 0), 0);
  $('#selSize').textContent = fmtSize(total);
  $('#btnDownload').disabled = state.selected.size === 0;
}

async function doDownload() {
  if (!state.selected.size) return;
  const ids = [...state.selected];
  $('#btnDownload').disabled = true;
  const r = await api('/api/download', {
    src: state.src,
    ids,
    dir: opts.dir,
    threads: opts.threads,
    limit: opts.limit,
    delay: opts.delay,
    title: state.title,
  });
  $('#btnDownload').disabled = false;
  if (!r.ok) { toast('下载启动失败：' + (r.error || '')); return; }
  toast('已启动：' + ids.length + ' 项 · ' + fmtSize(r.total) + ' → ' + r.dir);
  switchTab('jobs');
  startPolling();
}

function startPolling() {
  if (state.polling) return;
  const tick = async () => {
    try {
      const r = await api('/api/jobs');
      renderJobs(r.jobs || []);
      if (state.tab === 'lib') await loadLibrary(true);
    } catch (e) {}
  };
  tick();
  state.polling = setInterval(tick, 800);
}

const jobEls = new Map();

function buildJobEl(j) {
  const el = document.createElement('div');
  el.className = 'job';
  el.dataset.id = j.id;
  el.innerHTML =
    '<div class="job-top"><span class="job-name"></span><span class="job-pct"></span></div>' +
    '<div class="bar"><i style="width:0%"></i></div>' +
    '<div class="job-sub"><span class="st"></span><span class="job-act"></span></div>';
  el.querySelector('.job-name').textContent = j.name;
  return el;
}

function updateJobEl(el, j) {
  const pct = Math.max(0, Math.min(100, Number(j.pct) || 0));
  el.querySelector('.job-pct').textContent = Math.round(pct) + '%';
  const bar = el.querySelector('.bar');
  bar.classList.toggle('done', j.state === 'finished');
  bar.querySelector('i').style.width = (j.state === 'finished' ? 100 : pct) + '%';

  const st = el.querySelector('.st');
  if (j.state === 'queued') {
    st.textContent = '排队中 · 等待前一个任务结束';
  } else if (j.state === 'running') {
    const parts = [];
    if (j.count) parts.push('已完成 ' + (j.doneCount || 0) + '/' + j.count + ' 项');
    if (j.speed > 0) parts.push(fmtSize(j.speed) + '/s');
    else if ((j.waitSec || 0) >= 20) parts.push('等待数据响应 ' + j.waitSec + 's');
    else parts.push('连接中…');
    if (j.got > 0) parts.push('已下 ' + fmtSize(j.got));
    st.textContent = parts.join(' · ');
    st.title = j.cur ? '当前：「' + j.cur + '」文件' : '';
  } else if (j.state === 'finished') {
    st.textContent = '已完成' + (j.added ? ' · 新增 ' + j.added + ' 个文件' : '') + (j.elapsed ? ' · ' + j.elapsed + ' 秒' : '');
  } else if (j.state === 'failed') {
    const why = j.err || (j.tail ? j.tail.slice(-60) : '') || '链接过期或无权限';
    st.textContent = '失败 · ' + why;
    st.title = (j.err || '') + (j.tail ? '\n' + j.tail : '');
  } else {
    st.textContent = '已停止 · 可续传' + (j.got ? ' · 已下 ' + fmtSize(j.got) : '');
  }

  if (el.dataset.act !== j.state) {
    el.dataset.act = j.state;
    const act = el.querySelector('.job-act');
    act.innerHTML = '';
    if (j.state === 'running' || j.state === 'queued') {
      const b = document.createElement('button');
      b.className = 'stop';
      b.textContent = '停止';
      b.onclick = async () => { await api('/api/jobs/stop', { jobId: j.id }); toast('已停止，可续传'); };
      act.appendChild(b);
    } else if (j.state === 'stopped' || j.state === 'failed') {
      const rb = document.createElement('button');
      rb.className = 'stop';
      rb.textContent = j.state === 'stopped' ? '续传' : '重试';
      rb.onclick = async () => {
        rb.disabled = true;
        const r = await api('/api/jobs/resume', { jobId: j.id });
        rb.disabled = false;
        if (!r || !r.ok) { toast((r && r.error) || '操作失败'); return; }
        toast(r.requeued ? '已重新加入下载队列' : (j.state === 'stopped' ? '已继续下载（自动跳过已下文件）' : '已重新发起下载'));
      };
      act.appendChild(rb);
    }
  }
}

function renderJobs(jobs) {
  const box = $('#jobs');
  if (!jobs.length) {
    if (box.dataset.empty !== '1') {
      box.innerHTML = '<div class="q-empty">暂无任务</div>';
      box.dataset.empty = '1';
      jobEls.clear();
    }
    return;
  }
  if (box.dataset.empty === '1') { box.innerHTML = ''; box.dataset.empty = ''; }
  const list = jobs.slice().reverse(); // 新任务显示在最上面
  const seen = new Set();
  list.forEach((j) => {
    seen.add(j.id);
    let el = jobEls.get(j.id);
    if (!el) { el = buildJobEl(j); jobEls.set(j.id, el); }
    updateJobEl(el, j);
    box.appendChild(el); // 复用节点，append 只调整顺序，不重建 DOM
  });
  for (const [id, el] of [...jobEls]) {
    if (!seen.has(id)) { el.remove(); jobEls.delete(id); }
  }
  $('#qFoot').textContent = '保存目录：' + ((jobs[jobs.length - 1] && jobs[jobs.length - 1].dir) || opts.dir);
}

async function loadLibrary(silent) {
  const r = await api('/api/library');
  if (!r.ok) return;
  const stat = '已下载 ' + r.total + ' 项 · ' + fmtSize(r.bytes);
  $('#libStat').textContent = r.missing ? stat + ' · ' + r.missing + ' 个已删除' : stat;
  $('#libStat').title = r.missing ? '其中有 ' + r.missing + ' 个文件已不在原位置（被移动或删除）' : '';
  $('#btnLibPrune').classList.toggle('hidden', !r.missing);
  state.libItems = r.items || [];
  const box = $('#libList');
  if (!r.items.length) {
    box.dataset.filled = '';
    box.dataset.sig = '';
    if (!silent || !box.dataset.filled) box.innerHTML = '<div class="q-empty">还没有下载过的文件</div>';
    return;
  }
  box.dataset.filled = '1';
  // missing 也进签名，文件被拷走/删掉后轮询能立刻把那一行切成划线态
  const sig = r.items.map((x) => x.path + (x.missing ? '!' : '')).join('|');
  if (silent && box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  box.innerHTML = '';
  r.items.forEach((it) => box.appendChild(renderLibRow(it)));
}

function renderLibRow(it) {
  const gone = !!it.missing;
  const el = document.createElement('div');
  el.className = 'lib-row' + (gone ? ' missing' : '');
  const thumb = document.createElement('div');
  thumb.className = 'lib-thumb ' + (it.kind === 'image' ? 'is-img' : '');
  if (gone) {
    thumb.textContent = '—';
  } else if (it.kind === 'image') {
    const img = document.createElement('img');
    img.loading = 'lazy';
    img.src = '/api/library/file?path=' + encodeURIComponent(it.path);
    img.onerror = () => { thumb.textContent = 'IMG'; };
    thumb.appendChild(img);
  } else {
    thumb.textContent = it.kind === 'video' ? '▶' : it.kind === 'audio' ? '♪' : '·';
  }
  if (gone) {
    el.title = '文件已被移动或删除：' + it.path;
    thumb.title = el.title;
    thumb.onclick = () => toast('文件已被移动或删除，无法预览');
  } else {
    thumb.onclick = () => openLibraryViewer(it);
  }

  const body = document.createElement('div');
  body.className = 'lib-body';
  body.innerHTML = '<div class="lib-name"></div><div class="lib-sub"></div>';
  const nameEl = body.querySelector('.lib-name');
  nameEl.textContent = it.name;
  nameEl.title = gone ? '文件已被移动或删除' : it.name;
  const subEl = body.querySelector('.lib-sub');
  if (gone) {
    subEl.innerHTML = '<span class="gone-tag">已删除</span> 文件被移动或移除';
    subEl.title = '点右上角「扫描目录」可按当前位置重新扫描，或从记录中清理掉';
    body.onclick = () => toast('文件已被移动或删除，无法预览');
  } else {
    subEl.textContent = fmtSize(it.size) + ' · ' + new Date(it.mtime).toLocaleDateString('zh-CN');
    body.onclick = () => openLibraryViewer(it);
  }

  el.appendChild(thumb);
  el.appendChild(body);
  if (!gone) {
    const btn = document.createElement('button');
    btn.className = 'icon mini more';
    btn.textContent = '⋯';
    btn.title = '更多操作';
    btn.onclick = (e) => {
      e.stopPropagation();
      openRowMenu(btn, it);
    };
    el.appendChild(btn);
  }
  return el;
}

/* 已下载条目右上角「⋯」的弹出菜单 */
let rowMenuEl = null;
function closeRowMenu() {
  if (rowMenuEl) { rowMenuEl.remove(); rowMenuEl = null; }
}
function openRowMenu(btn, it) {
  closeRowMenu();
  const m = document.createElement('div');
  m.className = 'ctx-menu';
  const items = [
    ['在文件夹中显示', async () => {
      const r = await api('/api/library/reveal', { path: it.path });
      if (r && r.ok) toast('已在资源管理器中定位该文件');
      else toast((r && r.error) || '文件已被移动或删除');
    }],
    ['复制文件路径', async () => {
      try { await navigator.clipboard.writeText(it.path); toast('已复制文件路径'); }
      catch (e) { toast(it.path); }
    }],
    ['从列表移除', async () => {
      const r = await api('/api/library/remove', { path: it.path });
      if (r && r.ok) { toast('已从列表移除（磁盘文件未删除）'); loadLibrary(false); }
    }],
  ];
  items.forEach(([label, fn]) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.onclick = (ev) => { ev.stopPropagation(); closeRowMenu(); fn(); };
    m.appendChild(b);
  });
  document.body.appendChild(m);
  const r = btn.getBoundingClientRect();
  const mw = m.offsetWidth || 150, mh = m.offsetHeight || 100;
  m.style.left = Math.max(8, Math.min(r.right - mw, window.innerWidth - mw - 8)) + 'px';
  m.style.top = (r.bottom + 4 + mh > window.innerHeight - 8 ? Math.max(8, r.top - mh - 4) : r.bottom + 4) + 'px';
  rowMenuEl = m;
  setTimeout(() => {
    const off = (ev) => {
      if (rowMenuEl && !rowMenuEl.contains(ev.target)) {
        closeRowMenu();
        document.removeEventListener('pointerdown', off, true);
      }
    };
    const onKey = (ev) => { if (ev.key === 'Escape') { closeRowMenu(); document.removeEventListener('keydown', onKey); } };
    document.addEventListener('pointerdown', off, true);
    document.addEventListener('keydown', onKey);
  }, 0);
}

/* ---------- 媒体预览台（图片缩放/平移、视频大屏播放、左右切换） ---------- */
const V = {
  el: null, body: null, list: [], idx: 0,
  kind: '', zoom: 1, tx: 0, ty: 0,
  img: null, video: null, drag: null, seq: 0,
};

function addMediaHint(media, text) {
  const h = document.createElement('span');
  h.className = 'media-hint';
  h.textContent = text;
  media.appendChild(h);
}

function streamItems() {
  return state.messages
    .filter((m) => m.kind === 'image' || m.kind === 'video' || m.kind === 'audio')
    .map((m) => ({
      id: m.id,
      kind: m.kind,
      name: m.name || '(无名)',
      size: m.size || 0,
      date: m.date || 0,
      duration: m.duration || 0,
      caption: m.caption || '',
      url: mediaUrl(m),
      save: (btn) => saveOne(m, btn),
    }));
}

function libraryItems() {
  return (state.libItems || []).filter((it) => !it.missing).map((it) => ({
    id: it.path,
    kind: it.kind,
    name: it.name || '(无名)',
    size: it.size || 0,
    date: Math.round((it.mtime || 0) / 1000),
    duration: 0,
    caption: '',
    url: '/api/library/file?path=' + encodeURIComponent(it.path),
    note: '',
    reveal: () => api('/api/library/reveal', { path: it.path }),
  }));
}

function openStreamViewer(m) {
  const list = streamItems();
  const idx = list.findIndex((x) => String(x.id) === String(m.id));
  if (idx >= 0) openViewer(list, idx);
}

function openLibraryViewer(it) {
  const list = libraryItems();
  const idx = list.findIndex((x) => String(x.id) === String(it.path));
  if (idx >= 0) openViewer(list, idx);
}

function ensureViewer() {
  if (V.el) return;
  V.el = $('#viewer');
  V.body = $('#vBody');
  $('#vClose').onclick = closeViewer;
  $('#vPrev').onclick = () => navigateViewer(-1);
  $('#vNext').onclick = () => navigateViewer(1);
  $('#vZoomIn').onclick = () => setZoom(V.zoom * 1.25);
  $('#vZoomOut').onclick = () => setZoom(V.zoom / 1.25);
  $('#vZoomVal').onclick = () => resetZoom();
  $('#vFit').onclick = () => resetZoom();

  // 点空白处关闭（点图片/视频本身不关）
  $('#vStage').addEventListener('click', (e) => {
    if (e.target === V.body || e.target === $('#vStage')) closeViewer();
  });

  V.body.addEventListener('wheel', onViewerWheel, { passive: false });
  V.body.addEventListener('dblclick', (e) => {
    if (!V.img) return;
    if (V.zoom > 1.02) resetZoom();
    else setZoom(Math.min(8, Math.max(1, actualScale())), e.clientX, e.clientY);
  });
  V.body.addEventListener('pointerdown', onViewerDown);
  window.addEventListener('pointermove', onViewerMove);
  window.addEventListener('pointerup', onViewerUp);
  window.addEventListener('pointercancel', onViewerUp);
  window.addEventListener('keydown', onViewerKey);
  window.addEventListener('resize', () => {
    if (V.el && !V.el.classList.contains('hidden') && V.img) { clampPan(); applyViewerTransform(); }
  });
}

function openViewer(list, idx) {
  ensureViewer();
  if (!list.length) return;
  V.list = list;
  V.idx = Math.max(0, Math.min(list.length - 1, idx));
  V.el.classList.remove('hidden');
  document.body.classList.add('v-open');
  showViewerItem();
}

function cleanupViewerMedia() {
  if (V.video) {
    try { V.video.pause(); } catch (e) {}
    try { V.video.removeAttribute('src'); V.video.load(); } catch (e) {}
  }
  V.video = null;
  V.img = null;
  V.drag = null;
  if (V.body) V.body.classList.remove('zoomed', 'dragging');
}

function closeViewer() {
  if (!V.el) return;
  V.seq++;
  cleanupViewerMedia();
  V.el.classList.add('hidden');
  document.body.classList.remove('v-open');
  V.body.innerHTML = '';
  V.list = [];
}

function navigateViewer(d) {
  if (V.list.length < 2) return;
  V.idx = (V.idx + d + V.list.length) % V.list.length;
  showViewerItem();
}

function prefetchNeighbors() {
  const n = V.list.length;
  if (n < 2) return;
  for (const d of [1, -1]) {
    const it = V.list[(V.idx + d + n) % n];
    if (it && it.kind === 'image') { const im = new Image(); im.src = it.url; }
  }
}

function updateViewerChrome(it) {
  const KN = { image: '图片', video: '视频', audio: '音频', file: '文件' };
  $('#vKind').textContent = KN[it.kind] || '文件';
  $('#vName').textContent = it.name;
  $('#vName').title = it.name;
  const meta = [];
  if (it.size) meta.push(fmtSize(it.size));
  if (it.duration) meta.push(fmtDur(it.duration));
  if (it.date) meta.push(fmtDate(it.date));
  if (it.caption) meta.push('「' + it.caption.replace(/\s+/g, ' ').slice(0, 40) + '」');
  $('#vSub').textContent = meta.join(' · ');

  const multi = V.list.length > 1;
  $('#vCount').textContent = multi ? (V.idx + 1) + ' / ' + V.list.length : '';
  $('#vPrev').classList.toggle('hidden', !multi);
  $('#vNext').classList.toggle('hidden', !multi);

  $('#vZoomTools').style.display = it.kind === 'image' ? '' : 'none';
  $('#vSave').classList.toggle('hidden', !it.save);
  $('#vReveal').classList.toggle('hidden', !it.reveal);
  $('#vSave').onclick = () => { if (it.save) it.save($('#vSave')); };
  $('#vReveal').onclick = () => { if (it.reveal) it.reveal(); };

  let hint = '← → 切换 · Esc 关闭';
  if (it.kind === 'image') hint = '滚轮缩放 · 按住拖动平移 · 双击在「适应 / 1:1」间切换 · ← → 切换 · Esc 关闭';
  else if (it.kind === 'video') hint = '空格 播放 / 暂停 · ← → 切换 · Esc 关闭';
  $('#vFoot').textContent = multi ? hint : hint.replace('← → 切换 · ', '');
}

function showViewerItem() {
  const it = V.list[V.idx];
  if (!it) return;
  const seq = ++V.seq;
  cleanupViewerMedia();
  V.zoom = 1; V.tx = 0; V.ty = 0;
  V.kind = it.kind;
  updateViewerChrome(it);
  const body = V.body;
  body.innerHTML = '';

  if (it.kind === 'image') {
    const ph = document.createElement('div');
    ph.className = 'v-msg';
    ph.innerHTML = '<span class="v-spin"></span>载入图片…';
    body.appendChild(ph);

    const img = new Image();
    img.className = 'v-img';
    img.alt = it.name;
    img.draggable = false;
    let tries = 0;
    img.onload = () => {
      if (V.seq !== seq) return;
      if (ph.parentNode) ph.replaceWith(img);
      V.img = img;
      resetZoom();
      prefetchNeighbors();
    };
    img.onerror = () => {
      if (V.seq !== seq) return;
      if (tries < 2) {
        tries++;
        setTimeout(() => {
          if (V.seq === seq) img.src = it.url + (it.url.includes('?') ? '&' : '?') + 'r=' + Date.now();
        }, 1000 * tries);
        return;
      }
      if (ph.parentNode) {
        ph.className = 'v-msg err';
        ph.innerHTML = '图片取不到，可能已过期或串流尚未就绪。';
        const btn = document.createElement('button');
        btn.textContent = '重试';
        btn.onclick = (e) => { e.stopPropagation(); showViewerItem(); };
        ph.appendChild(btn);
      }
    };
    img.src = it.url;
  } else if (it.kind === 'video') {
    if (it.note) {
      const ph = document.createElement('div');
      ph.className = 'v-msg';
      ph.textContent = it.note;
      body.appendChild(ph);
      return;
    }
    const ph = document.createElement('div');
    ph.className = 'v-msg';
    ph.innerHTML = '<span class="v-spin"></span>正在连接视频流…';
    body.appendChild(ph);

    const v = document.createElement('video');
    v.className = 'v-video';
    v.controls = true;
    v.autoplay = true;
    v.playsInline = true;
    v.preload = 'auto';
    v.src = it.url;
    v.style.display = 'none';
    body.appendChild(v);
    V.video = v;

    let ready = false;
    const show = () => {
      if (V.seq !== seq || ready) return;
      ready = true;
      v.style.display = '';
      if (ph.parentNode) ph.remove();
    };
    v.addEventListener('loadeddata', show);
    v.addEventListener('playing', show);
    v.addEventListener('error', () => {
      if (V.seq !== seq) return;
      v.style.display = 'none';
      if (ph.parentNode) {
        ph.className = 'v-msg err';
        ph.innerHTML = '视频流取不到：链接可能已过期（定时删除）或串流还没准备好。';
        const btn = document.createElement('button');
        btn.textContent = '重试';
        btn.onclick = (e) => { e.stopPropagation(); showViewerItem(); };
        ph.appendChild(btn);
      }
    });
    const p = v.play();
    if (p && p.catch) p.catch(() => {}); // 自动播放被拦时，用原生控件点播放即可
  } else if (it.kind === 'audio') {
    const a = document.createElement('audio');
    a.className = 'v-audio';
    a.controls = true;
    a.autoplay = true;
    a.src = it.url;
    body.appendChild(a);
    V.video = a; // 复用暂停/卸源逻辑
  } else {
    const ph = document.createElement('div');
    ph.className = 'v-msg';
    ph.textContent = '这种类型暂不支持在界面里预览，请在文件夹中打开。';
    body.appendChild(ph);
  }
}

function applyViewerTransform() {
  if (!V.img) return;
  V.img.style.transform =
    'translate(' + V.tx.toFixed(1) + 'px,' + V.ty.toFixed(1) + 'px) scale(' + V.zoom.toFixed(4) + ')';
  V.body.classList.toggle('zoomed', V.zoom > 1.001);
  const z = $('#vZoomVal');
  if (z) z.textContent = Math.round(V.zoom * 100) + '%';
}

function resetZoom() {
  V.zoom = 1; V.tx = 0; V.ty = 0;
  applyViewerTransform();
}

function actualScale() {
  // 让图片按原始像素 1:1 显示所需的缩放倍数（相对「适应窗口」的 100%）
  if (!V.img || !V.img.clientWidth || !V.img.naturalWidth) return 1;
  return V.img.naturalWidth / V.img.clientWidth;
}

function clampPan() {
  if (!V.img) return;
  const stage = $('#vStage');
  const sw = stage ? stage.clientWidth : 0;
  const sh = stage ? stage.clientHeight : 0;
  const vw = V.img.clientWidth * V.zoom;
  const vh = V.img.clientHeight * V.zoom;
  // 放大后允许拖动，但至少留 48px 在画面内，防止把图拖丢
  const limX = vw <= sw ? 0 : Math.max(0, (vw + sw) / 2 - 48);
  const limY = vh <= sh ? 0 : Math.max(0, (vh + sh) / 2 - 48);
  V.tx = Math.max(-limX, Math.min(limX, V.tx));
  V.ty = Math.max(-limY, Math.min(limY, V.ty));
}

function setZoom(nz, mx, my) {
  if (!V.img) return;
  nz = Math.min(8, Math.max(0.25, nz));
  if (Math.abs(nz - V.zoom) < 0.0005) return;
  if (mx != null && my != null) {
    // 以光标所在点为锚缩放：光标下面的像素保持不动
    const r = V.img.getBoundingClientRect();
    const vcx = r.left + r.width / 2;
    const vcy = r.top + r.height / 2;
    const k = 1 - nz / V.zoom;
    V.tx += (mx - vcx + V.tx) * k;
    V.ty += (my - vcy + V.ty) * k;
  }
  V.zoom = nz;
  clampPan();
  applyViewerTransform();
}

function onViewerWheel(e) {
  if (!V.img) return;
  e.preventDefault();
  setZoom(V.zoom * Math.exp(-e.deltaY * 0.0012), e.clientX, e.clientY);
}

function onViewerDown(e) {
  if (!V.img || V.zoom <= 1.001 || e.button !== 0) return;
  V.drag = { x: e.clientX, y: e.clientY, tx: V.tx, ty: V.ty };
  V.body.classList.add('dragging');
}

function onViewerMove(e) {
  if (!V.drag) return;
  V.tx = V.drag.tx + (e.clientX - V.drag.x);
  V.ty = V.drag.ty + (e.clientY - V.drag.y);
  clampPan();
  applyViewerTransform();
}

function onViewerUp() {
  if (!V.drag) return;
  V.drag = null;
  V.body.classList.remove('dragging');
}

function onViewerKey(e) {
  if (!V.el || V.el.classList.contains('hidden')) return;
  const k = e.key;
  if (k === 'Escape') { e.preventDefault(); closeViewer(); }
  else if (k === 'ArrowLeft') { e.preventDefault(); navigateViewer(-1); }
  else if (k === 'ArrowRight') { e.preventDefault(); navigateViewer(1); }
  else if ((k === '+' || k === '=') && V.img) { e.preventDefault(); setZoom(V.zoom * 1.25); }
  else if (k === '-' && V.img) { e.preventDefault(); setZoom(V.zoom / 1.25); }
  else if (k === '0' && V.img) { e.preventDefault(); resetZoom(); }
  else if (k === ' ' && V.video) {
    e.preventDefault();
    if (V.video.paused) { const p = V.video.play(); if (p && p.catch) p.catch(() => {}); }
    else V.video.pause();
  }
}

/* ---------- 从会话流 / 存档库打开预览已改为全屏预览台 ---------- */
function preview(it) {
  openLibraryViewer(it);
}

function switchTab(tab) {
  state.tab = tab;
  $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === tab));
  $('#paneJobs').classList.toggle('hidden', tab !== 'jobs');
  $('#paneLib').classList.toggle('hidden', tab !== 'lib');
  if (tab === 'lib') loadLibrary(false);
}

function showLoggedInHint() {
  LG.loggedIn = true;
  LG.hintKey = 'in';
  updateLoginEntry();
  $('#hintbar').innerHTML = '在这个界面里浏览，看到想留的点 <b>存这份</b>；怕来不及就开 <b>自动跟进</b>，按间隔自动查出新增并下载。';
  $('#hintbar').classList.remove('warn');
}

function escHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function showLoggedOutHint() {
  LG.loggedIn = false;
  updateLoginEntry();
  const proxy = LG.s && LG.s.proxy ? LG.s.proxy : '';
  const key = 'out|' + proxy;
  if (LG.hintKey === key && $('#hintbar').classList.contains('warn')) return;
  LG.hintKey = key;
  $('#hintbar').innerHTML = '当前未读到会话（登录态未确认），暂不能下载。当前连接设置：' + (proxy ? '代理 ' + escHtml(proxy) : '直连') + '；若已登录过仍出现此提示，多为代理协议/端口不通（如 HTTP 端口误填为 socks5://）。'
    + '点左下角「登录 tdl」在网页里登录（验证码模式，独立会话，不影响桌面版），或直接：'
    + '<button class="hint-login" id="hintLogin">打开登录</button>';
  $('#hintbar').classList.add('warn');
  const b = $('#hintLogin');
  if (b) b.onclick = openLogin;
}

async function loadWatch() {
  const r = await api('/api/watch');
  if (!r.ok) return;
  state.clipOn = r.on;
  $('#btnClip').classList.toggle('on', r.on);
  $('#clipLabel').textContent = '剪贴板捕获 ' + (r.on ? '开' : '关');
  if (!opts.dir && r.dir) $('#qFoot').textContent = '保存目录：' + r.dir;
  // 已经把会话列表读出来了，就说明登录没问题。
  // 登录探测会因串行排队超时而误报，不能凭它否掉一个能正常工作的会话。
  if (!r.logged && !state.chats.length) {
    showLoggedOutHint();
  } else {
    showLoggedInHint();
  }
}

/* ---------- 网页登录 / 代理设置 ---------- */
const LG = {
  open: false, s: null, loggedIn: false, polling: false,
  askKind: '', evKey: '', proxyLoaded: false, successHandled: false, flashErr: '', starting: false, hintKey: '',
};

const LG_ASK = {
  phone: {
    label: '手机号（含国家区号）', ph: '+12025550123', mode: 'tel',
    hint: '要带「+国家区号」的完整号码，例如 +12025550123（+1 为国家区号示例；粘贴带空格、横线也可以，会自动去掉）',
  },
  code: {
    label: '登录验证码', ph: 'Telegram 里收到的验证码', mode: 'numeric',
    hint: '验证码会发到你 Telegram 已登录的 App / 其他设备上，填完点发送',
  },
  password: {
    label: '两步验证密码（2FA）', ph: '两步验证密码', type: 'password', mode: '',
    hint: '只有账号设置过两步验证才会出现这一步',
  },
};

function fmtClock(t) {
  const d = new Date(t);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
}

function setProxyHint(text, cls) {
  const el = $('#lgProxyHint');
  if (!el) return;
  el.textContent = text;
  el.className = 'lg-proxy-hint' + (cls ? ' ' + cls : '');
}

function updateLoginEntry() {
  const btn = $('#btnLogin');
  if (!btn) return;
  const s = LG.s;
  const st = s ? s.state : 'idle';
  const busy = st === 'starting' || st === 'waiting' || st === 'verifying';
  btn.classList.toggle('busy', busy);
  btn.classList.toggle('on', !busy && LG.loggedIn);
  const txt = $('#loginEntryText');
  if (busy) txt.textContent = st === 'waiting' ? '登录中 · 等待输入' : '登录中…';
  else if (LG.loggedIn) txt.textContent = '已登录 · 点击重登或改代理';
  else txt.textContent = '登录 tdl';
  btn.title = busy
    ? '登录流程进行中，点击查看并继续填写'
    : (LG.loggedIn ? '已登录。点击可查看登录状态、重新登录或修改代理' : '在网页里登录 tdl（验证码模式），并设置代理');
}

function renderLogin(s) {
  if (!s) return;
  const st = s.state || 'idle';
  const pill = $('#lgPill');
  const pills = {
    idle: ['未登录', ''], starting: ['正在连接…', 'wait'], waiting: ['等待输入', 'wait'],
    verifying: ['正在验证…', 'wait'], success: ['已登录', 'ok'], failed: ['失败', 'err'], cancelled: ['已取消', ''],
  };
  let [ptxt, pcls] = pills[st] || pills.idle;
  if (s.loggedIn && (st === 'idle' || st === 'cancelled')) { ptxt = '已登录'; pcls = 'ok'; }
  pill.textContent = ptxt;
  pill.className = 'lg-pill' + (pcls ? ' ' + pcls : '');

  // 步骤条：已提交过的步骤标记 done，正在等待的步骤标记 active
  const done = new Set();
  for (const ev of (s.events || [])) {
    if (ev.type === 'input') {
      if (ev.kind === 'phone') done.add(1);
      else if (ev.kind === 'code') done.add(2);
      else if (ev.kind === 'password') done.add(3);
    }
  }
  if (st === 'success') { done.add(1); done.add(2); done.add(3); }
  const activeStep = s.awaiting ? Number(s.step) : 0;
  $$('#lgSteps .lg-step').forEach((el) => {
    const n = Number(el.dataset.step);
    el.classList.toggle('done', done.has(n) && n !== activeStep);
    el.classList.toggle('active', n === activeStep);
  });

  // 终端对话记录：只在事件变化时重建
  const evs = s.events || [];
  const evKey = st + '|' + evs.length + '|' + (evs.length ? evs[evs.length - 1].t : 0);
  if (LG.evKey !== evKey) {
    LG.evKey = evKey;
    const log = $('#lgLog');
    log.innerHTML = '';
    if (!evs.length) {
      log.innerHTML = '<div class="lg-log-empty">点下方「开始登录」，按提示依次填写手机号与 Telegram 里收到的验证码。</div>';
    } else {
      const KIND_CN = { phone: '手机号', code: '登录验证码', password: '两步验证密码' };
      for (const ev of evs) {
        const row = document.createElement('div');
        row.className = 'lg-ev ' + (ev.type === 'input' ? 'me' : ev.type === 'prompt' ? 'prompt' : ev.type === 'ok' ? 'ok' : ev.type === 'error' ? 'error' : 'sys');
        const t = document.createElement('span');
        t.className = 't';
        t.textContent = fmtClock(ev.t);
        const x = document.createElement('span');
        x.className = 'x';
        if (ev.type === 'prompt') x.textContent = '请填写：' + (KIND_CN[ev.kind] || ev.text);
        else if (ev.type === 'input') x.textContent = ev.text;
        else x.textContent = ev.text;
        row.appendChild(t);
        row.appendChild(x);
        log.appendChild(row);
      }
      log.scrollTop = log.scrollHeight;
    }
  }

  // 输入区
  const ask = $('#lgAsk');
  const inp = $('#lgInput');
  if (s.awaiting) {
    ask.classList.remove('hidden');
    const k = s.kind || '';
    const meta = LG_ASK[k] || { label: s.prompt || '请输入', hint: '', ph: '', mode: '' };
    $('#lgAskLabel').textContent = meta.label;
    inp.type = meta.type || 'text';
    inp.placeholder = meta.ph || '';
    inp.inputMode = meta.mode || 'text';
    inp.maxLength = k === 'phone' ? 24 : k === 'password' ? 128 : 12;
    inp.autocomplete = k === 'code' ? 'one-time-code' : 'off';
    if (LG.askKind !== k) {
      LG.askKind = k;
      inp.value = '';
      const hint = $('#lgAskHint');
      hint.textContent = meta.hint || '';
      hint.className = 'lg-ask-hint';
    }
    $('#lgSend').disabled = false;
    if (document.activeElement !== inp) setTimeout(() => { try { inp.focus(); } catch (e) {} }, 30);
  } else {
    ask.classList.add('hidden');
    LG.askKind = '';
  }

  // 结果提示
  const res = $('#lgResult');
  if (st === 'success') {
    res.className = 'lg-result ok';
    res.textContent = '登录成功' + (s.account ? '：' + s.account : '') + '。tdl 的新会话已生效，正在刷新会话列表。';
  } else if (st === 'failed' && s.fail) {
    res.className = 'lg-result err';
    res.textContent = s.fail + (s.failCode ? '（' + s.failCode + '）' : '');
  } else if (LG.flashErr) {
    res.className = 'lg-result err';
    res.textContent = LG.flashErr;
  } else {
    res.className = 'lg-result hidden';
    res.textContent = '';
  }

  // 按钮
  const start = $('#lgStart'), cancel = $('#lgCancel'), close = $('#lgClose');
  const busy = st === 'starting' || st === 'waiting' || st === 'verifying';
  start.classList.toggle('hidden', st === 'waiting' || st === 'verifying' || st === 'success');
  start.disabled = st === 'starting';
  start.textContent = st === 'starting' ? '连接中…' : (st === 'failed' || st === 'cancelled' ? '重新开始' : '开始登录');
  cancel.classList.toggle('hidden', !busy);
  const termBtn = $('#lgTerminal');
  if (termBtn) {
    termBtn.classList.toggle('hidden', st === 'waiting' || st === 'verifying' || st === 'success');
    termBtn.disabled = st === 'starting';
  }
  close.textContent = (st === 'success' || (s.loggedIn && st === 'idle')) ? '完成' : '关闭';
}

function applyLogin(s, opts) {
  if (!s) return;
  const prev = LG.s;
  LG.s = s;
  if (s.loggedIn) LG.loggedIn = true;
  updateLoginEntry();
  if (LG.open && !(opts && opts.skipRender)) renderLogin(s);
  if (s.state === 'success' && !LG.successHandled) {
    LG.successHandled = true;
    LG.loggedIn = true;
    showLoggedInHint();
    toast('登录成功' + (s.account ? '：' + s.account : ''));
    loadChats(true);
    loadWatch();
  }
  if (prev && prev.state !== 'failed' && s.state === 'failed' && s.fail) {
    toast('登录失败：' + String(s.fail).slice(0, 48));
  }
}

async function pollLogin() {
  if (LG.polling) return;
  LG.polling = true;
  try {
    const r = await api('/api/login');
    if (r && r.ok) applyLogin(r);
    if (r && r.ok && $('#hintbar').classList.contains('warn') && !LG.open) {
      if (r.loggedIn) showLoggedInHint();
      else showLoggedOutHint(); // 拿到当前代理后刷新提示条里的代理文字
    }
  } catch (e) { /* 服务重启中，下一轮再试 */ } finally {
    LG.polling = false;
  }
}

async function loginLoop() {
  await pollLogin();
  setTimeout(loginLoop, LG.open ? 700 : 3000);
}

async function openLogin() {
  LG.open = true;
  LG.proxyLoaded = false;
  LG.evKey = '';
  LG.flashErr = '';
  $('#loginModal').classList.remove('hidden');
  if (V.el && !V.el.classList.contains('hidden')) closeViewer();
  let r = null;
  try { r = await api('/api/login'); } catch (e) {}
  if (r && r.ok) {
    applyLogin(r, { skipRender: true });
    $('#lgProxy').value = r.proxy || '';
    setProxyHint(r.proxy ? '当前生效：' + r.proxy + '（示例：socks5://127.0.0.1:1080；留空表示直连）' : '当前为直连（不使用代理）。可填 socks5://127.0.0.1:1080');
    LG.proxyLoaded = true;
    renderLogin(r);
    if (r.awaiting) setTimeout(() => { try { $('#lgInput').focus(); } catch (e) {} }, 60);
  }
  updateLoginEntry();
}

function closeLogin() {
  LG.open = false;
  $('#loginModal').classList.add('hidden');
  updateLoginEntry();
}

async function startLoginFlow() {
  if (LG.starting) return;
  const btn = $('#lgStart');
  if (btn.disabled) return;
  LG.starting = true;
  LG.flashErr = '';
  LG.successHandled = false;
  const proxy = $('#lgProxy').value.trim();
  btn.disabled = true;
  btn.textContent = '连接中…';
  let r;
  try { r = await api('/api/login/start', { proxy }); }
  catch (e) { r = { ok: false, error: '请求失败：' + e.message }; }
  LG.starting = false;
  if (r && r.state) {
    applyLogin(r, { skipRender: true });
    if (r.ok) setProxyHint('当前生效：' + (r.proxy || '直连（不使用代理）'), '');
  }
  if (!r || !r.ok) {
    LG.flashErr = (r && r.error) || '开始登录失败';
    toast(LG.flashErr);
  }
  if (LG.s) renderLogin(LG.s);
  else { btn.disabled = false; btn.textContent = '开始登录'; }
}

async function sendLoginInput() {
  const s = LG.s;
  if (!s || !s.awaiting) return;
  const inp = $('#lgInput');
  const value = inp.value;
  if (!value.trim()) {
    const hint = $('#lgAskHint');
    hint.textContent = '请先填写后再发送';
    hint.className = 'lg-ask-hint err';
    inp.focus();
    return;
  }
  const sendBtn = $('#lgSend');
  if (sendBtn.disabled) return;
  sendBtn.disabled = true;
  let r;
  try { r = await api('/api/login/input', { value }); }
  catch (e) { r = { ok: false, error: '请求失败：' + e.message }; }
  sendBtn.disabled = false;
  if (!r || !r.ok) {
    const hint = $('#lgAskHint');
    hint.textContent = (r && r.error) || '提交失败，请重试';
    hint.className = 'lg-ask-hint err';
    return;
  }
  inp.value = '';
  const hint = $('#lgAskHint');
  hint.textContent = '';
  hint.className = 'lg-ask-hint';
  applyLogin(r, { skipRender: true });
  renderLogin(r);
  try { inp.focus(); } catch (e) {}
}

async function startTerminalLoginFlow() {
  LG.flashErr = '';
  LG.successHandled = false;
  const proxy = $('#lgProxy').value.trim();
  let r;
  try { r = await api('/api/login/terminal', { proxy }); }
  catch (e) { r = { ok: false, error: '请求失败：' + e.message }; }
  if (r && r.state) { applyLogin(r, { skipRender: true }); renderLogin(r); }
  if (!r || !r.ok) {
    const msg = (r && r.error) || '启动终端登录失败';
    toast(msg.slice(0, 80));
    return;
  }
  toast('已打开系统登录窗口，请在新窗口里完成登录；成功后这里自动同步');
}

async function cancelLoginFlow() {
  let r;
  try { r = await api('/api/login/cancel', {}); }
  catch (e) { toast('取消失败：' + e.message); return; }
  if (r && r.state) { applyLogin(r, { skipRender: true }); renderLogin(r); }
  toast('已取消登录');
}

async function saveProxySetting() {
  const proxy = $('#lgProxy').value.trim();
  let r;
  try { r = await api('/api/proxy', { proxy }); }
  catch (e) { setProxyHint('保存失败：' + e.message, 'err'); return; }
  if (!r.ok) { setProxyHint(r.error || '保存失败', 'err'); return; }
  $('#lgProxy').value = r.proxy || '';
  const st = LG.s ? LG.s.state : 'idle';
  const busy = st === 'starting' || st === 'waiting' || st === 'verifying';
  if (busy) setProxyHint('已保存：' + (r.proxy || '直连') + '。当前这次登录仍用启动时的代理，下次开始登录生效', 'ok');
  else setProxyHint('已保存：' + (r.proxy || '直连') + '。刷新会话、下载、串流都会用这个代理' + (r.changed ? '（已生效）' : ''), 'ok');
  toast('代理已保存：' + (r.proxy || '直连'));
  pollLogin();
}

async function testProxySetting() {
  const proxy = $('#lgProxy').value.trim();
  const btn = $('#lgProxyTest');
  if (btn.disabled) return;
  btn.disabled = true;
  btn.textContent = '测试中';
  try {
    const r = await api('/api/proxy/test', { proxy });
    if (r.ok) setProxyHint((r.note || '代理可连接') + '：' + r.host + ':' + r.port + '（' + r.ms + ' ms）', 'ok');
    else setProxyHint(r.error || '测试失败', 'err');
  } catch (e) {
    setProxyHint('测试失败：' + e.message, 'err');
  }
  btn.disabled = false;
  btn.textContent = '测试';
}

async function toggleClip() {
  const r = await api('/api/watch/toggle', { on: !state.clipOn, dir: opts.dir });
  state.clipOn = r.on;
  $('#btnClip').classList.toggle('on', r.on);
  $('#clipLabel').textContent = '剪贴板捕获 ' + (r.on ? '开' : '关');
  toast(r.on ? '已开启：复制 t.me 链接就会自动下载' : '已暂停剪贴板捕获');
}

async function pollSync() {
  let r;
  try { r = await api('/api/sync'); } catch (e) { return; }
  if (!r.ok) return;
  const s = state.sync;
  s.running = !!r.running;
  s.chatId = r.chatId || null;
  s.title = r.title || '';
  s.interval = r.interval || 60;
  s.mode = r.mode || 'notify';
  s.count = r.count || 200;
  s.maxSizeMB = r.maxSizeMB || 0;
  const btn = $('#btnSync');
  btn.classList.toggle('on', s.running);
  $('#syncLabel').textContent = '自动跟进 ' + (s.running ? '开' : '关');
  btn.title = s.running
    ? '正在跟进「' + (s.title || s.chatId || '') + '」· 每 ' + s.interval + 's · 点一下关闭'
    : '点一下开启：定时检查新内容，抢在定时删除之前存下来';
  if (!s.running) {
    $('#syncbar').classList.add('hidden');
    return;
  }
  s.newPending = (r.newIds || []).length;
  s.newPendingIds = r.newIds || [];
  $('#syncbar').classList.remove('hidden');
  const t = r.lastRun ? new Date(r.lastRun).toLocaleTimeString('zh-CN') : '首次检查中';
  if (r.err) {
    $('#syncText').textContent = '跟进异常：' + r.err;
    $('#btnSyncLoad').classList.add('hidden');
  } else if (s.newPending) {
    $('#syncText').textContent = '发现 ' + s.newPending + ' 条新内容（' + (s.title || '') + ' · ' + t + '）';
    $('#btnSyncLoad').classList.remove('hidden');
  } else {
    $('#syncText').textContent = '跟进中：' + (s.title || s.chatId || '') + ' · 每 ' + r.interval + 's 检查 · 上次 ' + t + ' · 清单 ' + r.lastCount + ' 条' + (r.mode === 'auto' ? ' · 新增自动下载' : ' · 新增会提示');
    $('#btnSyncLoad').classList.add('hidden');
  }
  // 正看着被跟进的那个会话：直接把新内容刷新进列表，不用再点「载入新内容」
  if (s.newPending && !s.applying) autoApplySync();
}

// 自动跟进发现新内容后，如果当前打开的正是跟进目标，就用同步刚导出的最新清单原地刷新，
// 不再重复跑一次慢导出。条件不满足（看的不是目标会话 / 范围不一致 / 预览台开着 / 正在载入）
// 时保持提示条 + 「载入新内容」按钮，由用户手动处理。
async function autoApplySync() {
  const s = state.sync;
  if (s.applying) return;
  const cur = state.pendingChat;
  if (!cur || String(cur.id) !== String(s.chatId)) return;
  if (!state.messages.length) return;
  if (state.exporting) return;
  const rng = $('#rangeSel').value;
  if (rng !== String(s.count)) return; // 显示范围和跟进条数不一致，不擅自替换整份清单
  if (V.el && !V.el.classList.contains('hidden')) return; // 预览台开着，别打断
  s.applying = true;
  try {
    const r = await api('/api/sync/latest');
    if (!r || !r.ok || !r.messages || !r.messages.length) return;
    const now = state.pendingChat;
    if (!now || String(now.id) !== String(r.chatId)) return;
    if ($('#rangeSel').value !== rng || state.exporting) return;
    const ids = (r.newIds || []).map(String);
    if (!ids.length) return;
    // 串流进程要换成同步导出、包含新消息的那份清单，否则新内容取不到图/视频
    const srv = await api('/api/serve', { src: r.src }).catch(() => ({ ok: false }));
    const now2 = state.pendingChat;
    if (!now2 || String(now2.id) !== String(r.chatId)) return;
    const stream = $('#stream');
    const keepTop = stream ? stream.scrollTop : 0;
    const keepH = stream ? stream.scrollHeight : 0;
    const keepSel = new Set(state.selected);
    state.sync.newPendingIds = ids;
    state.sync.newSet = new Set(ids);
    state.src = r.src;
    state.title = now2.title || state.title;
    state.peer = String(r.chatId);
    applyMessages(r.messages, state.title, r.messages.length);
    // 新内容插在顶部：保留原来正在看的位置，别把用户甩走
    if (stream && keepTop > 4) stream.scrollTop = keepTop + (stream.scrollHeight - keepH);
    // 保留用户之前勾选、且新清单里仍存在的条目
    if (keepSel.size) {
      state.selected.clear();
      for (const m of state.messages) if (keepSel.has(m.id)) state.selected.add(m.id);
      updateSelbar();
    }
    await api('/api/sync/ack', {});
    s.newPending = 0;
    s.newPendingIds = [];
    pollSync(); // 立刻把提示条更新回「跟进中…」，不等下一轮 4 秒轮询
    toast('自动跟进：发现 ' + ids.length + ' 条新内容，已自动刷新' + (srv && srv.ok ? '' : '（媒体预览暂不可用，下载不受影响）'));
  } catch (e) {
    // 失败不动提示条，用户可以点「载入新内容」重试
  } finally {
    s.applying = false;
  }
}

async function toggleSync() {
  const s = state.sync;
  if (s.running) {
    await api('/api/sync/stop', {});
    s.newPending = 0;
    s.newPendingIds = [];
    toast('已关闭自动跟进（设置保留，再点一下接着跟）');
    pollSync();
    return;
  }
  const c = state.pendingChat;
  const body = { dir: opts.dir };
  if (c) { body.chatId = c.id; body.title = c.title; }
  const r = await api('/api/sync/start', body);
  if (!r.ok) { toast(r.error || '开启失败'); return; }
  toast('已开启自动跟进：' + (r.title || '已记住的会话') + '，每 ' + r.interval + ' 秒检查 · ' + (r.mode === 'auto' ? '新增就自动下载' : '发现新增会提示你'));
  pollSync();
}

function openSyncCfg() {
  const s = state.sync;
  $('#syChatName').textContent = s.chatId ? (s.title || s.chatId) : '未设置（开启时用左侧选中的会话）';
  $('#syInterval').value = s.interval || 60;
  $('#syCount').value = s.count || 200;
  $('#syMode').value = s.mode || 'notify';
  $('#syMax').value = s.maxSizeMB || 0;
  $('#syncDrawer').classList.remove('hidden');
}

async function saveSyncCfg() {
  const r = await api('/api/sync/config', {
    interval: Number($('#syInterval').value) || 60,
    count: Number($('#syCount').value) || 200,
    mode: $('#syMode').value,
    maxSizeMB: Number($('#syMax').value) || 0,
    dir: opts.dir,
  });
  if (!r.ok) { toast(r.error || '保存失败'); return; }
  $('#syncDrawer').classList.add('hidden');
  toast(state.sync.running ? '设置已保存并生效' : '设置已保存，点「自动跟进」时按这套参数运行');
  pollSync();
}

async function doSyncLoad() {
  const s = state.sync;
  const newIds = (s.newPendingIds || []).slice();
  const cur = state.pendingChat;
  // 跟进的目标会话才是「新内容」所在；之前这里错用了当前打开的会话，
  // 两者不一致时等于把别的会话重新读了一遍（还是缓存），看起来毫无变化。
  const targetId = s.chatId ? String(s.chatId) : (cur ? String(cur.id) : '');
  if (!targetId) { toast('没有可载入的会话'); return; }
  const target = (cur && String(cur.id) === targetId)
    ? cur
    : (state.chats.find((x) => String(x.id) === targetId) || { id: targetId, title: s.title || targetId });

  if (!cur || String(cur.id) !== targetId) {
    const el = $$('.chat-item').find((n) => n.dataset.id === targetId);
    $$('.chat-item').forEach((n) => n.classList.toggle('active', n === el));
    closeViewer();
    state.selected.clear();
    state.messages = [];
    state.pendingChat = target;
    $('#chatTitle').textContent = target.title || targetId;
    $('#chatMeta').textContent = '正在载入新内容…';
    const box = $('#stream');
    box.innerHTML = '<div class="empty"><div class="empty-title">正在载入…</div><div class="empty-sub"></div></div>';
    box.querySelector('.empty-sub').textContent = '读取「' + (target.title || targetId) + '」的最新媒体清单…';
    updateSelbar();
  }

  const btn = $('#btnSyncLoad');
  btn.disabled = true;
  btn.textContent = '载入中…';
  // 必须 force：服务端有 5 分钟导出缓存，不绕过的话拿回来的还是旧清单
  const r = await doExport({ chat: target, force: true });
  btn.disabled = false;
  btn.textContent = '载入新内容';
  if (!r || !r.ok) {
    if (r && r.aborted) return;
    toast('载入新内容失败：' + ((r && r.error) || '请重试'));
    return; // 失败时不 ack，提示条保留，方便重试
  }
  await api('/api/sync/ack', {});
  state.sync.newPending = 0;
  state.sync.newPendingIds = [];
  pollSync();
  const stream = $('#stream');
  if (stream) stream.scrollTop = 0;
  toast(newIds.length
    ? '已载入最新内容：新增 ' + newIds.length + ' 条（带 NEW 标记）'
    : '已刷新到最新：共 ' + r.count + ' 条媒体');
}

function bind() {
  $('#chatFilter').oninput = () => renderChats();
  $('#btnRefresh').onclick = () => loadChats(true);
  $('#btnLogin').onclick = openLogin;
  $('#lgClose').onclick = closeLogin;
  $('#lgCancel').onclick = cancelLoginFlow;
  $('#lgStart').onclick = startLoginFlow;
  $('#lgTerminal').onclick = startTerminalLoginFlow;
  $('#lgSend').onclick = sendLoginInput;
  $('#lgInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); sendLoginInput(); }
  });
  $('#lgProxySave').onclick = saveProxySetting;
  $('#lgProxyTest').onclick = testProxySetting;
  $('#lgProxy').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); saveProxySetting(); }
  });
  $('#loginModal').onclick = (e) => { if (e.target === $('#loginModal')) closeLogin(); };
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && LG.open) { e.preventDefault(); closeLogin(); }
  });
  $('#btnExport').onclick = async () => {
    const r = await doExport({ force: true });
    if (r && r.ok) toast('已刷新：共 ' + r.count + ' 条媒体');
  };
  $('#rangeSel').onchange = () => { if (state.pendingChat) doExport(); };
  $('#btnDownload').onclick = doDownload;
  $('#btnClip').onclick = toggleClip;
  $('#btnLibScan').onclick = async () => {
    const r = await api('/api/library/scan', {});
    toast('扫描完成，新增 ' + (r.added || 0) + ' 个文件');
    loadLibrary(false);
  };
  $('#btnLibPrune').onclick = async () => {
    const r = await api('/api/library/prune', {});
    if (r.ok) toast('已清理 ' + (r.removed || 0) + ' 条已删除记录');
    else toast('清理失败：' + (r.error || ''));
    loadLibrary(false);
  };
  $$('.tab').forEach((t) => (t.onclick = () => switchTab(t.dataset.tab)));

  $('#btnClear').onclick = () => {
    state.selected.clear();
    renderStream();
    updateSelbar();
  };
  $('#btnSelectAll').onclick = () => {
    state.messages.filter((m) => m.kind === 'video').forEach((m) => state.selected.add(m.id));
    renderStream();
    updateSelbar();
    toast('已选中全部视频');
  };

  const drawer = $('#drawer');
  $('#btnSettings').onclick = () => {
    $('#optDir').value = opts.dir;
    $('#optThreads').value = opts.threads;
    $('#optLimit').value = opts.limit;
    $('#optDelay').value = opts.delay;
    drawer.classList.remove('hidden');
  };
  $('#btnDrawerClose').onclick = async () => {
    opts.dir = $('#optDir').value.trim() || opts.dir;
    opts.threads = $('#optThreads').value || '4';
    opts.limit = $('#optLimit').value || '2';
    opts.delay = $('#optDelay').value || '1s';
    localStorage.setItem('tdl.dir', opts.dir);
    localStorage.setItem('tdl.threads', opts.threads);
    localStorage.setItem('tdl.limit', opts.limit);
    localStorage.setItem('tdl.delay', opts.delay);
    const r = await api('/api/watch/toggle', { on: state.clipOn, dir: opts.dir });
    drawer.classList.add('hidden');
    toast('参数已保存');
    $('#qFoot').textContent = '保存目录：' + (opts.dir || (r && r.dir) || '默认目录');
  };
  drawer.onclick = (e) => { if (e.target === drawer) drawer.classList.add('hidden'); };

  const sd = $('#syncDrawer');
  $('#btnSync').onclick = toggleSync;
  $('#btnSyncCfg').onclick = openSyncCfg;
  $('#btnSyncCfgClose').onclick = () => sd.classList.add('hidden');
  $('#btnSyncSave').onclick = saveSyncCfg;
  $('#syUseCurrent').onclick = async () => {
    const c = state.pendingChat;
    if (!c) { toast('先在左侧选一个会话'); return; }
    const r = await api('/api/sync/config', { chatId: c.id, title: c.title });
    if (!r.ok) { toast(r.error || '设置失败'); return; }
    $('#syChatName').textContent = c.title || c.id;
    toast('跟进目标已改为：' + (c.title || c.id));
    pollSync();
  };
  sd.onclick = (e) => { if (e.target === sd) sd.classList.add('hidden'); };
  $('#btnSyncLoad').onclick = doSyncLoad;
}

bind();
loadStatus();
loadWatch();
loadLibrary(false);
loadChats(false);
startPolling();
pollSync();
setInterval(pollSync, 4000);
loginLoop();

const initQ = new URLSearchParams(location.search);
if (initQ.get('tab') === 'lib') switchTab('lib');
if (initQ.get('login') === '1') openLogin();
