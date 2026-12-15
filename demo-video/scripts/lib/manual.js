'use strict';

/**
 * 人先操作一遍並錄下來，工具產生分鏡表草稿，再交給 render。
 *   record   Windows：另開視窗錄整個螢幕，同時記下滑鼠點擊
 *   post     錄影檔（可附滑鼠紀錄）：依點擊位置排出推近與快轉
 *   frames   把錄影檔的幾個時間點拼成一張圖，讓模型看懂錄了什麼
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const core = require('./core');
const { Blocked } = core;

const TODO_CAPTION = 'TODO：這個場景在展示什麼（12 字以內）';

function need(flags, name, example) {
  if (flags[name] == null || flags[name] === true) throw new Blocked(`少了 --${name}。`, '這個指令需要它才知道要處理什麼。', `加上 --${name}=${example} 再執行一次。`, '不要省略必要的參數。');
  return flags[name];
}

// ---------- record：啟動螢幕錄影 ----------

/** 另開一個視窗執行 record-screen.ps1，馬上返回；錄影由使用者按快捷鍵結束。 */
async function record({ flags }) {
  const out = path.resolve(need(flags, 'out', 'demo-raw.mp4'));
  if (process.platform !== 'win32') throw new Blocked('record 只能在 Windows 上執行。', '它靠 Windows 的螢幕擷取與 PowerShell。', '在其他系統請使用者用任何工具錄好螢幕，再直接執行 post --video=<錄影檔>。', '不要自己寫錄影程式。');
  const ffmpeg = core.findFfmpeg();
  if (!ffmpeg || !ffmpeg.full) throw new Blocked('找不到可以錄螢幕的 ffmpeg。', '錄影需要完整版的 ffmpeg（含 gdigrab 與 libx264）；Playwright 自帶的精簡版不行。', '請使用者準備 ffmpeg.exe，放進 PATH，或設定環境變數 FFMPEG 指向它，再執行一次。', '不要改用別的方式錄影，也不要自己寫錄影程式。');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const log = eventsPathOf(out);
  if (fs.existsSync(log)) fs.unlinkSync(log);
  const script = path.join(__dirname, '..', 'record-screen.ps1');
  // detached 的子程序在 Windows 上會有自己的主控台視窗，這個指令可以馬上返回
  const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Out', out, '-Ffmpeg', ffmpeg.bin, '-Pause'], { detached: true, stdio: 'ignore', windowsHide: false });
  child.on('error', () => {});
  child.unref();
  console.log(`已開啟錄影視窗，倒數 3 秒後開始錄整個主螢幕。\n影片會存到：${out}`);
  console.log('請把下面這段話轉告使用者，然後等使用者說「錄好了」，不要自己繼續：\n  - 照想展示的順序操作一遍，慢一點、每個重點停一下\n  - 每換一個重點按 Ctrl+Alt+F9（會嗶一聲，之後變成一個場景）\n  - 全部做完按 Ctrl+Alt+F10 結束');
  console.log(`使用者說錄好之後的下一步：node scripts/demo.js post --video="${out}" --out=draft.json`);
}

const eventsPathOf = (video) => video.replace(/\.[^.\\/]+$/, '') + '.events.jsonl';

// ---------- post：錄影檔後製 ----------

/** 讀滑鼠紀錄（每行一個 JSON）。第一行可以是 meta：錄影範圍與時間差。 */
function readEvents(file) {
  const rows = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((line) => line.trim()).map((line, i) => {
    try { return JSON.parse(line); } catch (err) { throw new Blocked(`滑鼠紀錄第 ${i + 1} 行不是合法的 JSON。`, '每一行要是一個 JSON 物件。', '確認檔案是 record 指令產生的，沒有被其他程式改過。', '不要手動捏造紀錄。'); }
  });
  const meta = rows.find((row) => row.type === 'meta') || {};
  const end = rows.find((row) => row.type === 'end');
  if (meta.tool === 'record-screen' && !end) throw new Blocked('錄影還沒結束。', '滑鼠紀錄裡還沒有結束的記號，影片檔這時候是不完整的。', '請使用者按 Ctrl+Alt+F10 結束錄影，等使用者說錄好了再執行一次。', '不要拿還在錄的檔案往下做。');
  return { meta, end: end ? end.t : null, clicks: rows.filter((row) => row.type === 'down'), marks: rows.filter((row) => row.type === 'mark').map((row) => row.t) };
}

/** 問瀏覽器這支影片多長、多大。 */
async function videoInfo(file) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-video-'));
  const playable = core.playableVideo(file, tmp);
  const server = await core.startServer({}, path.dirname(file));
  const browser = await core.launchBrowser({ preferSystem: playable.needsSystemBrowser });
  try {
    const page = await browser.newPage();
    await page.goto(server.base + '/__blank');
    const info = await page.evaluate((src) => new Promise((resolve) => {
      const video = document.createElement('video');
      video.onloadedmetadata = () => resolve({ duration: video.duration, width: video.videoWidth, height: video.videoHeight });
      video.onerror = () => resolve(null);
      video.src = src;
    }), server.register(playable.file));
    if (!info || !isFinite(info.duration)) throw new Blocked(`讀不了影片 ${file}。`, '這個瀏覽器不支援這個檔案的格式。', '擇一：安裝 ffmpeg 讓工具自動轉檔；或設定 DEMO_BROWSER=msedge 改用系統瀏覽器。', '不要跳過這支影片。');
    return info;
  } finally { await browser.close(); await server.close(); }
}

/**
 * 依點擊排出一個場景的步驟：點擊之前先推近到那個位置，沒有操作的長空檔用快轉帶過。
 * clicks 的座標已經換算成影片像素。
 */
function footageSteps(start, end, clicks) {
  const LEAD = 1.0, IDLE = 2.5, NEAR = 260;
  const steps = [];
  let cursor = start, focus = null;
  const play = (to, rate) => { if (to - cursor > 0.05) steps.push({ do: 'play', from: round(cursor), to: round(to), ...(rate > 1 ? { rate } : {}) }); cursor = Math.max(cursor, to); };
  const fast = (to) => { const gap = to - cursor; play(to, gap > IDLE ? Math.min(8, Math.max(2, Math.round(gap / 1.2))) : 1); };
  for (const click of clicks) {
    fast(click.t - LEAD);
    if (!focus || Math.hypot(click.x - focus.x, click.y - focus.y) > NEAR) { steps.push({ do: 'zoom', at: [Math.round(click.x), Math.round(click.y)], scale: 1.5, hold: 0 }); focus = click; }
    play(click.t, 1);
    steps.push({ do: 'tap', at: [Math.round(click.x), Math.round(click.y)], move: false });
  }
  if (clicks.length > 0 && end - cursor > 1.5) { play(cursor + 1.5, 1); if (end - cursor > 0.3) steps.push({ do: 'unzoom' }); }
  fast(end);
  return steps;
}
const round = (n) => Math.round(n * 100) / 100;

async function post({ flags }) {
  const video = path.resolve(need(flags, 'video', '錄影.mp4'));
  const out = path.resolve(need(flags, 'out', 'draft.json'));
  if (!fs.existsSync(video)) throw new Blocked(`找不到影片 ${video}。`, '後製要有錄影檔。', '確認路徑；如果剛啟動錄影，先等使用者說錄好了。', '不要用別的影片代替。');
  if (fs.existsSync(eventsPathOf(video)) && !(flags.events && flags.events !== true)) readEvents(eventsPathOf(video)); // 還在錄就先擋下，不去讀寫到一半的影片
  const info = await videoInfo(video);
  let clicks = [], marks = [];
  const events = flags.events && flags.events !== true ? path.resolve(flags.events) : (fs.existsSync(eventsPathOf(video)) ? eventsPathOf(video) : null);
  if (events) {
    const log = readEvents(events);
    const region = log.meta.region || { x: 0, y: 0, width: log.meta.width || info.width, height: log.meta.height || info.height };
    // 紀錄的時鐘比影片早開始；有 end 時用「結束時間 − 影片長度」算出差多少
    const offset = (log.end != null ? info.duration - log.end : Number(log.meta.offset || 0)) + (flags.offset != null && flags.offset !== true ? Number(flags.offset) : 0); // --offset 是在自動對齊之外再手動平移
    const sx = info.width / region.width, sy = info.height / region.height;
    clicks = log.clicks.map((c) => ({ t: c.t + offset, x: (c.x - region.x) * sx, y: (c.y - region.y) * sy })).filter((c) => c.t >= 0 && c.t <= info.duration && c.x >= 0 && c.y >= 0 && c.x <= info.width && c.y <= info.height);
    marks = log.marks.map((t) => t + offset).filter((t) => t > 0.5 && t < info.duration - 0.5);
  }
  const bounds = [0, ...marks, info.duration];
  const scenes = [];
  for (let i = 0; i + 1 < bounds.length; i++) {
    const [start, end] = [bounds[i], bounds[i + 1]];
    const inScene = clicks.filter((c) => c.t >= start && c.t < end);
    scenes.push({ source: 'footage', caption: TODO_CAPTION, sub: '', hold: 0.2, steps: footageSteps(start, end, inScene) });
  }
  const dir = path.dirname(out);
  const board = { title: 'TODO：產品名稱', tagline: 'TODO：一句話介紹', outro: '', maxSeconds: Number(flags.max) || 60, layout: 'wide', sources: { footage: { video: path.relative(dir, video) || path.basename(video) } }, scenes };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(out, JSON.stringify(board, null, 2) + '\n');
  console.log(`影片 ${info.width}x${info.height}，${info.duration.toFixed(1)} 秒；點擊 ${clicks.length} 次，標記 ${marks.length} 個。`);
  console.log(`已寫出分鏡表草稿：${out}（${scenes.length} 個場景）`);
  console.log(`下一步：\n  1. 先看懂錄了什麼：node scripts/demo.js frames --video=<影片> --every=3 --out=frames.png，然後打開那張圖。\n  2. 把每個 TODO 換成真的標題與字幕。\n  3. ${clicks.length > 0 ? '推近與快轉已依點擊排好；想強調別的地方就加 zoom（at 是影片的像素座標）。' : '沒有滑鼠紀錄，所以沒有自動推近。看圖決定要強調的位置，加上 zoom（at 是影片的像素座標），並用 play 的 from、to、rate 剪掉或快轉空檔。'}\n  4. node scripts/demo.js check <草稿>，通過後 node scripts/demo.js render <草稿>。`);
}

// ---------- frames：影片抽格 ----------

async function frames({ flags }) {
  const video = path.resolve(need(flags, 'video', '錄影.mp4'));
  const out = path.resolve(need(flags, 'out', 'frames.png'));
  const info = await videoInfo(video);
  let times;
  if (flags.at && flags.at !== true) times = String(flags.at).split(',').map(Number);
  else { const every = Number(flags.every) || Math.max(1, info.duration / 12); times = []; for (let t = every / 2; t < info.duration; t += every) times.push(t); }
  times = times.filter((t) => t >= 0 && t <= info.duration).slice(0, 40);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-video-'));
  const playable = core.playableVideo(video, tmp);
  const server = await core.startServer({}, path.dirname(video));
  const browser = await core.launchBrowser({ preferSystem: playable.needsSystemBrowser });
  try {
    const page = await browser.newPage({ viewport: { width: 1300, height: 800 } });
    await page.goto(server.base + '/__blank');
    await page.evaluate(async ({ src, list }) => {
      document.body.style.cssText = 'margin:0;padding:10px;background:#111;font:14px sans-serif;color:#eee;display:grid;grid-template-columns:1fr 1fr;gap:10px';
      const video = document.createElement('video');
      video.muted = true; video.src = src;
      await new Promise((resolve) => { video.onloadeddata = resolve; });
      for (const t of list) {
        video.currentTime = t;
        await new Promise((resolve) => { video.onseeked = resolve; });
        const canvas = document.createElement('canvas');
        canvas.width = 640; canvas.height = Math.round(640 * video.videoHeight / video.videoWidth);
        canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
        canvas.style.width = '100%';
        const box = document.createElement('div');
        box.innerHTML = `<div style="padding:2px 0 4px">${t.toFixed(1)} 秒</div>`;
        box.appendChild(canvas); document.body.appendChild(box);
      }
    }, { src: server.register(playable.file), list: times });
    fs.mkdirSync(path.dirname(out), { recursive: true });
    await page.screenshot({ path: out, fullPage: true });
  } finally { await browser.close(); await server.close(); }
  console.log(`已輸出 ${times.length} 格：${out}\n影片原始大小 ${info.width}x${info.height}；zoom 的 at 要用這個大小的像素座標（圖上的位置 ÷ 640 × ${info.width}）。`);
}

module.exports = { record, post, frames, footageSteps };
