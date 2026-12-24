#!/usr/bin/env node
'use strict';

/**
 * demo-video 的指令入口。
 *   node demo.js record --prepare --out=<錄影檔> --points="重點一;重點二"   印出要先轉告使用者的錄影說明（不錄影）
 *   node demo.js record --go --out=<錄影檔>               Windows：開始錄螢幕與滑鼠點擊
 *   node demo.js post   --video=<錄影檔> --out=<草稿>      依錄影產生分鏡表草稿
 *   node demo.js arrange <分鏡表>                         把填好 part 的小段併成場景；或照 _range、_speed 重新排步驟
 *   node demo.js frames --video=<錄影檔> --out=<圖>        把錄影抽格成一張圖
 *   node demo.js check  <分鏡表>                          快轉走一遍，確認每一步做得到
 *   node demo.js review <分鏡表>                          開審片頁讓使用者預覽、改字幕、匯出；--result 看他做了什麼
 *   node demo.js render <分鏡表> --confirmed [--out=影片檔]  使用者看過草稿表並同意後，輸出影片與總覽圖
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const core = require('./lib/core');

function parseArgs(argv) {
  const positional = [], flags = {};
  for (const arg of argv) {
    const match = /^--([a-z-]+)(?:=(.*))?$/.exec(arg);
    if (match) flags[match[1]] = match[2] == null ? true : match[2]; else positional.push(arg);
  }
  return { positional, flags };
}

const sha = (text) => crypto.createHash('sha1').update(text).digest('hex');
/** check 通過時記下分鏡表當時的內容；render 用它確認「使用者看到的草稿表」就是現在要輸出的這一份。 */
const checkedPathOf = (file) => path.join(os.tmpdir(), 'demo-video-checked', sha(path.resolve(file)) + '.txt');

/** 給使用者看的草稿表：每一段多長、配什麼字。 */
function reviewTable(board, marks, speed) {
  const cell = (text) => String(text || '').replace(/\|/g, '｜') || '（無）';
  const seconds = (label) => { const mark = marks.find((m) => m.label === label); return mark ? `${((mark.end - mark.start) / speed).toFixed(1)} 秒` : ''; };
  const rows = [`| 片頭 | ${seconds('片頭')} | ${cell(board.title)} | ${cell(board.tagline)} |`];
  board.scenes.forEach((scene, i) => rows.push(`| 第 ${i + 1} 段 | ${seconds(`場景 ${i + 1}`)} | ${cell(scene.caption)} | ${cell(scene.sub)} |`));
  if (seconds('片尾')) rows.push(`| 片尾 | ${seconds('片尾')} | ${cell(board.outro || board.title)} | ${cell(board.outro ? '' : board.tagline)} |`);
  return ['| 段落 | 長度 | 主字幕 | 副字幕 |', '|---|---|---|---|', ...rows].join('\n');
}

async function check({ positional }) {
  const board = core.loadStoryboard(positional[0]);
  const ctx = await core.openStage(board);
  try {
    const result = await core.perform(ctx, 'check');
    report(board, result.marks, result.seconds, 1);
    if (ctx.pageErrors.length > 0) console.log(`\n注意：頁面出現 ${ctx.pageErrors.length} 個腳本錯誤，第一個是：${ctx.pageErrors[0]}`);
    const limit = board.maxSeconds, speed = limit && result.seconds > limit ? result.seconds / limit : 1;
    fs.mkdirSync(path.dirname(checkedPathOf(positional[0])), { recursive: true });
    fs.writeFileSync(checkedPathOf(positional[0]), sha(fs.readFileSync(positional[0])));
    const notes = Array.isArray(board._notes) ? board._notes.filter(Boolean) : [];
    const name = path.basename(positional[0]);
    console.log('\n檢查通過：每一步都做得到。還不要輸出影片，先讓使用者看過草稿。');
    console.log(`\n【影片草稿】\n${reviewTable(board, result.marks, speed)}`);
    if (notes.length > 0) console.log(`\n【要讓你知道的事】\n${notes.map((note) => '  - ' + note).join('\n')}`);
    console.log(`\n下一步：執行 node scripts/demo.js review ${name} 開審片頁，讓使用者自己預覽、改字幕、匯出。你自己在看圖時發現的出入（例如使用者說的重點在畫面裡沒看到），到時候一起告訴使用者。`);
    console.log(`只有在審片頁開不起來（review 被擋下）時才改用草稿表：把上面的【影片草稿】表和【要讓你知道的事】完整貼給使用者，問他這樣可以嗎、有沒有想改的（每一段的字幕、片頭片尾的字都可以改，不要的段落可以拿掉，不用重錄），然後停下來等他回覆。他說可以 → node scripts/demo.js render ${name} --confirmed --out=demo.mp4；他想改 → 改分鏡表、重新 check、再給他看。`);
  } finally { await ctx.close(); }
}

async function render({ positional, flags }) {
  const board = core.loadStoryboard(positional[0]);
  const name = path.basename(positional[0]);
  const checked = fs.existsSync(checkedPathOf(positional[0])) ? fs.readFileSync(checkedPathOf(positional[0]), 'utf8') : null;
  if (checked !== sha(fs.readFileSync(positional[0]))) throw new core.Blocked(checked ? '分鏡表在上次 check 之後改過了。' : '這份分鏡表還沒有通過 check。', '輸出影片之前，使用者要先看過「現在這一份」的草稿表。', `執行 node scripts/demo.js check ${name}，再照它印出的下一步讓使用者看過草稿。`, '不要跳過 check。');
  if (!flags.confirmed) throw new core.Blocked('還沒有確認使用者同意這份草稿。', '字幕是你寫的，使用者可能想微調；先討論再輸出，才不用整支重做。', `先執行 node scripts/demo.js review ${name} 開審片頁，讓使用者自己預覽和匯出（他在審片頁按匯出就會輸出，不用你再執行 render）。審片頁開不起來、已經改用草稿表給使用者看過，而且使用者說可以了，才執行 node scripts/demo.js render ${name} --confirmed --out=demo.mp4。`, '使用者還沒同意就不要加 --confirmed。');
  const out = path.resolve(flags.out || path.join(board.dir, (board.output || 'demo.mp4')));
  const ctx = await core.openStage(board);
  try {
    const result = await core.perform(ctx, 'render', (line) => console.error('[demo-video] ' + line));
    const video = await core.encode(result.frames, out, board.maxSeconds);
    const sheet = await core.contactSheet(ctx, result.frames, result.marks, video.file.replace(/\.[^.]+$/, '') + '-sheet.png', video.speed);
    report(board, result.marks, result.seconds, video.speed);
    console.log(`\n影片：${video.file}（${video.seconds.toFixed(1)} 秒，擷取到 ${result.frames.length} 格）`);
    console.log(`總覽圖：${sheet}`);
    console.log('下一步：打開總覽圖檢查每個場景（畫面有沒有載入完成、重點有沒有在畫面裡、字幕有沒有斷行不順），有問題就改分鏡表、重新 check。沒問題就把影片交給使用者，並告訴他：想再改字幕或拿掉哪一段都可以，不用重錄。');
  } finally { await ctx.close(); }
}

/** 列出每一段的秒數；整支超過上限時說明壓了多少，壓太多就提醒要刪內容。 */
function report(board, marks, seconds, speed) {
  console.log('各段長度：');
  for (const mark of marks) console.log(`  ${mark.label.padEnd(6)} ${((mark.end - mark.start) / speed).toFixed(1).padStart(5)} 秒  ${mark.caption || ''}`);
  const limit = board.maxSeconds;
  if (limit && seconds > limit) {
    const factor = seconds / limit;
    console.log(`原本 ${seconds.toFixed(1)} 秒，超過上限 ${limit} 秒，整支加快 ${factor.toFixed(2)} 倍。`);
    if (factor > 1.35) console.log('注意：加快超過 1.35 倍，動作會顯得匆忙。請刪掉次要的步驟、縮短 zoom 的 hold，或拿掉一個場景。');
  } else console.log(`總長約 ${seconds.toFixed(1)} 秒${limit ? `（上限 ${limit} 秒）` : ''}。`);
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);
  const commands = { check, render };
  for (const name of ['record', 'post', 'arrange', 'frames']) commands[name] = (a) => require('./lib/manual')[name](a);
  commands.review = (a) => require('./lib/review').review(a);
  if (!commands[command] || (args.positional.length === 0 && !['record', 'post', 'frames', 'review'].includes(command))) {
    console.log('用法：node demo.js <record|post|arrange|frames|check|review|render> <分鏡表或參數>。說明見 SKILL.md。');
    process.exit(command ? 1 : 0);
  }
  try { await commands[command](args); } catch (err) {
    if (err instanceof core.Blocked) { err.print(); process.exit(1); }
    throw err;
  }
}

main();
