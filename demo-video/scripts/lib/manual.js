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
const { spawn, spawnSync } = require('child_process');
const core = require('./core');
const { footageSteps, rangeOf, timeLabel, round } = require('./steps');
const actionsLib = require('./actions');
const { Blocked } = core;

const TODO_CAPTION = 'TODO';
const TODO_SEEN = 'TODO';

function need(flags, name, example) {
  if (flags[name] == null || flags[name] === true) throw new Blocked(`少了 --${name}。`, '這個指令需要它才知道要處理什麼。', `加上 --${name}=${example} 再執行一次。`, '不要省略必要的參數。');
  return flags[name];
}

// ---------- record：啟動螢幕錄影 ----------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const statusPathOf = (video) => video.replace(/\.[^.\\/]+$/, '') + '.record.log';
const MANUAL_START = '請使用者自己啟動錄影：在檔案總管打開這個 skill 的 scripts 資料夾，雙擊 record.cmd（影片會存成 skill 資料夾裡的 demo-raw.mp4）。';

/** 讀錄影程式寫的狀態檔：pid、目前階段、錯誤訊息。 */
function readStatus(file) {
  const status = { state: null };
  if (!fs.existsSync(file)) return status;
  for (const line of fs.readFileSync(file, 'utf8').replace(/^﻿/, '').split(/\r?\n/)) {
    const at = line.indexOf('=');
    if (at > 0) status[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return status;
}
function alive(pid) { try { process.kill(Number(pid), 0); return true; } catch (err) { return err.code === 'EPERM'; } }
/** 讀紀錄檔的最後幾行。Windows 的程式可能用 Big5 或 UTF-16 輸出，逐一試到讀得懂為止。 */
function tail(file, lines = 12) {
  if (!fs.existsSync(file)) return '';
  const bytes = fs.readFileSync(file);
  let text;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) text = bytes.toString('utf16le');
  else { try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch (err) { try { text = new TextDecoder('big5').decode(bytes); } catch (e) { text = bytes.toString('latin1'); } } }
  return text.replace(/^\uFEFF/, '').replace(/\x1b\[[0-9;]*m/g, '').trim().split(/\r?\n/).filter((line) => line.trim()).slice(-lines).join('\n    ');
}
const outputPathOf = (video) => video.replace(/\.[^.\\/]+$/, '') + '.record.out.log';
const planPathOf = (video) => video.replace(/\.[^.\\/]+$/, '') + '.record.plan.json';
const STOP_KEY = 'Ctrl+Alt+F10';

/** 讀 record --prepare 留下的錄影計畫（使用者列的重點、換場鍵、錄螢幕或視窗）。超過十二小時就當作沒有。 */
function readPlan(video) {
  try {
    const plan = JSON.parse(fs.readFileSync(planPathOf(video), 'utf8'));
    return Date.now() - plan.at < 12 * 3600 * 1000 ? plan : null;
  } catch (err) { return null; }
}

function markKeyOf(flags, fallback) {
  const raw = flags['mark-key'] != null && flags['mark-key'] !== true ? String(flags['mark-key']) : (process.env.DEMO_VIDEO_MARK_KEY || fallback || 'F9');
  const match = /^F(\d{1,2})$/i.exec(raw.trim());
  if (!match || Number(match[1]) < 1 || Number(match[1]) > 12 || Number(match[1]) === 10) throw new Blocked(`換場鍵「${raw}」不能用。`, '換場鍵只支援 F1 到 F12 的單鍵；F10 會叫出大多數程式的選單，而且結束錄影用的是 Ctrl+Alt+F10。', '改成 --mark-key=F8 這樣的寫法（F1–F9、F11、F12 擇一），或不寫就用 F9。', '不要改 scripts 裡的檔案來支援別的按鍵。');
  return 'F' + Number(match[1]);
}

/** 錄影前要讓使用者先知道的事。文字固定由這裡產生，模型只負責轉告。 */
function briefing(plan) {
  const where = plan.window ? '倒數結束時在最前面的那個視窗' : '倒數結束時滑鼠所在的那個螢幕';
  const sheet = plan.points.map((point, i) => `  第 ${i + 1} 段：${point} → 做完${i + 1 < plan.points.length ? `按 ${plan.markKey}` : `按 ${STOP_KEY} 結束`}`).join('\n');
  return [
    '【只要記三件事】',
    `  1. 開始：你說「準備好了」我才會啟動。螢幕中央會倒數 5 秒，這時${plan.window ? '點一下要錄的視窗，讓它在最前面' : '把滑鼠移到要錄的那個螢幕'}；聽到一聲長嗶就是開始錄了。`,
    `  2. 換段：每講完一個重點按 ${plan.markKey}（會嗶一聲）。忘了按也沒關係，錄完我會幫你分段。`,
    `  3. 結束：全部做完按 ${STOP_KEY}。`,
    '',
    '【錄影小抄】照這個順序操作（倒數畫面上也會寫著按鍵）：',
    sheet,
    '',
    '【想知道細節再看】',
    `  - 只會錄到${where}，其他地方不會入鏡。${plan.window ? '錄影中途移動視窗或改變它的大小都沒關係，畫面會跟著那個視窗；但從別的視窗跳出來的東西（例如另一個程式的視窗）不會錄到。' : ''}`,
    '  - 你操作的地方（點擊、打字）和畫面跟著變的地方，影片會自動推近放大給觀眾看；之後在審片頁可以一個一個調整。',
    '  - 錄影時會記下滑鼠的位置和你按鍵盤的時間，用來決定什麼時候放大；不會記你打了什麼字。',
    '  - 每個重點做完停 1 到 2 秒，字幕才有時間被看完。',
    '  - 做錯了、中途要等，都不用停：重做一次或等它跑完就好。多出來的部分錄完可以剪掉，等待的部分可以加速。',
    `  - 整個錄壞了想重來：按 ${STOP_KEY} 結束，跟我說「重錄」就好。`,
    `  - ${plan.markKey} 只是用來做記號，一般軟體不會有反應。少數軟體本來就會用到 ${plan.markKey}（例如 Excel、Outlook、程式開發工具），要示範這類軟體的話跟我說，我換成別的鍵。`,
  ].join('\n');
}

/** 目前的執行政策允許跑本機腳本時，就不另外指定；不允許時才在這一次執行放寬。 */
function policyArgs() {
  const probe = spawnSync('powershell.exe', ['-NoProfile', '-Command', 'Get-ExecutionPolicy'], { encoding: 'utf8', timeout: 20000 });
  return /^(RemoteSigned|Unrestricted|Bypass)\s*$/i.test(probe.stdout || '') ? [] : ['-ExecutionPolicy', 'Bypass'];
}

/** 錄影沒有啟動時，查出這台電腦對 PowerShell 的限制，讓人知道是不是被公司政策擋下。 */
function powershellDiagnosis() {
  const probe = spawnSync('powershell.exe', ['-NoProfile', '-Command', '"language=" + $ExecutionContext.SessionState.LanguageMode; Get-ExecutionPolicy -List | ForEach-Object { "policy " + $_.Scope + "=" + $_.ExecutionPolicy }'], { encoding: 'utf8', timeout: 20000 });
  if (probe.error) return `執行不了 powershell.exe：${probe.error.message}`;
  return (probe.stdout || '').trim().split(/\r?\n/).join('\n    ') + (probe.stderr ? '\n    ' + probe.stderr.trim().split(/\r?\n/).slice(0, 3).join('\n    ') : '');
}

/**
 * 啟動 record-screen.ps1 錄整個螢幕。
 * 預設另開一個視窗、確認真的開始錄了才返回；--foreground 則在目前的視窗執行並等到錄完。
 */
async function record({ flags }) {
  if (flags.window == null && process.env.DEMO_VIDEO_TARGET === 'window') flags.window = true;
  if (flags.out == null && process.env.DEMO_VIDEO_OUT) flags.out = process.env.DEMO_VIDEO_OUT; // record.cmd 被 record 開起來時，路徑從這裡傳
  const out = path.resolve(need(flags, 'out', 'demo-raw.mp4'));
  const rel = path.relative(process.cwd(), out) || out;
  if (!flags.foreground && !flags.prepare && !flags.go) throw new Blocked('record 要分兩步執行，這次沒有指定是哪一步。', '指令一執行就會開始倒數錄影。使用者要先知道會發生什麼、要按哪些鍵，才不會手忙腳亂。', `先執行 node scripts/demo.js record --prepare --out="${rel}" --points="重點一;重點二;重點三"（要只錄一個視窗就再加 --window），把它印出的說明轉告使用者。等使用者說準備好了，再執行 record --go。`, '不要沒有先說明就開始錄影。');
  // 測試用：DEMO_VIDEO_SELFTEST=1 時讓 --prepare 在非 Windows 上也能跑，只檢查說明文字
  if (process.platform !== 'win32' && !(flags.prepare && process.env.DEMO_VIDEO_SELFTEST === '1')) throw new Blocked('record 只能在 Windows 上執行。', '它靠 Windows 的螢幕擷取與 PowerShell。', '在其他系統請使用者用任何工具錄好螢幕，再直接執行 post --video=<錄影檔>。', '不要自己寫錄影程式。');
  const ffmpeg = core.findFfmpeg();
  if (!ffmpeg || !ffmpeg.full) throw new Blocked('找不到可以錄螢幕的 ffmpeg。', '錄影靠 vendor/ffmpeg 裡隨附的 ffmpeg。', '確認這個 skill 的 vendor/ffmpeg 資料夾裡有 ffmpeg.exe.gz（沒有的話重新取得整個 skill）。', '不要改用別的方式錄影，也不要自己寫錄影程式。');
  fs.mkdirSync(path.dirname(out), { recursive: true });

  if (flags.prepare) {
    const points = String(flags.points === true || flags.points == null ? '' : flags.points).split(/[;；|｜\n]/).map((point) => point.trim()).filter(Boolean);
    if (points.length === 0) throw new Blocked('少了 --points：使用者想讓觀眾記住的重點。', '錄影小抄和之後的核對都靠這份清單：每個重點會是影片裡的一段。', '把使用者列的重點照操作順序用分號隔開，例如 --points="重點一;重點二;重點三"。使用者還沒說要展示什麼的話，先問清楚；使用者說不出來、要自由操作時寫 --points="自由操作"。', '不要自己編重點。');
    const plan = { at: Date.now(), points, markKey: markKeyOf(flags), window: !!flags.window };
    fs.writeFileSync(planPathOf(out), JSON.stringify(plan, null, 2) + '\n');
    console.log('還沒有開始錄影。請把下面三個【】段落原文照貼給使用者：三段都要有、每一條都要有，不要濃縮，也不要改寫成自己的話。貼完就停下來等使用者回覆。\n');
    console.log(briefing(plan));
    console.log(`\n轉告之後停下來，等使用者回覆：\n  - 使用者說準備好了 → 執行 node scripts/demo.js record --go --out="${rel}"\n  - 使用者想改重點、換場鍵，或改成錄${plan.window ? '整個螢幕' : '單一視窗'} → 用新的內容重新執行 record --prepare（換場鍵用 --mark-key=F8 這樣的寫法）\n在使用者說準備好之前，不要執行 record --go。`);
    return;
  }

  const plan = readPlan(out);
  if (flags.go && !plan) throw new Blocked('還沒有向使用者說明錄影方式。', '找不到這支影片的錄影計畫：record --prepare 還沒執行過（或已經是十二小時以前的事）。', `先執行 node scripts/demo.js record --prepare --out="${rel}" --points="重點一;重點二"，把說明轉告使用者，等使用者說準備好了再執行 record --go。`, '不要跳過說明直接錄影。');
  const window = plan ? plan.window : !!flags.window;
  const markKey = markKeyOf(flags, plan && plan.markKey);
  const status = statusPathOf(out);
  const output = outputPathOf(out);
  for (const old of [out, eventsPathOf(out), status, output]) if (fs.existsSync(old)) fs.unlinkSync(old); // 舊的檔案留著會讓人誤以為這次有錄到
  const script = path.join(__dirname, '..', 'record-screen.ps1');
  const args = ['-NoProfile', ...policyArgs(), '-File', script, '-Out', out, '-Ffmpeg', ffmpeg.bin, '-Encoder', ffmpeg.h264, '-Status', status, '-Target', window ? 'window' : 'screen', '-MarkKey', markKey];
  const what = window ? '倒數結束時在最前面的那個視窗' : '倒數結束時滑鼠所在的那個螢幕';
  const next = `node scripts/demo.js post --video="${rel}" --out=draft.json`;

  if (flags.foreground) {
    console.log(`倒數 5 秒後開始錄：${what}。${markKey} 換場，${STOP_KEY} 結束。`);
    const done = spawnSync('powershell.exe', [...args, '-Pause'], { stdio: 'inherit' });
    const final = readStatus(status);
    if (done.error || final.state !== 'done') throw startFailure(final, status, out, done.error && done.error.message);
    console.log(`錄好了：${out}\n下一步（請回到 AI 助理那邊說「錄好了」，或自己執行）：${next}`);
    return;
  }

  // 和使用者雙擊 record.cmd 走同一條路：用 start 開一個新的主控台視窗，在裡面以前景模式錄影。
  // （直接把 PowerShell 當成背景程序啟動，在實測的電腦上會一啟動就結束。）
  let spawnError = null, exited = null;
  // 在 scripts 資料夾裡執行，指令列就不用帶任何路徑（避開空白與中文路徑的引號問題）
  const child = spawn('cmd.exe', ['/d', '/s', '/c', '"start "demo-video" cmd /c record.cmd"'], { cwd: path.join(__dirname, '..'), stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true, env: { ...process.env, DEMO_VIDEO_OUT: out, DEMO_VIDEO_TARGET: window ? 'window' : 'screen', DEMO_VIDEO_MARK_KEY: markKey } });
  child.on('error', (err) => { spawnError = err.message; });
  child.on('exit', (code) => { if (code !== 0) exited = code; }); // start 本身馬上結束是正常的
  // 等它走完倒數、ffmpeg 真的開始錄；任何一步失敗都會在這段時間內看得出來
  let current = { state: null };
  for (let waited = 0; waited < 30000; waited += 250) {
    await sleep(250);
    current = readStatus(status);
    if (spawnError || exited != null || current.state === 'recording' || current.state === 'error') break;
    if (!current.state && waited >= 12000) break; // 這麼久了連第一行都沒寫，腳本根本沒有跑起來
  }
  child.unref();
  if (current.state !== 'recording') throw startFailure(current, status, out, spawnError, exited);
  console.log(`錄影已經開始（已確認錄影程式在執行）。錄的範圍：${current.area || what}\n影片會存到：${out}`);
  if (exited != null) console.log('注意：錄影程式剛剛已經結束了，請問使用者是不是已經按了結束。');
  console.log(`使用者正在操作，現在只要回一句短的：「開始錄了。${markKey} 換場，${STOP_KEY} 結束，錄完跟我說。」然後停下來等使用者說「錄好了」，不要自己繼續。`);
  console.log(`使用者說錄好之後的下一步：${next}`);
}

/** 把「錄影沒有開始」的原因整理成擋下訊息。 */
function startFailure(status, statusFile, out, spawnError, exitCode) {
  const ffLog = path.join(path.dirname(out), 'demo-video-ffmpeg.log');
  const said = tail(outputPathOf(out), 15);
  const output = said ? `\n  PowerShell 印出的訊息：\n    ${said}` : '';
  let what, why;
  if (spawnError) { what = `啟動不了 PowerShell：${spawnError}`; why = '錄影程式是一支 PowerShell 腳本。'; }
  else if (status.state === 'error') {
    what = `錄影程式回報錯誤：${status.error || '（沒有訊息）'}${status.at ? `（${status.at}）` : ''}${tail(ffLog) ? `\n  ffmpeg 的訊息：\n    ${tail(ffLog)}` : ''}${output}`;
    why = status.language && status.language !== 'FullLanguage' ? `這台電腦的 PowerShell 是受限模式（${status.language}），不允許腳本呼叫系統函式，通常是公司的安全政策。` : '錄影程式有跑起來，但在開始錄之前就失敗了。';
  } else if (!status.state) {
    what = `錄影程式沒有跑起來${exitCode != null ? `（PowerShell 一啟動就結束，結束代碼 ${exitCode}）` : '（十二秒內沒有任何回應）'}。${output}\n  這台電腦的 PowerShell 設定：\n    ${powershellDiagnosis()}`;
    why = /malicious|惡意|antivirus|防毒/i.test(said) ? '防毒軟體把錄影腳本判定為可疑而擋下了（它會讀取滑鼠與快捷鍵的狀態）。' : '腳本連第一行都沒有執行到。常見原因：腳本有語法錯誤、公司政策禁止執行腳本，或防毒軟體擋下。上面 PowerShell 印出的訊息會說明是哪一種。';
  } else { what = `錄影程式停在「${status.state}」階段，沒有開始錄${exitCode != null ? `（已結束，代碼 ${exitCode}）` : ''}。${output}`; why = '可能是視窗被關掉，或啟動它的工具在指令結束時把它一起關了。'; }
  const OTHER = '請使用者用電腦上現有的工具錄螢幕（例如 Windows 內建的 Win+Alt+R），把錄好的 mp4 路徑告訴你，再執行 post --video=<那個檔案> --out=draft.json。';
  const blockedByPolicy = /malicious|惡意|antivirus|防毒/i.test(said) || (status.language && status.language !== 'FullLanguage');
  const next = blockedByPolicy
    ? `把上面「哪裡沒過」的內容原文回報給使用者。這是這台電腦的安全設定擋下的，不要嘗試繞過。${OTHER}`
    : `把上面「哪裡沒過」的內容原文回報給使用者。然後${MANUAL_START}使用者錄完後執行 post。雙擊也不行的話：${OTHER}`;
  return new Blocked(what, why, next, '不要回報「錄影已開始」；不要自己寫錄影程式、改 scripts 裡的檔案，或想辦法繞過安全設定。');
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
  if (meta.tool === 'record-screen' && !end) {
    if (meta.pid && !alive(meta.pid)) throw new Blocked('錄影被中斷了：錄影程式已經不在，但沒有留下結束的記號。', '錄影程式是被強制關掉的（視窗被關掉，或啟動它的工具在指令結束時把它一起關了），這種情況影片檔是壞的。', `重新錄一次。${MANUAL_START}`, '不要拿這個不完整的檔案往下做。');
    throw new Blocked('錄影還沒結束。', '滑鼠紀錄裡還沒有結束的記號，影片檔這時候是不完整的。', `請使用者按 ${STOP_KEY} 結束錄影，等使用者說錄好了再執行一次。`, '不要拿還在錄的檔案往下做。');
  }
  return { meta, end: end ? end.t : null, clicks: rows.filter((row) => row.type === 'down'), ups: rows.filter((row) => row.type === 'up'), marks: rows.filter((row) => row.type === 'mark').map((row) => row.t), wins: rows.filter((row) => row.type === 'win'), keys: rows.filter((row) => row.type === 'key'), moves: rows.filter((row) => row.type === 'move') };
}

/**
 * 問瀏覽器這支影片多長、多大。withMotion 時順便量畫面變化：
 * 每隔 step 秒取一格縮小成灰階，motion[i] 是第 i 格和前一格平均差多少（0–255）。用來找「停了一陣子又開始動」的時間點。
 */
async function videoInfo(file, withMotion = false) {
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
      video.src = src; window.__src = src;
    }), server.register(playable.file));
    if (!info || !isFinite(info.duration)) throw new Blocked(`讀不了影片 ${file}。`, '這個瀏覽器不支援這個檔案的格式。', '確認檔案是完整的影片（錄影有正常結束），而且是 mp4 或 webm。', '不要跳過這支影片。');
    if (withMotion) {
      info.step = Math.max(0.5, info.duration / 240);
      info.motion = await page.evaluate(async (step) => {
        const video = document.querySelector('video') || document.body.appendChild(Object.assign(document.createElement('video'), { muted: true, src: window.__src }));
        if (video.readyState < 2) await new Promise((resolve) => { video.onloadeddata = resolve; setTimeout(resolve, 5000); });
        const canvas = document.createElement('canvas'); canvas.width = 96; canvas.height = 54;
        const g = canvas.getContext('2d', { willReadFrequently: true });
        const out = []; let before = null;
        for (let t = 0; t < video.duration; t += step) {
          video.currentTime = t; await new Promise((resolve) => { video.onseeked = resolve; setTimeout(resolve, 1500); });
          g.drawImage(video, 0, 0, 96, 54);
          const px = g.getImageData(0, 0, 96, 54).data; const gray = new Uint8Array(96 * 54);
          for (let i = 0; i < gray.length; i++) gray[i] = (px[i * 4] * 3 + px[i * 4 + 1] * 6 + px[i * 4 + 2]) / 10;
          let sum = 0; if (before) for (let i = 0; i < gray.length; i++) sum += Math.abs(gray[i] - before[i]);
          out.push(before ? Math.round(sum / gray.length * 100) / 100 : 0); before = gray;
        }
        return out;
      }, info.step);
    }
    return info;
  } finally { await browser.close(); await server.close(); }
}

/**
 * 可能是「換了一件事」的時間點：使用者按的換場鍵、兩次點擊之間的停頓、畫面靜止一陣子之後又開始變化。
 * 彼此至少隔 2 秒，最多 max 個，優先留停頓最久的。
 */
function candidateCuts({ clicks, marks, motion, step, duration, actions }, max = 9) {
  const found = marks.map((t) => ({ t, weight: 1000 }));
  const real = (actions || []).filter((a) => a.kind !== 'auto' || a.fill >= 0.08); // 沒有輸入紀錄的大變化（多半是用滾輪捲動）也算一個操作
  if (real.length > 0) {
    // 有量到操作：切在每個操作開始前 1 秒（但不早於上一個操作靜下來），所以「原因」和「結果」一定在同一段
    // 畫面一直在動（影片、動畫）時等不到靜下來，所以只要離上一個操作夠久也可以切，但盡量切在畫面靜下來之後
    let quietFrom = 0, inputEnd = -9;
    for (const a of real) {
      const gap = a.t - Math.max(0, inputEnd);
      if (gap >= 2) found.push({ t: Math.max(a.t - 1.0, Math.min(quietFrom + 0.4, a.t - 0.4)), weight: gap + (a.fill >= 0.45 ? 20 : 0) });
      inputEnd = Math.max(inputEnd, a.end); quietFrom = Math.max(quietFrom, Math.max(a.end, a.settle) + 0.5);
    }
    const picked = [];
    for (const c of found.filter((c) => c.t > 1.2 && c.t < duration - 1.5).sort((a, b) => b.weight - a.weight)) if (picked.length < max && picked.every((p) => Math.abs(p.t - c.t) >= 2)) picked.push(c);
    return picked.map((c) => round(c.t)).sort((a, b) => a - b);
  }
  for (let i = 1; i < clicks.length; i++) { const gap = clicks[i].t - clicks[i - 1].t; if (gap >= 2) found.push({ t: clicks[i].t - 1, weight: gap }); }
  if (clicks.length > 0 && clicks[0].t >= 3) found.push({ t: clicks[0].t - 1, weight: clicks[0].t });
  const STILL = 0.35, SWITCH = 8; let quiet = 0; // SWITCH：整個畫面幾乎都換掉，通常是切到別的視窗或換頁
  for (let i = 1; i < (motion || []).length; i++) {
    if (motion[i] >= SWITCH) found.push({ t: i * step - step / 2, weight: 500 });
    if (motion[i] < STILL) { quiet += step; continue; }
    if (quiet >= 2) found.push({ t: i * step - step - 0.3, weight: quiet });
    quiet = 0;
  }
  const picked = [];
  for (const c of found.filter((c) => c.t > 1.5 && c.t < duration - 1.5).sort((a, b) => b.weight - a.weight)) if (picked.length < max && picked.every((p) => Math.abs(p.t - c.t) >= 2)) picked.push(c);
  return picked.map((c) => round(c.t)).sort((a, b) => a - b);
}

/**
 * 鎖定視窗錄影時，錄的是整個螢幕加上「視窗在哪裡」的紀錄（win）。
 * 這裡把每個時間點裁成那個視窗、縮放到同一個大小，另存成 <檔名>.window.mp4，之後都用它。
 * 回傳 { file, map(t, x, y) }：map 把原本影片上的座標換成新影片上的座標。沒有 win 紀錄時回傳 null。
 */
function windowVideo(raw, log, info, offset) {
  const region = log.meta.region || { x: 0, y: 0, width: info.width, height: info.height };
  const sx = info.width / region.width, sy = info.height / region.height, even = (n) => Math.max(2, Math.floor(n / 2) * 2);
  const rects = [];
  for (const win of log.wins) {
    const x0 = Math.max(0, Math.round((win.x - region.x) * sx)), y0 = Math.max(0, Math.round((win.y - region.y) * sy));
    const x1 = Math.min(info.width, Math.round((win.x + win.w - region.x) * sx)), y1 = Math.min(info.height, Math.round((win.y + win.h - region.y) * sy));
    if (x1 - x0 < 160 || y1 - y0 < 120) continue; // 縮到最小或移出螢幕：沿用前一個位置
    rects.push({ from: Math.max(0, win.t + offset), x: x0, y: y0, w: even(x1 - x0), h: even(y1 - y0) });
  }
  if (rects.length === 0) return null;
  rects[0].from = 0;
  let segs = rects.map((r, i) => ({ ...r, to: i + 1 < rects.length ? rects[i + 1].from : info.duration })).filter((s) => s.to > s.from);
  // 拖動視窗的過程會留下一連串很短的位置：併到後面那個停下來的位置
  const same = (a, b) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
  const tidy = (min) => { for (let i = 0; i < segs.length - 1;) { if (same(segs[i], segs[i + 1]) || segs[i].to - segs[i].from < min) { segs[i + 1].from = segs[i].from; segs.splice(i, 1); } else i++; } };
  tidy(0.5);
  for (let min = 1; segs.length > 12; min *= 2) tidy(min);
  const big = segs.reduce((a, b) => (b.w * b.h > a.w * a.h ? b : a)), W = big.w, H = big.h;
  const fitOf = (s) => { const k = Math.min(W / s.w, H / s.h); return { k, dx: (W - s.w * k) / 2, dy: (H - s.h * k) / 2 }; };
  const map = (t, x, y) => { const s = segs.find((seg) => t < seg.to) || segs[segs.length - 1], f = fitOf(s); return [f.dx + (x - s.x) * f.k, f.dy + (y - s.y) * f.k]; };
  const file = raw.replace(/\.[^.\\/]+$/, '') + '.window.mp4';
  const stamp = JSON.stringify(segs);
  const note = file + '.json';
  if (!(fs.existsSync(file) && fs.existsSync(note) && fs.readFileSync(note, 'utf8') === stamp && fs.statSync(file).mtimeMs >= fs.statSync(raw).mtimeMs)) {
    const ffmpeg = core.findFfmpeg();
    if (!ffmpeg || !ffmpeg.h264) throw new Blocked('這段錄影要先裁成視窗的範圍，但找不到可以轉檔的 ffmpeg。', '鎖定視窗錄影時錄的是整個螢幕，後製要照視窗的位置裁切。', '確認 vendor 資料夾完整（執行 node scripts/demo.js doctor）。', '不要直接拿沒裁過的錄影往下做。');
    console.error(`[demo-video] 照視窗的位置裁切錄影（視窗移動或改過大小 ${segs.length - 1} 次）：${path.basename(raw)}`);
    const chain = (s) => `crop=${s.w}:${s.h}:${s.x}:${s.y},scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=bicubic,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=0x101318,setsar=1`;
    let graph = segs.length === 1 ? `[0:v]${chain(segs[0])}[out]` : `[0:v]split=${segs.length}${segs.map((s, i) => `[v${i}]`).join('')};${segs.map((s, i) => `[v${i}]${chain(s)}[s${i}]`).join(';')};`;
    if (segs.length > 1) graph += segs.slice(1).map((s, i) => `[${i === 0 ? 's0' : 'o' + i}][s${i + 1}]overlay=enable='gte(t,${s.from.toFixed(3)})*lt(t,${s.to.toFixed(3)})'[${i + 2 === segs.length ? 'out' : 'o' + (i + 1)}]`).join(';');
    const codec = ffmpeg.h264 === 'libx264' ? ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16'] : ['-c:v', 'libopenh264', '-b:v', '16M', '-g', '60', '-allow_skip_frames', '0'];
    const run = spawnSync(ffmpeg.bin, ['-y', '-loglevel', 'error', '-i', raw, '-filter_complex', graph, '-map', '[out]', '-an', ...codec, '-pix_fmt', 'yuv420p', file], { encoding: 'utf8' });
    if (run.status !== 0) throw new Blocked(`照視窗裁切錄影失敗：${(run.stderr || '').trim().split('\n').pop()}`, '鎖定視窗錄影時錄的是整個螢幕，後製要照視窗的位置裁切。', '確認錄影檔是完整的，再執行一次。', '不要直接拿沒裁過的錄影往下做。');
    fs.writeFileSync(note, stamp);
  }
  return { file, map, width: W, height: H, moved: segs.length - 1 };
}

async function post({ flags }) {
  const raw = path.resolve(need(flags, 'video', '錄影.mp4'));
  let video = raw;
  const out = path.resolve(need(flags, 'out', 'draft.json'));
  if (!fs.existsSync(video)) throw new Blocked(`找不到影片 ${video}。`, '後製要有錄影檔。', `確認路徑。如果剛才執行過 record 而且它說錄影已經開始，卻沒有這個檔案，表示錄影程式被關掉了：${MANUAL_START}`, '不要用別的影片代替。');
  if (fs.existsSync(eventsPathOf(raw)) && !(flags.events && flags.events !== true)) readEvents(eventsPathOf(raw)); // 還在錄就先擋下，不去讀寫到一半的影片
  const events = flags.events && flags.events !== true ? path.resolve(flags.events) : (fs.existsSync(eventsPathOf(raw)) ? eventsPathOf(raw) : null);
  // 鎖定視窗錄的：先照視窗的位置裁好，後面都用裁好的那一支
  let cropped = null;
  if (events) {
    const log = readEvents(events);
    if (log.wins.length) { const whole = await videoInfo(raw); cropped = windowVideo(raw, log, whole, log.end != null ? whole.duration - log.end : 0); if (cropped) { cropped.whole = whole; video = cropped.file; } }
  }
  const info = await videoInfo(video, true);
  let clicks = [], marks = [], keys = [], moves = [];
  if (events) {
    const log = readEvents(events);
    const region = log.meta.region || { x: 0, y: 0, width: log.meta.width || info.width, height: log.meta.height || info.height };
    // 紀錄的時鐘比影片早開始；有 end 時用「結束時間 − 影片長度」算出差多少
    const offset = (log.end != null ? info.duration - log.end : Number(log.meta.offset || 0)) + (flags.offset != null && flags.offset !== true ? Number(flags.offset) : 0); // --offset 是在自動對齊之外再手動平移
    // 螢幕座標 → 影片座標。裁成視窗的錄影要再照那個時間點視窗的位置換算
    const base = cropped ? cropped.whole : info;
    const sx = base.width / region.width, sy = base.height / region.height;
    const at = (t, x, y) => { const p = [(x - region.x) * sx, (y - region.y) * sy]; return cropped ? cropped.map(t, p[0], p[1]) : p; };
    const xy = (t, x, y) => { const p = at(t, x, y); return { x: p[0], y: p[1] }; };
    // 按下後拖了一段才放開的是拖曳：記下放開的位置與時間
    const dragOf = (c, next) => { const up = log.ups.find((u) => u.t > c.t && (!next || u.t <= next.t)); return up && up.t - c.t > 0.25 && Math.hypot(up.x - c.x, up.y - c.y) > 0.05 * region.width ? { t2: up.t + offset, x2: at(up.t + offset, up.x, up.y)[0], y2: at(up.t + offset, up.x, up.y)[1] } : {}; };
    clicks = log.clicks.map((c, i) => ({ t: c.t + offset, ...xy(c.t + offset, c.x, c.y), ...dragOf(c, log.clicks[i + 1]) })).filter((c) => c.t >= 0 && c.t <= info.duration && c.x >= 0 && c.y >= 0 && c.x <= info.width && c.y <= info.height);
    marks = log.marks.map((t) => t + offset).filter((t) => t > 0.5 && t < info.duration - 0.5);
    keys = log.keys.map((k) => ({ t: k.t + offset, ...(k.combo ? { combo: String(k.combo) } : {}) })).filter((k) => k.t >= 0 && k.t <= info.duration);
    moves = log.moves.map((m) => ({ t: m.t + offset, ...xy(m.t + offset, m.x, m.y) }));
  }
  // 找出每個操作和它造成的畫面變化，據此排鏡頭與切點
  const size = { width: info.width, height: info.height };
  const changes = actionsLib.changeMap(video, core.findFfmpeg().bin, moves, size, [...clicks, ...keys].map((e) => e.t));
  const actions = actionsLib.buildActions({ clicks, keys, changes, size, duration: info.duration });
  const camera = { cams: actionsLib.planCams(actions, size, info.duration), busy: actionsLib.busyOf(actions) };
  const dir = path.dirname(out);
  const shots = out.replace(/\.[^.\\/]+$/, '') + '-frames';
  const plan = readPlan(raw);
  const points = plan && !(plan.points.length === 1 && plan.points[0] === '自由操作') ? plan.points : null;
  // 使用者按的換場鍵剛好把錄影分成他列的那幾個重點時，直接照他的分；
  // 其他情況（忘了按、少按多按、沒列重點）先切成小段，由你看圖決定哪幾段是同一個重點、哪幾段不要，再用 arrange 整理
  const matched = marks.length > 0 && (!points || points.length === marks.length + 1);
  const bounds = [0, ...(matched ? marks : candidateCuts({ clicks, marks, motion: info.motion, step: info.step, duration: info.duration, actions })), info.duration];
  const scenes = [], sheets = [];
  for (let i = 0; i + 1 < bounds.length; i++) {
    const [start, end] = [bounds[i], bounds[i + 1]];
    const inScene = clicks.filter((c) => c.t >= start && c.t < end);
    const file = path.join(shots, `scene-${String(i + 1).padStart(2, '0')}.png`);
    const acts = actions.filter((a) => a.t >= start && a.t < end && (a.kind !== 'auto' || a.fill >= 0.008));
    sheets.push({ file, columns: 1, width: 1280, cells: sceneTimes(start, end, inScene, acts).map((t) => ({ t, label: `${matched ? '場景' : '小段'} ${i + 1}｜影片第 ${t.toFixed(1)} 秒` })) });
    // 欄位的順序就是填寫的順序：先看圖、寫下看到什麼，再決定它屬於哪個重點（或寫字幕）
    const base = { source: 'footage', _frames: path.relative(dir, file).split(path.sep).join('/'), _time: timeLabel([start, end]), _range: [round(start), round(end)], _log: acts.length ? acts.map((a) => actionsLib.describe(a, size)) : ['這一段沒有操作，畫面也沒有明顯變化'] };
    scenes.push(matched
      ? { ...base, ...(points ? { _point: points[i] } : {}), seen: TODO_SEEN, caption: TODO_CAPTION, sub: '', hold: 0.2, steps: footageSteps(start, end, clicks, camera) }
      : { ...base, seen: TODO_SEEN, part: 'TODO', hold: 0.2, steps: footageSteps(start, end, clicks, camera) });
  }
  // 沒人操作、畫面卻自己變了的地方：各出一張「變化前、變化後」的圖，讓你決定要不要放大
  const maybeSheets = [];
  const maybe = actionsLib.maybeCams(actions, camera.cams, size, info.duration).map((m, i) => {
    const file = path.join(shots, `maybe-${String(i + 1).padStart(2, '0')}.png`);
    maybeSheets.push({ file, columns: 1, width: 1280, cells: [{ t: round(Math.max(0, m.t - 0.5)), label: `變化前｜影片第 ${Math.max(0, m.t - 0.5).toFixed(1)} 秒` }, { t: round(Math.min(info.duration - 0.1, m.settle + 0.5)), label: `變化後｜影片第 ${(m.settle + 0.5).toFixed(1)} 秒（變的地方在${m.where}）` }] });
    return { _time: `${m.t.toFixed(1)} 秒`, _where: m.where, _frames: path.relative(dir, file).split(path.sep).join('/'), show: 'TODO', _cam: m.cam };
  });
  await stills(video, [...sheets, ...maybeSheets]);
  // 要在交付草稿時告訴使用者的事，check 會跟草稿表一起印出來
  const notes = [];
  const board = { title: 'TODO', tagline: 'TODO', outro: '', ...(points ? { _points: points } : {}), _notes: notes, _duration: round(info.duration), _clicks: clicks.map((c) => ({ t: round(c.t), x: Math.round(c.x), y: Math.round(c.y) })), _cams: camera.cams, _busy: camera.busy, ...(maybe.length ? { _maybe: maybe } : {}), maxSeconds: Number(flags.max) || 60, layout: 'wide', sources: { footage: { video: path.relative(dir, video) || path.basename(video) } }, scenes };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(out, JSON.stringify(board, null, 2) + '\n');
  const name = path.basename(out);
  if (cropped) console.log(`這段是鎖定視窗錄的：已經照視窗的位置裁好，存成 ${cropped.file}（錄影中視窗移動或改過大小 ${cropped.moved} 次）。之後要看某幾秒的畫面，frames 指令的 --video 一樣寫原本的錄影檔就好。`);
  console.log(`影片 ${info.width}x${info.height}，${info.duration.toFixed(1)} 秒；點擊 ${clicks.length} 次，換場標記 ${marks.length} 個。`);
  if (matched) {
    console.log(`已寫出分鏡表草稿：${out}（${scenes.length} 個場景）`);
    console.log(`每個場景的畫面：\n${sheets.map((sheet, i) => `  場景 ${i + 1}：${sheet.file}`).join('\n')}`);
    console.log(`下一步，一個場景一個場景做：\n  1. 打開那個場景的圖（由上到下是時間順序）。\n  2. 在草稿那個場景的 seen 寫下圖裡實際看到的事：是什麼軟體、使用者做了什麼、畫面出現什麼。要引用圖上看得到的文字。\n  3. 根據 seen 寫 caption 和 sub。${points ? '場景裡的 _point 是使用者說這一段想講的重點：字幕要講它，但只能寫圖裡看得到的；圖裡看不到那個重點就照實寫，並記下來告訴使用者。' : ''}\n  全部場景做完，再填最上面的 title、tagline，然後執行 node scripts/demo.js check ${name}`);
  } else {
    const list = points ? points.map((point, i) => `      ${i + 1} = ${point}`).join('\n') : '';
    console.log(`${marks.length === 0 ? '錄影裡沒有換場標記' : `換場標記分出 ${marks.length + 1} 段，和使用者列的 ${points.length} 個重點對不上`}，所以先照操作的停頓切成 ${scenes.length} 個小段，寫在 ${out}。接下來由你決定每個小段屬於哪個重點。`);
    console.log(`每個小段的畫面：\n${sheets.map((sheet, i) => `  小段 ${i + 1}（${scenes[i]._time}）：${sheet.file}`).join('\n')}`);
    console.log(`下一步，一個小段一個小段做：\n  1. 打開那個小段的圖（由上到下是時間順序）。\n  2. 在草稿那個小段的 seen 寫下圖裡實際看到的事：是什麼軟體、使用者做了什麼、畫面出現什麼。要引用圖上看得到的文字。\n  3. 填 part（一個數字）：${points ? `這個小段在做使用者列的第幾個重點。\n${list}\n      0 = 和這些重點都無關：開場的準備、等待、做錯重來、找東西。填 0 的小段會被剪掉。` : '連續在做同一件事的小段填同一個數字，從 1 開始編；準備、等待、做錯重來這種不該放進影片的小段填 0（會被剪掉）。'}\n     一個重點做了好幾個小段時，這幾個小段都填同一個數字。只看 seen 決定，看不出來屬於哪個重點就填 0。\n  全部小段都填好之後，執行 node scripts/demo.js arrange ${name}（它會把同一個重點的小段併成一個場景）。這時候還不用寫字幕。`);
  }
  if (maybe.length) console.log(`另外，有 ${maybe.length} 個地方沒有人操作、畫面卻自己變了（寫在草稿最上面的 _maybe）。一個一個做：\n${maybe.map((m, i) => `  ${i + 1}. 打開 ${path.join(dir, m._frames)}（上面是變化前，下面是變化後；變的地方在${m._where}）`).join('\n')}\n  比較兩張圖。多出來的東西是觀眾該看清楚的結果（例如跳出通知、算出結果、出現新內容）→ 那一項的 show 填 "yes"，影片會放大那裡；只是時鐘、游標、動畫這種不重要的變化 → 填 "no"。看不出來就填 "no"。${matched ? `\n  填完之後執行 node scripts/demo.js arrange ${name}。` : ''}`);
  if (clicks.length === 0 && keys.length === 0) console.log('注意：沒有滑鼠紀錄，所以沒有自動推近。想強調某個位置時，照 references/storyboard.md 加 zoom。');
}

// ---------- arrange：整理段落 ----------

/**
 * 兩個用途：
 *  1. post 切出的小段都填好 part 之後，把連續同一個 part 的小段併成一個場景，part 是 0 的移到 _off（不放進影片）。
 *  2. 改過場景的 _range（對應錄影的哪一段）或 _speed（這一段加速幾倍）之後，重新排出每個場景的播放步驟。
 */
async function arrange({ positional }) {
  const file = path.resolve(positional[0]);
  if (!fs.existsSync(file)) throw new Blocked(`找不到分鏡表 ${file}`, 'arrange 要讀草稿。', '確認路徑。', '不要改用別的檔名猜。');
  let board;
  try { board = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) { throw new Blocked(`分鏡表不是合法的 JSON：${err.message}`, '格式錯一個字就讀不了。', '修正上面指出的位置（常見原因：少逗號、多逗號、字串裡有沒跳脫的引號）。', '不要重新產生草稿來蓋掉已經寫好的內容。'); }
  const scenes = Array.isArray(board.scenes) ? board.scenes : [];
  const clicks = board._clicks || [], duration = board._duration, points = board._points || null;
  const options = (scene) => ({ speed: scene._speed, zoom: board._zoom, cams: board._cams, busy: board._busy });
  const problems = [];
  const grouping = scenes.some((scene) => 'part' in scene);
  // _maybe：show 填 yes 的加進鏡頭，其他丟掉
  if (Array.isArray(board._maybe)) {
    const open = board._maybe.filter((m) => !/^(yes|no)$/i.test(String(m.show).trim()));
    if (open.length) throw new Blocked(`最上面的 _maybe 還有 ${open.length} 項的 show 沒填（${open.map((m) => m._time).join('、')}）。`, '這些地方沒有人操作、畫面卻自己變了，要看圖才知道該不該放大給觀眾看。', '打開每一項的 _frames 那張圖，比較上下兩張：多出來的是觀眾該看清楚的結果就填 "yes"，否則填 "no"。填完重跑 arrange。', '不要沒看圖就全部填同一個答案。');
    board._cams = [...(board._cams || []), ...board._maybe.filter((m) => /^yes$/i.test(String(m.show).trim()) && m._cam).map((m) => m._cam)].sort((a, b) => a.from - b.from);
    delete board._maybe;
  }

  if (grouping) {
    scenes.forEach((scene, i) => {
      const where = `第 ${i + 1} 個小段`;
      if (!String(scene.seen || '').trim() || /TODO/.test(scene.seen) || String(scene.seen).trim().length < 8) problems.push(`${where} 的 seen 還沒寫：先打開 ${scene._frames}，寫下圖裡實際看到的事`);
      const part = Number(scene.part);
      if (scene.part === 'TODO' || scene.part === '' || scene.part == null || !Number.isInteger(part) || part < 0) problems.push(`${where} 的 part 還沒填（要是 0 或正整數）`);
      else if (points && part > points.length) problems.push(`${where} 的 part 是 ${part}，但使用者只列了 ${points.length} 個重點`);
    });
    if (problems.length === 0 && scenes.every((scene) => Number(scene.part) === 0)) problems.push('每個小段的 part 都是 0，等於整支影片都剪掉了：至少要有一個小段屬於某個重點');
    if (problems.length > 0) throw new Blocked(`還有 ${problems.length} 個地方沒填好：\n  - ${problems.join('\n  - ')}`, '要知道每個小段在做什麼，才能併成場景。', '逐條補上之後重跑 arrange。', '不要為了通過而亂填 part；看不出來的填 0。');
    const groups = [];
    for (const scene of scenes) { const part = Number(scene.part); const last = groups[groups.length - 1]; if (last && last.part === part) last.items.push(scene); else groups.push({ part, items: [scene] }); }
    const kept = [], off = [];
    groups.forEach((group, index) => {
      const range = [group.items[0]._range[0], group.items[group.items.length - 1]._range[1]];
      const merged = { source: group.items[0].source, _frames: group.items[0]._frames, _time: timeLabel(range), _range: range, ...(points && group.part > 0 ? { _point: points[group.part - 1] } : {}), seen: group.items.map((item) => String(item.seen).trim()).join(' '), caption: group.part > 0 ? TODO_CAPTION : '', sub: '', hold: group.items[0].hold == null ? 0.2 : group.items[0].hold, steps: footageSteps(range[0], range[1], clicks, { zoom: board._zoom, cams: board._cams, busy: board._busy }) };
      if (group.part > 0) kept.push(merged); else off.push({ index, scene: merged });
    });
    board.scenes = kept; if (off.length) board._off = off; else delete board._off;
    const notes = [];
    const cutSeconds = off.reduce((sum, item) => sum + item.scene._range[1] - item.scene._range[0], 0);
    if (off.length) notes.push(`錄影裡有 ${off.length} 段（共約 ${cutSeconds.toFixed(0)} 秒）看起來和重點無關，先剪掉了：${off.map((item) => item.scene._time).join('、')}。想放回來，在審片頁按那一段的「放回影片」就好。`);
    if (points) {
      const missing = points.filter((point) => !kept.some((scene) => scene._point === point));
      if (missing.length) notes.push(`你列的重點裡，這幾個在錄影中沒有看到：${missing.join('、')}。`);
      const repeated = points.filter((point) => kept.filter((scene) => scene._point === point).length > 1);
      if (repeated.length) notes.push(`這幾個重點在錄影裡分成不連續的好幾段，所以各出現不只一次：${repeated.join('、')}。`);
    }
    notes.push('分段是 AI 看畫面決定的，切點不準的話可以在審片頁的時間軸上調整。');
    board._notes = notes;
    fs.writeFileSync(file, JSON.stringify(board, null, 2) + '\n');
    console.log(`已經把 ${scenes.length} 個小段整理成 ${kept.length} 個場景${off.length ? `，另外 ${off.length} 段不放進影片` : ''}：`);
    kept.forEach((scene, i) => console.log(`  場景 ${i + 1}（${scene._time}）${scene._point ? `重點：${scene._point}` : ''}`));
    for (const note of notes.slice(0, -1)) console.log(`注意：${note}`);
    console.log(`下一步：替每個場景寫字幕（不用再看圖，根據場景的 seen${points ? ' 和 _point' : ''}）：\n  - caption：這個場景對觀眾的好處，14 個字以內\n  - sub：補一句怎麼做到，20 個字以內，可以留空。只寫 seen 裡有的事\n再填最上面的 title、tagline，然後執行 node scripts/demo.js check ${path.basename(file)}`);
    return;
  }

  // 沒有 part：依每個場景的 _range、_speed 重新排步驟
  let before = -1;
  scenes.forEach((scene, i) => {
    const where = `第 ${i + 1} 個場景`;
    const range = rangeOf(scene);
    if (!range || !(range[0] < range[1])) return problems.push(`${where} 的 _range 要是 [開始秒數, 結束秒數]，而且開始比結束小`);
    if (range[0] < 0 || (duration && range[1] > duration + 0.05)) problems.push(`${where} 的 _range ${JSON.stringify(range)} 超出錄影長度（${duration} 秒）`);
    if (range[0] < before - 0.01) problems.push(`${where} 的 _range 和前一個場景重疊或順序顛倒（前一個場景結束在 ${before} 秒）`);
    if (scene._speed != null && !(Number(scene._speed) >= 1 && Number(scene._speed) <= 8)) problems.push(`${where} 的 _speed 要在 1 到 8 之間`);
    before = range[1];
  });
  if (problems.length > 0) throw new Blocked(`分鏡表有 ${problems.length} 個問題：\n  - ${problems.join('\n  - ')}`, '每個場景要對應錄影裡一段不重疊的時間。', '逐條修正後重跑 arrange。', '不要刪掉場景來閃過問題。');
  for (const scene of scenes) { const range = rangeOf(scene); scene._range = [round(range[0]), round(range[1])]; scene._time = timeLabel(range); scene.steps = footageSteps(range[0], range[1], clicks, options(scene)); }
  fs.writeFileSync(file, JSON.stringify(board, null, 2) + '\n');
  console.log(`已經照每個場景的 _range 和 _speed 重新排好步驟：`);
  scenes.forEach((scene, i) => console.log(`  場景 ${i + 1}（${scene._time}${scene._speed > 1 ? `，${scene._speed} 倍速` : ''}）${scene.caption || ''}`));
  console.log(`下一步：node scripts/demo.js check ${path.basename(file)}`);
}

// ---------- frames：影片抽格 ----------

/**
 * 從影片抽格，排成圖片。sheets 是 [{ file, columns, width, cells: [{ t, label }] }]，一個 sheet 輸出一張圖。
 */
async function stills(video, sheets) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-video-'));
  const playable = core.playableVideo(video, tmp);
  const server = await core.startServer({}, path.dirname(video));
  const browser = await core.launchBrowser({ preferSystem: playable.needsSystemBrowser });
  try {
    const src = server.register(playable.file);
    for (const sheet of sheets) {
      const page = await browser.newPage({ viewport: { width: sheet.columns * (sheet.width + 12) + 12, height: 600 } });
      await page.goto(server.base + '/__blank');
      await page.evaluate(async ({ src, sheet }) => {
        document.body.style.cssText = `margin:0;padding:12px;background:#111;font:20px sans-serif;color:#fff;display:grid;grid-template-columns:repeat(${sheet.columns},${sheet.width}px);gap:12px`;
        const video = document.createElement('video');
        video.muted = true; video.src = src;
        await new Promise((resolve) => { video.onloadeddata = resolve; });
        for (const cell of sheet.cells) {
          video.currentTime = Math.min(cell.t, Math.max(0, video.duration - 0.05));
          await new Promise((resolve) => { video.onseeked = resolve; });
          const canvas = document.createElement('canvas');
          canvas.width = sheet.width; canvas.height = Math.round(sheet.width * video.videoHeight / video.videoWidth);
          canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
          const box = document.createElement('div');
          const label = document.createElement('div');
          label.style.cssText = 'padding:2px 0 6px'; label.textContent = cell.label;
          box.appendChild(label); box.appendChild(canvas); document.body.appendChild(box);
        }
      }, { src, sheet });
      fs.mkdirSync(path.dirname(sheet.file), { recursive: true });
      await page.screenshot({ path: sheet.file, fullPage: true });
      await page.close();
    }
  } finally { await browser.close(); await server.close(); }
}

/** 一個場景挑三個時間點，彼此至少隔 0.8 秒：第一次點擊之後、最後一次點擊之後、場景快結束時。沒有點擊就平均取。 */
function sceneTimes(start, end, clicks, acts) {
  const last = end - Math.min(0.3, (end - start) / 4);
  const around = (acts || []).slice(0, 3).flatMap((a) => [a.t - 0.4, Math.max(a.end, a.settle) + 0.4]);
  const wanted = around.length > 0 ? [...around, last] : clicks.length > 0 ? [clicks[0].t + 0.8, clicks[clicks.length - 1].t + 1.2, last] : [0.2, 0.55, 0.9].map((f) => start + (end - start) * f);
  const picked = [];
  for (const t of wanted.map((t) => Math.min(last, Math.max(start, t))).sort((a, b) => a - b)) if (picked.length === 0 || t - picked[picked.length - 1] >= 0.6) picked.push(Math.round(t * 10) / 10);
  if (picked.length < 2 && end - start > 2) picked.unshift(Math.round((start + (end - start) * 0.15) * 10) / 10);
  return picked;
}

async function frames({ flags }) {
  let video = path.resolve(need(flags, 'video', '錄影.mp4'));
  { const cut = video.replace(/\.[^.\\/]+$/, '') + '.window.mp4'; if (fs.existsSync(cut)) video = cut; } // 鎖定視窗錄的：看的是裁成視窗之後的畫面，座標才和草稿一致
  const out = path.resolve(need(flags, 'out', 'frames.png'));
  const info = await videoInfo(video);
  let times;
  if (flags.at && flags.at !== true) times = String(flags.at).split(',').map(Number);
  else { const every = Number(flags.every) || Math.max(1, info.duration / 12); times = []; for (let t = every / 2; t < info.duration; t += every) times.push(t); }
  times = times.filter((t) => t >= 0 && t <= info.duration).slice(0, 40);
  await stills(video, [{ file: out, columns: 2, width: 640, cells: times.map((t) => ({ t, label: `${t.toFixed(1)} 秒` })) }]);
  console.log(`已輸出 ${times.length} 格：${out}\n影片原始大小 ${info.width}x${info.height}；zoom 的 at 要用這個大小的像素座標（圖上的位置 ÷ 640 × ${info.width}）。`);
}

module.exports = { record, post, arrange, frames, footageSteps };
