#!/usr/bin/env node
'use strict';

/**
 * 網頁攝影棚的自我測試：用 tests/fixture/studio 的小網站，把「看元素 → 試跑 → 錄影 → 確認 → 串接」實際走一遍。
 *   node tests/studio-selftest.js
 * 產物放在系統暫存資料夾。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const studio = path.join(root, 'studio', 'studio.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-video-studio-'));
fs.cpSync(path.join(__dirname, 'fixture', 'studio'), dir, { recursive: true, filter: (src) => !/[\\/](out|\.profile)([\\/]|$)/.test(src) });

const results = [];
const run = (...args) => { const done = spawnSync(process.execPath, [studio, ...args], { encoding: 'utf8' }); return { ok: done.status === 0, text: (done.stdout || '') + (done.stderr || '') }; };
const check = (name, pass, detail = '') => { results.push(pass); console.log(`${pass ? '通過' : '失敗'}  ${name}${pass || !detail ? '' : '\n' + detail.split('\n').slice(-12).join('\n')}`); };
const scene = (name, body) => fs.writeFileSync(path.join(dir, 'scenes', name + '.js'), `module.exports = async (s) => {\n${body}\n};\n`);

let r = run('doctor');
check('doctor：找得到瀏覽器與 ffmpeg', r.ok, r.text);

r = run('look', dir);
check('look：列出元素與選擇器，存下截圖', !r.ok === false && r.text.includes('button:has-text("送出訂單")') && fs.existsSync(path.join(dir, 'out', 'try', '_look', '01-look.jpg')), r.text);

r = run('record', dir, '02-order');
check('record：沒試跑過會被擋下', !r.ok && r.text.includes('試跑'), r.text);

scene('90-bad', `  await s.open('app');\n  await s.click('app', 'button:has-text("不存在")');`);
r = run('try', dir, '90-bad');
check('try：找不到元素時指出行號並列出可用的選擇器', !r.ok && r.text.includes('第 3 行') && r.text.includes('#search') && fs.existsSync(path.join(dir, 'out', 'try', '90-bad', 'fail.jpg')), r.text);

scene('90-bad', `  await s.open('app');\n  await s.caption('${'很長的字幕'.repeat(12)}');`);
r = run('try', dir, '90-bad');
check('try：字幕太長會被擋下', !r.ok && r.text.includes('太長'), r.text);

scene('90-bad', `  await s.open('app');\n  await s.look('app');\n  await s.click('app', '#reset');`);
r = run('try', dir, '90-bad');
check('try：s.look 會停下來列出元素', !r.ok && r.text.includes('停在第 3 行') && r.text.includes('#reset'), r.text);
r = run('record', dir, '90-bad');
check('record：腳本裡還有 s.look 會被擋下', !r.ok, r.text);
fs.rmSync(path.join(dir, 'scenes', '90-bad.js'));

r = run('try', dir, 'all');
const shots = fs.existsSync(path.join(dir, 'out', 'try', '02-order')) ? fs.readdirSync(path.join(dir, 'out', 'try', '02-order')) : [];
check('try：四個場景都通過，關鍵畫面有截圖', r.ok && shots.length >= 4 && (r.text.match(/試跑通過/g) || []).length === 4, r.text);

r = run('record', dir, 'all');
const videos = ['01-title', '02-order', '03-why', '04-cards'].map((n) => path.join(dir, 'out', 'scenes', n + '.mp4'));
check('record：每個場景輸出影片與總覽圖', r.ok && videos.every((f) => fs.existsSync(f) && fs.statSync(f).size > 20000) && fs.existsSync(path.join(dir, 'out', 'review', '02-order.jpg')), r.text);
check('record：等待的地方有快轉（02-order 短於 26 秒）', /02-order 錄好了】(\d+\.\d) 秒/.test(r.text) && Number(RegExp.$1) < 26 && Number(RegExp.$1) > 12, r.text);
check('record：鏡頭移動夠流暢（沒有提醒會頓）', !r.text.includes('看起來會頓'), r.text);

r = run('build', dir);
check('build：沒確認過總覽圖會被擋下', !r.ok && r.text.includes('總覽圖'), r.text);
r = run('ok', dir, '02-order', '--seen=短');
check('ok：沒寫看到什麼會被擋下', !r.ok, r.text);
for (const name of ['01-title', '02-order', '03-why', '04-cards']) run('ok', dir, name, '--seen=自我測試：總覽圖裡有字幕、推近與黃框，畫面正常');
r = run('build', dir);
const out = fs.existsSync(path.join(dir, 'out')) ? fs.readdirSync(path.join(dir, 'out')).find((f) => f.endsWith('_demo.mp4')) : null;
check('build：串成一支 MP4', r.ok && !!out && fs.statSync(path.join(dir, 'out', out)).size > 200000, r.text);

fs.appendFileSync(path.join(dir, 'scenes', '03-why.js'), '\n// 改過\n');
r = run('build', dir);
check('build：場景改過之後要重錄才能串', !r.ok && r.text.includes('03-why'), r.text);

const failed = results.filter((pass) => !pass).length;
console.log(`\n${failed === 0 ? '全部通過' : `${failed} 項失敗`}。產物在 ${dir}`);
process.exit(failed === 0 ? 0 : 1);
