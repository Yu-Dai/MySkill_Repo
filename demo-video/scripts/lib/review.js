'use strict';

/**
 * review：在使用者自己的瀏覽器開一個審片頁。
 * 左邊即時預覽（和輸出用同一個舞台頁），右邊改字幕、開關段落、換風格，按匯出就在這裡輸出影片。
 * 頁面只開在本機（127.0.0.1），不連外。
 *
 *   review <分鏡表>            另外啟動審片頁的小伺服器，確認開好就返回（不會卡住等使用者）
 *   review <分鏡表> --result   使用者回來之後，看他在審片頁做了什麼（匯出了、寫了修改意見、或什麼都沒做）
 *   review <分鏡表> --serve    伺服器本身，由上面第一個指令啟動
 * 伺服器把狀態寫在分鏡表旁邊的 <名稱>.review.json。
 */

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const core = require('./core');
const { Blocked } = core;

function send(res, code, body, type = 'application/json; charset=utf-8') {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(data);
}

/** 影片要能跳著讀，所以支援 Range。 */
function sendFile(req, res, file, type) {
  if (!fs.existsSync(file)) return send(res, 404, { error: 'not found' });
  const size = fs.statSync(file).size;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (range) {
    const start = range[1] ? Number(range[1]) : 0;
    const end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    res.writeHead(206, { 'content-type': type, 'accept-ranges': 'bytes', 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': size, 'cache-control': 'no-store' });
  fs.createReadStream(file).pipe(res);
}

const readBody = (req) => new Promise((resolve) => { const parts = []; req.on('data', (part) => parts.push(part)); req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8') || '{}')); } catch (err) { resolve(null); } }); });
const videoType = (file) => (path.extname(file).toLowerCase() === '.webm' ? 'video/webm' : 'video/mp4');

function openInBrowser(url) {
  const [command, args] = process.platform === 'win32' ? ['cmd.exe', ['/d', '/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(command, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch (err) { /* 開不了就請使用者自己貼網址 */ }
}

const statePathOf = (file) => file.replace(/\.[^.\\/]+$/, '') + '.review.json';
const readState = (file) => { try { return JSON.parse(fs.readFileSync(statePathOf(file), 'utf8')); } catch (err) { return null; } };
const alive = (pid) => { try { process.kill(Number(pid), 0); return true; } catch (err) { return err.code === 'EPERM'; } };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const FALLBACK = '改用草稿表：把 check 印出的【影片草稿】表貼給使用者，等使用者說可以（或照他的意見改完、重新 check）之後，執行 node scripts/demo.js render <分鏡表> --confirmed --out=demo.mp4。';

async function review({ positional, flags }) {
  const target = positional[0] || process.env.DEMO_VIDEO_REVIEW_FILE;
  if (!target) throw new Blocked('少了分鏡表的路徑。', '審片頁要知道開哪一份草稿。', '執行 node scripts/demo.js review draft.json。', '不要猜檔名。');
  if (flags.serve) return serve(path.resolve(target), flags);
  if (flags.result) return result(path.resolve(target));
  return launch(path.resolve(target), flags);
}

/** 另外啟動伺服器，確認頁面開好了才返回。 */
async function launch(file, flags) {
  const board = core.loadStoryboard(file); // 格式有問題先在這裡擋下，不要開出一個壞掉的頁面
  const before = readState(file);
  if (before && before.open && alive(before.pid)) { if (!flags['no-open']) openInBrowser(before.url); console.log(`審片頁本來就開著，已經再叫出來一次：${before.url}`); return announce(file, board); }
  if (fs.existsSync(statePathOf(file))) fs.unlinkSync(statePathOf(file));
  const env = { ...process.env, DEMO_VIDEO_REVIEW_FILE: file, ...(flags.out && flags.out !== true ? { DEMO_VIDEO_REVIEW_OUT: path.resolve(flags.out) } : {}), ...(flags['no-open'] ? { DEMO_VIDEO_REVIEW_NO_OPEN: '1' } : {}), ...(flags.port && flags.port !== true ? { DEMO_VIDEO_REVIEW_PORT: String(flags.port) } : {}) };
  const scripts = path.join(__dirname, '..');
  let failed = null;
  // Windows 用 start 另開一個縮小的視窗（和錄影同一條路：直接放到背景的程序在實測的電腦上會被一起關掉）；路徑都走環境變數，指令列不帶引號
  const child = process.platform === 'win32'
    ? spawn('cmd.exe', ['/d', '/s', '/c', '"start "demo-video review" /min node demo.js review --serve"'], { cwd: scripts, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true, env })
    : spawn(process.execPath, [path.join(scripts, 'demo.js'), 'review', '--serve'], { cwd: scripts, stdio: 'ignore', detached: true, env });
  child.on('error', (err) => { failed = err.message; });
  child.unref();
  let state = null;
  for (let waited = 0; waited < 90000 && !failed; waited += 300) { await sleep(300); state = readState(file); if (state && (state.open || state.error)) break; }
  if (!state || !state.open) throw new Blocked(`審片頁開不起來${failed ? `：${failed}` : state && state.error ? `：${state.error}` : '（等了一分半沒有回應）'}。`, '審片頁是在這台電腦上另外啟動的一個小程式，可能被安全設定擋下。', FALLBACK, '不要自己寫別的預覽程式，也不要跳過讓使用者確認這一步。');
  console.log(`審片頁已經開在使用者的瀏覽器：${state.url}`);
  announce(file, board);
}
function announce(file, board) {
  const notes = Array.isArray(board._notes) ? board._notes.filter(Boolean) : [];
  console.log(`\n請把下面【】的內容轉告使用者，然後停下來等使用者回覆：\n\n【審片頁】已經在你的瀏覽器開了一個審片頁（沒有跳出來的話，把這個網址貼到 Edge 或 Chrome：${(readState(file) || {}).url || ''}）。\n  - 左邊是影片的即時預覽，右邊每一段的字幕可以直接改，改了左邊馬上跟著變。\n  - 預覽下面是整段錄影的時間軸：點一下就從那裡開始播，按暫停（或空白鍵）可以停住；按住時間軸左右拖可以邊拖邊看畫面（鍵盤 ← → 一次移 0.1 秒）；可以拖曳段落的邊界、在紅線的位置切開、和前一段合併、把不要的段落拿掉、替某一段加速。\n  - 時間軸下面那條藍色橫條是畫面會放大的時間：點一條可以拖動改時間、在畫面上點一下改放大的位置、改大小或拿掉；按「＋ 在紅線放大」可以自己加。\n  - 錄影很長、時間軸太擠時，按時間軸右下的「＋」把它拉長（拉長後在時間軸上滾滑鼠滾輪可以左右捲）；「隱藏剪掉的片段」可以只看會進影片的部分。\n  - 上面可以換風格、字幕位置、換段效果，和整體放大的程度。做錯了按「復原」。\n  - 滿意了就按右上角「匯出影片」，影片會直接輸出。\n  - 想大改就在右下角寫一句話，按「請 AI 修改」交給我。\n  - 弄好之後回來跟我說一聲。${notes.length ? `\n\n【要讓你知道的事】\n${notes.map((note) => '  - ' + note).join('\n')}` : ''}`);
  console.log(`\n使用者回覆之後，執行 node scripts/demo.js review ${path.basename(file)} --result 看他在審片頁做了什麼。`);
}

/** 使用者回來之後：他在審片頁做了什麼。 */
function result(file) {
  const state = readState(file);
  const name = path.basename(file);
  if (!state) throw new Blocked('這份分鏡表還沒有開過審片頁。', '找不到審片頁留下的狀態。', `先執行 node scripts/demo.js review ${name}。`, '不要自己假設使用者已經同意。');
  if (state.feedback) return console.log(`使用者在審片頁寫了修改意見：\n  ${state.feedback}\n${state.scenes && state.scenes.length ? `使用者寫的時候，畫面上的段落是（意見裡的「第幾段」照這個對）：\n  ${state.scenes.join('\n  ')}\n` : ''}使用者在頁面上改過的字幕、風格都已經存進 ${name}。下一步：照這個意見改 ${name}（不要動使用者自己改過的地方），執行 check，再執行 review ${name} 讓使用者再看一次。`);
  if (state.out) return console.log(`使用者已經在審片頁匯出影片：${state.out}\n總覽圖：${state.out.replace(/\.[^.]+$/, '')}-sheet.png\n下一步：打開總覽圖檢查（重點有沒有在畫面裡、字幕有沒有擠成三行以上、有沒有不該公開的東西），沒問題就把影片路徑交給使用者。使用者是自己按匯出的，不需要再執行 render。`);
  if (state.open && alive(state.pid)) return console.log(`審片頁還開著（${state.url}），使用者還沒有匯出，也沒有寫修改意見。問使用者：是不是還在調整？需要幫忙嗎？`);
  console.log(`使用者關掉了審片頁，沒有匯出影片。問使用者接下來想怎麼做：再開一次審片頁（review ${name}），或直接照目前的草稿輸出。`);
}

async function serve(file, flags) {
  flags = { ...flags, out: flags.out || process.env.DEMO_VIDEO_REVIEW_OUT, port: flags.port || process.env.DEMO_VIDEO_REVIEW_PORT, 'no-open': flags['no-open'] || !!process.env.DEMO_VIDEO_REVIEW_NO_OPEN };
  try { await serveInner(file, flags); } catch (err) { fs.writeFileSync(statePathOf(file), JSON.stringify({ open: false, error: err.what || err.message })); throw err; }
}

async function serveInner(file, flags) {
  const board = core.loadStoryboard(file);
  const videoSource = Object.values(board.sources).find((src) => src.video);
  if (!videoSource || Object.keys(board.sources).length !== 1) throw new Blocked('審片頁只支援「一段螢幕錄影」的分鏡表。', '預覽是把錄影直接放進舞台播放。', '確認這份分鏡表是 post 產生的草稿。', '不要改分鏡表的 sources 來湊。');
  const footage = path.resolve(board.dir, videoSource.video);
  if (!fs.existsSync(footage)) throw new Blocked(`找不到錄影檔 ${footage}。`, '預覽要讀得到錄影。', '確認錄影檔還在分鏡表旁邊。', '不要換成別的影片。');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-video-review-'));
  const playable = core.playableVideo(footage, tmp).file;
  const out = path.resolve(flags.out && flags.out !== true ? flags.out : path.join(board.dir, 'demo.mp4'));
  const demo = path.join(__dirname, '..', 'demo.js');
  const job = { state: 'idle', lines: [], out: null, error: null };
  let server, finish;
  const state = { open: true, pid: process.pid, url: '', out: null, feedback: null };
  const writeState = () => fs.writeFileSync(statePathOf(file), JSON.stringify({ ...state, at: Date.now() }, null, 2));
  const closed = new Promise((resolve) => { finish = resolve; });

  const save = (next) => fs.writeFileSync(file, JSON.stringify(next, null, 2) + '\n');
  const run = (args) => new Promise((resolve) => {
    const child = spawn(process.execPath, [demo, ...args], { cwd: board.dir });
    let text = '';
    const take = (chunk) => { text += chunk; for (const line of String(chunk).split(/\r?\n/)) if (line.trim()) job.lines.push(line.replace(/^\[demo-video\] /, '')); job.lines = job.lines.slice(-30); };
    child.stdout.on('data', take); child.stderr.on('data', take);
    child.on('close', (code) => resolve({ ok: code === 0, text }));
  });
  async function exportVideo() {
    Object.assign(job, { state: 'running', phase: 'check', lines: ['檢查分鏡表…'], out: null, error: null, canReveal: process.platform === 'win32' });
    const checked = await run(['check', file]);
    if (!checked.ok) return Object.assign(job, { state: 'error', error: checked.text.trim() });
    job.lines.push('輸出影片…'); job.phase = 'render';
    // 使用者是在審片頁親自按下匯出的，所以這裡帶 --confirmed
    const rendered = await run(['render', file, '--confirmed', `--out=${out}`]);
    if (!rendered.ok) return Object.assign(job, { state: 'error', error: rendered.text.trim() });
    const produced = [out, out.replace(/\.[^.]+$/, '.webm')].find((candidate) => fs.existsSync(candidate));
    Object.assign(job, { state: 'done', out: produced });
    state.out = produced; writeState();
  }

  server = http.createServer(async (req, res) => {
    try {
      const url = req.url.split('?')[0];
      if (req.method === 'GET') {
        if (url === '/') return sendFile(req, res, path.join(__dirname, 'review.html'), 'text/html; charset=utf-8');
        if (url === '/stage') return sendFile(req, res, path.join(__dirname, 'stage.html'), 'text/html; charset=utf-8');
        if (url === '/steps.js') return sendFile(req, res, path.join(__dirname, 'steps.js'), 'text/javascript; charset=utf-8');
        if (url === '/video') return sendFile(req, res, playable, videoType(playable));
        if (url === '/out') return job.out ? sendFile(req, res, job.out, videoType(job.out)) : send(res, 404, {});
        if (url === '/api/board') return send(res, 200, { board: JSON.parse(fs.readFileSync(file, 'utf8')), name: path.basename(file), out });
        if (url === '/api/status') return send(res, 200, job);
        return send(res, 404, { error: 'not found' });
      }
      const body = await readBody(req);
      if (!body) return send(res, 400, { error: 'bad json' });
      if (url === '/api/save') { save(body.board); return send(res, 200, { ok: true }); }
      if (url === '/api/export') { if (job.state === 'running') return send(res, 409, { error: 'busy' }); save(body.board); exportVideo(); return send(res, 200, { ok: true }); }
      if (url === '/api/feedback') { save(body.board); send(res, 200, { ok: true }); return finish({ feedback: String(body.text || '').trim(), scenes: Array.isArray(body.scenes) ? body.scenes.map(String) : null }); }
      // 在檔案總管裡選取輸出的影片（只有 Windows）
      if (url === '/api/reveal') { if (job.out && process.platform === 'win32') spawn('explorer.exe', [`/select,${job.out}`], { detached: true, stdio: 'ignore' }).unref(); return send(res, 200, { ok: true }); }
      if (url === '/api/close') { send(res, 200, { ok: true }); return finish({}); }
      send(res, 404, { error: 'not found' });
    } catch (err) { send(res, 500, { error: String(err.message) }); }
  });
  const port = flags.port && flags.port !== true ? Number(flags.port) : 0;
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  const address = `http://127.0.0.1:${server.address().port}/`;
  state.url = address; writeState();
  console.log(`demo-video 審片頁：${address}\n這個視窗是審片頁的小伺服器，審片頁用完（按「完成」或「請 AI 修改」）它會自己關掉。`);
  if (!flags['no-open']) openInBrowser(address);
  setTimeout(() => finish({}), 4 * 3600 * 1000).unref(); // 放著沒人用，四小時後自己結束

  const outcome = await closed;
  state.open = false; state.feedback = outcome.feedback || null; state.scenes = outcome.scenes || null; writeState();
  server.close(); if (server.closeAllConnections) server.closeAllConnections();
  process.exit(0);
}

module.exports = { review };
