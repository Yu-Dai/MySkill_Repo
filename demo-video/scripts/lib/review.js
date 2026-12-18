'use strict';

/**
 * review：在使用者自己的瀏覽器開一個審片頁。
 * 左邊即時預覽（和輸出用同一個舞台頁），右邊改字幕、開關段落、換風格，按匯出就在這裡輸出影片。
 * 頁面只開在本機（127.0.0.1），不連外。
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

async function review({ positional, flags }) {
  const file = path.resolve(positional[0]);
  const board = core.loadStoryboard(file); // 格式有問題會在這裡擋下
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
    Object.assign(job, { state: 'running', lines: ['檢查分鏡表…'], out: null, error: null });
    const checked = await run(['check', file]);
    if (!checked.ok) return Object.assign(job, { state: 'error', error: checked.text.trim() });
    job.lines.push('輸出影片…');
    // 使用者是在審片頁親自按下匯出的，所以這裡帶 --confirmed
    const rendered = await run(['render', file, '--confirmed', `--out=${out}`]);
    if (!rendered.ok) return Object.assign(job, { state: 'error', error: rendered.text.trim() });
    const produced = [out, out.replace(/\.[^.]+$/, '.webm')].find((candidate) => fs.existsSync(candidate));
    Object.assign(job, { state: 'done', out: produced });
  }

  server = http.createServer(async (req, res) => {
    try {
      const url = req.url.split('?')[0];
      if (req.method === 'GET') {
        if (url === '/') return sendFile(req, res, path.join(__dirname, 'review.html'), 'text/html; charset=utf-8');
        if (url === '/stage') return sendFile(req, res, path.join(__dirname, 'stage.html'), 'text/html; charset=utf-8');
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
      if (url === '/api/feedback') { save(body.board); send(res, 200, { ok: true }); return finish({ feedback: String(body.text || '').trim() }); }
      if (url === '/api/close') { send(res, 200, { ok: true }); return finish({}); }
      send(res, 404, { error: 'not found' });
    } catch (err) { send(res, 500, { error: String(err.message) }); }
  });
  const port = flags.port && flags.port !== true ? Number(flags.port) : 0;
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  const address = `http://127.0.0.1:${server.address().port}/`;
  console.log(`審片頁已經開在使用者的瀏覽器：${address}\n（沒有自動跳出來的話，請使用者把這個網址貼到 Edge 或 Chrome）\n使用者可以在頁面上改字幕、開關段落、換風格，按「匯出影片」就會輸出到 ${out}。\n這個指令會等到使用者在頁面上按「完成」或「請 AI 修改」才結束。`);
  if (!flags['no-open']) openInBrowser(address);

  const result = await closed;
  server.close(); if (server.closeAllConnections) server.closeAllConnections();
  if (result.feedback) console.log(`\n使用者在審片頁寫了修改意見，照這個改 ${path.basename(file)}，改完再執行一次 review：\n  ${result.feedback}`);
  else if (job.out) console.log(`\n使用者已經在審片頁匯出影片：${job.out}`);
  else console.log('\n使用者關閉了審片頁，沒有匯出影片。問使用者接下來想怎麼做。');
}

module.exports = { review };
