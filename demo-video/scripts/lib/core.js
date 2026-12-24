'use strict';

/**
 * 共用核心：讀分鏡表、起本機伺服器、開瀏覽器、排版、照分鏡表演出、擷取畫面、合成影片。
 * 指令（check、render、post…）都建立在這裡的函式上。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');

const STAGE = { width: 1920, height: 1080 };
/** 演出區的中心與可用大小。預設左邊演出、右邊字幕；寬版是上面演出、下面字幕。 */
const geometry = (board) => (board.layout === 'wide' ? { cx: 960, cy: 450, fitW: 1760, fitH: 810 } : { cx: 640, cy: 540, fitW: 1180, fitH: 960 });
const FPS = 30;
const MAX_SPEEDUP = 1.35; // 超過這個倍數就不再硬壓，改成提醒刪步驟
const STEP_FIELDS = {
  click: ['target'], type: ['target', 'text'], press: ['key'], hover: ['target'], scroll: ['target'], wait: ['seconds'],
  waitFor: ['target'], zoom: [], unzoom: [], keys: ['keys'], eval: ['js'], play: [], point: ['at'], tap: ['at'],
};

/** 擋下時丟出的錯誤。固定四段：哪裡沒過、為什麼、下一步、禁止的捷徑。 */
class Blocked extends Error {
  constructor(what, why, next, forbidden) { super(what); Object.assign(this, { what, why, next, forbidden }); }
  print() {
    console.error(`\n[demo-video] 擋下\n哪裡沒過：${this.what}\n為什麼：${this.why}\n下一步：${this.next}\n禁止的捷徑：${this.forbidden}\n`);
  }
}

// ---------- 分鏡表 ----------

function loadStoryboard(file) {
  if (!fs.existsSync(file)) throw new Blocked(`找不到分鏡表 ${file}`, '所有指令都從分鏡表讀設定。', '確認路徑，或先從 example/storyboard.json 複製一份來改。', '不要改用別的檔名猜。');
  let board;
  try { board = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) {
    throw new Blocked(`分鏡表不是合法的 JSON：${err.message}`, '分鏡表由程式讀取，格式錯一個字就讀不了。', '修正上面指出的位置（常見原因：少逗號、多逗號、用了單引號、字串裡的反斜線沒有寫成兩個）。', '不要把內容改寫成別的格式。');
  }
  board.dir = path.dirname(path.resolve(file));
  validate(board);
  return board;
}

function validate(board) {
  const problems = [];
  const sources = board.sources || {};
  if (!Array.isArray(board.scenes) || board.scenes.length === 0) problems.push('scenes 要是至少有一個場景的陣列');
  if (Object.keys(sources).length === 0) problems.push('sources 至少要有一個畫面來源');
  for (const [id, src] of Object.entries(sources)) {
    if (!/^[a-z0-9-]+$/.test(id)) problems.push(`sources 的代號「${id}」只能用小寫英數與連字號`);
    const kinds = ['page', 'image', 'video'].filter((k) => src[k]);
    if (kinds.length !== 1) problems.push(`sources.${id} 要剛好有 page、image、video 其中一個`);
    if (src.page && !(Array.isArray(src.size) && src.size.length === 2)) problems.push(`sources.${id} 是網頁，要寫 size，例如 [900, 700]`);
  }
  if (Array.isArray(board._maybe) && board._maybe.length) throw new Blocked('最上面的 _maybe 還沒處理。', '這些地方沒有人操作、畫面卻自己變了，要先決定要不要放大。', '打開每一項的 _frames 那張圖，把 show 填成 "yes" 或 "no"，然後執行 node scripts/demo.js arrange 這份草稿。', '不要直接把 _maybe 刪掉。');
  if ((board.scenes || []).some((scene) => 'part' in scene)) throw new Blocked('這份草稿還是切好的小段，還沒有整理成場景。', 'post 在沒有換場標記時先切成小段，要先決定每個小段屬於哪個重點。', '把每個小段的 seen 和 part 填好，執行 node scripts/demo.js arrange <分鏡表>，再寫字幕。', '不要自己把 part 欄位刪掉。');
  (board.scenes || []).forEach((scene, i) => {
    const where = `第 ${i + 1} 個場景`;
    if (!scene.source || !sources[scene.source]) problems.push(`${where} 的 source「${scene.source}」不在 sources 裡`);
    if ('seen' in scene && (!String(scene.seen).trim() || /TODO/.test(scene.seen) || String(scene.seen).trim().length < 8)) problems.push(`${where} 的 seen 還沒寫：先打開 ${scene._frames || '那個場景的圖'}，寫下圖裡實際看到的事（至少一句完整的話）`);
    if (!scene.caption || /TODO/.test(scene.caption + (scene.sub || ''))) problems.push(`${where} 的字幕還沒寫（caption 是空的或還留著 TODO）`);
    else if ([...scene.caption].length > 16) problems.push(`${where} 的 caption 有 ${[...scene.caption].length} 個字，太長了（上限 14 個字）`);
    (scene.steps || []).forEach((step, j) => {
      const at = `${where}第 ${j + 1} 步`;
      if (!STEP_FIELDS[step.do]) { problems.push(`${at} 的 do「${step.do}」不認得，可用的有：${Object.keys(STEP_FIELDS).join('、')}`); return; }
      for (const field of STEP_FIELDS[step.do]) if (step[field] == null) problems.push(`${at}（${step.do}）少了 ${field}`);
      if (step.do === 'zoom' && !step.target && !step.at) problems.push(`${at}（zoom）要有 target 或 at`);
      const kind = sources[scene.source] && (sources[scene.source].page ? 'page' : 'media');
      if (kind === 'media' && step.target) problems.push(`${at}：圖片與影片來源沒有元素可以選，請把 target 改成 at: [x, y]（來源的像素座標）`);
      if (kind === 'page' && step.do === 'play') problems.push(`${at}：play 只能用在影片來源`);
    });
  });
  for (const key of ['title', 'tagline', 'outro']) if (/TODO/.test(board[key] || '')) problems.push(`最上面的 ${key} 還留著 TODO：填上使用者給的內容；tagline 和 outro 沒有的話留空字串`);
  if (board.motion && !['calm', 'fade', 'push', 'zoom', 'card', 'wipe', 'swipe', 'slide', 'pop'].includes(board.motion)) problems.push('motion 只能是 calm（不轉場）、fade（淡入淡出）、push（推移）、zoom（縮放）或 card（章節卡）');
  if (board.layout && !['split', 'wide'].includes(board.layout)) problems.push('layout 只能是 split（左邊畫面、右邊字幕）或 wide（上面畫面、下面字幕）');
  if (problems.length > 0) {
    throw new Blocked(`分鏡表有 ${problems.length} 個問題：\n  - ${problems.join('\n  - ')}`, '先把格式問題一次列完，才不用錄到一半才失敗。', '逐條修正後重跑同一個指令。欄位說明在 references/storyboard.md。', '不要刪掉場景來閃過問題。');
  }
}

// ---------- 本機伺服器 ----------

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.mp4': 'video/mp4', '.webm': 'video/webm', '.wasm': 'application/wasm' };

function sendFile(req, res, file) {
  const stat = fs.statSync(file);
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (range) { // 影片要能跳著讀
    const start = range[1] ? Number(range[1]) : 0;
    const end = range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
    res.writeHead(206, { 'content-type': type, 'accept-ranges': 'bytes', 'content-range': `bytes ${start}-${end}/${stat.size}`, 'content-length': end - start + 1 });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': stat.size, 'cache-control': 'no-store' });
  fs.createReadStream(file).pipe(res);
}

/**
 * 同一個網址底下提供：舞台頁、登記的本機檔案、分鏡表指定的覆寫檔、專案的靜態檔，最後才轉給 proxy。
 * 舞台和被展示的頁面同源，舞台才量得到頁面裡元素的位置。
 */
async function startServer(serve, dir) {
  serve = serve || {};
  const root = serve.root ? path.resolve(dir, serve.root) : null;
  const overrides = Object.fromEntries(Object.entries(serve.overrides || {}).map(([url, file]) => [url, path.resolve(dir, file)]));
  const files = [];
  const server = http.createServer((req, res) => {
    try {
      const urlPath = decodeURIComponent(req.url.split('?')[0]);
      if (urlPath === '/__stage') return sendFile(req, res, path.join(__dirname, 'stage.html'));
      if (urlPath === '/__blank') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<!doctype html><meta charset="utf-8">'); }
      const registered = /^\/__file\/(\d+)\//.exec(urlPath);
      if (registered && files[Number(registered[1])]) return sendFile(req, res, files[Number(registered[1])]);
      if (overrides[urlPath]) return sendFile(req, res, overrides[urlPath]);
      if (root) {
        let file = path.join(root, urlPath);
        if (file.startsWith(root) && fs.existsSync(file)) {
          if (fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
          if (fs.existsSync(file)) return sendFile(req, res, file);
        }
      }
      if (serve.proxy) return proxy(req, res, serve.proxy);
      res.writeHead(404); res.end('not found');
    } catch (err) { res.writeHead(500); res.end(String(err.message)); }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    register(file) { files.push(path.resolve(file)); return `/__file/${files.length - 1}/${encodeURIComponent(path.basename(file))}`; },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** 轉給開發伺服器，並拿掉禁止被嵌入的標頭。 */
function proxy(req, res, target) {
  const url = new URL(req.url, target);
  const client = url.protocol === 'https:' ? require('https') : http;
  const upstream = client.request(url, { method: req.method, headers: { ...req.headers, host: url.host } }, (reply) => {
    const headers = { ...reply.headers };
    delete headers['x-frame-options'];
    delete headers['content-security-policy'];
    res.writeHead(reply.statusCode, headers);
    reply.pipe(res);
  });
  upstream.on('error', (err) => { res.writeHead(502); res.end(`proxy 失敗：${err.message}`); });
  req.pipe(upstream);
}

// ---------- 瀏覽器與工具 ----------

const VENDOR = path.join(__dirname, '..', '..', 'vendor');

/** 用隨附的 playwright-core，不需要 npm install。 */
function playwright() { return require(path.join(VENDOR, 'playwright-core')); }

/**
 * Windows 先用系統的 Edge（能直接播放 H.264 的錄影），其他系統先用 Playwright 的 Chromium。
 * DEMO_BROWSER 可以指定 msedge、chrome，或瀏覽器執行檔的完整路徑。
 */
async function launchBrowser({ headless = true, preferSystem = process.platform === 'win32' } = {}) {
  const { chromium } = playwright();
  const args = ['--autoplay-policy=no-user-gesture-required', '--hide-scrollbars', '--force-device-scale-factor=1', '--disable-features=Translate,TranslateUI'];
  const forced = process.env.DEMO_BROWSER;
  const order = forced ? [forced] : (preferSystem ? ['msedge', 'chrome', ''] : ['', 'msedge', 'chrome']);
  const errors = [];
  for (const channel of order) {
    try { return await chromium.launch({ headless, args, ...(/[\\/]/.test(channel) ? { executablePath: channel } : (channel && channel !== 'chromium' ? { channel } : {})) }); } catch (err) { errors.push(`${channel || 'chromium'}: ${String(err.message).split('\n')[0]}`); }
  }
  throw new Blocked(`開不了瀏覽器：\n  ${errors.join('\n  ')}`, '需要一個 Chromium 系的瀏覽器來演出。', '確認電腦有 Edge 或 Chrome。裝在特別的位置時，把環境變數 DEMO_BROWSER 設成瀏覽器執行檔的完整路徑。', '不要改用別種方式錄影。');
}

/** Windows：把隨附的 ffmpeg.exe.gz 解壓縮成 ffmpeg.exe（只有第一次）。回傳路徑，沒有就回傳 null。 */
function bundledFfmpeg() {
  if (process.platform !== 'win32') return null;
  const exe = path.join(VENDOR, 'ffmpeg', 'ffmpeg.exe');
  const packed = exe + '.gz';
  if (fs.existsSync(exe)) return exe;
  if (!fs.existsSync(packed)) return null;
  console.error('[demo-video] 第一次使用：解壓縮隨附的 ffmpeg（約 10 秒）…');
  const part = exe + '.part';
  fs.writeFileSync(part, require('zlib').gunzipSync(fs.readFileSync(packed)));
  fs.renameSync(part, exe);
  return exe;
}

/**
 * 找 ffmpeg：FFMPEG 環境變數 → 隨附的（Windows）→ PATH → Playwright 自帶的。
 * h264 是可用的 H.264 編碼器（libx264 或 libopenh264）；沒有時 full 為 false，只能輸出 webm。
 */
function findFfmpeg() {
  const inspect = (bin) => {
    const probe = spawnSync(bin, ['-hide_banner', '-encoders'], { encoding: 'utf8', timeout: 30000 });
    if (probe.status !== 0) return null;
    const h264 = / libx264 /.test(probe.stdout) ? 'libx264' : (/ libopenh264 /.test(probe.stdout) ? 'libopenh264' : null);
    return { bin, h264, full: !!h264, vp8: /libvpx /.test(probe.stdout) ? 'libvpx' : 'vp8' };
  };
  for (const bin of [process.env.FFMPEG, bundledFfmpeg(), 'ffmpeg'].filter(Boolean)) { const found = inspect(bin); if (found) return found; }
  const home = os.homedir();
  const roots = [process.env.PLAYWRIGHT_BROWSERS_PATH, path.join(home, '.cache', 'ms-playwright'), path.join(home, 'AppData', 'Local', 'ms-playwright'), path.join(home, 'Library', 'Caches', 'ms-playwright')].filter(Boolean);
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    for (const dir of fs.readdirSync(root).filter((name) => name.startsWith('ffmpeg')).sort().reverse()) {
      const bin = fs.readdirSync(path.join(root, dir)).find((name) => name.startsWith('ffmpeg'));
      const found = bin && inspect(path.join(root, dir, bin));
      if (found) return found;
    }
  }
  return null;
}

/** Playwright 自帶的 Chromium 不能播 H.264。有完整的 ffmpeg 就先轉成 webm；沒有就原檔交給系統瀏覽器。 */
function playableVideo(file, tmp) {
  if (path.extname(file).toLowerCase() === '.webm') return { file, needsSystemBrowser: false };
  // Windows 的 Edge 能直接播 H.264，不用花時間轉檔
  if (process.platform === 'win32' && !process.env.DEMO_BROWSER) return { file, needsSystemBrowser: true };
  const ffmpeg = findFfmpeg();
  if (!ffmpeg || !ffmpeg.full) return { file, needsSystemBrowser: true };
  const out = path.join(tmp, path.basename(file).replace(/\.[^.]+$/, '') + '.webm');
  if (!fs.existsSync(out)) {
    console.error(`[demo-video] 轉檔讓瀏覽器能播放：${path.basename(file)}`);
    const run = spawnSync(ffmpeg.bin, ['-y', '-loglevel', 'error', '-i', file, '-an', '-c:v', ffmpeg.vp8, '-crf', '8', '-b:v', '8M', '-deadline', 'realtime', '-cpu-used', '4', out], { encoding: 'utf8' });
    if (run.status !== 0) throw new Blocked(`影片轉檔失敗：${(run.stderr || '').trim().split('\n').pop()}`, '錄影檔要先轉成瀏覽器能播的格式。', '確認檔案是完整的影片。', '不要把副檔名直接改成 .webm。');
  }
  return { file: out, needsSystemBrowser: false };
}

// ---------- 準備舞台 ----------

/**
 * 開舞台、載入所有來源、算好每個來源的位置與縮放。
 * 回傳的 ctx 給演出與探測共用。
 */
async function openStage(board, { headless = true } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-video-'));
  const server = await startServer(board.serve, board.dir);
  const windows = [];
  let preferSystem = false;
  for (const [id, src] of Object.entries(board.sources)) {
    const win = { id, frameless: !!src.frameless, maxScale: src.scale || 1.25, at: src.at };
    if (src.page) Object.assign(win, { kind: 'page', src: src.page, w: src.size[0], h: src.size[1] });
    else {
      const original = path.resolve(board.dir, src.image || src.video);
      if (!fs.existsSync(original)) throw new Blocked(`sources.${id} 的檔案不存在：${original}`, '圖片與影片來源要讀得到檔案。', '確認路徑（相對於分鏡表所在的資料夾）。', '不要換成別的檔案湊數。');
      if (src.video) { const playable = playableVideo(original, tmp); preferSystem = preferSystem || playable.needsSystemBrowser; win.file = playable.file; win.kind = 'video'; } else { win.file = original; win.kind = 'image'; }
      win.src = server.register(win.file);
      if (src.size) Object.assign(win, { w: src.size[0], h: src.size[1] });
    }
    windows.push(win);
  }
  const browser = await launchBrowser({ headless, preferSystem });
  const context = await browser.newContext({ viewport: { width: STAGE.width, height: STAGE.height }, deviceScaleFactor: 1, locale: board.locale || 'zh-TW' });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  await page.goto(server.base + '/__blank');
  for (const win of windows.filter((w) => !w.w)) { // 圖片與影片沒寫 size 時，問瀏覽器
    const info = await page.evaluate(({ kind, src }) => new Promise((resolve) => {
      const el = document.createElement(kind === 'image' ? 'img' : 'video');
      const done = () => resolve({ w: el.naturalWidth || el.videoWidth || 0, h: el.naturalHeight || el.videoHeight || 0 });
      el.onload = el.onloadedmetadata = done; el.onerror = () => resolve({ w: 0, h: 0 }); el.src = src;
    }), win);
    if (!info.w) throw new Blocked(`讀不了 sources.${win.id} 的${win.kind === 'image' ? '圖片' : '影片'}。`, '這個瀏覽器不支援這個檔案的格式（Playwright 自帶的 Chromium 不能播 H.264 的 mp4）。', '擇一：安裝 ffmpeg 讓工具自動轉檔；或設定 DEMO_BROWSER=msedge 改用系統瀏覽器；或把檔案轉成 webm／png。', '不要跳過這個來源。');
    Object.assign(win, info);
  }
  const area = geometry(board);
  for (const win of windows) {
    win.k = Math.min(area.fitW / win.w, area.fitH / win.h, win.maxScale);
    const [cx, cy] = win.at || [area.cx, area.cy];
    win.left = Math.round(cx - (win.w * win.k) / 2);
    win.top = Math.round(cy - (win.h * win.k) / 2);
  }
  await page.goto(server.base + '/__stage');
  const logo = board.logo ? server.register(path.resolve(board.dir, board.logo)) : '';
  await page.evaluate((spec) => window.S.build(spec), { windows, theme: board.theme || {}, logo, layout: board.layout || 'split', motion: board.motion || 'calm', cx: area.cx, cy: area.cy });
  await page.waitForLoadState('load');
  await page.evaluate(() => window.S.ready());
  await page.waitForTimeout(board.settleMs || 1200); // 等各頁面自己的初始化
  const ctx = {
    board, tmp, server, browser, page, pageErrors, windows,
    win: (id) => windows.find((w) => w.id === id),
    frame: (id) => page.frame({ name: 'src-' + id }),
    S: (fn, ...args) => page.evaluate(([name, list]) => window.S[name](...list), [fn, args]),
    async close() { await browser.close(); await server.close(); },
  };
  return ctx;
}

// ---------- 探測：列出頁面上可以操作的元素 ----------

async function listElements(frame) {
  return frame.evaluate(() => {
    const picked = new Set(document.querySelectorAll('a,button,input,textarea,select,summary,label,[role=button],[role=tab],[onclick],[tabindex],h1,h2,h3,[id]'));
    const rows = [];
    const textOf = (el) => (el.getAttribute('aria-label') || el.placeholder || el.innerText || el.value || '').replace(/\s+/g, ' ').trim().slice(0, 30);
    for (const el of picked) {
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4 || el.closest('svg') || ['HTML', 'BODY', 'SCRIPT', 'STYLE'].includes(el.tagName)) continue;
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none') continue;
      const tag = el.tagName.toLowerCase();
      const text = textOf(el);
      let selector = '';
      if (el.id && document.querySelectorAll('#' + CSS.escape(el.id)).length === 1) selector = '#' + el.id;
      else if (text && text.length <= 20 && !/["\\]/.test(text) && [...document.querySelectorAll(tag)].filter((other) => textOf(other).includes(text)).length === 1) selector = `${tag}:has-text("${text}")`;
      else { const cls = [...el.classList][0]; const css = cls ? `${tag}.${CSS.escape(cls)}` : tag; selector = `${css} >> nth=${[...document.querySelectorAll(css)].indexOf(el)}`; }
      const inView = r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
      rows.push({ selector, tag, text, x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), inView });
    }
    return rows;
  });
}

function formatElements(rows, limit = 60) {
  const shown = rows.slice(0, limit);
  const lines = shown.map((r) => `  ${r.selector.padEnd(38)} ${r.tag.padEnd(9)} ${String(r.x).padStart(5)},${String(r.y).padEnd(5)} ${String(r.w).padStart(4)}x${String(r.h).padEnd(4)} ${r.inView ? '  ' : '外'} ${r.text}`);
  const more = rows.length > limit ? `\n  …還有 ${rows.length - limit} 個沒列出` : '';
  return `  ${'selector'.padEnd(38)} ${'tag'.padEnd(9)} ${'x,y'.padEnd(11)} ${'寬x高'.padEnd(8)}    文字\n${lines.join('\n')}${more}`;
}

// ---------- 演出 ----------

/**
 * 照分鏡表演一遍。mode 是 'render'（真的錄）或 'check'（快轉走一遍，只確認每一步做得到）。
 * 回傳 { frames, marks, seconds }。
 */
async function perform(ctx, mode, onProgress = () => {}, untilScene = null) {
  const { board, page, S } = ctx;
  const dry = mode === 'check';
  let nominal = 0; // 不快轉時這支影片大約幾秒
  const sleep = async (ms) => { nominal += ms; await page.waitForTimeout(dry ? Math.min(ms, 30) : ms); };
  const recorder = dry ? null : await startCapture(ctx);
  const now = () => (recorder ? recorder.now() : nominal / 1000);
  const marks = [];

  const title = board.title || '';
  if (title) {
    const start = now();
    await S('title', true, title, board.tagline || ''); await sleep((board.introSeconds || 1.6) * 1000);
    await S('title', false); await sleep(400);
    marks.push({ label: '片頭', start, end: now() });
  }

  for (let i = 0; i < board.scenes.length; i++) {
    if (untilScene != null && i === untilScene) { await ctx.S('show', ctx.win(board.scenes[i].source).id, true); return { frames: [], marks, seconds: now() }; }
    const scene = board.scenes[i];
    const win = ctx.win(scene.source);
    const frame = win.kind === 'page' ? ctx.frame(win.id) : null;
    const start = now();
    onProgress(`場景 ${i + 1}/${board.scenes.length}：${scene.caption}`);
    // 連續兩個場景用同一個來源時，視窗留在原地，只換字幕
    const prev = board.scenes[i - 1], next = board.scenes[i + 1];
    const sameAs = (other) => !!other && other.source === scene.source && !!other.backdrop === !!scene.backdrop;
    if (scene.backdrop) await S('show', 'backdrop', true);
    await S('show', win.id, true);
    S('cap', String(i + 1).padStart(2, '0'), scene.caption, scene.sub || '').catch(() => {}); // 字幕和視窗一起進場，不等它
    await sleep(sameAs(prev) ? 350 : 600);
    const steps = scene.steps || [];
    for (let j = 0; j < steps.length; j++) {
      try { await runStep(ctx, win, frame, steps[j], { sleep, dry }); } catch (err) {
        if (err instanceof Blocked) throw err;
        throw await stepFailure(ctx, win, frame, i, j, steps[j], err);
      }
    }
    await sleep((scene.hold == null ? 0.5 : scene.hold) * 1000);
    const peak = now(); // 這個場景「演完、還沒退場」的時間點，總覽圖取這一格
    await S('curHide'); await S('zoom', 1, 0, 0);
    if (sameAs(next)) await sleep(await S('between', String(i + 2).padStart(2, '0'), next.caption));
    else {
      await S('show', win.id, false);
      if (scene.backdrop) await S('show', 'backdrop', false);
      await sleep(350);
    }
    marks.push({ label: `場景 ${i + 1}`, caption: scene.caption, start, end: now(), peak });
  }

  await S('cap');
  if (title) {
    const start = now();
    await S('title', true, title, board.outro || board.tagline || ''); await sleep((board.outroSeconds || 1.9) * 1000);
    marks.push({ label: '片尾', start, end: now() });
  }
  const frames = recorder ? await recorder.stop() : [];
  return { frames, marks, seconds: now() };
}

/** 元素在來源頁面裡的位置。找不到或符合多個時丟出原始錯誤，由 stepFailure 轉成引導。 */
async function rectOf(frame, selector) {
  const locator = frame.locator(selector);
  await locator.waitFor({ state: 'attached', timeout: 4000 });
  return locator.evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
}

/** 來源座標（網頁的 CSS 像素，或圖片／影片的原始像素）換成舞台座標。 */
const toStage = (win, x, y) => [win.left + x * win.k, win.top + y * win.k];

async function runStep(ctx, win, frame, step, { sleep, dry }) {
  const { S } = ctx;
  const moveTo = async (x, y) => { const [wx, wy] = toStage(win, x, y); await S('cur', wx, wy, 550); await sleep(600); return [wx, wy]; };
  const moveToTarget = async () => { const r = await rectOf(frame, step.target); return moveTo(r.x + Math.min(r.w / 2, 140), r.y + r.h / 2); };
  const locator = () => frame.locator(step.target);

  switch (step.do) {
    case 'click': {
      await moveToTarget(); await S('click');
      // 先用真的滑鼠點；元素被裁在畫面外時改成直接觸發
      await locator().click({ timeout: 2500 }).catch(() => locator().evaluate((el) => el.click()));
      await sleep(step.after == null ? 350 : step.after * 1000);
      break;
    }
    case 'type': {
      await moveToTarget(); await S('click');
      await locator().focus();
      if (step.clear) await locator().fill('');
      await locator().pressSequentially(step.text, { delay: dry ? 0 : (step.delay || 55) });
      await sleep(300);
      if (step.enter) { await locator().press('Enter'); await sleep(350); }
      break;
    }
    case 'press': {
      if (step.target) await locator().press(step.key); else await ctx.page.keyboard.press(step.key);
      await sleep(350);
      break;
    }
    case 'hover': { await moveToTarget(); await locator().hover({ timeout: 2500, force: true }).catch(() => {}); await sleep(500); break; }
    case 'scroll': { await S('curHide'); await locator().evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'smooth' })); await sleep(800); break; }
    case 'wait': { await sleep(step.seconds * 1000); break; }
    case 'waitFor': { await locator().waitFor({ state: step.state || 'visible', timeout: (step.timeout || 20) * 1000 }); await sleep(200); break; }
    case 'zoom': {
      let cx, cy, scale = step.scale || 1.35;
      if (step.target) {
        const r = await rectOf(frame, step.target);
        cx = r.x + r.w / 2; cy = r.y + r.h / 2;
        // 目標太大時自動少放大一點，確保整個目標留在演出區裡
        if (!step.scale) { const area = geometry(ctx.board); scale = Math.max(1.1, Math.min(1.6, area.fitW / (r.w * win.k), area.fitH / (r.h * win.k), 1.35)); }
      } else [cx, cy] = step.at;
      const [wx, wy] = toStage(win, cx, cy);
      if (frame) await S('curHide'); // 網頁裡的假游標不會跟著內容動，推近時先收起來
      await S('zoom', scale, wx, wy);
      await sleep(800 + (step.hold == null ? 1.2 : step.hold) * 1000);
      break;
    }
    case 'unzoom': { await S('zoom', 1, 0, 0); await sleep(800); break; }
    case 'keys': { await S('keys', step.keys); await sleep((step.hold || 0.9) * 1000); await S('keys', null); await sleep(250); break; }
    case 'eval': { await (frame || ctx.page).evaluate(step.js); await sleep(step.after == null ? 200 : step.after * 1000); break; }
    case 'point': { await moveTo(step.at[0], step.at[1]); break; }
    case 'tap': { const [wx, wy] = toStage(win, step.at[0], step.at[1]); if (step.move !== false) { await S('cur', wx, wy, 550); await sleep(600); } await S('click', wx, wy); await sleep(250); break; }
    case 'play': {
      const info = await S('vinfo', win.id);
      const to = step.to == null ? info.duration : step.to;
      if ((step.from || 0) > info.duration + 0.1 || to > info.duration + 0.1) throw new Blocked(`play 的時間超出影片長度（影片 ${info.duration.toFixed(1)} 秒，要求 ${step.from || 0}～${to}）。`, '播不到的片段會變成靜止畫面。', '把 from、to 改到影片長度以內。', '不要刪掉整個場景。');
      if (dry) { await sleep(((to - (step.from || 0)) / (step.rate || 1)) * 1000); break; }
      await S('vplay', win.id, step.from == null ? null : step.from, step.to == null ? null : step.to, step.rate || 1);
      break;
    }
    default: throw new Error(`不認得的步驟 ${step.do}`);
  }
}

/** 把某一步的失敗轉成四段式引導，並附上當下頁面上有哪些元素可以選。 */
async function stepFailure(ctx, win, frame, sceneIndex, stepIndex, step, err) {
  const message = String(err.message).split('\n')[0];
  const where = `第 ${sceneIndex + 1} 個場景第 ${stepIndex + 1} 步（${step.do}${step.target ? ' ' + step.target : ''}）`;
  let elements = '';
  if (frame) { try { elements = `\n目前「${win.id}」頁面上可以用的元素：\n${formatElements(await listElements(frame), 40)}`; } catch (ignored) { /* 列不出來就不附 */ } }
  if (/strict mode violation/.test(message)) {
    return new Blocked(`${where}：這個 selector 符合不只一個元素。`, '不確定要操作哪一個時，工具不會替你猜。', `改用更明確的 selector，或在後面加上「 >> nth=0」指定第幾個（從 0 算，-1 是最後一個）。${elements}`, '不要刪掉這一步。');
  }
  if (/Timeout|waiting for/.test(message)) {
    return new Blocked(`${where}：等不到這個元素。`, '可能是 selector 寫錯，也可能是前一步還沒讓它出現。', `從下面的清單挑正確的 selector；如果它要等前一步的結果才出現，在這一步前面加一個 waitFor。${elements}`, '不要用 eval 直接改頁面內容來假裝成功。');
  }
  return new Blocked(`${where} 失敗：${message}`, '這一步在頁面上做不到。', `依訊息修正這一步。${elements}`, '不要刪掉這一步。');
}

// ---------- 擷取畫面 ----------

/** 用瀏覽器自己的畫面串流擷取，每一格存成 JPEG 並記下時間。任何作業系統、無畫面模式都能用。 */
async function startCapture(ctx) {
  const dir = path.join(ctx.tmp, 'frames');
  fs.mkdirSync(dir, { recursive: true });
  const session = await ctx.page.context().newCDPSession(ctx.page);
  const frames = [];
  let first = null;
  const started = Date.now();
  session.on('Page.screencastFrame', (event) => {
    session.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => {});
    const stamp = event.metadata.timestamp;
    if (first == null) first = stamp;
    const file = path.join(dir, `f${String(frames.length).padStart(6, '0')}.jpg`);
    fs.writeFileSync(file, Buffer.from(event.data, 'base64'));
    frames.push({ t: stamp - first, file });
  });
  await session.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: STAGE.width, maxHeight: STAGE.height, everyNthFrame: 1 });
  await ctx.page.waitForTimeout(300);
  return {
    now: () => (Date.now() - started) / 1000,
    async stop() {
      await ctx.page.waitForTimeout(200);
      await session.send('Page.stopScreencast').catch(() => {});
      // 畫面靜止時瀏覽器不會送新的一格，補上結尾的時間讓最後一個畫面停夠久
      if (frames.length > 0) frames.push({ t: (Date.now() - started) / 1000, file: frames[frames.length - 1].file });
      return frames;
    },
  };
}

/**
 * 把擷取到的畫面合成固定 30 格的影片。超過 maxSeconds 時整支等比例加快。
 * 回傳 { file, seconds, speed }。
 */
async function encode(frames, outFile, maxSeconds) {
  if (frames.length < 2) throw new Blocked('沒有擷取到畫面。', '瀏覽器沒有送出任何一格。', '重跑一次；仍然失敗時設定 DEMO_BROWSER=msedge 換瀏覽器。', '不要交出空的影片。');
  const ffmpeg = findFfmpeg();
  if (!ffmpeg) throw new Blocked('找不到 ffmpeg。', '要靠它把一格一格的畫面合成影片。', 'Windows 會用 vendor/ffmpeg 裡隨附的版本，確認那個資料夾還在。其他系統請安裝 ffmpeg 並放進 PATH，或用 FFMPEG 環境變數指定路徑。', '不要交出一堆圖片當成果。');
  const total = frames[frames.length - 1].t;
  const speed = maxSeconds && total > maxSeconds ? total / maxSeconds : 1;
  let target = outFile;
  if (!ffmpeg.full && path.extname(target).toLowerCase() !== '.webm') target = target.replace(/\.[^.]+$/, '') + '.webm';
  const codec = path.extname(target).toLowerCase() === '.webm'
    ? ['-c:v', ffmpeg.vp8, '-qmin', '0', '-qmax', '34', '-crf', '8', '-b:v', '8M', '-deadline', 'good', '-cpu-used', '4']
    : [...h264Args(ffmpeg.h264, 'final'), '-pix_fmt', 'yuv420p', '-movflags', '+faststart'];
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const child = spawn(ffmpeg.bin, ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', 'pipe:0', '-an', ...codec, target], { stdio: ['pipe', 'inherit', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  let broken = false;
  child.stdin.on('error', () => { broken = true; }); // ffmpeg 提早結束時，錯誤由下面的結束碼回報
  const done = new Promise((resolve) => child.on('close', resolve));
  const count = Math.floor((total / speed) * FPS);
  let cursor = 0, cachedFile = null, cached = null;
  for (let n = 0; n < count; n++) {
    const t = (n / FPS) * speed;
    while (cursor + 1 < frames.length && frames[cursor + 1].t <= t) cursor++;
    if (frames[cursor].file !== cachedFile) { cachedFile = frames[cursor].file; cached = fs.readFileSync(cachedFile); }
    if (broken) break;
    if (!child.stdin.write(cached)) await Promise.race([new Promise((resolve) => child.stdin.once('drain', resolve)), done]); // ffmpeg 提早結束時不要一直等
  }
  child.stdin.end();
  const code = await done;
  if (code !== 0) throw new Blocked(`ffmpeg 合成失敗：${stderr.trim().split('\n').pop()}`, '影片沒有產生。', '確認輸出路徑可以寫入，再重跑。', '不要忽略這個錯誤。');
  return { file: target, seconds: count / FPS, speed };
}

/** 從每個段落挑兩格（中段與結尾）拼成一張總覽圖，讓人或模型一眼檢查構圖。 */
async function contactSheet(ctx, frames, marks, outFile, speed = 1) {
  const pick = (t) => { let i = 0; while (i + 1 < frames.length && frames[i + 1].t <= t) i++; return frames[i].file; };
  const cells = [];
  for (const mark of marks) {
    const times = mark.peak ? [mark.start + (mark.peak - mark.start) * 0.5, mark.peak - 0.05] : [mark.start + (mark.end - mark.start) * 0.7];
    for (const t of times) {
      cells.push({ label: `${mark.label}${mark.caption ? '｜' + mark.caption : ''}｜${(t / speed).toFixed(1)} 秒`, src: ctx.server.register(pick(t)) });
    }
  }
  const page = await ctx.page.context().newPage();
  await page.setViewportSize({ width: 1300, height: 800 });
  await page.goto(ctx.server.base + '/__blank');
  await page.evaluate((list) => {
    document.body.style.cssText = 'margin:0;padding:10px;background:#111;font:14px sans-serif;color:#eee;display:grid;grid-template-columns:1fr 1fr;gap:10px';
    for (const cell of list) { const box = document.createElement('div'); box.innerHTML = `<div style="padding:2px 0 4px">${cell.label.replace(/</g, '&lt;')}</div><img src="${cell.src}" style="width:100%;display:block">`; document.body.appendChild(box); }
  }, cells);
  await page.waitForFunction(() => [...document.images].every((img) => img.complete));
  await page.screenshot({ path: outFile, fullPage: true });
  await page.close();
  return outFile;
}

/** H.264 的編碼參數。final：成品，重畫質；live：即時錄螢幕，重速度。 */
function h264Args(encoder, purpose) {
  if (encoder === 'libx264') return purpose === 'live' ? ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '16'] : ['-c:v', 'libx264', '-preset', 'medium', '-crf', '18'];
  return ['-c:v', 'libopenh264', '-b:v', purpose === 'live' ? '16M' : '12M', '-g', '60', '-allow_skip_frames', '0'];
}

module.exports = { Blocked, h264Args, STAGE, loadStoryboard, startServer, launchBrowser, findFfmpeg, playableVideo, openStage, listElements, formatElements, perform, encode, contactSheet };
