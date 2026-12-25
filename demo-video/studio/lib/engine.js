'use strict';

/**
 * 網頁攝影棚的錄影引擎。
 * 一個場景是一支短腳本（scenes/*.js），用這裡的 Scene 物件操作真的頁面；
 * 引擎負責桌面、視窗、游標、鏡頭、字幕、說明卡，以及把畫面一格一格收下來合成影片。
 * 畫面直接跟瀏覽器要（不錄螢幕），所以不需要顯示器，Windows、macOS、Linux 做法相同。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const core = require('../../scripts/lib/core');

const { Blocked } = core;
const STAGE_DIR = path.join(__dirname, '..', 'stage');
const VENDOR = path.join(__dirname, '..', '..', 'vendor');
const VIEW = { width: 1920, height: 1080 };
const FADE = 0.35;
const CARD_TYPES = ['title', 'statement', 'compare', 'steps', 'numbers', 'grid', 'grow', 'spread', 'outro', 'custom'];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const now = () => Date.now() / 1000;
const sha = (text) => crypto.createHash('sha1').update(text).digest('hex');
const overlap = (a, b) => a && b && a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

// ---------- 專案 ----------

function loadProject(dir) {
  dir = path.resolve(dir || '.');
  const file = path.join(dir, 'studio.json');
  if (!fs.existsSync(file)) throw new Blocked(`找不到 ${file}`, '每支影片是一個資料夾，設定寫在裡面的 studio.json。', '先執行 node studio/studio.js init <資料夾> --name=產品名 --url=網址 建立一個。', '不要自己從零寫 studio.json。');
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) { throw new Blocked(`studio.json 不是合法的 JSON：${err.message}`, '設定由程式讀取。', '修正上面指出的位置（常見原因：少逗號、多逗號、用了單引號）。', '不要刪掉重建。'); }
  const problems = [];
  if (!cfg.name) problems.push('name（產品名稱）沒有填');
  if (!cfg.baseUrl && !cfg.serve) problems.push('baseUrl（App 的網址，例如 http://127.0.0.1:3000）和 serve（靜態網頁的資料夾）至少要填一個');
  if (cfg.baseUrl && !/^https?:\/\//.test(cfg.baseUrl)) problems.push('baseUrl 要以 http:// 或 https:// 開頭');
  if (!cfg.windows || Object.keys(cfg.windows).length === 0) problems.push('windows 至少要有一個視窗');
  for (const [name, def] of Object.entries(cfg.windows || {})) {
    if (!/^[a-z][a-z0-9-]*$/.test(name)) problems.push(`視窗代號「${name}」只能用小寫英數與連字號`);
    if (def.style && !['app', 'browser', 'none'].includes(def.style)) problems.push(`windows.${name}.style 只能是 app、browser、none`);
  }
  if (cfg.logo && !fs.existsSync(path.resolve(dir, cfg.logo))) problems.push(`logo 指到的檔案不存在：${cfg.logo}`);
  if (problems.length) throw new Blocked(`studio.json 有 ${problems.length} 個問題：\n  - ${problems.join('\n  - ')}`, '設定不對，錄到一半才會失敗。', '逐條修正後重跑同一個指令。', '不要略過。');
  cfg.dir = dir;
  cfg.out = path.join(dir, 'out');
  cfg.fps = cfg.fps || 30;
  cfg.smooth = Math.max(1, Math.min(8, Number(cfg.smooth) || 3)); // 鏡頭移動與說明卡用幾倍慢動作錄（之後加速回來）
  return cfg;
}

/** 場景檔：scenes 資料夾裡的 .js，照檔名排序。 */
function listScenes(cfg) {
  const dir = path.join(cfg.dir, 'scenes');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => /\.js$/.test(f) && !f.startsWith('_')).sort().map((f) => ({ name: f.replace(/\.js$/, ''), file: path.join(dir, f) }));
}

function findScene(cfg, name) {
  const all = listScenes(cfg);
  const key = String(name || '').replace(/\.js$/, '').replace(/^scenes[\\/]/, '');
  const hit = all.find((s) => s.name === key) || all.find((s) => s.name.replace(/^\d+[-_]/, '') === key);
  if (!hit) throw new Blocked(`找不到場景「${name}」。`, `scenes 資料夾裡有：${all.map((s) => s.name).join('、') || '（空的）'}`, '用上面列出的名稱。', '不要換資料夾。');
  return hit;
}

/** 場景的指紋：腳本或設定改過，之前的試跑與錄影就不算數。 */
function sceneHash(cfg, scene) {
  return sha(fs.readFileSync(scene.file, 'utf8') + fs.readFileSync(path.join(cfg.dir, 'studio.json'), 'utf8'));
}
const statePath = (cfg, scene, kind) => path.join(cfg.out, 'state', `${scene.name}.${kind}.json`);
function readState(cfg, scene, kind) { try { return JSON.parse(fs.readFileSync(statePath(cfg, scene, kind), 'utf8')); } catch { return null; } }
function writeState(cfg, scene, kind, data) { fs.mkdirSync(path.dirname(statePath(cfg, scene, kind)), { recursive: true }); fs.writeFileSync(statePath(cfg, scene, kind), JSON.stringify(data, null, 1)); }

// ---------- 瀏覽器與攝影棚 ----------

function playwright() { return require(path.join(VENDOR, 'playwright-core')); }

/** 開瀏覽器。登入狀態存在專案的 .profile 資料夾，login 指令登入一次，之後錄影都沿用。 */
async function launch(cfg, { headless = true } = {}) {
  const { chromium } = playwright();
  const args = ['--hide-scrollbars', '--force-device-scale-factor=1', '--disable-features=Translate,TranslateUI', '--autoplay-policy=no-user-gesture-required', '--lang=zh-TW'];
  const forced = process.env.DEMO_BROWSER;
  const order = forced ? [forced] : (process.platform === 'win32' ? ['msedge', 'chrome', ''] : ['', 'chrome', 'msedge']);
  const profile = path.join(cfg.dir, '.profile');
  const errors = [];
  for (const channel of order) {
    const pick = /[\\/]/.test(channel) ? { executablePath: channel } : (channel ? { channel } : {});
    try {
      return await chromium.launchPersistentContext(profile, { headless, args, viewport: headless ? VIEW : null, locale: cfg.locale || 'zh-TW', ...(cfg.timezone ? { timezoneId: cfg.timezone } : {}), ignoreHTTPSErrors: true, ...pick });
    } catch (err) { errors.push(`${channel || 'chromium'}: ${String(err.message).split('\n')[0]}`); }
  }
  throw new Blocked(`開不了瀏覽器：\n  ${errors.join('\n  ')}`, '需要一個 Chromium 系的瀏覽器（Edge 或 Chrome）。', '確認電腦有 Edge 或 Chrome，而且沒有另一個錄影指令還在跑（同一個專案一次只能跑一個）。裝在特別的位置時，把環境變數 DEMO_BROWSER 設成瀏覽器執行檔的完整路徑。', '不要改用別種方式錄影。');
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.gif': 'image/gif' };

/**
 * 開攝影棚。攝影棚的頁面掛在 App 自己的網址底下（/__studio__/），
 * 所以和 App 同源：登入的 cookie 照常送，「只允許同源嵌入」的頁面也放得進視窗。
 * 另外把「禁止被嵌入」的回應標頭拿掉，只影響這個錄影用的瀏覽器。
 */
async function openStudio(cfg, opts = {}) {
  let server = null;
  if (cfg.serve) server = await core.startServer({ root: cfg.serve }, cfg.dir);
  const base = (cfg.baseUrl || server.base).replace(/\/$/, '');
  const origin = new URL(base).origin;
  const context = await launch(cfg, opts);
  context.setDefaultTimeout(8000);
  const logo = cfg.logo ? path.resolve(cfg.dir, cfg.logo) : null;
  await context.route((url) => url.pathname.startsWith('/__studio__/'), async (route) => {
    const name = decodeURIComponent(new URL(route.request().url()).pathname.slice('/__studio__/'.length));
    const file = name === 'brand-logo' && logo ? logo : path.join(STAGE_DIR, path.basename(name));
    if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: 'not found' });
    return route.fulfill({ status: 200, contentType: MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', body: fs.readFileSync(file) });
  });
  await context.route('**/*', async (route) => {
    const req = route.request();
    let framed = false;
    try { framed = req.isNavigationRequest() && !!req.frame().parentFrame(); } catch { /* 服務工作者的請求沒有 frame */ }
    if (!framed) return route.fallback();
    try {
      const res = await route.fetch();
      const headers = { ...res.headers() };
      delete headers['x-frame-options'];
      for (const key of ['content-security-policy', 'content-security-policy-report-only']) if (headers[key]) headers[key] = headers[key].split(';').filter((part) => !/^\s*frame-ancestors/i.test(part)).join(';');
      return route.fulfill({ response: res, headers });
    } catch { return route.fallback(); }
  });
  const page = context.pages()[0] || await context.newPage();
  await page.setViewportSize(VIEW).catch(() => {});
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(String(err.message).split('\n')[0].slice(0, 200)));
  const studio = {
    cfg, context, page, base, origin, pageErrors,
    /** 回到乾淨的攝影棚（每個場景開頭都做一次）。 */
    async reset() {
      await page.goto(`${origin}/__studio__/index.html`, { waitUntil: 'load' });
      await page.evaluate((c) => window.stage.init(c), { name: cfg.name, logo: logo ? '/__studio__/brand-logo' : '', desktop: cfg.desktop !== false, accent: cfg.accent || '', clock: cfg.clock || '10:24', date: cfg.date || '' });
      await page.evaluate(() => document.fonts.ready).catch(() => {});
    },
    url(target) { return /^https?:\/\//.test(target || '') ? target : base + (String(target || '/').startsWith('/') ? '' : '/') + (target || '/'); },
    async close() { await context.close().catch(() => {}); if (server) await server.close().catch(() => {}); },
  };
  return studio;
}

// ---------- 收畫面 ----------

/** 跟瀏覽器要畫面：每畫一格就送來一張，存成檔案並記下時間。 */
async function startCapture(page, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const frames = [];
  let pending = Promise.resolve(), count = 0;
  cdp.on('Page.screencastFrame', (frame) => {
    cdp.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => {});
    const arrived = now();
    const stamp = frame.metadata && frame.metadata.timestamp;
    const t = stamp && Math.abs(stamp - arrived) < 2 ? stamp : arrived;
    const file = path.join(dir, `f${String(count++).padStart(6, '0')}.jpg`);
    frames.push({ t, file });
    const data = Buffer.from(frame.data, 'base64');
    pending = pending.then(() => fs.promises.writeFile(file, data));
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 95, maxWidth: VIEW.width, maxHeight: VIEW.height, everyNthFrame: 1 });
  return {
    frames,
    /** 等畫面靜下來（連續 0.3 秒沒有新的一格），最後幾格才不會漏掉。 */
    async drain() { for (let i = 0, last = -1, still = 0; i < 60 && still < 3; i++) { await sleep(100); still = frames.length === last ? still + 1 : 0; last = frames.length; } },
    async stop() { await cdp.send('Page.stopScreencast').catch(() => {}); await sleep(120); await pending; await cdp.detach().catch(() => {}); return frames; },
  };
}

/**
 * 時間對照：把錄影時的時間換成影片裡的時間。
 * segments 是要變速的區間 { t0, t1, speed }：等待快轉（speed > 1）、整段剪掉（Infinity）、慢動作錄的鏡頭移動（加速回來）。
 * 回傳每一格影片要用哪一格畫面。
 */
function pickFrames(frames, t0, t1, segments, fps) {
  const cuts = [...new Set([t0, t1, ...segments.flatMap((s) => [s.t0, s.t1])])].filter((t) => t >= t0 && t <= t1).sort((a, b) => a - b);
  const pieces = [];
  let outAt = 0;
  for (let i = 0; i + 1 < cuts.length; i++) {
    const a = cuts[i], b = cuts[i + 1], mid = (a + b) / 2;
    const speed = Math.max(1, ...segments.filter((s) => s.t0 <= mid && mid < s.t1).map((s) => s.speed));
    const length = speed === Infinity ? 0 : (b - a) / speed;
    pieces.push({ a, b, speed, out: outAt, length });
    outAt += length;
  }
  const total = outAt, count = Math.max(1, Math.round(total * fps));
  const picked = [];
  let piece = 0, cursor = 0;
  for (let n = 0; n < count; n++) {
    const tau = n / fps;
    while (piece + 1 < pieces.length && (pieces[piece].length === 0 || tau >= pieces[piece].out + pieces[piece].length)) piece++;
    const p = pieces[piece];
    const t = p.a + (tau - p.out) * (p.speed === Infinity ? 0 : p.speed);
    while (cursor + 1 < frames.length && frames[cursor + 1].t <= t) cursor++;
    picked.push(frames[cursor]);
  }
  const toOut = (t) => { let o = 0; for (const p of pieces) { if (t >= p.b) o = p.out + p.length; else if (t > p.a) return p.out + (p.speed === Infinity ? 0 : (t - p.a) / p.speed); } return o; };
  return { picked, seconds: count / fps, toOut };
}

function needFfmpeg() {
  const ffmpeg = core.findFfmpeg();
  if (!ffmpeg || !ffmpeg.full) throw new Blocked('找不到可以輸出 MP4 的 ffmpeg。', '要靠它把一格一格的畫面合成影片。', 'Windows 會用 vendor/ffmpeg 裡隨附的版本，確認那個資料夾還在。其他系統請安裝 ffmpeg 並放進 PATH，或用 FFMPEG 環境變數指定路徑。', '不要交出一堆圖片。');
  return ffmpeg;
}

function runFfmpeg(bin, args, feed) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ['-y', '-loglevel', 'error', ...args], { stdio: ['pipe', 'ignore', 'pipe'] });
    let stderr = '', broken = false;
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.stdin.on('error', () => { broken = true; });
    const done = new Promise((res) => child.on('close', res));
    (async () => {
      if (feed) await feed(async (buffer) => { if (broken) return; if (!child.stdin.write(buffer)) await Promise.race([new Promise((res) => child.stdin.once('drain', res)), done]); });
      child.stdin.end();
      const code = await done;
      if (code !== 0) reject(new Blocked(`ffmpeg 失敗：${stderr.trim().split('\n').pop()}`, '影片沒有產生。', '確認輸出資料夾可以寫入、磁碟有空間，再重跑。', '不要忽略這個錯誤。')); else resolve();
    })().catch(reject);
  });
}

/** 把挑好的畫面合成一段影片，頭尾淡入淡出。 */
async function encodeScene(picked, seconds, fps, outFile) {
  const ffmpeg = needFfmpeg();
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const fade = Math.min(FADE, seconds / 4);
  const filter = `scale=${VIEW.width}:${VIEW.height}:flags=lanczos,fade=t=in:st=0:d=${fade.toFixed(2)},fade=t=out:st=${(seconds - fade).toFixed(2)}:d=${fade.toFixed(2)}`;
  let cachedFile = null, cached = null;
  await runFfmpeg(ffmpeg.bin, ['-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', 'pipe:0', '-vf', filter, '-an', ...core.h264Args(ffmpeg.h264, 'final'), '-pix_fmt', 'yuv420p', '-r', String(fps), '-video_track_timescale', '15360', outFile], async (write) => {
    for (const frame of picked) { if (frame.file !== cachedFile) { cachedFile = frame.file; cached = fs.readFileSync(cachedFile); } await write(cached); }
  });
}

/** 把幾格畫面拼成一張總覽圖，讓人或模型一眼檢查。 */
async function contactSheet(files, outFile) {
  const ffmpeg = needFfmpeg();
  const cols = files.length <= 4 ? 2 : 3, rows = Math.ceil(files.length / cols);
  await runFfmpeg(ffmpeg.bin, ['-f', 'image2pipe', '-framerate', '1', '-c:v', 'mjpeg', '-i', 'pipe:0', '-vf', `scale=960:540,tile=${cols}x${rows}:padding=8:margin=8:color=0x101828`, '-frames:v', '1', '-q:v', '3', outFile], async (write) => { for (const file of files) await write(fs.readFileSync(file)); });
}

// ---------- 列出畫面上的元素 ----------

/** 在頁面裡找出可以點、可以打字、值得推近的東西，並替每一個想一個選擇器。 */
async function scanElements(frame) {
  return frame.evaluate(() => {
    const act = 'a,button,input,textarea,select,summary,[role=button],[role=tab],[role=link],[role=menuitem],[role=checkbox],[role=switch],[role=option],[onclick],[contenteditable=""],[contenteditable=true]';
    const see = 'h1,h2,h3,table,img,svg,canvas,video,[role=dialog],[role=alert],form';
    const picked = [...new Set([...document.querySelectorAll(act + ',' + see)])];
    const rows = [];
    const textOf = (el) => (el.getAttribute('aria-label') || el.placeholder || el.innerText || el.value || el.alt || '').replace(/\s+/g, ' ').trim();
    const q = (s) => s.replace(/["\\]/g, '\\$&');
    const stable = (id) => id && !/\d{4,}|^[:\d]|[a-f0-9]{8}/i.test(id);
    for (const el of picked) {
      const r = el.getBoundingClientRect();
      if (r.width < 6 || r.height < 6 || ['HTML', 'BODY'].includes(el.tagName)) continue;
      if (el.tagName !== 'svg' && el.closest('svg')) continue;
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) continue;
      const tag = el.tagName.toLowerCase();
      const acts = el.matches(act);
      if (!acts && ['img', 'svg', 'canvas', 'video'].includes(tag) && (r.width < 90 || r.height < 60)) continue;
      const text = textOf(el), short = text.slice(0, 24);
      const tries = [];
      if (stable(el.id)) tries.push('#' + CSS.escape(el.id));
      for (const attr of ['data-testid', 'data-test', 'name', 'aria-label', 'placeholder', 'title']) { const v = el.getAttribute(attr); if (v && v.length <= 40) tries.push(`${tag}[${attr}="${q(v)}"]`); }
      if (acts && short && short.length <= 20 && !/["\\]/.test(short) && !['input', 'textarea', 'select'].includes(tag)) tries.push(`${tag}:has-text("${short}")`);
      if (['h1', 'h2', 'h3'].includes(tag) && short && !/["\\]/.test(short)) tries.push(`${tag}:has-text("${short}")`);
      const cls = [...el.classList].find((c) => !/\d{3,}|^(is-|has-|active|selected|hover|focus)/.test(c) && c.length < 30);
      if (cls) tries.push(`${tag}.${CSS.escape(cls)}`);
      tries.push(tag);
      const inView = r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
      rows.push({ tries, tag, acts, type: el.type || '', text: text.slice(0, 40), x: r.x, y: r.y, w: r.width, h: r.height, inView });
    }
    return rows;
  });
}

/** 替每個元素選一個「只對到它」的選擇器（用 Playwright 實際數過）。 */
async function listElements(frameLocator, frame) {
  const rows = (await scanElements(frame)).filter((r) => r.inView).slice(0, 80);
  for (const row of rows) {
    row.selector = '';
    for (const candidate of row.tries) {
      let count = 0;
      try { count = await frameLocator.locator(candidate).count(); } catch { continue; }
      if (count === 1) { row.selector = candidate; break; }
      if (count > 1 && count <= 40 && !row.fallback) {
        const loc = frameLocator.locator(candidate);
        for (let i = 0; i < count; i++) { const b = await loc.nth(i).boundingBox().catch(() => null); if (b && Math.abs(b.width - row.w) < 3 && Math.abs(b.height - row.h) < 3) { const p = await loc.nth(i).evaluate((el) => { const r = el.getBoundingClientRect(); return [r.x, r.y]; }).catch(() => null); if (p && Math.abs(p[0] - row.x) < 2 && Math.abs(p[1] - row.y) < 2) { row.fallback = `${candidate} >> nth=${i}`; break; } } }
      }
    }
    if (!row.selector) row.selector = row.fallback || '';
  }
  return rows.filter((r) => r.selector);
}

const KIND = { a: '連結', button: '按鈕', input: '輸入框', textarea: '輸入框', select: '下拉選單', h1: '標題', h2: '標題', h3: '標題', table: '表格', img: '圖片', svg: '圖', canvas: '圖', video: '影片', form: '表單', summary: '展開鈕' };
function formatElements(rows) {
  if (!rows.length) return '  （這個視窗目前沒有找到可以操作的元素）';
  return rows.map((r, i) => `  [${String(i + 1).padStart(2)}] ${(KIND[r.tag] || (r.acts ? '可點' : '區塊')).padEnd(4, '　')} ${r.text ? `「${r.text}」` : '（沒有文字）'}\n       '${r.selector.replace(/'/g, "\\'")}'`).join('\n');
}

// ---------- 場景 ----------

class StepError extends Error {}
class LookStop extends Error {}

/**
 * 場景腳本拿到的物件。每個方法都是「一個動作」，照順序 await。
 * 視窗用 studio.json 裡的代號指定；元素用選擇器指定（try 與 look 會列出可以直接貼的寫法）。
 */
class Scene {
  constructor(studio, scene, mode) {
    Object.assign(this, { studio, page: studio.page, cfg: studio.cfg, scene, mode });
    this.dry = mode !== 'record';
    this.K = this.dry ? 1 : studio.cfg.smooth;
    this.segments = []; this.log = []; this.warnings = []; this.shots = [];
    this.moves = []; this.nominal = 0; this.focus = null; this.capNow = null; this.opened = new Set(); this.started = false; this.shotCount = 0;
  }

  // ---- 內部工具 ----
  st(fn, ...args) { return this.page.evaluate(([f, a]) => window.stage[f](...a), [fn, args]); }
  /** 等一段時間。試跑時縮短，預估長度照正式錄影的時間算。 */
  async rest(seconds, { count = true } = {}) { if (count) this.nominal += seconds; await sleep((this.dry ? Math.min(seconds, 0.25) : seconds) * 1000); }
  ms(value) { return this.dry ? Math.min(value, 200) : value; }
  note(verb, detail = '') { this.log.push({ t: now(), verb, detail }); this.started = true; }
  warn(text) { if (!this.warnings.includes(text)) this.warnings.push(text); }
  frameOf(win) {
    if (!this.cfg.windows[win]) throw new StepError(`沒有「${win}」這個視窗。studio.json 的 windows 裡有：${Object.keys(this.cfg.windows).join('、')}`);
    if (!this.opened.has(win)) throw new StepError(`視窗「${win}」還沒打開。先寫 await s.open('${win}')。`);
    return this.page.frameLocator(`#w-${win} iframe`);
  }
  /** 給進階用法：視窗裡的 Playwright frame。 */
  frame(win) { this.frameOf(win); return this.page.frame({ name: 'studio-' + win }); }
  async locate(win, selector) {
    if (selector == null) { this.frameOf(win); return this.page.locator(`#w-${win}`); }
    const all = this.frameOf(win).locator(selector);
    const loc = all.first();
    try { await loc.waitFor({ state: 'visible', timeout: 8000 }); } catch { throw new StepError(`在視窗「${win}」裡找不到 ${selector}（等了 8 秒）。`); }
    if (this.dry) { const count = await all.count().catch(() => 1); if (count > 1) this.warn(`${selector} 對到 ${count} 個元素，用的是第一個。想指定別的就在後面加 >> nth=1（從 0 數）。`); }
    return loc;
  }
  async box(loc, what) { const b = await loc.boundingBox(); if (!b) throw new StepError(`${what} 目前不在畫面上。`); return b; }
  async shot(tag) {
    if (!this.dry) return;
    const dir = path.join(this.cfg.out, 'try', this.scene.name);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${String(++this.shotCount).padStart(2, '0')}-${tag}.jpg`);
    await this.page.screenshot({ path: file, type: 'jpeg', quality: 72 });
    this.shots.push(file);
  }
  /** 一段變速的時間：fn 執行期間的畫面，在影片裡用 speed 倍播放。 */
  async span(speed, fn) { const t0 = now(); try { return await fn(); } finally { this.segments.push({ t0, t1: now(), speed }); } }
  /** 等待中的畫面：超過 1.2 秒就顯示「快轉」，在影片裡壓成大約 1 秒。 */
  async waiting(fn) {
    const begin = now(); let ffAt = null;
    const timer = setTimeout(() => { ffAt = now(); this.st('ff', true).catch(() => {}); }, 1200);
    try { return await fn(); } finally {
      clearTimeout(timer);
      const end = now();
      if (ffAt != null) { await this.st('ff', false).catch(() => {}); this.segments.push({ t0: ffAt, t1: end, speed: Math.max(1, (end - ffAt) / 1.0) }); this.nominal += 2.2; } else this.nominal += end - begin;
    }
  }
  /** 鏡頭移動。smooth 大於 1 時放慢錄、之後加速回來，動作才不會掉格。 */
  async camTo(cx, cy, scale, ms = 900) {
    const K = this.K;
    this.nominal += ms / 1000 + 0.15;
    const before = await this.st('camState');
    const t0 = now();
    await this.span(K, async () => { await this.st('cam', cx, cy, scale, this.ms(ms) * K); await sleep(this.ms(ms) * K + 150); });
    const after = await this.st('camState');
    if (Math.abs(after.x - before.x) + Math.abs(after.y - before.y) > 40 || Math.abs(after.s - before.s) > 0.05) this.moves.push({ t0, t1: now() - 0.15, speed: K });
  }
  /** 字幕要放哪裡才不會壓到重點。 */
  async placeCaption(main, sub, wanted) {
    if (wanted != null) return wanted;
    if (!this.focus) return '';
    const size = await this.page.evaluate(([m, s]) => { const cap = document.getElementById('cap'); const ghost = cap.cloneNode(true); ghost.id = ''; ghost.className = ''; ghost.style.cssText = getComputedStyle(cap).cssText; Object.assign(ghost.style, { visibility: 'hidden', opacity: 0, transform: 'none', left: '0', top: '0', bottom: 'auto', right: 'auto', width: 'auto', height: 'auto' }); ghost.children[0].innerHTML = window.stage.fmt(m); ghost.children[1].innerHTML = window.stage.fmt(s); ghost.children[1].style.display = s ? '' : 'none'; document.getElementById('hud').appendChild(ghost); const r = { w: Math.max(640, ghost.offsetWidth), h: ghost.offsetHeight }; ghost.remove(); return r; }, [main, sub || '']);
    const spots = { '': { x: 960 - size.w / 2, y: 1080 - 54 - size.h }, top: { x: 960 - size.w / 2, y: 120 } };
    for (const pos of ['', 'top']) if (!overlap({ ...spots[pos], width: size.w, height: size.h }, this.focus)) return pos;
    this.warn(`字幕「${main}」放上面或下面都會壓到正在強調的地方。把推近的倍率調小（scale），或在 caption 加 { pos: 'left' } 或 { pos: 'right' }。`);
    return '';
  }

  // ---- 視窗 ----
  /** 打開視窗。載入的時間不會進影片。opts.url 可以指定要開的頁面；opts.hidden 先載入不顯示，之後用 show。 */
  async open(win, opts = {}) {
    const def = this.cfg.windows[win];
    if (!def) throw new StepError(`沒有「${win}」這個視窗。studio.json 的 windows 裡有：${Object.keys(this.cfg.windows).join('、')}`);
    const url = this.studio.url(opts.url || def.url || '/');
    await this.span(Infinity, async () => {
      await this.st('winMake', win, { ...def, url, title: def.title || (def.style === 'browser' ? url.replace(/^https?:\/\//, '') : this.cfg.name) });
      const frame = await this.waitFrame(win);
      await frame.waitForLoadState('load', { timeout: 30000 }).catch(() => { throw new StepError(`視窗「${win}」的頁面 ${url} 30 秒內沒有載入完成。確認 App 有在跑、網址正確。`); });
      await this.settle(frame);
    });
    this.opened.add(win);
    if (opts.hidden) return;
    this.note('open', win);
    await this.st('winShow', win);
    await this.rest(0.6);
  }
  /** 顯示一個先前用 { hidden: true } 開好、或被 hide 收起來的視窗。 */
  async show(win) { this.frameOf(win); await this.st('winShow', win); this.note('show', win); await this.rest(0.6); }
  /** 把視窗收起來（頁面還在，之後可以再 show）。 */
  async hide(win) { this.frameOf(win); await this.st('winHide', win); await this.st('cursorHide'); await this.rest(0.45); }
  async waitFrame(win) {
    for (let i = 0; i < 100; i++) { const frame = this.page.frame({ name: 'studio-' + win }); if (frame && frame.url() && frame.url() !== 'about:blank') return frame; await sleep(100); }
    throw new StepError(`視窗「${win}」開不起來。`);
  }
  /** 頁面載入後再等一下，讓字型和第一批資料到位。 */
  async settle(frame) { await frame.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {}); await frame.evaluate(() => document.fonts && document.fonts.ready).catch(() => {}); await sleep(150); }
  /** 同一個視窗換到另一個網址。載入的時間不會進影片。 */
  async goto(win, url) {
    this.frameOf(win);
    await this.span(Infinity, async () => { const frame = this.frame(win); await frame.goto(this.studio.url(url), { waitUntil: 'load', timeout: 30000 }).catch((err) => { throw new StepError(`視窗「${win}」開不了 ${url}：${String(err.message).split('\n')[0]}`); }); await this.settle(frame); });
    this.note('goto', url);
    await this.rest(0.3);
  }
  async close(win) { this.frameOf(win); await this.st('winHide', win); await this.rest(0.45); await this.st('winRemove', win); this.opened.delete(win); }

  // ---- 操作 ----
  async pointAt(win, selector, ms = 650) {
    const loc = await this.locate(win, selector);
    await loc.scrollIntoViewIfNeeded().catch(() => {});
    let b = await this.box(loc, selector);
    const cam = await this.st('camState');
    const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
    if (cam.zoom > 1.02 && (cx < 60 || cx > VIEW.width - 60 || cy < 60 || cy > VIEW.height - 60)) {
      this.warn(`操作 ${selector} 的時候，它在鏡頭外面，鏡頭已經自動移過去。畫面內容換了（例如跳出對話框、換到另一區）就先 s.wide()，或 s.zoom 到新的區塊，構圖會比較好。`);
      await this.camTo((cx - cam.x) / cam.s, (cy - cam.y) / cam.s, cam.zoom, 700);
      this.focus = null;
      b = await this.box(loc, selector);
    }
    if (this.capNow && !this.capNow.fixed) {
      const rect = await this.st('captionRect');
      if (overlap(rect, b)) { this.focus = b; const pos = await this.placeCaption(this.capNow.main, this.capNow.sub, null); if (pos !== this.capNow.pos) { this.capNow.pos = pos; await this.st('caption', this.capNow.main, this.capNow.sub, pos); await sleep(this.dry ? 300 : 450); this.nominal += 0.45; } }
    }
    await this.st('cursorTo', b.x + b.width / 2, b.y + b.height / 2, this.ms(ms));
    await sleep(this.ms(ms) + 100); this.nominal += ms / 1000 + 0.1;
    return loc;
  }
  /** 游標移過去、點一下。 */
  async click(win, selector, opts = {}) {
    const loc = await this.pointAt(win, selector);
    await this.st('ripple'); await sleep(this.ms(120));
    try { await loc.click({ timeout: 5000, ...(opts.right ? { button: 'right' } : {}), ...(opts.double ? { clickCount: 2 } : {}) }); } catch (err) { throw new StepError(`點不到 ${selector}：${/intercepts pointer events/.test(err.message) ? '有別的東西蓋在它上面（例如對話框或遮罩）' : String(err.message).split('\n')[0]}`); }
    this.note('click', selector);
    await this.rest(opts.after == null ? 0.45 : opts.after);
  }
  /** 點進輸入框，一個字一個字打。opts.clear 先清空，opts.instant 直接填好。 */
  async type(win, selector, text, opts = {}) {
    const loc = await this.pointAt(win, selector);
    await this.st('ripple'); await loc.click({ timeout: 5000 }).catch((err) => { throw new StepError(`點不到 ${selector}：${String(err.message).split('\n')[0]}`); });
    if (opts.clear) await loc.fill('').catch(() => {});
    if (opts.instant) await loc.fill(text); else { const delay = opts.delay || 70; await loc.pressSequentially(text, { delay: this.dry ? 3 : delay }); this.nominal += [...text].length * delay / 1000; }
    this.note('type', selector);
    await this.rest(opts.after == null ? 0.35 : opts.after);
  }
  /** 按鍵，例如 Enter、Escape、Control+K。按在目前有焦點的地方。 */
  async press(win, key, opts = {}) { this.frameOf(win); await this.frame(win).locator(':focus').press(key).catch(() => this.page.keyboard.press(key)); this.note('press', key); await this.rest(opts.after == null ? 0.4 : opts.after); }
  /** 游標移到元素上（不點）。 */
  async hover(win, selector) { const loc = await this.pointAt(win, selector); await loc.hover({ timeout: 5000 }).catch(() => {}); this.note('hover', selector); await this.rest(0.4); }
  /** 把元素平順地捲到視窗中間。 */
  async scroll(win, selector) { const loc = await this.locate(win, selector); await loc.evaluate((el) => el.scrollIntoView({ behavior: 'smooth', block: 'center' })); this.note('scroll', selector); await this.rest(0.9); }
  /**
   * 等某個元素出現（opts.gone 是等它消失）。等超過 1.2 秒的部分在影片裡會快轉。
   * opts.timeout 是最多等幾秒，預設 120。
   */
  async waitFor(win, selector, opts = {}) {
    const loc = this.frameOf(win).locator(selector).first();
    const timeout = (opts.timeout || 120) * 1000;
    await this.waiting(() => loc.waitFor({ state: opts.gone ? 'hidden' : 'visible', timeout }).catch(() => { throw new StepError(`等了 ${timeout / 1000} 秒，${selector} 還是沒有${opts.gone ? '消失' : '出現'}。`); }));
    this.note('waitFor', selector);
    await this.followZoom();
    await this.rest(0.3);
  }
  /** 推近的對象不見了（例如對話框關掉），鏡頭就拉回全景，免得停在空白的地方。 */
  async followZoom() {
    if (!this.zoomed) return;
    const gone = !(await this.zoomed.loc.isVisible().catch(() => false));
    if (!gone) return;
    this.warn(`推近的 ${this.zoomed.selector} 已經不在畫面上，鏡頭自動拉回全景。接下來要讓觀眾看結果，就 s.zoom 到結果所在的元素。`);
    await this.wide();
  }
  /** 等視窗裡出現某段文字。 */
  async waitText(win, text, opts = {}) { return this.waitFor(win, `text=${text}`, opts); }

  // ---- 鏡頭與標註 ----
  /**
   * 推近到某個元素（不給 selector 就是整個視窗）。倍率自動算，讓它佔畫面七成左右；也可以用 opts.scale 指定（1.1 到 2.2）。
   */
  async zoom(win, selector, opts = {}) {
    const loc = await this.locate(win, selector);
    if (selector) await loc.scrollIntoViewIfNeeded().catch(() => {});
    const b = await this.box(loc, selector || win);
    const cam = await this.st('camState');
    const desk = { x: (b.x - cam.x) / cam.s, y: (b.y - cam.y) / cam.s, w: b.width / cam.s, h: b.height / cam.s };
    const fit = Math.min(0.72 * VIEW.width / (desk.w * 1.2), 0.66 * VIEW.height / (desk.h * 1.2));
    const scale = Math.max(1, Math.min(2.2, opts.scale || Math.min(1.8, fit)));
    if (opts.scale && opts.scale > fit * 1.4) this.warn(`推近 ${selector || win} 的倍率 ${opts.scale} 比它放得下的 ${fit.toFixed(2)} 大不少，邊緣會超出畫面。看截圖確認重點還在畫面裡。`);
    if (!opts.scale && scale < 1.08) this.warn(`${selector || win} 幾乎已經佔滿畫面，推近沒有效果。改推近它裡面比較小的元素。`);
    const cx = desk.x + desk.w / 2, cy = desk.y + desk.h / 2, S = 1.2 * scale;
    const x = Math.min(0, Math.max(VIEW.width - 1600 * S, 960 - cx * S)), y = Math.min(0, Math.max(VIEW.height - 900 * S, 540 - cy * S));
    const fx = Math.max(0, desk.x * S + x), fy = Math.max(0, desk.y * S + y);
    this.focus = { x: fx, y: fy, width: Math.min(VIEW.width, (desk.x + desk.w) * S + x) - fx, height: Math.min(VIEW.height, (desk.y + desk.h) * S + y) - fy };
    if (this.capNow && !this.capNow.fixed) { const pos = await this.placeCaption(this.capNow.main, this.capNow.sub, null); if (pos !== this.capNow.pos) { this.capNow.pos = pos; await this.st('caption', this.capNow.main, this.capNow.sub, pos); } }
    await this.camTo(cx, cy, scale, opts.ms || 900);
    this.zoomed = selector ? { loc, selector } : null;
    this.note('zoom', selector || win);
    await this.shot('zoom');
    await this.rest(opts.hold == null ? 0.6 : opts.hold);
  }
  /** 鏡頭拉回全景。 */
  async wide(opts = {}) { this.focus = null; this.zoomed = null; await this.camTo(null, null, 1, opts.ms || 900); this.note('wide'); }
  /** 用黃框把元素框起來。 */
  async mark(win, selector) {
    const loc = await this.locate(win, selector);
    const b = await this.box(loc, selector || win);
    await this.st('markAdd', b);
    if (!this.focus || !overlap(this.focus, b)) this.focus = b;
    this.note('mark', selector || win);
    await this.rest(0.5);
    await this.shot('mark');
  }
  async unmark() { await this.st('markClear'); await this.rest(0.3); }

  // ---- 字幕與提示 ----
  /**
   * 字幕。main 是主句，sub 是補充；用 *星號* 包起來的字會上強調色。不給參數就收起字幕。
   * 位置自動避開正在推近或框起來的地方；opts.pos 可以指定 bottom、top、left、right。
   */
  async caption(main, sub = '', opts = {}) {
    if (typeof sub === 'object' && sub) { opts = sub; sub = ''; }
    if (!main) { this.capNow = null; await this.st('caption', ''); await this.rest(0.3); return; }
    const wanted = opts.pos == null ? null : (opts.pos === 'bottom' ? '' : opts.pos);
    if (wanted != null && !['', 'top', 'left', 'right'].includes(wanted)) throw new StepError(`caption 的 pos 只能是 bottom、top、left、right，不是 ${opts.pos}。`);
    const pos = await this.placeCaption(main, sub, wanted);
    this.capNow = { main, sub, pos, fixed: wanted != null };
    await this.st('caption', main, sub, pos);
    this.note('caption', main);
    await sleep(this.dry ? 420 : 600); this.nominal += 0.6;
    if (this.dry) {
      if (!pos || pos === 'top') { const fits = await this.st('captionFits'); if (!fits.main) throw new StepError(`字幕「${main}」太長，一行放不下。縮短到 20 個字以內，多的放到第二個參數（補充說明）。`); if (!fits.sub) throw new StepError(`字幕的補充說明「${sub}」太長，一行放不下。縮短到 32 個字以內。`); }
      const rect = await this.st('captionRect');
      if (wanted != null && overlap(rect, this.focus)) this.warn(`字幕「${main}」壓到正在強調的地方。拿掉 pos 讓它自動避開，或換一個位置。`);
      await this.shot('caption');
    }
    await this.rest(opts.hold == null ? Math.min(3.2, 1.1 + ([...main].length + [...String(sub)].length) * 0.07) : opts.hold);
  }
  /** 左上角的小標籤，說明現在在講哪個重點。不給參數就收起來。 */
  async chip(text) { await this.st('chip', text || ''); this.started = true; }
  /** 畫面中央顯示按下的按鍵，例如 s.keys(['Ctrl', 'K'])。只是提示，不會真的按。 */
  async keys(list) { await this.st('keys', list, this.dry ? 600 : 1700); this.note('keys', list.join('+')); await this.rest(1.2); await this.shot('keys'); await this.rest(0.7); }
  /** 停幾秒，讓觀眾看清楚。 */
  async pause(seconds = 1) { await this.followZoom(); await this.rest(seconds); }

  // ---- 說明卡 ----
  /**
   * 全螢幕說明卡。type 是版型，data 是內容；不給參數就收起說明卡、回到桌面。
   * opts.hold 是動畫播完後再停幾秒，預設 2.2。
   */
  async card(type, data = {}, opts = {}) {
    if (!type) { await this.st('card', null); await this.rest(0.6); return; }
    if (!CARD_TYPES.includes(type)) throw new StepError(`沒有「${type}」這種說明卡。可以用的有：${CARD_TYPES.join('、')}。內容怎麼寫見 references/cards.md。`);
    if (this.capNow) { this.capNow = null; await this.st('caption', ''); }
    await this.st('chip', '');
    const K = this.K, instant = !this.started;
    const seconds = await this.page.evaluate(([t, d, inst, rate]) => { const sec = window.stage.card(t, d); const el = document.querySelector('#cards .card.on'); if (inst) { el.style.transition = 'none'; } if (rate !== 1) window.stage.rate(rate); return sec; }, [type, data, instant, this.dry ? 6 : 1 / K]).catch((err) => { throw new StepError(`說明卡 ${type} 的內容有問題：${String(err.message).split('\n')[0]}`); });
    this.note('card', type);
    this.nominal += seconds;
    await this.span(K, () => sleep(this.dry ? seconds * 1000 / 6 + 250 : seconds * 1000 * K + 100));
    if (this.dry) {
      const out = await this.st('cardOverflow');
      if (out.length) throw new StepError(`說明卡 ${type} 的內容超出畫面（例如「${out[0]}」）。把文字縮短，或把項目減少。`);
      await this.shot('card-' + type);
    }
    await this.rest(opts.hold == null ? 2.2 : opts.hold);
  }

  // ---- 剪輯 ----
  /** fn 執行期間的畫面整段剪掉（例如準備資料、切換到別的頁面）。 */
  async cut(fn) { return this.span(Infinity, fn); }
  /** fn 執行期間的畫面快轉，壓成 seconds 秒。 */
  async fast(fn, seconds = 2) { const t0 = now(); await this.st('ff', true); try { return await fn(); } finally { await this.st('ff', false); const t1 = now(); this.segments.push({ t0, t1, speed: Math.max(1, (t1 - t0) / seconds) }); this.nominal += seconds; } }

  // ---- 寫腳本時用 ----
  /**
   * 列出視窗裡現在可以操作的元素與選擇器，然後停在這裡。只在試跑（try）時有用。
   * 用法：先寫到想知道的那一步，加一行 await s.look('app')，執行 try，照印出的選擇器把後面寫完，再刪掉這一行。
   */
  async look(win) {
    if (!this.dry) return;
    const frameLocator = this.frameOf(win), frame = this.frame(win);
    const rows = await listElements(frameLocator, frame);
    await frame.evaluate((items) => { const host = document.createElement('div'); host.id = '__studio_labels'; host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none'; items.forEach((r, i) => { const tag = document.createElement('span'); tag.textContent = i + 1; tag.style.cssText = `position:absolute;left:${Math.max(0, r.x - 14)}px;top:${Math.max(0, r.y - 10)}px;font:700 11px/1 sans-serif;background:#E0A63A;color:#111;padding:2px 4px;border-radius:4px;box-shadow:0 0 0 1px #fff`; host.appendChild(tag); }); document.documentElement.appendChild(host); }, rows);
    await this.shot('look');
    await frame.evaluate(() => { const el = document.getElementById('__studio_labels'); if (el) el.remove(); });
    const stop = new LookStop(); stop.win = win; stop.rows = rows; throw stop;
  }
}

// ---------- 跑一個場景 ----------

function lineOf(err, file) {
  const escaped = file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(escaped + ':(\\d+):\\d+').exec(String(err.stack || ''));
  if (!match) return null;
  const n = Number(match[1]);
  const text = (fs.readFileSync(file, 'utf8').split('\n')[n - 1] || '').trim();
  return { n, text };
}

function loadSceneFn(scene) {
  delete require.cache[require.resolve(scene.file)];
  let fn;
  try { fn = require(scene.file); } catch (err) { const at = lineOf(err, scene.file); throw new Blocked(`場景 ${scene.name} 的腳本有語法錯誤：${String(err.message).split('\n')[0]}${at ? `（第 ${at.n} 行）` : ''}`, '腳本是 JavaScript，錯一個括號就讀不了。', '修正後重跑。常見原因：少了括號或引號、物件少逗號、忘了 await 前面的 async。', '不要刪掉重寫整個檔案。'); }
  if (typeof fn !== 'function') throw new Blocked(`場景 ${scene.name} 沒有匯出函式。`, '場景檔要長這樣：module.exports = async (s) => { … };', '照 scenes 資料夾裡的範例改。', '不要改引擎。');
  return fn;
}

/**
 * 跑一個場景。mode 是 try（試跑：不錄影、縮短等待、在關鍵點截圖）或 record（正式錄）。
 * 回傳 { ok, look, seconds, shots, warnings, … }。
 */
async function runScene(studio, scene, mode) {
  const cfg = studio.cfg;
  const fn = loadSceneFn(scene);
  const source = fs.readFileSync(scene.file, 'utf8');
  if (mode === 'record' && /^\s*await\s+s\.look\(/m.test(source)) throw new Blocked(`場景 ${scene.name} 裡還有 s.look(…)。`, 'look 是寫腳本時用來看元素的，會讓場景停在那裡。', '把那一行刪掉，重新 try，再 record。', '不要留著錄。');
  if (mode !== 'record') fs.rmSync(path.join(cfg.out, 'try', scene.name), { recursive: true, force: true });
  await studio.reset();
  studio.pageErrors.length = 0;
  const s = new Scene(studio, scene, mode);
  const tmp = mode === 'record' ? fs.mkdtempSync(path.join(os.tmpdir(), 'studio-frames-')) : null;
  const capture = tmp ? await startCapture(studio.page, tmp) : null;
  if (capture) { for (let i = 0; i < 40 && capture.frames.length === 0; i++) await sleep(50); }
  const t0 = now();
  let failure = null, look = null;
  try { await fn(s); await s.rest(0.5); } catch (err) {
    if (err instanceof LookStop) look = err; else failure = err;
  }
  if (capture) await capture.drain();
  // 每一句字幕後面都要有畫面上的動作或強調，否則觀眾不知道要看哪裡
  if (!failure && !look && mode !== 'record' && s.opened.size) {
    const acts = ['zoom', 'mark', 'click', 'type', 'press', 'hover', 'scroll', 'waitFor', 'keys', 'show', 'open', 'goto', 'card'];
    for (let i = 0; i < s.log.length; i++) {
      if (s.log[i].verb !== 'caption') continue;
      let next = s.log.length; for (let j = i + 1; j < s.log.length; j++) if (s.log[j].verb === 'caption') { next = j; break; }
      if (!s.log.slice(i + 1, next).some((e) => acts.includes(e.verb))) { failure = new StepError(`字幕「${s.log[i].detail}」後面沒有任何畫面上的動作或強調，觀眾不知道這句話的證據在哪裡。在它後面加上：s.zoom 推近到證明這句話的元素、s.mark 把它框起來、s.pause(2) 停一下。`); failure.captionOnly = s.log[i].detail; break; }
    }
  }
  const t1 = now();
  const result = { name: scene.name, mode, warnings: s.warnings, shots: s.shots, estimate: s.nominal, pageErrors: [...studio.pageErrors], log: s.log };
  if (look) {
    const at = (() => { const lines = source.split('\n'); const i = lines.findIndex((l) => /^\s*await\s+s\.look\(/.test(l)); return i + 1; })();
    Object.assign(result, { ok: false, look: { win: look.win, text: formatElements(look.rows), line: at } });
  } else if (failure) {
    let at = lineOf(failure, scene.file);
    if (failure.captionOnly) { const lines = source.split('\n'); const i = lines.findIndex((l) => l.includes('s.caption(') && l.includes(failure.captionOnly)); at = i >= 0 ? { n: i + 1, text: lines[i].trim() } : null; }
    let elements = '';
    const win = at && (/s\.\w+\(\s*['"]([a-z][a-z0-9-]*)['"]/.exec(at.text) || [])[1];
    if (win && s.opened.has(win)) { try { elements = formatElements(await listElements(s.frameOf(win), s.frame(win))); } catch { /* 列不出來就算了 */ } }
    let shot = '';
    try { const dir = path.join(cfg.out, 'try', scene.name); fs.mkdirSync(dir, { recursive: true }); shot = path.join(dir, 'fail.jpg'); await studio.page.screenshot({ path: shot, type: 'jpeg', quality: 72 }); } catch { shot = ''; }
    let message = failure instanceof StepError ? failure.message : String(failure.message || failure).split('\n')[0];
    const typo = /^s\.(\w+) is not a function/.exec(message);
    if (typo) message = `沒有 s.${typo[1]} 這個動作。可以用的有：${Object.getOwnPropertyNames(Scene.prototype).filter((n) => !['constructor', 'st', 'rest', 'ms', 'note', 'warn', 'frameOf', 'locate', 'box', 'shot', 'span', 'waiting', 'camTo', 'placeCaption', 'waitFrame', 'settle', 'pointAt'].includes(n)).join('、')}`;
    const kind = /找不到|點不到|還是沒有|不在畫面上/.test(message) ? 'element' : failure.captionOnly ? 'evidence' : 'script';
    Object.assign(result, { ok: false, failure: { message, line: at, win, elements: kind === 'script' ? '' : elements, shot, kind } });
  } else result.ok = true;
  if (capture) {
    const frames = await capture.stop();
    if (result.ok) {
      if (frames.length < 2) throw new Blocked('沒有收到畫面。', '瀏覽器沒有送出任何一格。', '重跑一次；仍然失敗時把環境變數 DEMO_BROWSER 設成 chrome 或 msedge 換瀏覽器。', '不要交出空的影片。');
      const first = frames.findIndex((f) => f.t >= t0);
      const usable = frames.slice(Math.max(0, first - 1));
      const { picked, seconds, toOut } = pickFrames(usable, t0, t1, s.segments, cfg.fps);
      const outFile = path.join(cfg.out, 'scenes', scene.name + '.mp4');
      await encodeScene(picked, seconds, cfg.fps, outFile);
      // 流暢度：鏡頭移動那幾段，影片裡每秒實際有幾格不一樣的畫面
      const moves = s.moves.filter((seg) => seg.t1 - seg.t0 > 0.3 * s.K);
      let worst = null;
      for (const seg of moves) { const n = usable.filter((f) => f.t >= seg.t0 && f.t <= seg.t1).length; const rate = n / ((seg.t1 - seg.t0) / seg.speed); if (worst == null || rate < worst) worst = rate; }
      // 總覽圖：每個字幕、推近、標註、說明卡之後各取一格
      const keys = s.log.filter((e) => ['caption', 'zoom', 'mark', 'card', 'keys'].includes(e.verb)).map((e) => ({ verb: e.verb, out: toOut(e.t) + (e.verb === 'card' ? 2.5 : 1.1) }));
      const moments = [];
      for (const k of keys) if (!moments.length || k.out - moments[moments.length - 1] > 1.2) moments.push(Math.min(seconds - FADE - 0.1, k.out));
      moments.push(seconds - FADE - 0.15);
      while (moments.length > 9) moments.splice(1 + Math.floor((moments.length - 2) / 2), 1);
      const sheetFiles = [...new Set(moments.map((m) => picked[Math.max(0, Math.min(picked.length - 1, Math.round(m * cfg.fps)))].file))];
      const sheet = path.join(cfg.out, 'review', scene.name + '.jpg');
      fs.mkdirSync(path.dirname(sheet), { recursive: true });
      await contactSheet(sheetFiles, sheet);
      Object.assign(result, { video: outFile, seconds, sheet, sheetCount: sheetFiles.length, moveFps: worst, frames: frames.length });
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return result;
}

// ---------- 串成一支 ----------

async function concat(files, outFile) {
  const ffmpeg = needFfmpeg();
  const list = path.join(path.dirname(outFile), '.concat.txt');
  fs.writeFileSync(list, files.map((f) => `file '${f.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'));
  const base = ['-f', 'concat', '-safe', '0', '-i', list];
  try {
    // 加一條靜音的音軌：有些播放器與上傳系統不收沒有聲音的影片
    try { await runFfmpeg(ffmpeg.bin, [...base, '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '96k', '-shortest', '-movflags', '+faststart', outFile]); return { audio: true }; } catch { /* 這個 ffmpeg 做不出靜音音軌，就輸出沒有聲音的 */ }
    await runFfmpeg(ffmpeg.bin, [...base, '-c', 'copy', '-an', '-movflags', '+faststart', outFile]);
    return { audio: false };
  } finally { fs.rmSync(list, { force: true }); }
}

module.exports = { Blocked, CARD_TYPES, VIEW, loadProject, listScenes, findScene, sceneHash, readState, writeState, openStudio, runScene, concat, listElements, formatElements, pickFrames, needFfmpeg, sleep };
