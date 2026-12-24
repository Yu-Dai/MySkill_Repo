#!/usr/bin/env node
'use strict';

/**
 * 自我測試：在這台電腦上把「錄影 → 草稿 → 影片」實際走一遍，確認環境可用。
 *   node tests/selftest.js
 * 先用 tests/fixture 的小網頁產生一段素材當作螢幕錄影，再配一份滑鼠紀錄做後製。
 * 不會測 record（那要人實際操作）。產物放在系統暫存資料夾。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const demo = path.join(root, 'scripts', 'demo.js');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-video-selftest-'));
const results = [];

const maybeSeen = [];
function run(...args) {
  const done = spawnSync(process.execPath, [demo, ...args], { encoding: 'utf8' });
  const result = { ok: done.status === 0, text: (done.stdout || '') + (done.stderr || '') };
  // post 列出「沒人操作、畫面自己變了」的地方時，先確認不回答會被擋下，再一律回答 no，後面的測試才走得下去
  const out = args[0] === 'post' && result.ok ? (args.find((a) => a.startsWith('--out=')) || '').slice(6) : '';
  if (out && fs.existsSync(out)) {
    const board = JSON.parse(fs.readFileSync(out, 'utf8'));
    if (Array.isArray(board._maybe) && board._maybe.length) {
      const blocked = spawnSync(process.execPath, [demo, 'arrange', out], { encoding: 'utf8' });
      const framesOk = board._maybe.every((m) => m.show === 'TODO' && m._cam && fs.existsSync(path.join(path.dirname(out), m._frames)));
      board._maybe.forEach((m) => { m.show = 'no'; });
      fs.writeFileSync(out, JSON.stringify(board, null, 2));
      let cleared = true;
      if (!board.scenes.some((scene) => 'part' in scene)) { const again = spawnSync(process.execPath, [demo, 'arrange', out], { encoding: 'utf8' }); cleared = again.status === 0 && !JSON.parse(fs.readFileSync(out, 'utf8'))._maybe; }
      maybeSeen.push(result.text.includes('_maybe') && framesOk && blocked.status !== 0 && (blocked.stdout + blocked.stderr).includes('show') && cleared);
    }
  }
  return result;
}
function record(name, ok, detail) { results.push({ name, ok }); console.log(`${ok ? '通過' : '失敗'}  ${name}${detail ? '\n      ' + String(detail).trim().split('\n').slice(-6).join('\n      ') : ''}`); }
const jsonl = (file, rows) => fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');

(async () => {
  // 素材：檔名刻意帶空白與中文，確認路徑處理沒問題
  const fixture = path.join(root, 'tests', 'fixture', 'storyboard.json');
  run('check', fixture);
  let step = run('render', fixture, '--confirmed', `--out=${path.join(out, '螢幕 錄影.mp4')}`);
  const produced = fs.readdirSync(out).find((name) => /^螢幕 錄影\.(mp4|webm)$/.test(name));
  record('準備素材：產生一段當作螢幕錄影的影片', step.ok && !!produced && fs.statSync(path.join(out, produced)).size > 50000, step.ok ? `輸出 ${produced}` : step.text);
  if (!produced) return finish();

  // record 分兩步：沒說明就不錄；--prepare 只印說明並記下計畫
  const raw = path.join(out, 'demo-raw.mp4');
  const bare = run('record', `--out=${raw}`);
  const prepared = spawnSync(process.execPath, [demo, 'record', '--prepare', `--out=${raw}`, '--points=新增項目;標記完成', '--mark-key=f8'], { encoding: 'utf8', env: { ...process.env, DEMO_VIDEO_SELFTEST: '1' } });
  const said = prepared.stdout || '';
  record('record：沒指定步驟時擋下；--prepare 印出小抄與按鍵、不錄影', !bare.ok && bare.text.includes('--prepare') && prepared.status === 0 && said.includes('第 2 段：標記完成') && said.includes('按 F8') && said.includes('Ctrl+Alt+F10') && said.includes('record --go') && fs.existsSync(raw.replace(/\.mp4$/, '.record.plan.json')) && !fs.existsSync(raw), prepared.status === 0 ? '' : bare.text + said + prepared.stderr);
  const footage = path.join(out, produced);
  const events = footage.replace(/\.[^.]+$/, '') + '.events.jsonl';
  const draft = path.join(out, 'draft.json');
  // 錄的是主螢幕左邊的第二個螢幕（2560x1440），所以螢幕座標的 x 是負的
  const meta = { type: 'meta', tool: 'record-screen', target: 'screen', region: { x: -2560, y: 0, width: 2560, height: 1440 } };

  // 還沒按結束：紀錄裡沒有 end
  jsonl(events, [meta, { type: 'down', t: 5.0, x: 600, y: 400 }]);
  step = run('post', `--video=${footage}`, `--out=${draft}`);
  record('post：錄影還沒結束時擋下', !step.ok && step.text.includes('錄影還沒結束') && !fs.existsSync(draft), step.text.includes('錄影還沒結束') ? '' : step.text);

  // 錄影程式被強制關掉：沒有 end，紀錄裡的 pid 也已經不存在
  jsonl(events, [{ ...meta, pid: 99999999 }, { type: 'down', t: 5.0, x: 600, y: 400 }]);
  step = run('post', `--video=${footage}`, `--out=${draft}`);
  record('post：錄影被中斷時擋下並說明怎麼重錄', !step.ok && step.text.includes('錄影被中斷') && step.text.includes('record.cmd'), step.text.includes('錄影被中斷') ? '' : step.text);

  // 錄完：紀錄的時鐘比影片早 1 秒開始（end 比影片長度多 1），螢幕是 2560x1440、影片是 1920x1080
  const duration = Number((/，([\d.]+) 秒；/.exec(run('post', `--video=${footage}`, '--events=' + writeEmpty(), `--out=${path.join(out, 'probe.json')}`).text) || [])[1]);
  jsonl(events, [meta, { type: 'down', t: 5.0, x: 640 - 2560, y: 480 }, { type: 'down', t: 6.0, x: 300, y: 300 }, { type: 'mark', t: 9.0 }, { type: 'down', t: 12.0, x: 1920 - 2560, y: 960 }, { type: 'end', t: duration + 1 }]);
  fs.writeFileSync(footage.replace(/\.[^.]+$/, '') + '.record.plan.json', JSON.stringify({ at: Date.now(), points: ['新增項目', '標記完成'], markKey: 'F9', window: false }));
  step = run('post', `--video=${footage}`, `--out=${draft}`, '--max=12');
  let board = null;
  try { board = JSON.parse(fs.readFileSync(draft, 'utf8')); } catch (err) { /* 下面會記為失敗 */ }
  const zoom = board && board.scenes[0].steps.find((s) => s.do === 'zoom');
  const tapAt = board && board.scenes[0].steps.findIndex((s) => s.do === 'tap');
  const before = board && board.scenes[0].steps[tapAt - 1];
  const taps = board ? board.scenes[0].steps.filter((s) => s.do === 'tap').length : 0; // 點在別的螢幕上的那一下不該算進來
  const sheetsOk = board && board.scenes.every((scene) => scene.seen === 'TODO' && fs.existsSync(path.join(out, scene._frames)));
  const tap = board && board.scenes[0].steps[tapAt];
  const aligned = !!tap && tap.at[0] === 480 && tap.at[1] === 360 && before && Math.abs(before.to - 4.0) < 0.05 && board.scenes.length === 2 && taps === 1 && sheetsOk && board.scenes[1]._point === '標記完成';
  record('post：只算錄到的那個螢幕上的點擊，換算位置與時間，每個場景輸出一張圖', step.ok && aligned, step.ok && aligned ? '' : step.text + JSON.stringify(board && board.scenes[0].steps));

  const cams = board && board._cams;
  record('post：量出每個操作造成的畫面變化，寫出鏡頭（_cams）與每個場景的操作紀錄（_log）', !!board && Array.isArray(cams) && cams.every((c) => c.to > c.from && c.scale >= 1.1) && Array.isArray(board._busy) && board.scenes.every((scene) => Array.isArray(scene._log) && scene._log.length > 0), JSON.stringify(cams));
  {
    // 鏡頭排程：打字期間不拉遠、兩次放大接得近時直接移過去、放大結束才拉遠、沒事的空檔快轉
    const { footageSteps } = require(path.join(root, 'scripts', 'lib', 'steps.js'));
    const steps = footageSteps(0, 30, [{ t: 5, x: 100, y: 100 }], { cams: [{ from: 4.2, to: 12, x: 120, y: 110, scale: 1.6 }, { from: 12.5, to: 15, x: 900, y: 500, scale: 1.3 }], busy: [[4.7, 10.5], [12.2, 13.5]] });
    const kinds = steps.map((s) => s.do), z1 = kinds.indexOf('zoom'), z2 = kinds.lastIndexOf('zoom'), un = kinds.indexOf('unzoom'), tapAt = kinds.indexOf('tap');
    const typing = steps.filter((s) => s.do === 'play' && s.from >= 4.7 && s.to <= 10.5);
    const ok = z1 >= 0 && z1 < tapAt && z2 > tapAt && un > z2 && kinds.filter((k) => k === 'unzoom').length === 1 && typing.every((s) => !s.rate) && steps.some((s) => s.do === 'play' && s.rate > 1 && s.from >= 15) && steps[z1].scale === 1.6 && steps[z2].at[0] === 900;
    record('鏡頭排程：照 _cams 推近與拉遠，忙的時候不快轉', ok, ok ? '' : JSON.stringify(steps));
  }
  if (maybeSeen.length) record('post：沒人操作卻自己變的地方列成 _maybe，沒回答時 arrange 擋下，回答後收掉', maybeSeen.every(Boolean), JSON.stringify(maybeSeen));

  {
    // 鎖定視窗錄的：錄的是整個螢幕加上視窗位置的紀錄，後製要裁成視窗，點擊的座標跟著換算
    const dir = path.join(out, 'win'); fs.mkdirSync(dir, { recursive: true });
    const clip = path.join(dir, 'w.mp4'); fs.copyFileSync(footage, clip);
    jsonl(path.join(dir, 'w.events.jsonl'), [{ type: 'meta', tool: 'record-screen', target: 'window', region: { x: 0, y: 0, width: 2560, height: 1440 } },
      { type: 'win', t: 1.0, x: 200, y: 100, w: 1200, h: 800 }, { type: 'down', t: 4.0, x: 800, y: 500 },
      { type: 'win', t: 7.0, x: 0, y: 0, w: 2400, h: 1200 }, { type: 'down', t: 9.0, x: 1200, y: 600 }, { type: 'end', t: duration + 1 }]);
    const made = run('post', `--video=${clip}`, `--out=${path.join(dir, 'd.json')}`, '--max=12');
    let d = null; try { d = JSON.parse(fs.readFileSync(path.join(dir, 'd.json'), 'utf8')); } catch (err) { /* 下面會記為失敗 */ }
    const c = d && d._clicks, near = (a, b) => Math.abs(a - b) <= 2;
    // 影片是 1920x1080（螢幕的 0.75 倍）：視窗先是 900x600 在 (150,75)，後來是 1800x900 在 (0,0)；畫面統一成 1800x900，小的那段等比放大 1.5 倍、左右各留 225
    const ok = made.ok && !!d && d.sources.footage.video === 'w.window.mp4' && fs.existsSync(path.join(dir, 'w.window.mp4')) && made.text.includes('1800x900') && c.length === 2 && near(c[0].x, 225 + (600 - 150) * 1.5) && near(c[0].y, (375 - 75) * 1.5) && near(c[1].x, 900) && near(c[1].y, 450);
    record('post：鎖定視窗錄的影片照視窗的位置裁切，視窗中途變大也跟著，點擊座標跟著換算', ok, ok ? '' : made.text + JSON.stringify(c));
  }

  step = run('frames', `--video=${footage}`, '--every=4', `--out=${path.join(out, 'frames.png')}`);
  record('frames：影片抽格', step.ok && fs.existsSync(path.join(out, 'frames.png')), step.ok ? '' : step.text);

  // 使用者忘了按換場：切成小段等模型判斷，arrange 併成場景；之後改 _range、_speed 再 arrange 會重排
  {
    const loose = path.join(out, 'loose.jsonl'), parts = path.join(out, 'parts.json');
    jsonl(loose, [meta, { type: 'down', t: 5.0, x: 640 - 2560, y: 480 }, { type: 'down', t: 12.0, x: 1920 - 2560, y: 960 }, { type: 'end', t: duration + 1 }]);
    step = run('post', `--video=${footage}`, `--events=${loose}`, `--out=${parts}`, '--max=12');
    let cut = null; try { cut = JSON.parse(fs.readFileSync(parts, 'utf8')); } catch (err) { /* 下面會記為失敗 */ }
    const pieces = cut ? cut.scenes.length : 0;
    const asked = step.ok && pieces >= 2 && cut.scenes.every((scene) => scene.part === 'TODO' && Array.isArray(scene._range)) && step.text.includes('arrange');
    const early = run('check', parts);
    let merged = null, retimed = null, arranged = { text: '' }, again = { text: '' };
    if (asked) {
      cut.scenes.forEach((scene, i) => { scene.seen = '畫面上是待辦清單'; scene.part = i === 0 ? 0 : i === 1 ? 1 : 2; });
      fs.writeFileSync(parts, JSON.stringify(cut, null, 2));
      arranged = run('arrange', parts);
      try { merged = JSON.parse(fs.readFileSync(parts, 'utf8')); } catch (err) { /* 下面會記為失敗 */ }
      if (arranged.ok && merged) {
        const first = merged.scenes[0];
        first._range = [first._range[0] + 0.5, first._range[1]]; first._speed = 2;
        fs.writeFileSync(parts, JSON.stringify(merged, null, 2));
        again = run('arrange', parts);
        try { retimed = JSON.parse(fs.readFileSync(parts, 'utf8')); } catch (err) { /* 下面會記為失敗 */ }
      }
    }
    const mergedOk = !!merged && merged.scenes.every((scene) => !('part' in scene) && scene.caption === 'TODO') && merged.scenes.length === Math.min(2, pieces - 1) && (merged._off || []).length === 1 && merged.scenes[0]._point === '新增項目';
    const plays = retimed ? retimed.scenes[0].steps.filter((s) => s.do === 'play') : [];
    const retimedOk = plays.length > 0 && Math.abs(plays[0].from - retimed.scenes[0]._range[0]) < 0.01 && plays.every((s) => s.rate >= 2);
    record('post：沒按換場時切成小段；arrange 併成場景、剪掉無關的；改 _range、_speed 後重排', asked && !early.ok && early.text.includes('arrange') && arranged.ok && mergedOk && again.ok && retimedOk, asked && mergedOk && retimedOk ? '' : step.text + early.text + arranged.text + again.text);
  }

  if (board) {
    const blocked = run('check', draft);
    // 只填字幕、沒填 seen：還是要擋下
    const filled = JSON.parse(fs.readFileSync(draft, 'utf8'));
    Object.assign(filled, { title: '測試', tagline: '' });
    filled.scenes.forEach((scene) => { scene.caption = '測試字幕'; });
    fs.writeFileSync(draft, JSON.stringify(filled, null, 2));
    const noSeen = run('check', draft);
    filled.scenes.forEach((scene) => { scene.seen = '畫面上是待辦清單，使用者新增了一個項目'; });
    fs.writeFileSync(draft, JSON.stringify(filled, null, 2));
    const passed = run('check', draft);
    record('check：留著 TODO 或沒寫 seen 時擋下，填好後通過', !blocked.ok && blocked.text.includes('TODO') && !noSeen.ok && noSeen.text.includes('seen') && passed.ok, passed.ok ? '' : passed.text);
    const table = passed.text.includes('【影片草稿】') && passed.text.includes('| 第 1 段 |') && passed.text.includes('測試字幕');
    const unconfirmed = run('render', draft, `--out=${path.join(out, 'final.mp4')}`);
    fs.writeFileSync(draft, JSON.stringify(filled, null, 2) + '\n'); // check 之後又改過
    const stale = run('render', draft, '--confirmed', `--out=${path.join(out, 'final.mp4')}`);
    record('check 印出給使用者看的草稿表；沒有 --confirmed、或 check 之後改過，render 擋下', table && !unconfirmed.ok && unconfirmed.text.includes('--confirmed') && !stale.ok && stale.text.includes('改過'), table ? unconfirmed.text + stale.text : passed.text);
    // 審片頁：另外啟動、讀得到草稿、在頁面上匯出、--result 回報
    filled.motion = 'fade';
    fs.writeFileSync(draft, JSON.stringify(filled, null, 2) + '\n');
    run('check', draft);
    const opened = run('review', draft, '--no-open', `--out=${path.join(out, 'reviewed.mp4')}`);
    const url = (/http:\/\/127\.0\.0\.1:\d+\//.exec(opened.text) || [])[0];
    let exported = false, reported = '';
    if (url) {
      try {
        const post = (route, body) => fetch(url + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        const loaded = await (await fetch(url + 'api/board')).json();
        const page = await (await fetch(url)).text();
        const shared = await (await fetch(url + 'steps.js')).text();
        loaded.board.scenes[0].caption = '審片頁改的字';
        await post('api/export', { board: loaded.board });
        for (let i = 0; i < 240; i++) { await new Promise((r) => setTimeout(r, 1000)); const job = await (await fetch(url + 'api/status')).json(); if (job.state !== 'running') { exported = job.state === 'done' && page.includes('匯出影片') && page.includes('id="tl"') && shared.includes('footageSteps'); break; } }
        reported = run('review', draft, '--result').text;
        await post('api/close', {});
      } catch (err) { reported = String(err.message); }
    }
    record('review：另外啟動審片頁，從頁面匯出影片，--result 回報結果', opened.ok && !!url && exported && reported.includes('已經在審片頁匯出') && fs.readFileSync(draft, 'utf8').includes('審片頁改的字'), opened.ok && exported ? reported : opened.text + reported);
    run('check', draft);
    step = run('render', draft, '--confirmed', `--out=${path.join(out, 'final.mp4')}`);
    record('render：輸出影片與總覽圖', step.ok && fs.readdirSync(out).some((name) => /^final\.(mp4|webm)$/.test(name)) && fs.existsSync(path.join(out, 'final-sheet.png')), step.ok ? '' : step.text);
  }
  finish();
})();

function writeEmpty() { const file = path.join(out, 'empty.jsonl'); jsonl(file, [{ type: 'meta' }]); return file; }
function finish() {
  const failed = results.filter((item) => !item.ok).length;
  console.log(`\n${failed === 0 ? '全部通過' : `有 ${failed} 項失敗`}。產物在 ${out}`);
  process.exit(failed === 0 ? 0 : 1);
}
