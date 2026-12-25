const http = require('http');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const DATA = path.join(ROOT, 'data');
const IS_WIN = process.platform === 'win32';
const TDL_BIN = IS_WIN ? 'tdl.exe' : 'tdl';
const TDL = [
  process.env.TDL_PATH || '',
  path.join(ROOT, TDL_BIN),
  path.resolve(ROOT, '..', TDL_BIN),
].filter(Boolean).find((p) => fs.existsSync(p)) || TDL_BIN;
const PORT = Number(process.env.PORT || 8787);
const SERVE_PORT = Number(process.env.TDL_SERVE_PORT || 8081);
const DEFAULT_DOWNLOAD_DIR = process.env.TDL_DOWNLOAD_DIR || path.join(ROOT, 'downloads');

fs.mkdirSync(DATA, { recursive: true });

const state = {
  serve: { proc: null, src: null, base: '' },
  exports: new Map(),
  jobs: new Map(),
  seq: 1,
};

// 导出清单缓存：会话切换来回时避免重复等待同一次慢导出
const exportCache = new Map();
const EXPORT_TTL = 5 * 60 * 1000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

/* ---------- i18n：与前端共用 public/i18n/<lang>.json ---------- */
const I18N_LANGS = ['zh-CN', 'zh-TW', 'en', 'ja', 'ko', 'es', 'fr', 'de', 'pt', 'ru', 'ar', 'hi'];
const I18N_DIR = path.join(PUBLIC, 'i18n');
const i18nDicts = new Map();
function normLang(v) {
  const s = String(v || '').trim().replace(/_/g, '-');
  if (!s) return '';
  const lower = s.toLowerCase();
  for (const l of I18N_LANGS) if (l.toLowerCase() === lower) return l;
  const primary = lower.split('-')[0];
  if (primary === 'zh') return /(hant|tw|hk|mo)/.test(lower) ? 'zh-TW' : 'zh-CN';
  for (const l of I18N_LANGS) if (l.toLowerCase().split('-')[0] === primary) return l;
  return '';
}
function loadDict(lang) {
  if (i18nDicts.has(lang)) return i18nDicts.get(lang);
  let d = {};
  try { d = JSON.parse(fs.readFileSync(path.join(I18N_DIR, lang + '.json'), 'utf8')) || {}; } catch (e) { d = {}; }
  i18nDicts.set(lang, d);
  return d;
}
function st(lang, key, vars) {
  const L = normLang(lang) || 'zh-CN';
  let d = loadDict(L);
  let s = Object.prototype.hasOwnProperty.call(d, key) ? d[key] : undefined;
  if (s == null) {
    const base = loadDict('zh-CN');
    s = Object.prototype.hasOwnProperty.call(base, key) ? base[key] : key;
  }
  if (vars && typeof s === 'string') {
    s = s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null && vars[k] !== '' ? String(vars[k]) : ''));
  }
  return s;
}
function reqLang(req) {
  const h = (req && req.headers) || {};
  const x = normLang(h['x-lang']);
  if (x) return x;
  const al = String(h['accept-language'] || '').split(',')[0].split(';')[0].trim();
  return normLang(al) || 'zh-CN';
}
// 存起来的中性消息：字符串原样返回；{k, p} 形式按请求语言实时翻译
function loc(lang, v) {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (v && v.k) return st(lang, v.k, v.p);
  return '';
}
const K = (k, p) => ({ k, p: p || null });
// 后台任务（剪贴板自动存等）拿不到请求头时用的最近界面语言
let bgLang = 'zh-CN';

// 代理可在网页里改：data/settings.json 持久化，所有 tdl 调用与网页登录共用同一个值
const SETTINGS_FILE = path.join(DATA, 'settings.json');
const settings = { proxy: process.env.TDL_PROXY || '' };
try {
  const j = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
  if (j && typeof j.proxy === 'string') settings.proxy = j.proxy.trim();
} catch (e) { /* 首次运行没有设置文件 */ }

function getProxy() { return settings.proxy || ''; }
function saveSettings() {
  try { fs.writeFileSync(SETTINGS_FILE, JSON.stringify({ proxy: settings.proxy || '' }, null, 1), 'utf8'); } catch (e) {}
}
// 返回规范化后的代理串；'' 表示直连；null 表示格式不合法
function normalizeProxy(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return '';
  if (!/^(socks5h?|https?):\/\/[^\s]+$/i.test(s)) return null;
  try {
    const u = new URL(s);
    if (!u.hostname || !u.port) return null;
  } catch (e) { return null; }
  return s;
}

// 日志与事件流中不显示代理用户名/密码
function maskProxy(p) {
  if (!p) return '';
  try {
    const u = new URL(p);
    if (u.username || u.password) {
      if (u.username) u.username = '***';
      if (u.password) u.password = '***';
      return u.toString();
    }
  } catch (e) {}
  return p;
}

// 真实代理握手测试：不只是 TCP 通不通，而是验证端口协议（socks5 还是 http）并实际经代理连 Telegram DC。
// 防止把 http://127.0.0.1:1080（仅为格式示例）误填成 socks5:// 时"测试通过"但 tdl 实际连不上。
function testProxyHandshake(proxy, lang) {
  const L = lang || 'zh-CN';
  const pu = new URL(proxy);
  const host = pu.hostname.replace(/^\[|\]$/g, '');
  const port = Number(pu.port);
  const isSocks = /^socks5h?:$/i.test(pu.protocol);
  const targetIp = [149, 154, 167, 51]; // Telegram DC 149.154.167.51:443
  return new Promise((resolve) => {
    const t0 = Date.now();
    let s = null, done = false, stage = 'connect', acc = Buffer.alloc(0);
    const finish = (o) => {
      if (done) return; done = true;
      try { if (s) s.destroy(); } catch (e) {}
      resolve(Object.assign({ host, port, ms: Date.now() - t0 }, o));
    };
    const sendSocksConnect = () => {
      stage = 'socks-connect';
      s.write(Buffer.from([0x05, 0x01, 0x00, 0x01, targetIp[0], targetIp[1], targetIp[2], targetIp[3], 0x01, 0xbb]));
    };
    const sendSocksAuthIfNeeded = () => {
      const u = decodeURIComponent(pu.username || ''), pw = decodeURIComponent(pu.password || '');
      const ub = Buffer.from(u, 'utf8'), pb = Buffer.from(pw, 'utf8');
      if (!ub.length || ub.length > 255 || pb.length > 255) return finish({ ok: false, error: st(L, 'srv.proxy.badCred') });
      stage = 'socks-auth';
      s.write(Buffer.concat([Buffer.from([0x01, ub.length]), ub, Buffer.from([pb.length]), pb]));
    };
    s = net.connect({ host, port });
    s.setTimeout(8000);
    s.once('timeout', () => finish({ ok: false, error: st(L, 'srv.proxy.handshakeTimeout') }));
    s.once('error', (e) => finish({ ok: false, error: st(L, 'srv.proxy.connectFail', { err: e.code || e.message }) }));
    s.once('connect', () => {
      if (isSocks) {
        stage = 'socks-greeting';
        s.write(pu.username ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]));
      } else {
        stage = 'http-connect';
        s.write('CONNECT 149.154.167.51:443 HTTP/1.1\r\nHost: 149.154.167.51:443\r\n\r\n');
      }
    });
    s.on('data', (chunk) => {
      if (done) return;
      acc = Buffer.concat([acc, chunk]);
      if (isSocks) {
        if (stage === 'socks-greeting' || stage === 'socks-method') {
          if (acc.length < 2) return;
          if (acc[0] !== 0x05) return finish({ ok: false, error: st(L, 'srv.proxy.socksGotHttp', { host, port }) });
          if (acc[1] === 0x00) { acc = acc.slice(2); stage = 'greeted'; return sendSocksConnect(); }
          if (acc[1] === 0x02) {
            acc = acc.slice(2);
            if (pu.username) return sendSocksAuthIfNeeded();
            return finish({ ok: false, error: st(L, 'srv.proxy.socksAuthRequired') });
          }
          return finish({ ok: false, error: st(L, 'srv.proxy.socksAuthMethodUnsupported', { m: acc[1] }) });
        }
        if (stage === 'socks-auth') {
          if (acc.length < 2) return;
          if (acc[1] !== 0x00) return finish({ ok: false, error: st(L, 'srv.proxy.socksAuthFail') });
          acc = acc.slice(2);
          return sendSocksConnect();
        }
        if (stage === 'socks-connect') {
          if (acc.length < 5) return;
          if (acc[0] === 0x48 || acc.toString('latin1', 0, 5) === 'HTTP/') return finish({ ok: false, error: st(L, 'srv.proxy.httpPortSocksPrefix') });
          if (acc[1] === 0x00) return finish({ ok: true, note: st(L, 'srv.proxy.socksOk') });
          const codes = { 1: st(L, 'srv.proxy.code1'), 2: st(L, 'srv.proxy.code2'), 3: st(L, 'srv.proxy.code3'), 4: st(L, 'srv.proxy.code4'), 5: st(L, 'srv.proxy.code5'), 6: st(L, 'srv.proxy.code6') };
          return finish({ ok: false, error: st(L, 'srv.proxy.socksConnectFail', { code: codes[acc[1]] || st(L, 'srv.proxy.codeUnknown', { code: acc[1] }) }) });
        }
      } else {
        const head = acc.toString('latin1');
        if (/^HTTP\//i.test(head)) {
          const m = /^HTTP\/\S+\s+(\d+)/i.exec(head);
          const code = m ? Number(m[1]) : 0;
          if (code >= 200 && code < 300) return finish({ ok: true, note: st(L, 'srv.proxy.httpOk') });
          if (code === 407) return finish({ ok: false, error: st(L, 'srv.proxy.httpAuth407') });
          return finish({ ok: false, error: st(L, 'srv.proxy.httpResp', { status: head.split('\r\n')[0] || code }) });
        }
        if (acc.length >= 2 && acc[0] === 0x05) return finish({ ok: false, error: st(L, 'srv.proxy.socksPortHttpPrefix') });
      }
    });
  });
}

const MAIN_STORE = process.env.TDL_MAIN_STORE || path.join(os.homedir(), '.tdl', 'data');
const STORE_ROOT = path.join(ROOT, 'storages');
const STORES = {
  query: path.join(STORE_ROOT, 'query'),
  dl: path.join(STORE_ROOT, 'dl'),
  serve: path.join(STORE_ROOT, 'serve'),
};

// 会话副本同步。
// 注意：不能用「目标文件 mtime > 源文件 mtime」来判断，因为 copyFileSync 会把
// 目标的 mtime 刷成当前时间，此后副本永远比源"新"，换 key 后也无法刷新。
// 改为记录源文件的 size+mtime 指纹，指纹变了就整份覆盖。
function syncStores(force) {
  const src = path.join(MAIN_STORE, 'default');
  let st;
  try { st = fs.statSync(src); } catch (e) { return false; }
  const stamp = st.size + ':' + Math.round(st.mtimeMs);
  const metaPath = path.join(STORE_ROOT, '.synced');
  let prev = '';
  try { prev = fs.readFileSync(metaPath, 'utf8').trim(); } catch (e) {}
  const changed = force || prev !== stamp;

  let copied = 0, failed = 0;
  for (const [role, dir] of Object.entries(STORES)) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const dst = path.join(dir, 'default');
      if (!changed && fs.existsSync(dst)) continue;
      // 副本可能被残留的 tdl 进程锁住，先删再复制。
      // 删除失败必须计入失败：吞掉错误继续 copy 只会报 UNKNOWN，且旧坏副本会继续被使用。
      try { fs.unlinkSync(dst); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      fs.copyFileSync(src, dst);
      copied++;
    } catch (e) {
      failed++;
      console.error('[storages] 同步失败 ' + role + ': ' + e.message);
    }
  }
  // 只有本次该覆盖的全部成功才写指纹；部分失败时保留旧指纹，下次同步继续重试。
  if (changed && failed === 0) { try { fs.writeFileSync(metaPath, stamp); } catch (e) {} }
  if (copied) console.log('[storages] 已同步会话副本 ' + copied + ' 份（指纹 ' + stamp + '）');
  return changed && failed === 0;
}
syncStores();

function storeArg(role) {
  return ['--storage', 'type=bolt,path=' + STORES[role]];
}

function gargs(a, role) {
  const pre = role ? storeArg(role) : [];
  const proxy = getProxy();
  if (proxy) pre.push('--proxy', proxy);
  return pre.concat(a);
}

let dlBusy = false;
const dlWaiters = [];
function acquireDl() {
  if (!dlBusy) { dlBusy = true; return Promise.resolve(); }
  return new Promise((r) => dlWaiters.push(r));
}
function releaseDl() {
  const nx = dlWaiters.shift();
  if (nx) nx(); else dlBusy = false;
}

let queryChain = Promise.resolve();

function tdlRaw(args, timeoutMs, onSpawn) {
  return new Promise((resolve) => {
    let out = '', err = '', done = false;
    let p;
    try {
      p = spawn(TDL, gargs(args, 'query'), { cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      return resolve({ code: -1, out: '', err: String(e) });
    }
    if (onSpawn) { try { onSpawn(() => { try { p.kill(); } catch (e) {} }); } catch (e) {} }
    const timer = timeoutMs ? setTimeout(() => { try { p.kill(); } catch (e) {} }, timeoutMs) : null;
    p.stdout.on('data', (d) => (out += d.toString('utf8')));
    p.stderr.on('data', (d) => (err += d.toString('utf8')));
    p.on('error', (e) => { if (!done) { done = true; console.error('[tdl] spawn error: ' + e.message); resolve({ code: -1, out, err: String(e) }); } });
    p.on('close', (code, signal) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      if (code !== 0) console.error('[tdl] exit code=' + code + ' signal=' + (signal || '') + ' args=' + args.join(' ') + (err ? ' err=' + err.replace(/\s+/g, ' ').slice(0, 300) : ''));
      resolve({ code, out, err });
    });
  });
}

function tdl(args, timeoutMs, onSpawn) {
  const next = () => tdlRaw(args, timeoutMs, onSpawn);
  const run = queryChain.then(next, next);
  queryChain = run.then(() => {}, () => {});
  return run;
}

// 导出是串行的（同一个会话库不能并发），一个慢会话会堵住后面所有请求。
// 所以每次开始新导出时，直接掐掉上一个还在跑的导出。
let activeExportKill = null;

function abortActiveExport() {
  if (!activeExportKill) return false;
  try { activeExportKill(); } catch (e) {}
  activeExportKill = null;
  return true;
}

function pick(o, ...keys) {
  for (const k of keys) {
    if (o && o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k];
  }
  return undefined;
}

const VIDEO_EXT = ['mp4', 'mkv', 'mov', 'avi', 'webm', 'flv', 'ts', 'm4v', 'wmv', 'mpg', 'mpeg', 'rmvb'];
const IMAGE_EXT = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'heic', 'avif', 'tiff'];
const AUDIO_EXT = ['mp3', 'm4a', 'ogg', 'flac', 'wav', 'aac', 'opus'];

function guessKind(name, mime) {
  const ext = String(name || '').toLowerCase().split('.').pop();
  const m = String(mime || '').toLowerCase();
  if (m.startsWith('video') || VIDEO_EXT.includes(ext)) return 'video';
  if (m.startsWith('image') || IMAGE_EXT.includes(ext)) return 'image';
  if (m.startsWith('audio') || AUDIO_EXT.includes(ext)) return 'audio';
  return 'file';
}

function normalizeMessages(raw) {
  const arr = Array.isArray(raw)
    ? raw
    : (pick(raw, 'messages', 'Messages', 'data', 'items') || []);
  const dialogId = String((!Array.isArray(raw) && (pick(raw, 'id', 'ID') ?? '')) || '');
  const out = [];
  if (!Array.isArray(arr)) return out;
  for (const m of arr) {
    const media = pick(m, 'Media', 'media') || {};
    const fileField = String(pick(m, 'file', 'File') || '');
    const name = String(
      pick(media, 'Name', 'name') || pick(m, 'FileName', 'fileName') || fileField || ''
    );
    const size = Number(pick(media, 'Size', 'size') || pick(m, 'Size', 'size') || 0) || 0;
    if (!name) continue;
    const mime = String(pick(media, 'MimeType', 'mimeType', 'MIME') || '');
    out.push({
      id: String(pick(m, 'id', 'ID', 'MessageID', 'messageId') ?? out.length),
      date: Number(pick(m, 'date', 'Date', 'MessageDate', 'messageDate') || 0),
      name,
      size,
      mime,
      kind: guessKind(name, mime),
      dialogId,
      caption: String(pick(m, 'text', 'Text', 'Message', 'message') || '').slice(0, 300),
      duration: Number(pick(media, 'Duration', 'duration') || 0) || 0,
    });
  }
  assignGroups(out);
  return out;
}

// 还原 Telegram 的「相册」分组。
// tdl 的 chat export 不输出 grouped_id，但同一相册的消息有两个非常稳定的特征：
//   1. date 完全相同（秒级）；
//   2. 消息 id 连续（相邻差 1；偶尔有一条被删/非媒体被过滤，差 2）。
// 相册上限 10 项；导出顺序一般是新→旧，用绝对差即可兼容两种排序。
function assignGroups(out) {
  const n = out.length;
  let gid = 0;
  let i = 0;
  while (i < n) {
    let j = i + 1;
    if (out[i].date > 0) {
      while (j < n && j - i < 10) {
        const prev = out[j - 1];
        const cur = out[j];
        if (!cur.date || cur.date !== out[i].date) break;
        const a = Number(prev.id), b = Number(cur.id);
        if (!Number.isFinite(a) || !Number.isFinite(b)) break;
        const d = Math.abs(a - b);
        if (d < 1 || d > 2) break;
        j++;
      }
    }
    const size = j - i;
    if (size >= 2) {
      gid++;
      for (let k = i; k < j; k++) {
        out[k].group = 'g' + gid;
        out[k].groupSize = size;
        out[k].groupIndex = k - i;
      }
    }
    i = j;
  }
}

function json(res, code, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', (d) => (b += d));
    req.on('end', () => {
      try { resolve(b ? JSON.parse(b) : {}); } catch (e) { resolve({}); }
    });
  });
}

function serveStatic(res, file) {
  const abs = path.join(PUBLIC, file);
  if (!abs.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.readFile(abs, (e, buf) => {
    if (e) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}

function diskUsage(dir) {
  let total = 0;
  const walk = (d) => {
    let items;
    try { items = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const it of items) {
      const p = path.join(d, it.name);
      if (it.isDirectory()) walk(p);
      else {
        try { total += fs.statSync(p).size; } catch (e) {}
      }
    }
  };
  walk(dir);
  return total;
}

// tdl 的进度输出用 1024 进制（"150.17 KB" = 153774 字节）
function parseByteRate(s) {
  const m = /([\d.]+)\s*([KMGT]?i?B)(?:\/s)?/i.exec(String(s || ''));
  if (!m) return 0;
  const unit = m[2].toUpperCase().replace('IB', 'B');
  const mul = { B: 1, KB: 1024, MB: 1048576, GB: 1073741824, TB: 1099511627776 }[unit] || 1;
  return Math.round(parseFloat(m[1]) * mul);
}

// 解析 tdl dl 的实时进度输出（导出的 JSON 里没有文件大小，只能从 tdl 自己算的进度条拿）：
//   总体进度： [####################........] [7s; 679.19 KB/s]
//   单项进度： xxx(123):456 -> C:\~ ... 35.9% [##......] [3.00 MB in 7.3s; ~ETA: 14s; 420.82 KB/s]
//   单项完成： xxx(123):456 -> C:\~ ... done! [150.17 KB in 7.038s; 21.10 KB/s]
function attachProgress(job, proc, count) {
  job.count = Number(count) || job.count || 0;
  job.pct = 0;
  job.speed = 0;
  job.doneCount = 0;
  job.doneBytes = 0;
  job.cur = '';
  job.curPct = 0;
  job.doneSet = new Set();
  job.progAt = Date.now();
  job.lastAdvanceAt = Date.now();
  job._maxCurPct = 0;
  job._lastCurId = '';
  let buf = '';
  const handle = (raw) => {
    const line = String(raw).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trim();
    if (!line) return;
    if (/^CPU:/.test(line) || /^All files will be downloaded/.test(line)) return;
    // 总体进度条（tdl 的 pm 已按总字节算好百分比）
    let m = /^\[([#.\- ]+)\]\s+\[([^\]]+)\]$/.exec(line);
    if (m) {
      const bar = m[1];
      const hash = (bar.match(/#/g) || []).length;
      const prevPct = job.pct || 0;
      if (bar.length) job.pct = Math.min(100, Math.max(0, (hash / bar.length) * 100));
      if (job.pct > prevPct) job.lastAdvanceAt = Date.now();
      const sp = /;\s*([\d.]+\s*[KMGT]?B\/s)\s*$/i.exec(m[2]);
      // 总进度条初期只输出耗时（如 [1s]）不带速度段，不能把刚拿到的速度清零
      if (sp) job.speed = parseByteRate(sp[1]);
      job.progAt = Date.now();
      return;
    }
    // 单文件进度：用来显示“当前在传哪个文件”
    m = /:\s*(\d+)\s+->.*?\s(\d+(?:\.\d+)?)%\s+\[[^\]]*\]\s+\[([^\]]+)\]/.exec(line);
    if (m && !/done!/.test(line)) {
      job.cur = m[1];
      job.curPct = Number(m[2]);
      const sp = /;\s*([\d.]+\s*[KMGT]?B\/s)\s*$/i.exec(m[3]);
      if (sp) job.speed = parseByteRate(sp[1]);
      if (job.cur !== job._lastCurId) { job._lastCurId = job.cur; job._maxCurPct = 0; }
      if (job.curPct > job._maxCurPct) { job._maxCurPct = job.curPct; job.lastAdvanceAt = Date.now(); }
      job.progAt = Date.now();
      return;
    }
    // 单项完成（同一 id 只计一次）
    m = /:\s*(\d+)\s+->.*?\bdone!\s+\[([^\]]+)\]/.exec(line);
    if (m) {
      if (!job.doneSet.has(m[1])) {
        job.doneSet.add(m[1]);
        job.doneCount = job.doneSet.size;
        job.doneBytes += parseByteRate(m[2]);
        job.cur = '';
        job.curPct = 0;
        job.progAt = Date.now();
        job.lastAdvanceAt = Date.now();
        job.lines.push('done ' + m[1]);
        if (job.lines.length > 40) job.lines.shift();
      }
      return;
    }
    job.lines.push(line.slice(-300));
    if (job.lines.length > 40) job.lines.shift();
  };
  const onData = (d) => {
    buf += d.toString('utf8');
    if (buf.length > 16384) buf = buf.slice(-8192);
    const parts = buf.split(/[\r\n]/);
    buf = parts.pop();
    for (const p of parts) handle(p);
  };
  proc.stdout.on('data', onData);
  proc.stderr.on('data', onData);
  return job;
}

function normalizeChats(raw, lang) {
  const arr = Array.isArray(raw) ? raw : (pick(raw, 'chats', 'Chats', 'data') || []);
  if (!Array.isArray(arr)) return [];
  return arr.map((c) => ({
    id: String(pick(c, 'ID', 'id', 'ChatID') ?? ''),
    title: String(pick(c, 'visible_name', 'VisibleName', 'Name', 'name', 'Title', 'title') || st(lang, 'srv.unnamed')),
    kind: String(pick(c, 'Type', 'type') || ''),
    username: String(pick(c, 'Username', 'username') || ''),
  })).filter((c) => c.id);
}

// tdl 启动后要先连上 Telegram 才会开始监听，固定 sleep 猜不准：
// 短了前端会拿到一堆失败的图片请求，长了白等。改成真的探测端口。
function probeServe() {
  return new Promise((resolve) => {
    const req = http.request(
      { host: '127.0.0.1', port: SERVE_PORT, path: '/', method: 'GET', timeout: 2500 },
      (r) => { r.resume(); resolve(true); }
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.end();
  });
}

async function waitServeReady(limitMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < limitMs) {
    if (!state.serve.proc) return false;
    if (await probeServe()) return true;
    await new Promise((r) => setTimeout(r, 600));
  }
  return false;
}

// 同一时刻只允许一个串流切换流程：同步线程和前端几乎会同时要求切/重启串流，
// 不加锁会各起一个 tdl --serve 抢 8081 端口。
let serveChain = Promise.resolve();
function ensureServe(srcFile, force) {
  const run = serveChain.then(() => ensureServeInner(srcFile, force), () => ensureServeInner(srcFile, force));
  serveChain = run.then(() => {}, () => {});
  return run;
}
async function ensureServeInner(srcFile, force) {
  if (!force && state.serve.proc && state.serve.src === srcFile) {
    // 进程在，但可能刚重启、还没连上 Telegram：等它真的能响应再回报就绪，
    // 否则前端会在串流上来之前把整屏图片都渲染成「预览不可用」。
    const ready = await waitServeReady(15000);
    return ready && !!state.serve.proc;
  }
  if (state.serve.proc) {
    try { state.serve.proc.kill(); } catch (e) {}
    state.serve.proc = null;
    await new Promise((r) => setTimeout(r, 400));
  }
  const runOnce = async () => {
    const args = ['dl', '-f', srcFile, '--serve', '--port', String(SERVE_PORT)];
    const p = spawn(TDL, gargs(args, 'serve'), { cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const errLines = [];
    let buf = '';
    p.stdout.on('data', () => {});
    p.stderr.on('data', (d) => {
      buf += d.toString();
      const parts = buf.split(/\r?\n/);
      buf = parts.pop();
      for (const line of parts) { if (line.trim()) errLines.push(line); }
      if (errLines.length > 40) errLines.splice(0, errLines.length - 40);
    });
    p.on('close', (code) => {
      if (state.serve.proc === p) {
        state.serve.proc = null;
        state.serve.err = extractDlError(errLines, st(bgLang, 'srv.serve.exited', { code }));
        console.error('[serve] 预览串流退出 code=' + code + '：' + state.serve.err);
      }
    });
    state.serve = { proc: p, src: srcFile, base: '', err: '' };
    const ready = await waitServeReady(30000);
    const ok = ready && !!state.serve.proc;
    if (!ok && state.serve.proc === p) {
      state.serve.err = extractDlError(errLines, st(bgLang, 'srv.serve.noTelegram'));
      console.error('[serve] 预览串流未就绪：' + state.serve.err);
      try { p.kill(); } catch (e) {}
      state.serve.proc = null;
    } else if (ok) {
      state.serve.err = '';
    }
    return ok;
  };
  let ok = await runOnce();
  // 预览失败多为 serve 副本缺少会话 access_hash 缓存：预热 peers 后自动再试一次
  if (!ok && state.serve.src === srcFile) {
    console.log('[serve] 首次启动失败，预热 serve 会话缓存后重试…');
    await warmPeers('serve', 90000);
    if (state.serve.src === srcFile && !state.serve.proc) ok = await runOnce();
  }
  return ok;
}

// 支持三种形式：bytes=a-b（闭区间）、bytes=a-（开放）、bytes=-N（后缀）。
// 其中浏览器播放 mp4 时会先发 bytes=-N 取文件尾部的 moov 元数据，
// 不认这种形式的话视频会一直卡在 readyState=0、永远不显示画面。
const RANGE_RE = /^bytes=(\d*)-(\d*)$/;

function servePath(peer, mid) {
  return '/' + encodeURIComponent(String(peer)) + '/' + String(mid);
}

function forwardMedia(req, res, pathStr) {
  const rm = RANGE_RE.exec(String(req.headers.range || '').trim());
  const suffix = !!(rm && rm[1] === '' && rm[2] !== '');
  const hasStart = !!(rm && rm[1] !== '');
  const start = hasStart ? Number(rm[1]) : 0;
  const closed = !!(hasStart && rm[2] !== '');
  const endReq = closed ? Number(rm[2]) : -1;

  const headers = {};
  if (suffix) headers.Range = 'bytes=-' + rm[2];
  else if (hasStart) headers.Range = 'bytes=' + start + '-';

  const pr = http.request(
    { host: '127.0.0.1', port: SERVE_PORT, path: pathStr, method: 'GET', headers },
    (r) => {
      if (r.statusCode >= 400) {
        r.resume();
        if (res.headersSent) { try { res.end(); } catch (e) {} return; }
        res.writeHead(r.statusCode === 404 ? 404 : 502, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('media not available');
      }
      const total = (() => {
        const mm = /\/(\d+)/.exec(String(r.headers['content-range'] || ''));
        return mm ? Number(mm[1]) : 0;
      })();
      const out = {
        'Content-Type': r.headers['content-type'] || 'application/octet-stream',
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, max-age=600',
      };

      if (closed && endReq >= start) {
        const want = endReq - start + 1;
        const realLen = total ? Math.min(want, Math.max(0, total - start)) : want;
        out['Content-Length'] = String(realLen);
        out['Content-Range'] = 'bytes ' + start + '-' + (start + realLen - 1) + '/' + (total || start + realLen);
        res.writeHead(206, out);
        let sent = 0;
        let finished = false;
        const done = () => { if (!finished) { finished = true; try { res.end(); } catch (e) {} } };
        r.on('data', (chunk) => {
          if (finished) return;
          const rest = realLen - sent;
          if (rest <= 0) { try { r.destroy(); } catch (e) {} return done(); }
          const piece = chunk.length > rest ? chunk.subarray(0, rest) : chunk;
          try { res.write(piece); } catch (e) {}
          sent += piece.length;
          if (sent >= realLen) { try { r.destroy(); } catch (e) {} done(); }
        });
        r.on('end', done);
        r.on('error', done);
        return;
      }

      if (r.headers['content-length']) out['Content-Length'] = r.headers['content-length'];
      if (r.headers['content-range']) out['Content-Range'] = r.headers['content-range'];
      res.writeHead(r.statusCode, out);
      r.pipe(res);
    }
  );
  pr.on('error', () => {
    if (!res.headersSent) { res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('upstream error'); }
    else { try { res.end(); } catch (e) {} }
  });
  pr.end();
}

/* ---------- 本地存档库 ---------- */
const LIB_FILE = path.join(DATA, 'library.json');
let library = [];
try { library = JSON.parse(fs.readFileSync(LIB_FILE, 'utf8')); } catch (e) { library = []; }
const libPaths = new Set(library.map((x) => x.path));

const LOCAL_MIME = {
  '.mp4': 'video/mp4', '.mkv': 'video/x-matroska', '.mov': 'video/quicktime', '.webm': 'video/webm',
  '.avi': 'video/x-msvideo', '.flv': 'video/x-flv', '.m4v': 'video/mp4', '.ts': 'video/mp2t',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif',
  '.webp': 'image/webp', '.bmp': 'image/bmp', '.avif': 'image/avif',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.flac': 'audio/flac', '.wav': 'audio/wav',
};

function kindOfFile(name) {
  const ext = String(name || '').toLowerCase().split('.').pop();
  if (VIDEO_EXT.includes(ext)) return 'video';
  if (IMAGE_EXT.includes(ext)) return 'image';
  if (AUDIO_EXT.includes(ext)) return 'audio';
  return 'file';
}

function saveLibrary() {
  try { fs.writeFileSync(LIB_FILE, JSON.stringify(library, null, 1), 'utf8'); } catch (e) {}
}

function addLibraryDir(dir, url) {
  let added = 0;
  const walk = (d) => {
    let items;
    try { items = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const it of items) {
      const p = path.join(d, it.name);
      if (it.isDirectory()) { walk(p); continue; }
      if (/\.tmp$/i.test(it.name)) continue; // tdl 下载中的临时文件不算存档
      if (libPaths.has(p)) continue;
      let st;
      try { st = fs.statSync(p); } catch (e) { continue; }
      if (!st.size) continue;
      library.push({ path: p, name: it.name, size: st.size, mtime: Math.round(st.mtimeMs), kind: kindOfFile(it.name), url: url || '' });
      libPaths.add(p);
      added++;
    }
  };
  walk(dir);
  if (added) saveLibrary();
  return added;
}

function streamLocal(req, res, abs) {
  let st;
  try { st = fs.statSync(abs); } catch (e) { res.writeHead(404); return res.end(); }
  const total = st.size;
  const type = LOCAL_MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream';
  const range = req.headers.range;
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    let start = m && m[1] ? parseInt(m[1], 10) : 0;
    let end = m && m[2] ? parseInt(m[2], 10) : total - 1;
    if (start >= total) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + total });
      return res.end();
    }
    end = Math.min(end, total - 1);
    res.writeHead(206, {
      'Content-Type': type,
      'Content-Range': 'bytes ' + start + '-' + end + '/' + total,
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
    });
    return fs.createReadStream(abs, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': total, 'Accept-Ranges': 'bytes' });
  fs.createReadStream(abs).pipe(res);
}

/* ---------- 剪贴板捕获 → 立即下载 ---------- */
const watch = { proc: null, on: true, last: '', queue: [], seen: new Set(), dir: DEFAULT_DOWNLOAD_DIR, running: false };
const LINK_RE = /https?:\/\/t\.me\/(?:c\/)?[A-Za-z0-9_]+\/\d+(?:\/\d+)?/;

function handleClipText(text) {
  if (!text || text === watch.last) return;
  watch.last = text;
  if (!watch.on) return;
  const m = LINK_RE.exec(text);
  if (!m) return;
  enqueueUrl(m[0]);
}

function enqueueUrl(url) {
  if (watch.seen.has(url)) return false;
  watch.seen.add(url);
  watch.queue.push(url);
  pumpUrlQueue();
  return true;
}

// 登录状态判断。
// 注意：所有 tdl 调用是串行的，导出/串流在跑时 chat ls 会排队，
// 10 秒超时会把"排队慢"误判成"没登录"，界面上就会冒出假的未登录警告。
// 所以：超时放宽；一旦确认登录过就保持 true，不因一次超时反悔。
let loginCache = { at: 0, ok: false, everOk: false };
async function checkLogin(force) {
  if (!force && Date.now() - loginCache.at < 120000) return loginCache.ok;
  const r = await tdl(['chat', 'ls', '-o', 'json'], 45000);
  const t = (r.out || '').trim();
  const good = r.code === 0 && (t.startsWith('[') || t.startsWith('{'));
  if (good) { loginCache.ok = true; loginCache.everOk = true; }
  else if (!loginCache.everOk) loginCache.ok = false;
  loginCache.at = Date.now();
  return loginCache.ok;
}

async function pumpUrlQueue() {
  if (watch.running || !watch.queue.length) return;
  watch.running = true;
  const url = watch.queue.shift();
  const dir = watch.dir;
  const shortName = url.replace(/^https?:\/\/t\.me\//, '');
  fs.mkdirSync(dir, { recursive: true });

  const logged = await checkLogin(false);
  if (!logged) {
    const jid = state.seq++;
    state.jobs.set(jid, {
      id: jid, name: st(bgLang, 'srv.job.autoSaveName', { name: shortName }),
      nameKey: 'srv.job.autoSaveName', nameVars: { name: shortName },
      state: 'failed', total: 0, got: 0, done: 1,
      dir, lines: [], proc: null, url, err: st(bgLang, 'srv.job.notLoggedIn'), errKey: 'srv.job.notLoggedIn',
    });
    watch.running = false;
    setTimeout(pumpUrlQueue, 300);
    return;
  }

  const jid = state.seq++;
  const job = {
    id: jid, name: st(bgLang, 'srv.job.autoSaveName', { name: shortName }),
    nameKey: 'srv.job.autoSaveName', nameVars: { name: shortName },
    state: 'queued', total: 0, got: 0, done: 0, dir, lines: [], proc: null, url, kind: 'url', count: 1, pct: 0, speed: 0, diskSpeed: 0,
  };
  state.jobs.set(jid, job);
  await acquireDl();
  let curProc = null;
  const finishJob = () => {
    job.done = 1;
    job.elapsedMs = Date.now() - job.runStart;
    job.speed = 0;
    if (job.state === 'finished') job.pct = 100;
    job.added = addLibraryDir(dir, url);
    releaseDl();
    watch.running = false;
    setTimeout(pumpUrlQueue, 400);
  };
  const runUrlProc = () => {
    job.state = 'running';
    job.runStart = Date.now();
    job.base = diskUsage(dir);
    const proc = spawn(TDL, gargs(['dl', '-u', url, '-d', dir, '-t', '4', '-l', '2', '--delay', '1s', '--skip-same', '--continue'], 'dl'), { cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    curProc = proc;
    job.proc = proc;
    attachProgress(job, proc, 1);
    proc.on('close', async (code) => {
      if (job.stopped || code === 0) {
        job.state = job.stopped && code !== 0 ? 'stopped' : (code === 0 ? 'finished' : 'stopped');
        job.got = Math.max(0, diskUsage(dir) - job.base);
        return finishJob();
      }
      const reason = extractDlError(job.lines, st(bgLang, 'srv.job.exitCode', { code }));
      const peerMiss = /failed to get result from|CHAT_ID_INVALID|PEER_ID_INVALID|CHANNEL_INVALID|USER_ID_INVALID|input peer/i.test(reason);
      if (peerMiss && !job.peerWarmed) {
        job.peerWarmed = true;
        job.lines.push(K('srv.job.refreshNote'));
        console.log('[dl] url job ' + job.id + ' 会话缓存未命中，预热 dl 副本后重试');
        await warmPeers('dl', 90000);
        if (!job.stopped) return runUrlProc();
        job.state = 'stopped';
        job.got = Math.max(0, diskUsage(dir) - job.base);
        return finishJob();
      }
      job.state = 'failed';
      job.err = job.err || reason;
      console.error('[dl] url job ' + job.id + ' failed: ' + reason);
      job.got = Math.max(0, diskUsage(dir) - job.base);
      finishJob();
    });
  };
  runUrlProc();

  const tick = setInterval(() => {
    if (job.done) { clearInterval(tick); return; }
    job.got = Math.max(0, diskUsage(dir) - (job.base || 0));
    // 用 lastAdvanceAt（真实字节/进度前进时刻）判断卡死；进度条 0B 空转重绘不算进展
    const idleMs = Date.now() - (job.lastAdvanceAt || job.runStart || Date.now());
    if (idleMs > 120000 && !job.err && !job.errKey && !job.stopped) {
      job.errKey = 'srv.job.waitTooLong';
      job.err = st(bgLang, 'srv.job.waitTooLong');
      try { if (curProc) curProc.kill(); } catch (e) {}
    }
  }, 5000);
}

function startClipWatcher() {
  if (watch.proc) return;
  const psFile = path.join(ROOT, 'clipwatch.ps1');
  let p;
  try {
    p = spawn('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', psFile], { windowsHide: true });
  } catch (e) {
    return;
  }
  watch.proc = p;
  let buf = '';
  p.stdout.on('data', (d) => {
    buf += d.toString('utf8');
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let text = '';
      try { text = Buffer.from(line, 'base64').toString('utf8'); } catch (e) { continue; }
      try { handleClipText(text); } catch (e) {}
    }
  });
  p.on('error', () => { watch.proc = null; });
  p.on('close', () => { if (watch.proc === p) watch.proc = null; });
}

function startDownloadJob(item, ids, o) {
  const idset = new Set((ids || []).map(String));
  // tdl 导出的 JSON 顶层是 {id, messages:[...]}，不是数组。
  // 之前这里只对数组做了过滤，对象形态直接把整份清单塞进子任务，
  // 结果点「存这份」会从第一条开始把整个会话全下一遍。
  const rawArr = Array.isArray(item.raw)
    ? item.raw
    : (item.raw && Array.isArray(item.raw.messages) ? item.raw.messages : []);
  const subsetArr = rawArr.filter((m) => idset.has(String(pick(m, 'id', 'ID', 'MessageID', 'messageId'))));
  if (!subsetArr.length) return { error: st(bgLang, 'srv.job.noMatchedMessages') };
  const subset = Array.isArray(item.raw) ? subsetArr : Object.assign({}, item.raw, { messages: subsetArr });
  const jid = state.seq++;
  const subFile = path.join(DATA, 'subset-' + jid + '.json');
  fs.writeFileSync(subFile, JSON.stringify(subset, null, 0), 'utf8');

  const dir = String(o.dir || DEFAULT_DOWNLOAD_DIR);
  fs.mkdirSync(dir, { recursive: true });
  // 不传 --takeout：tdl 官方默认关闭。实测新登录会话开启 takeout 后会在 0B 卡死数分钟，
  // 普通下载秒下且预览 --serve 同样不走 takeout。
  const args = ['dl', '-f', subFile, '-d', dir, '-t', String(Number(o.threads) || 4), '-l', String(Number(o.limit) || 2), '--delay', String(o.delay || '1s'), '--skip-same', '--continue'];

  const total = item.norms.filter((m) => idset.has(String(m.id))).reduce((a, m) => a + (m.size || 0), 0);
  const job = {
    id: jid, name: o.title || st(bgLang, 'srv.job.defaultName'), state: 'queued', total, got: 0, done: 0, dir,
    lines: [], proc: null, started: Date.now(), jobIds: subsetArr.map((m) => String(pick(m, 'id', 'ID', 'MessageID', 'messageId'))),
    base: -1, count: subsetArr.length, pct: 0, speed: 0, diskSpeed: 0, doneCount: 0, doneBytes: 0,
  };
  job.subFile = subFile;
  job.dlArgs = args; // 保留参数供「续传 / 重试」复用，配合 --skip-same --continue 自动断点续传
  state.jobs.set(jid, job);
  launchDownloadProc(job, args);

  return { jobId: jid, total, dir };
}

// 从 tdl stderr 尾部提取真实错误原因（去掉 github.com/...(*Client).Run 调用栈包装）
function extractDlError(lines, fallback) {
  const clean = (s) => String(s).replace(/^(?:-\s+|Error:\s*)+/i, '').trim().slice(0, 220);
  const list = (lines || []).filter((s) => typeof s === 'string').map((s) => String(s).replace(/\s+/g, ' ').trim()).filter(Boolean);
  for (let i = list.length - 1; i >= 0; i--) {
    const idx = list[i].lastIndexOf(' - ');
    if (idx >= 0 && list[i].slice(idx + 3).trim().length > 2) return clean(list[i].slice(idx + 3));
  }
  for (let i = list.length - 1; i >= 0; i--) {
    if (/error|fail|denied|timeout|refused|unauthorized/i.test(list[i])) return clean(list[i]);
  }
  if (list.length) return clean(list[list.length - 1]);
  return fallback || st(bgLang, 'srv.job.procExited');
}

// 存起来的下载任务消息（字符串或 {k, p} 键值对象）统一按界面语言解析
function jobErr(job, lang) {
  if (job.errKey) return st(lang, job.errKey, job.errVars);
  if (job.failReasonKey) return st(lang, job.failReasonKey);
  return job.failReason || job.err || '';
}

// 在指定副本（dl / serve）上跑一次 chat ls，把会话列表里的 access_hash 写入该副本的 session kv。
// webui 平时 chat ls / 导出全走 query 副本，dl 和 serve 副本常常只有登录 key、没有 peer 缓存，
// 导致下载/预览按裸数字 ID 解析会话时报 failed to get result from / CHAT_ID_INVALID。
function warmPeers(role, timeoutMs) {
  return new Promise((resolve) => {
    let p;
    try { p = spawn(TDL, gargs(['chat', 'ls'], role), { cwd: ROOT, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] }); }
    catch (e) { return resolve(false); }
    let err = '';
    p.stderr.on('data', (d) => { err = (err + d.toString()).slice(-6000); });
    const timer = setTimeout(() => { try { p.kill(); } catch (e) {} }, timeoutMs || 90000);
    p.on('error', () => { clearTimeout(timer); resolve(false); });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) console.error('[peers] ' + role + ' 会话缓存预热失败: ' + extractDlError(err.split(/\r?\n/), 'code=' + code));
      resolve(code === 0);
    });
  });
}

function launchDownloadProc(job, args) {
  const dir = job.dir;
  // 进度按「本次任务新增的字节」算。直接 diskUsage(dir) 是整个存档目录的总量，
  // 连同历史文件一起算进来会虚高，而且多任务并存时互相串数。
  // 百分比和速度优先用 tdl 进度条解析出的值（导出 JSON 没有文件大小），
  // 解析不到时退回磁盘增量速度。
  let lastGot = 0, lastT = 0;
  const tick = setInterval(() => {
    if (job.done) { clearInterval(tick); return; }
    const g = job.base >= 0 ? Math.max(0, diskUsage(dir) - job.base) : 0;
    job.got = g;
    if (g > (job.maxGot || 0)) { job.maxGot = g; job.lastAdvanceAt = Date.now(); }
    // 卡死自愈：运行中连续 90 秒真实数据零进展（排除进度条 0B 重绘），先自动重连一次，再卡则明确报错
    if (job.state === 'running' && !job.stopped && !job.internalRestart && job.proc && job.proc.exitCode === null) {
      const idleMs = Date.now() - (job.lastAdvanceAt || job.runStart || Date.now());
      if (idleMs > 90000) {
        if (!job.stallRetried) {
          job.stallRetried = true;
          job.internalRestart = true;
          job.lines.push(K('srv.job.reconnectNote'));
          console.log('[dl] job ' + job.id + ' 90 秒无数据进展，自动断开重连');
          try { job.proc.kill(); } catch (e) {}
        } else {
          job.failReasonKey = 'srv.job.stalled';
          job.failReason = st(bgLang, 'srv.job.stalled');
          try { job.proc.kill(); } catch (e) {}
        }
      }
    }
    const now = Date.now();
    if (lastT) {
      const dt = (now - lastT) / 1000;
      if (dt > 0.3) {
        const inst = Math.max(0, (g - lastGot) / dt);
        job.diskSpeed = job.diskSpeed ? (job.diskSpeed * 0.55 + inst * 0.45) : inst;
        lastGot = g;
        lastT = now;
      }
    } else {
      lastGot = g;
      lastT = now;
    }
  }, 1000);

  const startProc = () => {
    job.state = 'running';
    job.runStart = Date.now();
    job.lastAdvanceAt = Date.now();
    job.maxGot = 0;
    job.base = diskUsage(dir);
    lastGot = 0;
    lastT = 0;
    const proc = spawn(TDL, gargs(args, 'dl'), { cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    job.proc = proc;
    attachProgress(job, proc, job.count);
    proc.on('close', async (code) => {
      if (job.internalRestart && !job.stopped) {
        job.internalRestart = false;
        startProc();
        return;
      }
      job.internalRestart = false;
      if (!job.stopped && code !== 0 && !job.failReason) {
        const reason = extractDlError(job.lines, st(bgLang, 'srv.job.exitCode', { code }));
        const peerMiss = /failed to get result from|CHAT_ID_INVALID|PEER_ID_INVALID|CHANNEL_INVALID|USER_ID_INVALID|input peer/i.test(reason);
        if (peerMiss && !job.peerWarmed) {
          job.peerWarmed = true;
          job.lines.push(K('srv.job.refreshNote'));
          console.log('[dl] job ' + job.id + ' 会话 ID 缓存未命中，预热 dl 副本后自动重试');
          await warmPeers('dl', 90000);
          if (!job.stopped) { startProc(); return; }
          job.done = 1;
          job.state = 'stopped';
          releaseDl();
          return;
        }
      }
      job.done = 1;
      if (job.stopped) {
        job.state = 'stopped';
      } else if (code === 0) {
        job.state = 'finished';
        job.pct = 100;
        job.err = '';
      } else {
        job.state = 'failed';
        const reason = job.failReason || extractDlError(job.lines, st(bgLang, 'srv.job.exitCode', { code }));
        job.err = reason;
        console.error('[dl] job ' + job.id + ' failed: ' + job.err);
      }
      job.elapsedMs = Date.now() - job.runStart;
      job.got = Math.max(0, diskUsage(dir) - job.base);
      job.speed = 0;
      job.diskSpeed = 0;
      job.added = addLibraryDir(dir, '');
      releaseDl();
    });
  };

  acquireDl().then(() => {
    if (job.stopped) {
      job.done = 1;
      job.state = 'stopped';
      releaseDl();
      return;
    }
    startProc();
  });
}

/* ---------- 自动增量跟进 ---------- */
const SYNC_CFG = path.join(DATA, 'sync.json');
const sync = { timer: null, busy: false, queued: false, chatId: null, title: '', interval: 60, mode: 'notify', maxSizeMB: 0, seen: null, newIds: [], lastRun: 0, lastCount: 0, err: '', count: 200, runs: 0, dir: undefined, last: null };

function loadSyncCfg() {
  try {
    const j = JSON.parse(fs.readFileSync(SYNC_CFG, 'utf8'));
    if (!j || typeof j !== 'object') return;
    if (j.chatId) sync.chatId = String(j.chatId);
    if (j.title) sync.title = String(j.title);
    if (Number(j.interval) >= 20) sync.interval = Number(j.interval);
    if (j.mode === 'auto' || j.mode === 'notify') sync.mode = j.mode;
    if (j.maxSizeMB != null && Number(j.maxSizeMB) >= 0) sync.maxSizeMB = Number(j.maxSizeMB) || 0;
    if (Number(j.count) >= 20) sync.count = Number(j.count);
    if (j.dir) sync.dir = String(j.dir);
  } catch (e) { /* 首次运行没有配置文件 */ }
}

function saveSyncCfg() {
  try {
    fs.writeFileSync(SYNC_CFG, JSON.stringify({
      chatId: sync.chatId, title: sync.title, interval: sync.interval, mode: sync.mode,
      maxSizeMB: sync.maxSizeMB, count: sync.count, dir: sync.dir || null,
    }, null, 1), 'utf8');
  } catch (e) {}
}

loadSyncCfg();

async function runSync() {
  if (!sync.chatId) return;
  if (sync.busy) { sync.queued = true; return; }
  const runChat = String(sync.chatId);
  sync.busy = true;
  try {
    const out = path.join(DATA, 'export-' + runChat.replace(/[^\w-]/g, '') + '.json');
    const r = await tdl(['chat', 'export', '-c', runChat, '-o', out, '-T', 'last', '-i', String(sync.count), '--with-content'], 240000);
    if (String(sync.chatId) !== runChat) return; // 导出期间目标被切走，整次结果作废
    if (r.code !== 0) { sync.err = (r.err || r.out) ? String(r.err || r.out).slice(0, 200) : K('srv.sync.exportFail'); return; }
    let raw;
    try { raw = JSON.parse(fs.readFileSync(out, 'utf8')); } catch (e) { sync.err = K('srv.sync.parseFail'); return; }
    const norms = normalizeMessages(raw);
    const key = path.basename(out);
    state.exports.set(key, { file: out, raw, norms, title: sync.title });
    // 留给前端「自动刷新当前会话」直接取用：刚导出的最新清单，不用再等一次慢导出
    sync.last = { chatId: runChat, src: key, file: out, norms, title: sync.title, at: Date.now() };

    sync.err = '';
    sync.lastRun = Date.now();
    sync.lastCount = norms.length;
    sync.runs++;

    // 开启后的第一次检查只建立基线，不把会话里已有的内容当成「新增」，
    // 避免自动模式下一点开就把整个会话全量下载。
    if (!sync.seen) {
      sync.seen = new Set(norms.map((m) => String(m.id)));
      sync.newIds = [];
      if (state.serve.src === out) await ensureServe(out, true);
      return;
    }

    const fresh = [];
    for (const m of norms) {
      if (!sync.seen.has(String(m.id))) { sync.seen.add(String(m.id)); fresh.push(m); }
    }
    if (!fresh.length) return;
    sync.newIds = fresh.map((m) => m.id).slice(0, 300);
    // 有新内容了：这个会话的导出缓存已经过时，作废掉，下次选会话/点载入能拿到最新清单
    for (const k of [...exportCache.keys()]) {
      if (k.startsWith(runChat + '|')) exportCache.delete(k);
    }

    if (sync.mode === 'auto') {
      const sel = fresh.filter((m) => !sync.maxSizeMB || (m.size || 0) <= sync.maxSizeMB * 1024 * 1024);
      if (sel.length) {
        startDownloadJob(state.exports.get(key), sel.map((m) => m.id), { title: st(bgLang, 'srv.job.autoFollowName', { title: sync.title }), dir: sync.dir, threads: 4, limit: 2, delay: '1s' });
      }
    }
    if (state.serve.src === out) await ensureServe(out, true);
  } catch (e) {
    sync.err = String(e && e.message || e).slice(0, 200);
  } finally {
    sync.busy = false;
    if (sync.queued) { sync.queued = false; if (sync.timer) setTimeout(() => runSync().catch(() => {}), 1200); }
  }
}

function armSyncTimer(immediate) {
  if (sync.timer) { clearInterval(sync.timer); sync.timer = null; }
  if (immediate) runSync();
  sync.timer = setInterval(() => { runSync().catch(() => {}); }, sync.interval * 1000);
}

function startSync(body) {
  if (body.chatId) {
    const newId = String(body.chatId);
    if (newId !== sync.chatId) sync.seen = null;
    sync.chatId = newId;
    sync.title = String(body.title || sync.chatId);
  }
  if (body.interval != null) sync.interval = Math.max(20, Number(body.interval) || 60);
  if (body.mode != null) sync.mode = body.mode === 'auto' ? 'auto' : 'notify';
  if (body.maxSizeMB != null) sync.maxSizeMB = Number(body.maxSizeMB) || 0;
  if (body.count != null) sync.count = Math.max(20, Number(body.count) || 200);
  if (body.dir) sync.dir = body.dir;
  sync.newIds = [];
  sync.err = '';
  sync.runs = 0;
  saveSyncCfg();
  armSyncTimer(true);
}

function stopSync() {
  if (sync.timer) clearInterval(sync.timer);
  sync.timer = null;
  // 保留 chatId / 设置：开关只控制「是否在跑」，目标是持久化配置，下次一点就接着跟。
  sync.newIds = [];
}

/* ---------- 网页登录（验证码模式，独立会话；用 winpty 提供真控制台） ---------- */
// tdl login -T code 用 survey 交互，需要真正的控制台 stdin（管道会报 Incorrect function），
// 所以借 Git for Windows 自带的 winpty.exe 起一个隐藏伪终端，再把提示和输入转发到网页。
const WINPTY = [
  process.env.TDL_WINPTY || '',
  'C:\\Program Files\\Git\\usr\\bin\\winpty.exe',
  'C:\\Program Files (x86)\\Git\\usr\\bin\\winpty.exe',
].filter(Boolean).find((p) => { try { return fs.existsSync(p); } catch (e) { return false; } }) || '';

const TERM_ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*(?:\x07|\x1b\\)/g;
const LOGIN_PROMPT_RE = /^\?\s+(.+?):\s*(.*)$/;

const login = {
  proc: null, stdin: null, state: 'idle', // idle | starting | waiting | verifying | success | failed | cancelled
  label: '', hint: '', kind: '', awaiting: false,
  plain: '', all: '', events: [], seq: 0,
  startedAt: 0, endedAt: 0, exitCode: null,
  error: '', errorKey: '', errorVars: null, errorCode: '', account: '', proxy: '',
  sentCodeEvent: false, timer: null,
};

function loginKind(label) {
  const s = String(label || '').toLowerCase();
  if (/phone|number/.test(s)) return 'phone';
  if (/password/.test(s)) return 'password';
  if (/code/.test(s)) return 'code';
  return '';
}

// msg 可以是普通字符串（tdl 原始输出）或 K('key', vars)（按界面语言实时翻译）
function pushLoginEvent(type, msg, kind) {
  const isKey = !!(msg && typeof msg === 'object' && msg.k);
  const ev = { t: Date.now(), type, text: isKey ? st('zh-CN', msg.k, msg.p) : String(msg || ''), kind: kind || '' };
  if (isKey) { ev.k = msg.k; ev.p = msg.p || null; }
  login.events.push(ev);
  if (login.events.length > 40) login.events.shift();
}

function setLoginError(key, vars) {
  login.errorKey = key || '';
  login.errorVars = vars || null;
  login.error = key ? st('zh-CN', key, vars) : '';
}

function armLoginTimer(ms, key, vars) {
  clearTimeout(login.timer);
  login.timer = setTimeout(() => {
    if (!login.proc) return;
    login.state = 'failed';
    login.awaiting = false;
    login.endedAt = Date.now();
    setLoginError(key, vars);
    pushLoginEvent('error', K(key, vars));
    try { login.proc.kill(); } catch (e) {}
  }, ms);
}

function loginSnapshot(lang) {
  const L = lang || 'zh-CN';
  const fail = login.errorKey ? st(L, login.errorKey, login.errorVars) : (login.error || '');
  return {
    state: login.state,
    awaiting: login.awaiting,
    prompt: login.label,
    hint: login.hint,
    kind: login.kind,
    step: login.kind === 'phone' ? 1 : login.kind === 'code' ? 2 : login.kind === 'password' ? 3 : 0,
    events: login.events.slice(-24).map((e) => (e.k ? Object.assign({}, e, { text: st(L, e.k, e.p) }) : e)),
    fail,
    failCode: login.errorCode,
    account: login.account,
    exitCode: login.exitCode,
    elapsed: login.startedAt ? Math.round(((login.endedAt || Date.now()) - login.startedAt) / 1000) : 0,
    loggedIn: !!loginCache.ok,
    proxy: getProxy(),
    winpty: !!WINPTY,
    seq: login.seq,
  };
}

function loginOnData(d) {
  const S = d.toString('utf8');
  login.all = (login.all + S).slice(-24000);
  const plain = S.replace(TERM_ANSI, '');
  login.plain = (login.plain + plain).slice(-24000);

  if (!login.sentCodeEvent && /Sending Code\.\.\./.test(plain)) {
    login.sentCodeEvent = true;
    pushLoginEvent('info', K('srv.login.sentCode'));
  }

  if (!login.proc || login.awaiting) return;
  if (!(login.state === 'starting' || login.state === 'waiting' || login.state === 'verifying')) return;

  // 只认「当前最后一行」的 survey 提示：? Enter Code:        → 等待输入
  // 已被作答的回显（? Enter Code: 12345）或提示默认值（(+1 2025550123)）要区分开
  const cut = Math.max(login.plain.lastIndexOf('\n'), login.plain.lastIndexOf('\r'));
  const tail = (cut >= 0 ? login.plain.slice(cut + 1) : login.plain).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');
  const m = LOGIN_PROMPT_RE.exec(tail);
  if (!m) return;
  const rest = m[2].trim();
  const isHint = /^\(.*\)$/.test(rest);
  if (rest !== '' && !isHint) return;
  const label = m[1].trim();
  const kind = loginKind(label);
  if (!kind) return; // 只接管手机号 / 验证码 / 两步验证密码三种提示
  login.awaiting = true;
  login.label = label;
  login.kind = kind;
  login.hint = isHint ? rest : '';
  login.state = 'waiting';
  login.seq++;
  pushLoginEvent('prompt', label, kind);
  armLoginTimer(300000, 'srv.login.inputTimeout');
}

// 返回 { k, p }（界面语言无关），由 snapshot 按请求语言翻译
function loginFriendlyError(codeName, text, exitCode, signal) {
  const txt = String(text || '');
  if (codeName) {
    const map = {
      PHONE_CODE_INVALID: 'srv.login.codeInvalid',
      PHONE_CODE_EXPIRED: 'srv.login.codeExpired',
      PHONE_CODE_EMPTY: 'srv.login.codeEmpty',
      PASSWORD_HASH_INVALID: 'srv.login.pwHashInvalid',
      SESSION_PASSWORD_NEEDED: 'srv.login.pwNeeded',
      PHONE_NUMBER_INVALID: 'srv.login.phoneInvalid',
      PHONE_NUMBER_BANNED: 'srv.login.phoneBanned',
      PHONE_PASSWORD_FLOOD: 'srv.login.floodPw',
      USER_DEACTIVATED: 'srv.login.deactivated',
      AUTH_RESTART: 'srv.login.authRestart',
      AUTH_KEY_UNREGISTERED: 'srv.login.keyUnregistered',
    };
    if (map[codeName]) return K(map[codeName]);
    const flood = /^(?:FLOOD|FLOOD_PREMIUM)_WAIT_(\d+)$/.exec(codeName);
    if (flood) return K('srv.login.floodWait', { sec: flood[1] });
    return K('srv.login.rpcError', { code: codeName });
  }
  if (/context canceled/i.test(txt)) return K('srv.login.cancelled');
  if (/dial tcp|i\/o timeout|connection refused|connection reset|proxyconnect|socks connect|EOF|no such host|deadline exceeded/i.test(txt)) {
    return K('srv.login.netFail');
  }
  return K('srv.login.failedExit', { code: exitCode, signal: signal ? '，' + signal : '' });
}

async function finishLoginSuccess() {
  // 新会话写进了主库：先停掉还拿着旧副本的串流进程，再把主库整份同步到各用途副本。
  // 副本同步完之前不切到 success，避免前端一看到成功就刷新会话、却拿到旧会话副本。
  if (state.serve.proc) { try { state.serve.proc.kill(); } catch (e) {} }
  state.serve = { proc: null, src: null, base: '' };
  await new Promise((r) => setTimeout(r, 800));
  // 残留的 tdl 子进程退出时释放 BoltDB 文件锁有延迟，失败时多试几轮。
  let syncOk = false;
  for (let i = 0; i < 5 && !syncOk; i++) {
    syncOk = syncStores(true);
    if (!syncOk) await new Promise((r) => setTimeout(r, 1000));
  }
  if (!syncOk) {
    login.state = 'failed';
    login.endedAt = Date.now();
    setLoginError('srv.login.copySyncFail');
    pushLoginEvent('error', K('srv.login.copySyncFail'));
    return;
  }
  loginCache = { at: Date.now(), ok: true, everOk: true };
  state.chatsCache = null;
  exportCache.clear();
  sync.last = null;
  if (login.state === 'cancelled') return;
  login.state = 'success';
  setLoginError('');
  login.seq++;
  pushLoginEvent('ok', K('srv.login.successAccount', { account: login.account }));
  console.log('[login] success ' + login.account + ' proxy=' + (maskProxy(login.proxy) || '(direct)'));
  // 新登录主库只有 auth key、缺 peers access_hash 缓存：后台给 dl / serve 副本各预热一次，避免首次下载/预览踩 peer 解析失败
  setTimeout(async () => {
    try {
      await acquireDl();
      try { await warmPeers('dl', 90000); } finally { releaseDl(); }
      await warmPeers('serve', 90000);
    } catch (e) { console.error('[peers] 登录后预热异常: ' + e.message); }
  }, 2000);
}

function loginOnClose(p, code, signal) {
  if (login.proc !== p) return;
  login.proc = null;
  login.stdin = null;
  login.awaiting = false;
  clearTimeout(login.timer);
  login.endedAt = login.endedAt || Date.now();
  login.exitCode = code;
  if (login.state === 'cancelled' || login.state === 'failed') return;

  // 用去掉 ANSI 转义后的文本解析，否则用户名会带上 \x1b[0m 之类的尾巴
  const text = login.plain;
  const okMatch = /Login successfully!\s*ID:\s*(\d+),\s*Username:\s*([^\s\r\n\x00-\x1f]*)/i.exec(text);
  if (okMatch) {
    login.account = okMatch[2] ? okMatch[1] + ' @' + okMatch[2] : 'ID ' + okMatch[1];
    setLoginError('');
    finishLoginSuccess().catch((e) => {
      console.error('[login] post success error: ' + e.message);
      login.state = 'failed';
      setLoginError('srv.login.copySyncFailMsg', { err: e.message });
      pushLoginEvent('error', K('srv.login.copySyncFailMsg', { err: e.message }));
    });
    return;
  }
  const errCode = (/rpc error code \d+: ([A-Z0-9_]+)/.exec(text) || [])[1] || '';
  login.errorCode = errCode;
  const fe = loginFriendlyError(errCode, text, code, signal);
  setLoginError(fe.k, fe.p);
  login.state = 'failed';
  login.seq++;
  pushLoginEvent('error', fe);
  console.error('[login] failed code=' + code + ' rpc=' + errCode);
}

function spawnLoginProcess(proxy) {
  const args = ['login', '-T', 'code'];
  if (proxy) args.push('--proxy', proxy);
  let cmd, argv;
  if (process.env.TDL_LOGIN_CMD) {
    // 调试 / 自动化测试用：用一条自定义命令替换 tdl.exe（JSON 数组），其余参数照常追加
    const c = JSON.parse(process.env.TDL_LOGIN_CMD);
    cmd = c[0];
    argv = c.slice(1).concat(args);
  } else {
    if (!WINPTY) throw new Error(st(bgLang, 'srv.login.noWinpty'));
    cmd = WINPTY;
    argv = ['-Xallow-non-tty', TDL].concat(args);
  }
  return spawn(cmd, argv, { cwd: ROOT, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
}

function startLogin(proxyInput, lang) {
  const L = lang || 'zh-CN';
  if (login.proc) return { ok: false, error: st(L, 'srv.login.busy') };
  if (!process.env.TDL_LOGIN_CMD && !WINPTY) return { ok: false, error: st(L, 'srv.login.noWinptyHint') };
  let proxy = getProxy();
  if (proxyInput !== undefined && proxyInput !== null) {
    const n = normalizeProxy(proxyInput);
    if (n === null) return { ok: false, error: st(L, 'srv.proxy.badFormat') };
    if (n !== settings.proxy) { settings.proxy = n; saveSettings(); }
    proxy = n;
  }
  Object.assign(login, {
    proc: null, stdin: null, state: 'starting', label: '', hint: '', kind: '', awaiting: false,
    plain: '', all: '', events: [], startedAt: Date.now(), endedAt: 0, exitCode: null,
    error: '', errorKey: '', errorVars: null, errorCode: '', account: '', sentCodeEvent: false, proxy, seq: login.seq + 1,
  });
  login.events = [];
  pushLoginEvent('info', K('srv.login.started'));
  pushLoginEvent('info', K('srv.login.proxyLine', { proxy: maskProxy(proxy) || st(L, 'srv.login.direct') }));
  let p;
  try { p = spawnLoginProcess(proxy); }
  catch (e) {
    login.state = 'failed';
    login.endedAt = Date.now();
    setLoginError('srv.login.spawnFail', { err: e.message });
    pushLoginEvent('error', K('srv.login.spawnFail', { err: e.message }));
    return { ok: false, error: st(L, 'srv.login.spawnFail', { err: e.message }) };
  }
  login.proc = p;
  login.stdin = p.stdin;
  if (p.stdin) p.stdin.on('error', () => {});
  p.stdout.on('data', (d) => { if (login.proc === p) loginOnData(d); });
  p.stderr.on('data', (d) => { if (login.proc === p) loginOnData(d); });
  p.on('error', (e) => {
    if (login.proc !== p) return;
    login.state = 'failed';
    login.endedAt = Date.now();
    login.awaiting = false;
    setLoginError('srv.login.spawnFail', { err: e.message });
    clearTimeout(login.timer);
    pushLoginEvent('error', K('srv.login.spawnFail', { err: e.message }));
  });
  p.on('close', (code, signal) => loginOnClose(p, code, signal));
  armLoginTimer(60000, 'srv.login.connectTimeout');
  return { ok: true };
}

function submitLoginInput(raw, lang) {
  const L = lang || 'zh-CN';
  if (!login.proc || !login.awaiting) return { ok: false, error: st(L, 'srv.login.notAwaiting') };
  const kind = login.kind;
  let v = String(raw == null ? '' : raw).trim();
  if (!v) return { ok: false, error: st(L, 'srv.login.emptyInput') };
  if (kind === 'phone') {
    v = v.replace(/[\s\-()]/g, '');
    if (!/^\+\d{7,15}$/.test(v)) return { ok: false, error: st(L, 'srv.login.phoneFormat') };
  } else if (kind === 'code') {
    v = v.replace(/\s+/g, '');
    if (!/^[A-Za-z0-9]{3,12}$/.test(v)) return { ok: false, error: st(L, 'srv.login.codeFormat') };
  } else if (kind === 'password') {
    if (!v) return { ok: false, error: st(L, 'srv.login.needPassword') };
  }
  try { login.stdin.write(v + '\r\n'); }
  catch (e) { return { ok: false, error: st(L, 'srv.login.writeFail', { err: e.message }) }; }
  const shown = (kind === 'code' || kind === 'password') ? '•'.repeat(Math.min(12, Math.max(4, v.length))) : v;
  pushLoginEvent('input', shown, kind);
  login.awaiting = false;
  login.state = 'verifying';
  login.seq++;
  armLoginTimer(120000, 'srv.login.respTimeout');
  return { ok: true };
}

/* ---------- 系统终端登录回退（不依赖 winpty / Git for Windows） ---------- */
const TERMINAL_LOGIN_BAT = path.join(DATA, 'terminal-login.cmd');
const TERMINAL_LOGIN_MARK = path.join(DATA, 'terminal-login.done');
const terminalLogin = { proc: null, active: false, syncing: false };

function batEscape(v) {
  return String(v).replace(/%/g, '%%').replace(/"/g, '');
}

function startTerminalLogin(proxyInput, lang) {
  const L = lang || 'zh-CN';
  if (login.proc) return { ok: false, error: st(L, 'srv.login.webInProgress') };
  if (terminalLogin.active) return { ok: false, error: st(L, 'srv.login.terminalActive') };
  let proxy = getProxy();
  if (proxyInput !== undefined && proxyInput !== null) {
    const n = normalizeProxy(proxyInput);
    if (n === null) return { ok: false, error: st(L, 'srv.proxy.badFormat') };
    if (n !== settings.proxy) { settings.proxy = n; saveSettings(); }
    proxy = n;
  }
  try { if (fs.existsSync(TERMINAL_LOGIN_MARK)) fs.unlinkSync(TERMINAL_LOGIN_MARK); } catch (e) {}

  const callKw = /\.(cmd|bat)$/i.test(TDL) ? 'call ' : '';
  const tdlLine = callKw + '"' + batEscape(TDL) + '" login -T code --storage "type=bolt,path=' + batEscape(MAIN_STORE) + '"' +
    (proxy ? ' --proxy "' + batEscape(proxy) + '"' : '');
  const markQ = '"' + batEscape(TERMINAL_LOGIN_MARK) + '"';
  const bat = [
    '@echo off',
    'chcp 65001 >nul',
    'setlocal',
    'title tdl Login (Independent Session)',
    'echo ==========================================================',
    'echo  Logging in via tdl login -T code (independent session).',
    'echo  Telegram Desktop is NOT touched. Do NOT log it out.',
    'echo ==========================================================',
    'echo.',
    tdlLine,
    'set "RC=%ERRORLEVEL%"',
    `if "%RC%"=="0" echo ok>${markQ}`,
    'echo.',
    'if "%RC%"=="0" (echo Done. The browser will sync automatically; you can close this window.) else (echo Login failed or cancelled.)',
    'pause',
    '',
  ].join('\r\n');
  try { fs.writeFileSync(TERMINAL_LOGIN_BAT, bat, 'utf8'); }
  catch (e) { return { ok: false, error: st(L, 'srv.login.batFail', { err: e.message }) }; }

  clearTimeout(login.timer);
  Object.assign(login, {
    proc: null, stdin: null, state: 'starting', label: '', hint: '', kind: '', awaiting: false,
    plain: '', all: '', events: [], startedAt: Date.now(), endedAt: 0, exitCode: null,
    error: '', errorKey: '', errorVars: null, errorCode: '', account: '', proxy, seq: login.seq + 1,
  });
  pushLoginEvent('info', K('srv.login.terminalRequested'));
  pushLoginEvent('info', K('srv.login.terminalInstructions'));

  let p;
  try {
    p = spawn('cmd.exe', ['/d', '/c', TERMINAL_LOGIN_BAT], { detached: true, stdio: 'ignore', windowsHide: false });
  } catch (e) {
    login.state = 'failed';
    setLoginError('srv.login.terminalOpenFail', { err: e.message });
    pushLoginEvent('error', K('srv.login.terminalOpenFail', { err: e.message }));
    return { ok: false, error: st(L, 'srv.login.terminalOpenFail', { err: e.message }) };
  }
  terminalLogin.proc = p;
  terminalLogin.active = true;
  p.on('error', (e) => {
    terminalLogin.proc = null;
    terminalLogin.active = false;
    login.state = 'failed';
    setLoginError('srv.login.terminalExitFail', { err: e.message });
    pushLoginEvent('error', K('srv.login.terminalExitFail', { err: e.message }));
  });
  p.on('close', () => {
    terminalLogin.proc = null;
    terminalLogin.active = false;
    let marked = false;
    try { marked = fs.existsSync(TERMINAL_LOGIN_MARK); } catch (e) {}
    if (!marked && login.state === 'starting') {
      login.state = 'cancelled';
      login.endedAt = Date.now();
      login.seq++;
      pushLoginEvent('info', K('srv.login.terminalClosed'));
    }
    maybeSyncTerminalLogin();
  });
  p.unref();
  return { ok: true };
}

async function maybeSyncTerminalLogin() {
  if (terminalLogin.syncing || login.state === 'success' || login.state === 'cancelled') return;
  let marked = false;
  try { marked = fs.existsSync(TERMINAL_LOGIN_MARK); } catch (e) {}
  if (!marked) return;
  terminalLogin.syncing = true;
  terminalLogin.active = false;
  try {
    login.account = '';
    await finishLoginSuccess();
  } catch (e) {
    login.state = 'failed';
    setLoginError('srv.login.terminalSyncFail', { err: (e && e.message) || e });
    pushLoginEvent('error', K('srv.login.terminalSyncFail', { err: (e && e.message) || e }));
  } finally {
    terminalLogin.syncing = false;
  }
}

function cancelLogin(lang) {
  const L = lang || 'zh-CN';
  clearTimeout(login.timer);
  if (terminalLogin.proc) {
    const pid = terminalLogin.proc.pid;
    terminalLogin.proc = null;
    terminalLogin.active = false;
    try { spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {}); } catch (e) {}
  }
  if (!login.proc) {
    if (login.state === 'starting' || login.state === 'waiting' || login.state === 'verifying') login.state = 'cancelled';
    return loginSnapshot(L);
  }
  login.state = 'cancelled';
  login.endedAt = Date.now();
  login.awaiting = false;
  login.seq++;
  try { login.proc.kill(); } catch (e) {}
  pushLoginEvent('info', K('srv.login.cancelledInfo'));
  return loginSnapshot(L);
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  const p = u.pathname;
  const lang = reqLang(req);
  bgLang = lang;

  try {
    if (p === '/' || p === '/index.html') return serveStatic(res, 'index.html');
    if (p.startsWith('/static/')) return serveStatic(res, p.slice(8));

    if (p === '/api/status') {
      const v = await tdl(['version'], 8000);
      const logged = v.code === 0;
      return json(res, 200, {
        ok: true,
        version: (v.out.match(/Version:\s*(\S+)/) || [])[1] || 'unknown',
        tdlPath: TDL,
        serve: !!state.serve.proc,
        jobs: [...state.jobs.values()].map((j) => ({ id: j.id, name: loc(lang, j.nameKey ? K(j.nameKey, j.nameVars) : j.name), state: j.state, total: j.total, got: j.got, done: j.done })),
      });
    }

    /* ---- 网页登录 / 代理设置 ---- */
    if (p === '/api/login') {
      if (terminalLogin.active) maybeSyncTerminalLogin().catch(() => {});
      return json(res, 200, Object.assign({ ok: true }, loginSnapshot(lang)));
    }

    if (p === '/api/login/start' && req.method === 'POST') {
      const b = await readBody(req);
      const hasProxy = b && Object.prototype.hasOwnProperty.call(b, 'proxy');
      const r = startLogin(hasProxy ? b.proxy : undefined, lang);
      return json(res, 200, Object.assign({}, loginSnapshot(lang), { ok: r.ok, error: r.error || '' }));
    }

    if (p === '/api/login/terminal' && req.method === 'POST') {
      const b = await readBody(req);
      const hasProxy = b && Object.prototype.hasOwnProperty.call(b, 'proxy');
      const r = startTerminalLogin(hasProxy ? b.proxy : undefined, lang);
      return json(res, 200, Object.assign({}, loginSnapshot(lang), { ok: r.ok, error: r.error || '' }));
    }

    if (p === '/api/login/input' && req.method === 'POST') {
      const b = await readBody(req);
      const r = submitLoginInput(b.value, lang);
      return json(res, 200, Object.assign({}, loginSnapshot(lang), { ok: r.ok, error: r.error || '' }));
    }

    if (p === '/api/login/cancel' && req.method === 'POST') {
      return json(res, 200, Object.assign({}, cancelLogin(lang), { ok: true, error: '' }));
    }

    if (p === '/api/proxy' && req.method === 'POST') {
      const b = await readBody(req);
      const n = normalizeProxy(b.proxy);
      if (n === null) return json(res, 200, { ok: false, error: st(lang, 'srv.proxy.badFormat') });
      const changed = n !== settings.proxy;
      settings.proxy = n;
      saveSettings();
      if (changed) {
        // 串流进程的命令行里写死了旧代理，切代理后停掉它，下次预览按新代理重启
        if (state.serve.proc) { try { state.serve.proc.kill(); } catch (e) {} }
        state.serve = { proc: null, src: null, base: '' };
        state.chatsCache = null;
        loginCache = { at: 0, ok: loginCache.ok, everOk: loginCache.everOk };
      }
      return json(res, 200, { ok: true, proxy: n, changed });
    }

    if (p === '/api/proxy/test' && req.method === 'POST') {
      const b = await readBody(req);
      const proxy = normalizeProxy(b.proxy);
      if (proxy === null) return json(res, 200, { ok: false, error: st(lang, 'srv.proxy.badFormatShort') });
      if (!proxy) return json(res, 200, { ok: false, error: st(lang, 'srv.proxy.empty') });
      try { return json(res, 200, await testProxyHandshake(proxy, lang)); }
      catch (e) { return json(res, 200, { ok: false, error: st(lang, 'srv.proxy.parseFail') }); }
    }

    if (p === '/api/chats') {
      const force = /[?&]force=1/.test(req.url || '');
      if (!force && state.chatsCache && state.chatsCache.lang === lang && Date.now() - state.chatsCache.at < 120000) {
        return json(res, 200, state.chatsCache.data);
      }
      const r = await tdl(['chat', 'ls', '-o', 'json'], 90000);
      if (r.code !== 0) return json(res, 200, { ok: false, error: (r.err || r.out || st(lang, 'srv.err.chatsNotLogged')).slice(0, 600) });
      let raw;
      try { raw = JSON.parse(r.out); } catch (e) { return json(res, 200, { ok: false, error: st(lang, 'srv.err.chatsParseFail') }); }
      const payload = { ok: true, chats: normalizeChats(raw, lang) };
      state.chatsCache = { at: Date.now(), data: payload, lang };
      loginCache.ok = true; loginCache.everOk = true; loginCache.at = Date.now();
      return json(res, 200, payload);
    }

    if (p === '/api/export' && req.method === 'POST') {
      const b = await readBody(req);
      if (!b.chatId) return json(res, 400, { ok: false, error: st(lang, 'srv.err.needChatId') });
      const wantCount = Number(b.count) || 200;
      const modeTag = b.mode === 'last' ? 'last' + wantCount : 'all';
      const cacheKey = String(b.chatId) + '|' + modeTag;
      // 用户手动点「载入消息 / 载入新内容」时必须真的回源重新导出，不能拿缓存糊弄
      const fresh = b.fresh === true || b.fresh === 1 || b.fresh === '1';

      // 某些会话导出一条就要几秒，整份清单可能两三分钟。来回切换会话时
      // 重复等同一份清单毫无意义，短时间内直接复用。
      const hit = !fresh && exportCache.get(cacheKey);
      if (hit && Date.now() - hit.at < EXPORT_TTL) {
        state.exports.set(hit.src, hit.item);
        return json(res, 200, {
          ok: true, src: hit.src, count: hit.item.norms.length,
          messages: hit.item.norms, title: b.title || hit.item.title, cached: true,
        });
      }

      const out = path.join(DATA, 'export-' + String(b.chatId).replace(/[^\w-]/g, '') + '-' + modeTag + '.json');
      const args = ['chat', 'export', '-c', String(b.chatId), '-o', out, '--with-content'];
      if (b.mode === 'last') args.push('-T', 'last', '-i', String(wantCount));

      abortActiveExport();
      let aborted = false;
      const r = await tdl(args, 15 * 60 * 1000, (kill) => {
        activeExportKill = () => { aborted = true; kill(); };
      });
      activeExportKill = null;
      if (aborted) return json(res, 200, { ok: false, aborted: true, error: st(lang, 'srv.err.exportAborted') });
      if (r.code !== 0) return json(res, 200, { ok: false, error: (r.err || r.out || st(lang, 'srv.err.exportFail')).slice(0, 800) });
      let raw;
      try { raw = JSON.parse(fs.readFileSync(out, 'utf8')); } catch (e) { return json(res, 200, { ok: false, error: st(lang, 'srv.err.exportParseFail') }); }
      const norms = normalizeMessages(raw);
      const src = path.basename(out);
      const item = { file: out, raw, norms, title: b.title || String(b.chatId) };
      state.exports.set(src, item);

      if (exportCache.size >= 20) {
        let oldestKey = null, oldestAt = Infinity;
        for (const [k, v] of exportCache) if (v.at < oldestAt) { oldestAt = v.at; oldestKey = k; }
        if (oldestKey) exportCache.delete(oldestKey);
      }
      exportCache.set(cacheKey, { at: Date.now(), src, item });

      return json(res, 200, { ok: true, src, count: norms.length, messages: norms, title: b.title || String(b.chatId) });
    }

    if (p === '/api/serve' && req.method === 'POST') {
      const b = await readBody(req);
      const key = String(b.src || '');
      const item = state.exports.get(key);
      if (!item) return json(res, 404, { ok: false, error: st(lang, 'srv.err.loadFirst') });
      const ok = await ensureServe(item.file, !!b.force);
      return json(res, 200, { ok, port: SERVE_PORT, error: ok ? '' : (state.serve.err || st(lang, 'srv.serve.startFail')) });
    }

    if (p === '/api/download' && req.method === 'POST') {
      const b = await readBody(req);
      const item = state.exports.get(String(b.src || ''));
      if (!item) return json(res, 404, { ok: false, error: st(lang, 'srv.err.loadFirst') });
      const r = startDownloadJob(item, b.ids || [], { dir: b.dir, threads: b.threads, limit: b.limit, delay: b.delay, title: b.title });
      if (r.error) return json(res, 200, { ok: false, error: r.error });
      return json(res, 200, { ok: true, jobId: r.jobId, total: r.total, dir: r.dir });
    }

    if (p === '/api/sync') {
      return json(res, 200, {
        ok: true,
        running: !!sync.timer,
        chatId: sync.chatId,
        title: sync.title,
        interval: sync.interval,
        mode: sync.mode,
        maxSizeMB: sync.maxSizeMB,
        count: sync.count,
        lastRun: sync.lastRun,
        lastCount: sync.lastCount,
        runs: sync.runs,
        err: loc(lang, sync.err),
        newIds: sync.newIds,
      });
    }

    if (p === '/api/sync/start' && req.method === 'POST') {
      const b = await readBody(req);
      if (!b.chatId && !sync.chatId) return json(res, 200, { ok: false, error: st(lang, 'srv.err.syncPickChat') });
      const logged = await checkLogin(false);
      if (!logged) return json(res, 200, { ok: false, error: st(lang, 'srv.err.syncNotLogged') });
      startSync(b);
      return json(res, 200, { ok: true, interval: sync.interval, mode: sync.mode, title: sync.title, chatId: sync.chatId });
    }

    if (p === '/api/sync/stop' && req.method === 'POST') {
      stopSync();
      return json(res, 200, { ok: true });
    }

    if (p === '/api/sync/config' && req.method === 'POST') {
      const b = await readBody(req);
      const next = {};
      if (b.chatId) {
        const newId = String(b.chatId);
        if (newId !== sync.chatId) {
          sync.chatId = newId;
          sync.title = String(b.title || newId);
          sync.seen = null;
          sync.newIds = [];
        } else if (b.title) sync.title = String(b.title);
      }
      if (b.interval != null) sync.interval = Math.max(20, Number(b.interval) || 60);
      if (b.count != null) sync.count = Math.max(20, Number(b.count) || 200);
      if (b.mode != null) sync.mode = b.mode === 'auto' ? 'auto' : 'notify';
      if (b.maxSizeMB != null) sync.maxSizeMB = Math.max(0, Number(b.maxSizeMB) || 0);
      if (b.dir) sync.dir = b.dir;
      saveSyncCfg();
      if (sync.timer) {
        // 正在跟进：新间隔立刻生效；换了目标会话就马上按新目标检查一次
        armSyncTimer(!!b.chatId);
      }
      return json(res, 200, { ok: true, chatId: sync.chatId, title: sync.title, interval: sync.interval, mode: sync.mode, count: sync.count, maxSizeMB: sync.maxSizeMB, running: !!sync.timer });
    }

    if (p === '/api/sync/latest') {
      const l = sync.last;
      if (!l || String(l.chatId) !== String(sync.chatId)) return json(res, 200, { ok: false, error: st(lang, 'srv.err.syncNoLatest') });
      return json(res, 200, { ok: true, chatId: l.chatId, src: l.src, at: l.at, title: l.title, messages: l.norms, newIds: sync.newIds });
    }

    if (p === '/api/sync/ack' && req.method === 'POST') {
      sync.newIds = [];
      return json(res, 200, { ok: true });
    }

    if (p === '/api/jobs') {
      return json(res, 200, {
        jobs: [...state.jobs.values()].map((j) => {
          let pct = Number(j.pct) || 0;
          if (j.state === 'finished') pct = 100;
          else if (j.state === 'queued') pct = 0;
          else if (j.total > 0) pct = Math.min(100, (j.got / j.total) * 100);
          const speed = j.state === 'running' ? Math.round(Math.max(j.speed || 0, j.diskSpeed || 0)) : 0;
          const waitSec = j.state === 'running' ? Math.max(0, Math.floor((Date.now() - (j.lastAdvanceAt || j.runStart || Date.now())) / 1000)) : 0;
          const elapsed = j.elapsedMs != null ? j.elapsedMs : (j.runStart ? Date.now() - j.runStart : 0);
          return {
            id: j.id, name: j.nameKey ? st(lang, j.nameKey, j.nameVars) : j.name, state: j.state, total: j.total, got: j.got || 0, done: j.done, dir: j.dir,
            added: j.added, err: jobErr(j, lang),
            pct: Math.round(pct * 10) / 10,
            speed,
            count: j.count || 0,
            doneCount: j.doneCount || 0,
            cur: j.cur || '',
            waitSec,
            elapsed: Math.round((elapsed || 0) / 1000),
            tail: (j.lines || []).slice(-3).map((x) => loc(lang, x)).join(' ').replace(/\s+/g, ' ').slice(-200),
          };
        }),
      });
    }

    if (p === '/api/jobs/resume' && req.method === 'POST') {
      const b = await readBody(req);
      const j = state.jobs.get(Number(b.jobId));
      if (!j) return json(res, 200, { ok: false, error: st(lang, 'srv.err.jobNotFound') });
      if (j.state === 'running' || j.state === 'queued') return json(res, 200, { ok: false, error: st(lang, 'srv.err.jobRunning') });
      if (j.subFile && Array.isArray(j.dlArgs)) {
        if (!fs.existsSync(j.subFile)) return json(res, 200, { ok: false, error: st(lang, 'srv.err.subsetLost') });
        j.done = 0; j.stopped = 0; j.state = 'queued'; j.err = ''; j.errKey = ''; j.errVars = null; j.lines = [];
        j.got = 0; j.pct = 0; j.base = -1; j.added = 0; j.elapsedMs = 0;
        j.stallRetried = false; j.failReason = ''; j.failReasonKey = ''; j.internalRestart = false;
        launchDownloadProc(j, j.dlArgs.filter((a) => a !== '--takeout'));
        return json(res, 200, { ok: true });
      }
      if (j.kind === 'url' && j.url) {
        watch.seen.delete(j.url);
        const ok = enqueueUrl(j.url);
        if (ok) state.jobs.delete(j.id);
        return json(res, 200, ok ? { ok: true, requeued: true } : { ok: false, error: st(lang, 'srv.err.requeueFail') });
      }
      return json(res, 200, { ok: false, error: st(lang, 'srv.err.noResume') });
    }

    if (p === '/api/jobs/stop' && req.method === 'POST') {
      const b = await readBody(req);
      const j = state.jobs.get(Number(b.jobId));
      if (j) {
        j.stopped = 1;
        if (j.proc) { try { j.proc.kill(); } catch (e) {} j.state = 'stopped'; }
        else if (j.state === 'queued') { j.state = 'stopped'; j.done = 1; }
      }
      return json(res, 200, { ok: true });
    }

    if (p === '/api/watch') {
      return json(res, 200, {
        ok: true,
        on: watch.on,
        alive: !!watch.proc,
        logged: loginCache.ok,
        dir: watch.dir,
        pending: watch.queue.length,
        running: watch.running,
        recent: [...watch.seen].slice(-30),
      });
    }

    if (p === '/api/watch/toggle' && req.method === 'POST') {
      const b = await readBody(req);
      if (typeof b.on === 'boolean') watch.on = b.on;
      if (b.dir) { watch.dir = String(b.dir); fs.mkdirSync(watch.dir, { recursive: true }); }
      if (watch.on) startClipWatcher();
      return json(res, 200, { ok: true, on: watch.on, alive: !!watch.proc, dir: watch.dir });
    }

    if (p === '/api/watch/add' && req.method === 'POST') {
      const b = await readBody(req);
      const m = LINK_RE.exec(String(b.url || ''));
      if (!m) return json(res, 400, { ok: false, error: st(lang, 'srv.err.badLink') });
      if (b.dir) { watch.dir = String(b.dir); fs.mkdirSync(watch.dir, { recursive: true }); }
      const logged = await checkLogin(false);
      if (!logged) return json(res, 200, { ok: false, error: st(lang, 'srv.err.clipNotLogged') });
      const dup = watch.seen.has(m[0]);
      const ok = enqueueUrl(m[0]);
      return json(res, 200, { ok, dup, url: m[0] });
    }

    if (p === '/api/library') {
      // 列表本质是「已下载」记录：每次查询时核对本地文件是否还在。
      // 被拷走/删掉的文件仍保留记录，但标记 missing，前端划横线显示「已删除」。
      const checked = library.map((x) => {
        let st = null;
        try { st = fs.statSync(x.path); } catch (e) {}
        const exists = !!(st && st.isFile());
        return {
          ...x,
          missing: !exists,
          size: exists ? st.size : x.size,
          mtime: exists ? Math.round(st.mtimeMs) : x.mtime,
        };
      });
      const present = checked.filter((x) => !x.missing).sort((a, b) => b.mtime - a.mtime);
      const gone = checked.filter((x) => x.missing).sort((a, b) => b.mtime - a.mtime);
      const items = present.concat(gone);
      return json(res, 200, {
        ok: true,
        total: items.length,
        present: present.length,
        missing: gone.length,
        bytes: present.reduce((a, x) => a + (x.size || 0), 0),
        items: items.slice(0, 500),
      });
    }

    if (p === '/api/library/file') {
      const abs = String(u.searchParams.get('path') || '');
      if (!libPaths.has(abs)) { res.writeHead(403); return res.end('forbidden'); }
      return streamLocal(req, res, abs);
    }

    if (p === '/api/library/reveal' && req.method === 'POST') {
      const b = await readBody(req);
      const abs = String(b.path || '');
      if (!libPaths.has(abs)) return json(res, 403, { ok: false, error: st(lang, 'srv.err.notInLib') });
      try { if (!fs.statSync(abs).isFile()) throw new Error('not file'); }
      catch (e) { return json(res, 200, { ok: false, error: st(lang, 'srv.err.fileMoved') }); }
      try {
        // 必须把 /select, 和路径拆成两个参数。合成一个时 Node 会因路径含空格
        // 给整段加引号（"/select,C:\a b.mp4"），explorer 认不出开关就会退回默认的「文档」。
        spawn('explorer.exe', ['/select,', abs], { detached: true, windowsHide: false }).unref();
        return json(res, 200, { ok: true });
      } catch (e) {
        return json(res, 500, { ok: false, error: String(e) });
      }
    }

    if (p === '/api/library/scan' && req.method === 'POST') {
      const added = addLibraryDir(watch.dir, '');
      return json(res, 200, { ok: true, added, total: library.length });
    }

    if (p === '/api/library/remove' && req.method === 'POST') {
      const b = await readBody(req);
      const abs = String(b.path || '');
      const before = library.length;
      library = library.filter((x) => x.path !== abs);
      libPaths.clear();
      library.forEach((x) => libPaths.add(x.path));
      if (library.length !== before) saveLibrary();
      return json(res, 200, { ok: true, removed: before - library.length, total: library.length });
    }

    if (p === '/api/library/prune' && req.method === 'POST') {
      const keep = [];
      let removed = 0;
      for (const x of library) {
        try { if (fs.statSync(x.path).isFile()) keep.push(x); else removed++; }
        catch (e) { removed++; }
      }
      library = keep;
      libPaths.clear();
      keep.forEach((x) => libPaths.add(x.path));
      saveLibrary();
      return json(res, 200, { ok: true, removed, total: library.length });
    }

    if (p === '/api/media') {
      const peer = u.searchParams.get('peer') || '';
      const mid = u.searchParams.get('mid') || '';
      if (!peer || !mid) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('missing peer or mid');
      }
      return forwardMedia(req, res, servePath(peer, mid));
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found');
  } catch (e) {
    json(res, 500, { ok: false, error: String(e && e.message || e) });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('tdl webui listening on http://127.0.0.1:' + PORT);
  try { startClipWatcher(); } catch (e) {}
  try { addLibraryDir(watch.dir, ''); } catch (e) {}
  // 不再做启动预热：tdl 的调用是串行的，预热会占住队列，
  // 让用户点第一个会话时白等几十秒。登录状态由 /api/chats 顺带确认。
});

// 进程退出（含直接关闭黑窗口）时同步清理子进程，避免残留孤儿 tdl 锁住 session 副本或占用 8081 端口
process.on('exit', () => {
  const killP = (p) => { try { if (p && p.exitCode === null) p.kill(); } catch (e) {} };
  killP(state.serve.proc);
  killP(watch.proc);
  for (const j of state.jobs.values()) killP(j.proc);
});
process.on('SIGINT', () => {
  if (state.serve.proc) { try { state.serve.proc.kill(); } catch (e) {} }
  if (watch.proc) { try { watch.proc.kill(); } catch (e) {} }
  process.exit(0);
});
