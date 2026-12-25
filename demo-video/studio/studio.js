#!/usr/bin/env node
'use strict';

/**
 * 網頁攝影棚的指令入口（給「能在瀏覽器裡打開的 App」用）。
 *   node studio.js doctor                              檢查這台電腦能不能錄
 *   node studio.js init   <資料夾> --name= --url=       建立一支影片的專案
 *   node studio.js login  <資料夾>                      開瀏覽器讓使用者登入一次，之後錄影沿用
 *   node studio.js look   <資料夾> [--win=] [--url=]    列出頁面上可以操作的元素與選擇器
 *   node studio.js try    <資料夾> <場景|all>           試跑：不錄影，在關鍵點截圖，列出要修的地方
 *   node studio.js record <資料夾> <場景|all>           正式錄，輸出這一段的影片與總覽圖
 *   node studio.js ok     <資料夾> <場景> --seen="…"    看過總覽圖後，記下看到了什麼
 *   node studio.js build  <資料夾> [--out=]             把所有場景串成一支影片
 *   node studio.js status <資料夾>                      每個場景做到哪一步
 */

const fs = require('fs');
const path = require('path');
const engine = require('./lib/engine');

const { Blocked } = engine;
const SELF = 'node ' + ((r) => (r.startsWith('..') ? __filename : r.replace(/\\/g, '/')))(path.relative(process.cwd(), __filename));
const rel = (file) => { const r = path.relative(process.cwd(), file); return r.startsWith('..') ? file : (r.replace(/\\/g, '/') || '.'); };

function parseArgs(argv) {
  const positional = [], flags = {};
  for (const arg of argv) { const m = /^--([a-z-]+)(?:=(.*))?$/s.exec(arg); if (m) flags[m[1]] = m[2] == null ? true : m[2]; else positional.push(arg); }
  return { positional, flags };
}

const scenesOf = (cfg, name) => (name === 'all' || name == null ? engine.listScenes(cfg) : [engine.findScene(cfg, name)]);

async function doctor() {
  const ffmpeg = engine.needFfmpeg();
  console.log(`ffmpeg：${ffmpeg.bin}（${ffmpeg.h264}）`);
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'studio-doctor-'));
  fs.mkdirSync(path.join(dir, 'site')); fs.writeFileSync(path.join(dir, 'site', 'index.html'), '<!doctype html><meta charset="utf-8"><h1>ok</h1>');
  fs.writeFileSync(path.join(dir, 'studio.json'), JSON.stringify({ name: 'doctor', serve: 'site', windows: { app: { url: '/' } } }));
  const cfg = engine.loadProject(dir);
  const studio = await engine.openStudio(cfg);
  try { await studio.reset(); console.log(`瀏覽器：${studio.context.browser() ? studio.context.browser().version() : '可以開'}`); } finally { await studio.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  console.log('\n這台電腦可以錄。');
}

function init({ positional, flags }) {
  const dir = path.resolve(positional[0] || 'demo');
  const skillRoot = path.resolve(__dirname, '..');
  if (dir === skillRoot || dir.startsWith(skillRoot + path.sep)) throw new Blocked(`${dir} 在 skill 的資料夾裡面。`, '影片專案是使用者的東西，要放在使用者的工作資料夾；放在 skill 裡會在更新 skill 時不見。', `先 cd 到使用者的工作資料夾，再執行 node ${path.join(skillRoot, 'studio', 'studio.js')} init demo …（或把資料夾寫成完整路徑）。`, '不要把專案建在 skill 裡。');
  if (fs.existsSync(path.join(dir, 'studio.json'))) throw new Blocked(`${rel(dir)} 已經有一個專案了。`, '不會覆蓋現有的設定與場景。', '直接用它，或換一個資料夾名稱。', '不要刪掉使用者的專案。');
  if (!flags.name || (!flags.url && !flags.serve)) throw new Blocked('init 要給產品名稱和 App 的網址。', '攝影棚要知道去哪裡打開 App。', `${SELF} init ${rel(dir)} --name="產品名" --url=http://127.0.0.1:3000\n（純靜態網頁沒有伺服器時，改用 --serve=網頁資料夾）`, '不要猜網址，問使用者。');
  const max = Number(flags.max);
  if (!(max >= 10)) throw new Blocked('init 要給影片長度上限 --max=秒數。', '超過使用者要的長度，成品就不能用；有上限，串片時才會提醒。', `用使用者說的長度（「一分鐘內」就是 --max=60）；使用者沒意見用 --max=180。`, '不要自己決定可以超過。');
  const template = path.join(__dirname, 'template');
  fs.mkdirSync(path.join(dir, 'scenes'), { recursive: true });
  const cfg = { name: flags.name, tagline: flags.tagline || '', ...(flags.url ? { baseUrl: String(flags.url).replace(/\/$/, '') } : { serve: ((r) => (r.startsWith('..') ? path.resolve(flags.serve) : (r.replace(/\\/g, '/') || '.')))(path.relative(dir, path.resolve(flags.serve))) }), logo: '', desktop: true, windows: { app: { url: '/', w: 1180, h: 720, style: 'app', title: flags.name } }, maxSeconds: max };
  fs.writeFileSync(path.join(dir, 'studio.json'), JSON.stringify(cfg, null, 2) + '\n');
  for (const file of fs.readdirSync(path.join(template, 'scenes'))) fs.writeFileSync(path.join(dir, 'scenes', file), fs.readFileSync(path.join(template, 'scenes', file), 'utf8').replace(/__NAME__/g, flags.name).replace(/__TAGLINE__/g, flags.tagline || '一句話標語'));
  fs.writeFileSync(path.join(dir, 'story.md'), fs.readFileSync(path.join(template, 'story.md'), 'utf8').replace(/__NAME__/g, flags.name));
  fs.writeFileSync(path.join(dir, '.gitignore'), '.profile/\nout/\n');
  console.log(`專案建立在 ${rel(dir)}：\n  studio.json   設定（產品名、網址、視窗）\n  story.md      故事表，先填這個\n  scenes/       場景腳本，一段一個檔，照檔名順序播`);
  console.log(`\n下一步：\n  1. 照 story.md 的欄位，把使用者要講的每個重點和「證據畫面」填好，給使用者看過。\n  2. 執行 ${SELF} look ${rel(dir)} 看 App 開起來的樣子與可以操作的元素。\n  3. 需要登入的 App，先請使用者執行 ${SELF} login ${rel(dir)}。`);
}

async function login({ positional }) {
  const cfg = engine.loadProject(positional[0]);
  const studio = await engine.openStudio(cfg, { headless: false });
  const first = Object.values(cfg.windows)[0];
  await studio.page.goto(studio.url(first.url || '/')).catch(() => {});
  console.log('瀏覽器已經打開。請使用者在裡面登入，登入好之後把瀏覽器視窗關掉。這個指令會等到視窗關閉才結束。');
  await new Promise((resolve) => studio.context.on('close', resolve));
  console.log(`登入狀態已經存在 ${rel(path.join(cfg.dir, '.profile'))}，之後的 look、try、record 都會沿用。`);
}

async function look({ positional, flags }) {
  const cfg = engine.loadProject(positional[0]);
  const win = flags.win || Object.keys(cfg.windows)[0];
  if (!cfg.windows[win]) throw new Blocked(`沒有「${win}」這個視窗。`, `studio.json 的 windows 裡有：${Object.keys(cfg.windows).join('、')}`, '用上面列出的代號。', '不要猜。');
  const file = path.join(cfg.dir, 'scenes', '_look.js');
  fs.writeFileSync(file, `module.exports = async (s) => {\n  await s.open(${JSON.stringify(win)}${flags.url ? `, { url: ${JSON.stringify(flags.url)} }` : ''});\n  await s.look(${JSON.stringify(win)});\n};\n`);
  const studio = await engine.openStudio(cfg);
  try {
    const result = await engine.runScene(studio, { name: '_look', file }, 'try');
    printResult(cfg, result, { silentNext: true });
    if (result.look) console.log(`\n下一步：在 scenes 裡的場景腳本用上面的選擇器。要看「做了幾步之後」的畫面，就在場景腳本裡那一步後面加一行 await s.look('${win}')，再執行 ${SELF} try ${rel(cfg.dir)} <場景>。`);
  } finally { await studio.close(); fs.rmSync(file, { force: true }); }
}

/** 把一次執行的結果印成固定的格式。回傳有沒有成功。 */
function printResult(cfg, result, { silentNext = false } = {}) {
  const dirArg = rel(cfg.dir);
  if (result.look) {
    console.log(`\n【視窗「${result.look.win}」現在可以操作的元素】（方括號的編號對應截圖上的黃色標籤，下面一行是可以直接貼進腳本的選擇器）\n${result.look.text}`);
    if (result.shots.length) console.log(`\n截圖（請打開來看）：${rel(result.shots[result.shots.length - 1])}`);
    if (!silentNext) console.log(`\n場景 ${result.name} 停在第 ${result.look.line} 行的 s.look(…)。\n下一步：用上面的選擇器把後面的步驟寫完，刪掉 s.look 那一行，再執行一次 try。`);
    return false;
  }
  if (!result.ok) {
    const f = result.failure;
    console.log(`\n【場景 ${result.name} 沒有跑完】`);
    console.log(`哪裡沒過：${f.line ? `第 ${f.line.n} 行  ${f.line.text}\n          ` : ''}${f.message}`);
    if (f.shot) console.log(`當時的畫面（請打開來看）：${rel(f.shot)}`);
    if (f.elements) console.log(`\n視窗「${f.win}」當時可以操作的元素（下面一行是可以直接貼的選擇器）：\n${f.elements}`);
    console.log(`\n下一步：${f.kind === 'element' ? '看當時的畫面，確認那一步要操作的東西在不在；在的話換成上面列出的選擇器，不在的話前面少了一步（例如要先點開選單、或先用 s.waitFor 等它出現）。' : '照上面說的改那一行。'}改好後重跑同一個指令。`);
    console.log('禁止的捷徑：不要把這一步刪掉了事，也不要用 s.cut 把失敗的地方蓋掉。');
    return false;
  }
  return true;
}

async function tryCmd({ positional }) {
  const cfg = engine.loadProject(positional[0]);
  const scenes = scenesOf(cfg, positional[1]);
  if (!scenes.length) throw new Blocked('scenes 資料夾裡沒有場景。', '每一段影片是一個場景腳本。', '照 references/studio.md 的說明寫第一個場景。', '不要跳過。');
  const studio = await engine.openStudio(cfg);
  let failed = 0;
  try {
    for (const scene of scenes) {
      const result = await engine.runScene(studio, scene, 'try');
      if (!printResult(cfg, result)) { failed++; if (result.look) break; continue; }
      engine.writeState(cfg, scene, 'try', { hash: engine.sceneHash(cfg, scene), estimate: result.estimate, warnings: result.warnings });
      console.log(`\n【場景 ${scene.name} 試跑通過】預估長度 ${result.estimate.toFixed(0)} 秒`);
      console.log(`關鍵畫面（每一張都要打開來看）：\n${result.shots.map((f) => '  ' + rel(f)).join('\n') || '  （這個場景沒有字幕、推近、標註或說明卡，所以沒有截圖）'}`);
      const ops = (sc) => fs.readFileSync(sc.file, 'utf8').split('\n').map((l) => l.trim()).filter((l) => /s\.(click|type)\(/.test(l) && !l.startsWith('//'));
      const mine = ops(scene);
      for (const other of engine.listScenes(cfg)) { if (other.name === scene.name) continue; const same = ops(other).filter((l) => mine.includes(l)); if (same.length >= 3) result.warnings.push(`這個場景和 ${other.name} 有 ${same.length} 個一模一樣的操作，觀眾會把同一件事看兩遍。「操作」和「操作後的結果」拍在同一個場景裡：中途用 s.chip 換標籤、s.caption 換字幕就好，然後刪掉重複的那個場景。`); }
      if (result.warnings.length) console.log(`【提醒】\n${result.warnings.map((w) => '  - ' + w).join('\n')}`);
      if (result.pageErrors.length) console.log(`【提醒】App 的頁面出現 ${result.pageErrors.length} 個腳本錯誤，第一個是：${result.pageErrors[0]}`);
    }
  } finally { await studio.close(); }
  if (failed) process.exit(1);
  const dirArg = rel(cfg.dir);
  console.log(`\n下一步：打開上面的每一張圖檢查——字幕有沒有壓到重點、推近的地方是不是觀眾該看的、畫面上有沒有不該出現的東西（錯誤訊息、真實的個資、還在載入的畫面）。\n有問題就改腳本重跑 try；沒問題就執行 ${SELF} record ${dirArg} ${positional[1] || 'all'}`);
}

async function record({ positional }) {
  const cfg = engine.loadProject(positional[0]);
  const scenes = scenesOf(cfg, positional[1]);
  const stale = scenes.filter((scene) => { const st = engine.readState(cfg, scene, 'try'); return !st || st.hash !== engine.sceneHash(cfg, scene); });
  if (stale.length) throw new Blocked(`這些場景還沒試跑，或試跑之後改過：${stale.map((s) => s.name).join('、')}`, '正式錄影比較久，先試跑確認每一步做得到、畫面沒問題，才不用錄完才發現。', `${SELF} try ${rel(cfg.dir)} ${stale.length === 1 ? stale[0].name : 'all'}，看過截圖再錄。`, '不要跳過試跑。');
  const studio = await engine.openStudio(cfg);
  let failed = 0;
  const done = [];
  try {
    for (const scene of scenes) {
      console.error(`[studio] 錄 ${scene.name}…`);
      const result = await engine.runScene(studio, scene, 'record');
      if (!printResult(cfg, result)) { failed++; continue; }
      engine.writeState(cfg, scene, 'record', { hash: engine.sceneHash(cfg, scene), seconds: result.seconds, video: path.basename(result.video) });
      fs.rmSync(path.join(cfg.out, 'state', `${scene.name}.ok.json`), { force: true });
      done.push({ scene, result });
      console.log(`\n【場景 ${scene.name} 錄好了】${result.seconds.toFixed(1)} 秒\n  影片：${rel(result.video)}\n  總覽圖（${result.sheetCount} 格，請打開來看）：${rel(result.sheet)}`);
      if (result.moveFps != null && result.moveFps < 24) console.log(`【提醒】鏡頭移動時每秒只有 ${result.moveFps.toFixed(0)} 格，看起來會頓。把 studio.json 的 smooth 設成 ${Math.min(5, Math.ceil(30 / Math.max(4, result.moveFps)))}（鏡頭移動改用慢動作錄、再加速回來），重新 try 與 record。`);
    }
  } finally { await studio.close(); }
  if (done.length) console.log(`\n下一步：每個場景都要做——打開總覽圖，確認畫面和你預期的一樣，然後執行\n  ${SELF} ok ${rel(cfg.dir)} <場景> --seen="你在總覽圖裡實際看到的內容"\n發現問題就改腳本，重新 try 與 record。全部 ok 之後執行 ${SELF} build ${rel(cfg.dir)}`);
  if (failed) process.exit(1);
}

function ok({ positional, flags }) {
  const cfg = engine.loadProject(positional[0]);
  const scene = engine.findScene(cfg, positional[1]);
  const rec = engine.readState(cfg, scene, 'record');
  if (!rec || rec.hash !== engine.sceneHash(cfg, scene)) throw new Blocked(`場景 ${scene.name} 還沒有錄，或錄完之後腳本改過。`, '要確認的是「現在這份腳本錄出來的影片」。', `${SELF} try ${rel(cfg.dir)} ${scene.name}，再 record。`, '不要對舊的影片按 ok。');
  const seen = String(flags.seen === true ? '' : flags.seen || '').trim();
  if ([...seen].length < 12) throw new Blocked('--seen 還沒寫，或太短。', '這一步是要你真的打開總覽圖看過。', `打開 ${rel(path.join(cfg.out, 'review', scene.name + '.jpg'))}，把看到的畫面寫下來（引用圖上看得到的字幕或文字），例如 --seen="字幕『三步完成訂單』在下方，推近到送出按鈕，最後一格是成功訊息"`, '不要沒看圖就寫。');
  engine.writeState(cfg, scene, 'ok', { hash: rec.hash, seen });
  const left = engine.listScenes(cfg).filter((s) => { const st = engine.readState(cfg, s, 'ok'); return !st || st.hash !== engine.sceneHash(cfg, s); });
  console.log(`已記下場景 ${scene.name}。${left.length ? `還沒確認的：${left.map((s) => s.name).join('、')}` : `全部場景都確認了。下一步：${SELF} build ${rel(cfg.dir)}`}`);
}

function statusOf(cfg, scene) {
  const hash = engine.sceneHash(cfg, scene);
  const fresh = (kind) => { const st = engine.readState(cfg, scene, kind); return st && st.hash === hash ? st : null; };
  const rec = fresh('record');
  return { tried: !!fresh('try'), recorded: !!rec && fs.existsSync(path.join(cfg.out, 'scenes', scene.name + '.mp4')), ok: !!fresh('ok'), seconds: rec ? rec.seconds : null };
}

function status({ positional }) {
  const cfg = engine.loadProject(positional[0]);
  const scenes = engine.listScenes(cfg);
  let total = 0;
  console.log('場景'.padEnd(22) + '試跑  錄影  確認  長度');
  for (const scene of scenes) { const st = statusOf(cfg, scene); if (st.recorded) total += st.seconds; console.log(scene.name.padEnd(24) + [st.tried, st.recorded, st.ok].map((v) => (v ? '✓' : '—').padEnd(5)).join(' ') + (st.recorded ? st.seconds.toFixed(1) + ' 秒' : '')); }
  console.log(`\n已錄好的合計 ${total.toFixed(0)} 秒${cfg.maxSeconds ? `（上限 ${cfg.maxSeconds} 秒）` : ''}。`);
}

async function build({ positional, flags }) {
  const cfg = engine.loadProject(positional[0]);
  const scenes = engine.listScenes(cfg);
  if (!scenes.length) throw new Blocked('沒有場景可以串。', 'scenes 資料夾是空的。', '先寫場景、try、record。', '不要交出空的影片。');
  const states = scenes.map((scene) => ({ scene, st: statusOf(cfg, scene) }));
  const notRecorded = states.filter((x) => !x.st.recorded), notOk = states.filter((x) => x.st.recorded && !x.st.ok);
  if (notRecorded.length) throw new Blocked(`這些場景還沒有錄好（或錄完之後改過）：${notRecorded.map((x) => x.scene.name).join('、')}`, '成品要用每個場景最新的影片。', `${SELF} try ${rel(cfg.dir)} all，再 ${SELF} record ${rel(cfg.dir)} all。不要的場景把檔名改成底線開頭（例如 _old.js）就會略過。`, '不要拿舊的影片湊。');
  if (notOk.length) throw new Blocked(`這些場景還沒有看過總覽圖：${notOk.map((x) => x.scene.name).join('、')}`, '串起來之前，每一段都要確認畫面是對的。', `打開 ${rel(path.join(cfg.out, 'review'))} 裡對應的圖，再執行 ${SELF} ok ${rel(cfg.dir)} <場景> --seen="…"`, '不要沒看圖就 ok。');
  const out = path.resolve(flags.out && flags.out !== true ? flags.out : path.join(cfg.out, `${cfg.name.replace(/[\\/:*?"<>|\s]+/g, '_')}_demo.mp4`));
  const { audio } = await engine.concat(states.map((x) => path.join(cfg.out, 'scenes', x.scene.name + '.mp4')), out);
  const total = states.reduce((sum, x) => sum + x.st.seconds, 0);
  console.log('各段長度：');
  for (const x of states) console.log(`  ${x.scene.name.padEnd(24)} ${x.st.seconds.toFixed(1).padStart(6)} 秒`);
  console.log(`\n影片：${rel(out)}\n  ${Math.floor(total / 60)} 分 ${Math.round(total % 60)} 秒，1920x1080，${(fs.statSync(out).size / 1048576).toFixed(1)} MB${audio ? '' : '（沒有音軌）'}`);
  if (cfg.maxSeconds && total > cfg.maxSeconds) console.log(`【超過長度上限】總長 ${total.toFixed(0)} 秒，上限 ${cfg.maxSeconds} 秒。先不要交給使用者：看上面哪幾段最長，縮短 pause、拿掉次要的步驟或合併場景，重新 try、record、ok、build。真的縮不下來，就明白告訴使用者超過了幾秒、為什麼。`);
  console.log('\n【要轉告使用者】影片的路徑與長度、每一段在講什麼；請使用者從頭播一遍，想改的地方（字幕、順序、哪一段太長）告訴你，你改對應的場景後重新 try、record、ok、build。');
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);
  const commands = { doctor, init, login, look, try: tryCmd, record, ok, status, build };
  if (!commands[command]) { console.log('用法：node studio.js <doctor|init|login|look|try|record|ok|status|build> <專案資料夾> …。說明見 references/studio.md。'); process.exit(command ? 1 : 0); }
  if (!['doctor', 'init'].includes(command) && !args.positional[0]) args.positional[0] = '.';
  try { await commands[command](args); } catch (err) {
    if (err instanceof Blocked) { err.print(); process.exit(1); }
    throw err;
  }
}

main();
