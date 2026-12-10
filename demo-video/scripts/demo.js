#!/usr/bin/env node
'use strict';

/**
 * demo-video 的指令入口。
 *   node demo.js probe  <分鏡表> <來源代號> [--scene N]   列出頁面上可以操作的元素
 *   node demo.js check  <分鏡表>                          快轉走一遍，確認每一步做得到
 *   node demo.js render <分鏡表> [--out 影片檔]            錄製並輸出影片與總覽圖
 *   node demo.js capture ...   node demo.js post ...   node demo.js frames ...   見 SKILL.md
 */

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

async function probe({ positional, flags }) {
  const board = core.loadStoryboard(positional[0]);
  const id = positional[1] || Object.keys(board.sources)[0];
  if (!board.sources[id] || !board.sources[id].page) throw new core.Blocked(`「${id}」不是網頁來源。`, '只有網頁來源有元素可以列。圖片與影片要用 at: [x, y] 指定位置。', `可用的網頁來源：${Object.keys(board.sources).filter((k) => board.sources[k].page).join('、') || '（沒有）'}`, '不要猜 selector。');
  const ctx = await core.openStage(board);
  try {
    if (flags.scene) await core.perform(ctx, 'check', () => {}, Number(flags.scene) - 1);
    const rows = await core.listElements(ctx.frame(id));
    console.log(`來源「${id}」（${board.sources[id].page}，${board.sources[id].size.join('x')}）${flags.scene ? `，在第 ${flags.scene} 個場景開始時` : '，剛載入時'}可以操作的元素：`);
    console.log(core.formatElements(rows, Number(flags.limit) || 80));
    console.log('\n「外」表示目前捲在畫面外，操作前先用 scroll。selector 可以直接貼進分鏡表的 target。');
  } finally { await ctx.close(); }
}

async function check({ positional }) {
  const board = core.loadStoryboard(positional[0]);
  const ctx = await core.openStage(board);
  try {
    const result = await core.perform(ctx, 'check');
    report(board, result.marks, result.seconds, 1);
    if (ctx.pageErrors.length > 0) console.log(`\n注意：頁面出現 ${ctx.pageErrors.length} 個腳本錯誤，第一個是：${ctx.pageErrors[0]}`);
    console.log('\n檢查通過：每一步都做得到。下一步：node scripts/demo.js render <分鏡表>');
  } finally { await ctx.close(); }
}

async function render({ positional, flags }) {
  const board = core.loadStoryboard(positional[0]);
  const out = path.resolve(flags.out || path.join(board.dir, (board.output || 'demo.mp4')));
  const ctx = await core.openStage(board);
  try {
    const result = await core.perform(ctx, 'render', (line) => console.error('[demo-video] ' + line));
    const video = await core.encode(result.frames, out, board.maxSeconds);
    const sheet = await core.contactSheet(ctx, result.frames, result.marks, video.file.replace(/\.[^.]+$/, '') + '-sheet.png', video.speed);
    report(board, result.marks, result.seconds, video.speed);
    console.log(`\n影片：${video.file}（${video.seconds.toFixed(1)} 秒，擷取到 ${result.frames.length} 格）`);
    console.log(`總覽圖：${sheet}`);
    console.log('下一步：打開總覽圖檢查每個場景（畫面有沒有載入完成、重點有沒有在畫面裡、字幕有沒有斷行不順），有問題就改分鏡表重跑。');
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
  const commands = { probe, check, render };
  for (const name of ['capture', 'post', 'frames']) commands[name] = (a) => require('./lib/manual')[name](a);
  if (!commands[command] || (args.positional.length === 0 && !['capture', 'post', 'frames'].includes(command))) {
    console.log('用法：node demo.js <probe|check|render|capture|post|frames> <分鏡表或參數>。說明見 SKILL.md。');
    process.exit(command ? 1 : 0);
  }
  try { await commands[command](args); } catch (err) {
    if (err instanceof core.Blocked) { err.print(); process.exit(1); }
    throw err;
  }
}

main();
