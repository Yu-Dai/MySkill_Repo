#!/usr/bin/env node
'use strict';

/**
 * 自我測試：在這台電腦上把每條路都走一遍，確認環境可用。
 *   node tests/selftest.js
 * 會用內附範例實際錄一支短片，再拿那支短片測試錄影後製。產物放在系統暫存資料夾。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const manual = require('../scripts/lib/manual');

const root = path.resolve(__dirname, '..');
const demo = path.join(root, 'scripts', 'demo.js');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-video-selftest-'));
const results = [];

function run(...args) {
  const done = spawnSync(process.execPath, [demo, ...args], { encoding: 'utf8' });
  return { ok: done.status === 0, text: (done.stdout || '') + (done.stderr || '') };
}
function record(name, ok, detail) { results.push({ name, ok }); console.log(`${ok ? '通過' : '失敗'}  ${name}${detail ? '\n      ' + String(detail).trim().split('\n').slice(-6).join('\n      ') : ''}`); }
const fillTodos = (file) => fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/TODO[^"]*/g, '測試字幕'));

(async () => {
  const example = path.join(root, 'example', 'storyboard.json');

  let step = run('probe', example);
  record('probe：列出範例頁面的元素', step.ok && step.text.includes('#new-item'), step.ok ? '' : step.text);

  step = run('check', example);
  record('check：快轉走一遍範例', step.ok && step.text.includes('檢查通過'), step.ok ? '' : step.text);

  // 寫錯的 selector 要被擋下，並列出可用的元素
  const broken = path.join(out, 'broken.json');
  const board = JSON.parse(fs.readFileSync(example, 'utf8'));
  board.serve.root = path.join(root, 'example', 'site');
  board.scenes[0].steps[0].target = '#no-such-element';
  fs.writeFileSync(broken, JSON.stringify(board));
  step = run('check', broken);
  record('check：selector 寫錯時擋下並列出可用元素', !step.ok && step.text.includes('下一步') && step.text.includes('#new-item'), step.text.includes('下一步') ? '' : step.text);

  const video = path.join(out, 'example.mp4');
  step = run('render', example, `--out=${video}`);
  const produced = fs.readdirSync(out).find((name) => name.startsWith('example.') && /\.(mp4|webm)$/.test(name));
  record('render：錄製範例影片', step.ok && !!produced && fs.statSync(path.join(out, produced)).size > 50000 && fs.existsSync(path.join(out, 'example-sheet.png')), step.ok ? `輸出 ${produced}` : step.text);

  // 網頁側錄：用程式代替人操作一遍
  try {
    const scenes = await manual.recordPage({
      serve: { root: path.join(root, 'example', 'site') }, dir: out, url: '/index.html', size: [640, 620], sourceId: 'app',
      drive: async (page) => {
        await page.click('#new-item'); await page.keyboard.type('買牛奶'); await page.keyboard.press('Enter');
        await page.keyboard.press('F9');
        await page.click('#tab-open');
        await page.waitForTimeout(200);
      },
    });
    const first = scenes[0] && scenes[0].steps[0];
    const ok = scenes.length === 2 && first.do === 'type' && first.text === '買牛奶' && first.enter === true && scenes[1].steps[0].target === '#tab-open';
    record('capture：側錄網頁操作並整理成步驟', ok, ok ? '' : JSON.stringify(scenes));
    if (ok) {
      const draft = path.join(out, 'captured.json');
      fs.writeFileSync(draft, JSON.stringify({ title: '測試', serve: { root: path.join(root, 'example', 'site') }, sources: { app: { page: '/index.html', size: [640, 620] } }, scenes }));
      const blocked = run('check', draft);
      fillTodos(draft);
      const passed = run('check', draft);
      record('capture：草稿留著 TODO 時擋下，填好後通過', !blocked.ok && passed.ok, passed.ok ? '' : passed.text);
    }
  } catch (err) { record('capture：側錄網頁操作並整理成步驟', false, err.what || err.message); }

  // 錄影後製：拿剛剛錄好的影片當素材，配一份假的滑鼠紀錄
  if (produced) {
    const footage = path.join(out, produced);
    const events = path.join(out, 'events.jsonl');
    fs.writeFileSync(events, [{ type: 'meta', width: 1920, height: 1080 }, { type: 'down', t: 4.0, x: 500, y: 300 }, { type: 'mark', t: 8.0 }, { type: 'down', t: 11.0, x: 1400, y: 700 }].map((row) => JSON.stringify(row)).join('\n'));
    const draft = path.join(out, 'footage.json');
    step = run('post', `--video=${footage}`, `--events=${events}`, `--out=${draft}`, '--max=12');
    record('post：依滑鼠紀錄排出推近與快轉', step.ok && fs.existsSync(draft) && JSON.parse(fs.readFileSync(draft, 'utf8')).scenes.length === 2, step.ok ? '' : step.text);
    step = run('frames', `--video=${footage}`, '--every=4', `--out=${path.join(out, 'frames.png')}`);
    record('frames：影片抽格', step.ok && fs.existsSync(path.join(out, 'frames.png')), step.ok ? '' : step.text);
    if (fs.existsSync(draft)) {
      fillTodos(draft);
      step = run('render', draft, `--out=${path.join(out, 'footage-demo.mp4')}`);
      record('render：錄影素材的後製輸出', step.ok && fs.readdirSync(out).some((name) => name.startsWith('footage-demo.')), step.ok ? '' : step.text);
    }
  }

  const failed = results.filter((item) => !item.ok).length;
  console.log(`\n${failed === 0 ? '全部通過' : `有 ${failed} 項失敗`}。產物在 ${out}`);
  process.exit(failed === 0 ? 0 : 1);
})();
