'use strict';

/**
 * 人工線：人先操作一遍，工具記下過程，產生分鏡表草稿，再交給 render。
 *   capture  網頁：開一個真的瀏覽器視窗讓人操作，記下點了什麼、輸入了什麼
 *   post     錄影檔（可附滑鼠紀錄）：依點擊位置排出推近與快轉
 *   frames   把錄影檔的幾個時間點拼成一張圖，讓模型看懂錄了什麼
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const core = require('./core');
const { Blocked } = core;

const TODO_CAPTION = 'TODO：這個場景在展示什麼（12 字以內）';

function need(flags, name, example) {
  if (flags[name] == null || flags[name] === true) throw new Blocked(`少了 --${name}。`, '這個指令需要它才知道要處理什麼。', `加上 --${name}=${example} 再執行一次。`, '不要省略必要的參數。');
  return flags[name];
}

// ---------- capture：網頁側錄 ----------

/** 注入到被操作的頁面：把點擊、輸入、Enter、F9 回報給工具。selector 的產生方式和 probe 一致。 */
function pageRecorder() {
  if (window.__demoRecorder) return;
  window.__demoRecorder = true;
  const textOf = (el) => (el.getAttribute('aria-label') || el.placeholder || el.innerText || el.value || '').replace(/\s+/g, ' ').trim().slice(0, 30);
  function selectorOf(el) {
    const tag = el.tagName.toLowerCase();
    const text = textOf(el);
    if (el.id && document.querySelectorAll('#' + CSS.escape(el.id)).length === 1) return '#' + el.id;
    if (text && text.length <= 20 && !/["\\]/.test(text) && !['input', 'textarea'].includes(tag) && [...document.querySelectorAll(tag)].filter((other) => textOf(other).includes(text)).length === 1) return `${tag}:has-text("${text}")`;
    const cls = [...el.classList][0];
    const css = cls ? `${tag}.${CSS.escape(cls)}` : tag;
    return `${css} >> nth=${[...document.querySelectorAll(css)].indexOf(el)}`;
  }
  const actionable = (el) => el.closest('a,button,input,textarea,select,summary,label,[role=button],[role=tab],[onclick]') || el;
  const send = (event) => window.__demoEvent(event);
  document.addEventListener('click', (event) => {
    const el = actionable(event.target);
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) && !['checkbox', 'radio', 'button', 'submit'].includes(el.type)) return; // 點進輸入框不算一步
    send({ type: 'click', selector: selectorOf(el), text: textOf(el) });
  }, true);
  document.addEventListener('input', (event) => {
    const el = event.target;
    if (el.type === 'password') return send({ type: 'input', selector: selectorOf(el), value: '', secret: true }); // 密碼不記內容
    if (['INPUT', 'TEXTAREA'].includes(el.tagName) && !['checkbox', 'radio'].includes(el.type)) send({ type: 'input', selector: selectorOf(el), value: el.value });
  }, true);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'F9') { event.preventDefault(); send({ type: 'mark' }); }
    if (event.key === 'Enter' && ['INPUT', 'TEXTAREA'].includes(event.target.tagName) && !event.shiftKey) send({ type: 'enter', selector: selectorOf(event.target) });
  }, true);
}

/** 把側錄到的事件整理成步驟：連續輸入合併成一個 type，Enter 併進前一個 type。 */
function eventsToScenes(events, sourceId) {
  const scenes = [];
  let steps = [];
  let typing = null;
  const flush = () => { if (typing) { steps.push(typing); typing = null; } };
  const cut = () => { flush(); if (steps.length > 0) scenes.push({ source: sourceId, caption: TODO_CAPTION, sub: '', steps }); steps = []; };
  for (const event of events) {
    if (event.type === 'input') {
      if (typing && typing.target === event.selector) typing.text = event.value;
      else { flush(); typing = { do: 'type', target: event.selector, text: event.value, _t: event.t, ...(event.secret ? { _note: '密碼欄位，內容沒有記錄，請改填示範用的值' } : {}) }; }
    } else if (event.type === 'enter') {
      if (typing && typing.target === event.selector) { typing.enter = true; flush(); } else { flush(); steps.push({ do: 'press', target: event.selector, key: 'Enter', _t: event.t }); }
    } else if (event.type === 'click') { flush(); steps.push({ do: 'click', target: event.selector, _t: event.t, ...(event.text ? { _text: event.text } : {}) }); }
    else if (event.type === 'mark') cut();
  }
  cut();
  // 兩步之間隔很久，通常是在等畫面，提醒補上 waitFor
  for (const scene of scenes) {
    scene.steps.forEach((step, i) => { const prev = scene.steps[i - 1]; if (prev && step._t - prev._t > 4) step._note = `這一步和上一步隔了 ${(step._t - prev._t).toFixed(1)} 秒；如果是在等畫面出現，請在前面加一個 waitFor`; });
  }
  return scenes;
}

/**
 * 開瀏覽器讓人操作並記錄。drive 是測試用的：給了就由它代替人操作。
 * 回傳整理好的場景。
 */
async function recordPage({ serve, dir, url, size, sourceId, drive }) {
  const server = await core.startServer(serve, dir);
  const browser = await core.launchBrowser({ headless: !!drive }) // 給人操作時一定要開出視窗;
  try {
    const context = await browser.newContext({ viewport: { width: size[0], height: size[1] }, deviceScaleFactor: 1, locale: 'zh-TW' });
    const events = [];
    const started = Date.now();
    await context.exposeBinding('__demoEvent', (source, event) => { events.push({ ...event, t: (Date.now() - started) / 1000 }); if (event.type === 'mark') console.error(`[demo-video] 已標記：第 ${events.filter((e) => e.type === 'mark').length + 1} 個場景開始`); });
    await context.addInitScript(pageRecorder);
    const page = await context.newPage();
    await page.goto(server.base + url);
    if (drive) await drive(page);
    else {
      console.error('[demo-video] 瀏覽器已開啟。請照你要展示的順序操作一遍：\n  - 每換一個重點按 F9（之後會變成一個場景）\n  - 操作完直接關掉瀏覽器視窗');
      await new Promise((resolve) => { page.on('close', resolve); browser.on('disconnected', resolve); });
    }
    return eventsToScenes(events, sourceId);
  } finally { await browser.close().catch(() => {}); await server.close(); }
}

async function capture({ flags }) {
  const out = path.resolve(need(flags, 'out', 'draft.json'));
  const url = need(flags, 'url', '/index.html');
  const size = String(flags.size || '1000x700').split('x').map(Number);
  if (!flags.root && !flags.proxy) throw new Blocked('少了 --root 或 --proxy。', '要知道被展示的網頁從哪裡來。', '靜態網頁用 --root=<資料夾>；已經在跑的開發伺服器用 --proxy=http://localhost:3000。', '不要兩個都不給。');
  const dir = path.dirname(out);
  const serve = { ...(flags.root ? { root: path.relative(dir, path.resolve(flags.root)) || '.' } : {}), ...(flags.proxy ? { proxy: flags.proxy } : {}) };
  const sourceId = flags.id || 'app';
  const scenes = await recordPage({ serve, dir, url, size, sourceId });
  if (scenes.length === 0) throw new Blocked('沒有記錄到任何操作。', '可能還沒操作就關掉視窗了。', '重新執行，在開啟的瀏覽器裡實際點擊或輸入。', '不要手寫一份假的紀錄。');
  const board = { title: 'TODO：產品名稱', tagline: 'TODO：一句話介紹', outro: '', maxSeconds: 30, serve, sources: { [sourceId]: { page: url, size } }, scenes };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(out, JSON.stringify(board, null, 2) + '\n');
  console.log(`已寫出分鏡表草稿：${out}（${scenes.length} 個場景、${scenes.reduce((n, s) => n + s.steps.length, 0)} 步）`);
  console.log('下一步：\n  1. 把每個 TODO 換成真的標題與字幕。\n  2. 檢查步驟：刪掉多餘的點擊、修正打錯的字；有 _note 的步驟照說明處理。\n  3. 在每個場景想強調的地方加一個 zoom。\n  4. node scripts/demo.js check <草稿>，通過後 render。');
}

// ---------- post：錄影檔後製 ----------

/** 讀滑鼠紀錄（每行一個 JSON）。第一行可以是 meta：錄影範圍與時間差。 */
function readEvents(file) {
  const rows = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((line) => line.trim()).map((line, i) => {
    try { return JSON.parse(line); } catch (err) { throw new Blocked(`滑鼠紀錄第 ${i + 1} 行不是合法的 JSON。`, '每一行要是一個 JSON 物件。', '確認檔案是 record-screen.ps1 產生的，沒有被其他程式改過。', '不要手動捏造紀錄。'); }
  });
  const meta = rows.find((row) => row.type === 'meta') || {};
  return { meta, clicks: rows.filter((row) => row.type === 'down'), marks: rows.filter((row) => row.type === 'mark').map((row) => row.t) };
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
  if (!fs.existsSync(video)) throw new Blocked(`找不到影片 ${video}。`, '後製要有錄影檔。', '確認路徑。', '不要用別的影片代替。');
  const info = await videoInfo(video);
  let clicks = [], marks = [];
  if (flags.events && flags.events !== true) {
    const log = readEvents(path.resolve(flags.events));
    const region = log.meta.region || { x: 0, y: 0, width: log.meta.width || info.width, height: log.meta.height || info.height };
    const offset = Number(flags.offset || log.meta.offset || 0); // 紀錄的時間比影片早或晚幾秒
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
  console.log(`下一步：\n  1. 先看懂錄了什麼：node scripts/demo.js frames --video=<影片> --every=3 --out=frames.png，然後打開那張圖。\n  2. 把每個 TODO 換成真的標題與字幕。\n  3. ${clicks.length > 0 ? '推近與快轉已依點擊排好；想強調別的地方就加 zoom（at 是影片的像素座標）。' : '沒有滑鼠紀錄，所以沒有自動推近。看圖決定要強調的位置，加上 zoom（at 是影片的像素座標），並用 play 的 from、to、rate 剪掉或快轉空檔。'}\n  4. node scripts/demo.js check <草稿>，通過後 render。`);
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

module.exports = { capture, post, frames, recordPage, eventsToScenes, footageSteps };
