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
  const where = plan.window ? '倒數結束時「在最前面的那個視窗」' : '倒數結束時「滑鼠所在的那個螢幕」';
  const sheet = plan.points.map((point, i) => `  第 ${i + 1} 段：${point} → 做完${i + 1 < plan.points.length ? `按 ${plan.markKey}` : `按 ${STOP_KEY} 結束`}`).join('\n');
  return [
    '【錄影小抄】照這個順序操作：',
    sheet,
    '',
    '【接下來會發生什麼】',
    `  1. 你說「準備好了」之後，我才會啟動錄影。`,
    `  2. 螢幕中央會跳出倒數 5、4、3、2、1，倒數畫面上也會寫著按鍵。這 5 秒請${plan.window ? '點一下要錄的視窗，讓它在最前面' : '把滑鼠移到要錄的那個螢幕'}。`,
    '  3. 聽到一聲長嗶就是開始錄了。',
    '',
    '【你的操作會變成影片裡的什麼】',
    `  - 錄的範圍：${where}，其他地方不會入鏡。`,
    '  - 點一下滑鼠：鏡頭會推近到你點的位置。',
    `  - 按 ${plan.markKey}：切到下一段，配下一句字幕（會嗶一聲表示有收到）。`,
    '  - 每個重點做完停 1 到 2 秒：字幕才有時間被看完。',
    '  - 中間沒有操作的長空檔：會自動快轉，不用趕。',
    `  - 按 ${STOP_KEY}：結束錄影。`,
    '  - 做錯了：不用停，把那一段重做一次，錄完告訴我哪一段不要；或結束後說要重錄。',
    '',
    `【換場鍵】預設是 ${plan.markKey}。這個鍵也會送到你正在示範的軟體；如果那個軟體本來就會對 ${plan.markKey} 有反應（例如 Excel、Outlook、程式開發工具），跟我說，可以換成別的鍵。`,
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
    console.log('還沒有開始錄影。請把下面四個【】段落原文照貼給使用者：四段都要有、每一條都要有，不要濃縮，也不要改寫成自己的話。貼完就停下來等使用者回覆。\n');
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
    if (!info || !isFinite(info.duration)) throw new Blocked(`讀不了影片 ${file}。`, '這個瀏覽器不支援這個檔案的格式。', '確認檔案是完整的影片（錄影有正常結束），而且是 mp4 或 webm。', '不要跳過這支影片。');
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

/** 沒有換場標記時的分段點：兩次點擊隔 2.5 秒以上就算換了一件事，切在下一次點擊前 1 秒；最多切 5 刀，取停頓最久的。 */
function pauseCuts(clicks, duration) {
  const gaps = [];
  for (let i = 1; i < clicks.length; i++) if (clicks[i].t - clicks[i - 1].t >= 2.5) gaps.push({ gap: clicks[i].t - clicks[i - 1].t, t: round(clicks[i].t - 1) });
  return gaps.sort((a, b) => b.gap - a.gap).slice(0, 5).map((g) => g.t).filter((t) => t > 2 && t < duration - 2).sort((a, b) => a - b);
}

async function post({ flags }) {
  const video = path.resolve(need(flags, 'video', '錄影.mp4'));
  const out = path.resolve(need(flags, 'out', 'draft.json'));
  if (!fs.existsSync(video)) throw new Blocked(`找不到影片 ${video}。`, '後製要有錄影檔。', `確認路徑。如果剛才執行過 record 而且它說錄影已經開始，卻沒有這個檔案，表示錄影程式被關掉了：${MANUAL_START}`, '不要用別的影片代替。');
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
  // 使用者沒按換場時，用點擊之間的停頓分段，免得整支影片只有一句字幕
  const auto = marks.length === 0 ? pauseCuts(clicks, info.duration) : [];
  const bounds = [0, ...marks, ...auto, info.duration];
  const dir = path.dirname(out);
  const shots = out.replace(/\.[^.\\/]+$/, '') + '-frames';
  const scenes = [], sheets = [];
  const plan = readPlan(video);
  const points = plan && !(plan.points.length === 1 && plan.points[0] === '自由操作') ? plan.points : null;
  const matched = points && points.length === bounds.length - 1; // 段數對得上時，每一段標上使用者說的重點
  for (let i = 0; i + 1 < bounds.length; i++) {
    const [start, end] = [bounds[i], bounds[i + 1]];
    const inScene = clicks.filter((c) => c.t >= start && c.t < end);
    const file = path.join(shots, `scene-${String(i + 1).padStart(2, '0')}.png`);
    sheets.push({ file, columns: 1, width: 1280, cells: sceneTimes(start, end, inScene).map((t) => ({ t, label: `場景 ${i + 1}｜影片第 ${t.toFixed(1)} 秒` })) });
    // 欄位的順序就是填寫的順序：先看圖、寫下看到什麼，再寫字幕
    scenes.push({ source: 'footage', _frames: path.relative(dir, file).split(path.sep).join('/'), _time: `${start.toFixed(1)}–${end.toFixed(1)} 秒`, ...(matched ? { _point: points[i] } : {}), seen: TODO_SEEN, caption: TODO_CAPTION, sub: '', hold: 0.2, steps: footageSteps(start, end, inScene) });
  }
  await stills(video, sheets);
  // 要在交付草稿時告訴使用者的事，check 會跟草稿表一起印出來
  const notes = [];
  if (auto.length > 0) notes.push(`錄影時沒有按換場鍵，這 ${scenes.length} 段是程式照操作之間的停頓自動分的。`);
  if (points && !matched) notes.push(`你列了 ${points.length} 個重點（${points.join('、')}），錄到的是 ${scenes.length} 段，數量對不上：可能少按或多按了換場鍵，或有重點沒錄到。`);
  const board = { title: 'TODO', tagline: 'TODO', outro: '', ...(points ? { _points: points } : {}), _notes: notes, maxSeconds: Number(flags.max) || 60, layout: 'wide', sources: { footage: { video: path.relative(dir, video) || path.basename(video) } }, scenes };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(out, JSON.stringify(board, null, 2) + '\n');
  console.log(`影片 ${info.width}x${info.height}，${info.duration.toFixed(1)} 秒；點擊 ${clicks.length} 次，換場標記 ${marks.length} 個。`);
  console.log(`已寫出分鏡表草稿：${out}（${scenes.length} 個場景）`);
  console.log(`每個場景的畫面：\n${sheets.map((sheet, i) => `  場景 ${i + 1}：${sheet.file}`).join('\n')}`);
  console.log(`下一步，一個場景一個場景做：\n  1. 打開那個場景的圖（每張有 ${sheets[0].cells.length} 格，由上到下是時間順序）。\n  2. 在草稿那個場景的 seen 寫下圖裡實際看到的事：是什麼軟體、使用者做了什麼、畫面出現什麼。要引用圖上看得到的文字。\n  3. 根據 seen 寫 caption 和 sub。${matched ? '場景裡的 _point 是使用者說這一段想講的重點：字幕要講它，但只能寫圖裡看得到的；圖裡看不到那個重點就照實寫，並記下來告訴使用者。' : ''}\n  全部場景做完，再填最上面的 title、tagline，然後執行 node scripts/demo.js check ${path.basename(out)}`);
  for (const note of notes) console.log(`注意：${note}每一段照圖裡實際看到的寫；check 會把這件事跟草稿表一起印出來，要轉告使用者。`);
  if (clicks.length === 0) console.log('注意：沒有滑鼠紀錄，所以沒有自動推近。想強調某個位置時，照 references/storyboard.md 加 zoom。');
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
function sceneTimes(start, end, clicks) {
  const last = end - Math.min(0.3, (end - start) / 4);
  const wanted = clicks.length > 0 ? [clicks[0].t + 0.8, clicks[clicks.length - 1].t + 1.2, last] : [0.2, 0.55, 0.9].map((f) => start + (end - start) * f);
  const picked = [];
  for (const t of wanted.map((t) => Math.min(last, Math.max(start, t))).sort((a, b) => a - b)) if (picked.length === 0 || t - picked[picked.length - 1] >= 0.8) picked.push(Math.round(t * 10) / 10);
  if (picked.length < 2 && end - start > 2) picked.unshift(Math.round((start + (end - start) * 0.15) * 10) / 10);
  return picked;
}

async function frames({ flags }) {
  const video = path.resolve(need(flags, 'video', '錄影.mp4'));
  const out = path.resolve(need(flags, 'out', 'frames.png'));
  const info = await videoInfo(video);
  let times;
  if (flags.at && flags.at !== true) times = String(flags.at).split(',').map(Number);
  else { const every = Number(flags.every) || Math.max(1, info.duration / 12); times = []; for (let t = every / 2; t < info.duration; t += every) times.push(t); }
  times = times.filter((t) => t >= 0 && t <= info.duration).slice(0, 40);
  await stills(video, [{ file: out, columns: 2, width: 640, cells: times.map((t) => ({ t, label: `${t.toFixed(1)} 秒` })) }]);
  console.log(`已輸出 ${times.length} 格：${out}\n影片原始大小 ${info.width}x${info.height}；zoom 的 at 要用這個大小的像素座標（圖上的位置 ÷ 640 × ${info.width}）。`);
}

module.exports = { record, post, frames, footageSteps };
