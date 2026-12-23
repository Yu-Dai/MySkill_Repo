'use strict';

/**
 * 從錄影和事件紀錄找出「使用者做了什麼、畫面哪裡跟著變」，再決定鏡頭什麼時候推近到哪裡。
 * 不看是什麼軟體，只用三種訊號：輸入事件（點擊、按鍵、快捷鍵）、畫面哪些格子在變、什麼時候靜下來。
 */

const { spawnSync } = require('child_process');

const GW = 320, GH = 180, FPS = 5, CELL = 10, COLS = GW / CELL, ROWS = GH / CELL;
const round = (n) => Math.round(n * 100) / 100;

/**
 * 每 0.2 秒比一次畫面，回傳每個時間點「有變的格子」。畫面切成 32x18 格。
 * moves 是滑鼠位置的紀錄（影片座標）：游標自己的移動不算畫面變化。
 * inputTimes 是所有輸入事件的時間：用來找出「沒人操作時也一直在動」的區塊（即時圖表、影片、動畫），那些不算變化。
 */
function changeMap(video, ffmpegBin, moves, size, inputTimes) {
  const run = spawnSync(ffmpegBin, ['-loglevel', 'error', '-i', video, '-vf', `fps=${FPS},scale=${GW}:${GH},format=gray`, '-f', 'rawvideo', '-'], { maxBuffer: 1 << 30 });
  if (run.status !== 0 || !run.stdout || run.stdout.length < GW * GH * 2) return [];
  const raw = run.stdout, count = Math.floor(raw.length / (GW * GH));
  const sx = size.width / GW, sy = size.height / GH;
  let m0 = 0;
  const changes = [];
  for (let i = 1; i < count; i++) {
    const t = i / FPS, a = (i - 1) * GW * GH, b = i * GW * GH, cells = [];
    while (m0 < moves.length && moves[m0].t < t - 0.45) m0++;
    const near = []; for (let k = m0; k < moves.length && moves[k].t <= t + 0.05; k++) near.push(moves[k]);
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
      let sum = 0;
      for (let y = 0; y < CELL; y++) { const row = (r * CELL + y) * GW + c * CELL; for (let x = 0; x < CELL; x++) sum += Math.abs(raw[a + row + x] - raw[b + row + x]); }
      if (sum / (CELL * CELL) <= 3) continue;
      const cx = (c + 0.5) * CELL * sx, cy = (r + 0.5) * CELL * sy;
      if (near.some((m) => Math.abs(cx - m.x - 6) < 1.1 * CELL * sx && Math.abs(cy - m.y - 10) < 1.3 * CELL * sy)) continue; // 游標
      cells.push([c, r]);
    }
    if (cells.length) changes.push({ t, cells });
  }
  // 一直在動的區塊：在「前 2.5 秒沒有任何輸入」的時間裡，有四成以上的時候都在變的格子；旁邊偶爾跟著變的格子也算
  const times = (inputTimes || []).slice().sort((a, b) => a - b);
  const quiet = (t) => !times.some((x) => x > t - 2.5 && x < t + 0.3);
  let quietTotal = 0; for (let i = 1; i < count; i++) if (quiet(i / FPS)) quietTotal++;
  const seen = new Map();
  for (const ch of changes) if (quiet(ch.t)) for (const c of ch.cells) { const k = c[0] + ',' + c[1]; seen.set(k, (seen.get(k) || 0) + 1); }
  const ambient = new Set();
  if (quietTotal >= 10) {
    for (const [k, n] of seen) if (n >= Math.max(8, 0.4 * quietTotal)) ambient.add(k);
    for (let pass = 0; pass < 2 && ambient.size; pass++) for (const [k, n] of seen) {
      if (ambient.has(k) || n < Math.max(3, 0.1 * quietTotal)) continue;
      const [c, r] = k.split(',').map(Number);
      if ([[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]].some(([dx, dy]) => ambient.has((c + dx) + ',' + (r + dy)))) ambient.add(k);
    }
  }
  if (!ambient.size) return changes;
  return changes.map((ch) => ({ t: ch.t, cells: ch.cells.filter((c) => !ambient.has(c[0] + ',' + c[1])) })).filter((ch) => ch.cells.length);
}

/** 主要的變化區塊：相連的格子群，零星的小點不算。回傳 [x0, y0, x1, y1]（影片像素）或 null。 */
function mainBox(cells, size) {
  const key = (c) => c[0] + ',' + c[1];
  const set = new Map(cells.map((c) => [key(c), c])), seen = new Set(), groups = [];
  for (const c of set.values()) {
    if (seen.has(key(c))) continue;
    const group = [], queue = [c]; seen.add(key(c));
    while (queue.length) { const a = queue.pop(); group.push(a); for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) { const k = (a[0] + dx) + ',' + (a[1] + dy); if (set.has(k) && !seen.has(k)) { seen.add(k); queue.push(set.get(k)); } } }
    groups.push(group);
  }
  const kept = groups.filter((g) => g.length >= Math.max(2, 0.15 * set.size)).flat();
  if (!kept.length) return null;
  const xs = kept.map((c) => c[0]), ys = kept.map((c) => c[1]), sx = size.width / GW, sy = size.height / GH;
  return [Math.min(...xs) * CELL * sx, Math.min(...ys) * CELL * sy, (Math.max(...xs) + 1) * CELL * sx, (Math.max(...ys) + 1) * CELL * sy].map(Math.round);
}
const fillOf = (cells) => new Set(cells.map((c) => c.join())).size / (COLS * ROWS);

/**
 * 把輸入事件和它造成的畫面變化配成「動作」。
 *   kind：click（點擊，可能接著打字）、type（沒有先點就打字）、hotkey（快捷鍵）、auto（沒人操作，畫面自己變）
 *   t / end：輸入開始與結束；settle：畫面靜下來的時間；box：變化的範圍；fill：變化佔整個畫面多少（0–1）
 */
function buildActions({ clicks, keys, changes, size, duration }) {
  const events = [...clicks.map((c) => ({ ...c, type: 'down' })), ...keys.map((k) => ({ ...k, type: 'key' }))].sort((a, b) => a.t - b.t);
  const inputs = [];
  for (const e of events) {
    const last = inputs[inputs.length - 1];
    // 連續打字（間隔不到 1.5 秒）併成一串；接在點擊後面就算同一個動作
    if (e.type === 'key' && !e.combo && last && last.kind !== 'hotkey' && e.t - last.end < 1.5) { last.end = e.t; last.keys = (last.keys || 0) + 1; continue; }
    inputs.push(e.type === 'down' ? { kind: 'click', t: e.t, end: e.t2 || e.t, x: e.x, y: e.y, ...(e.t2 ? { x2: e.x2, y2: e.y2 } : {}) } : e.combo ? { kind: 'hotkey', t: e.t, end: e.t, combo: e.combo } : { kind: 'type', t: e.t, end: e.t, keys: 1 });
  }
  const used = new Set(), actions = [];
  inputs.forEach((input, n) => {
    const limit = inputs[n + 1] ? inputs[n + 1].t - 0.3 : Infinity;
    let cells = [], last = null;
    for (let i = 0; i < changes.length; i++) {
      const ch = changes[i];
      if (ch.t <= input.t - 0.4 || ch.t >= limit) continue;
      if (ch.t > (last == null ? input.end + 1.2 : Math.max(last, input.end) + 0.6)) break; // 輸入之後 1.2 秒內開始、之後連續在變的，都算它造成的
      if (ch.t <= input.end + 2) cells = cells.concat(ch.cells); // 範圍只看頭 2 秒：之後還在動的（影片、動畫）不算這次操作的結果
      last = ch.t; used.add(i);
    }
    const box = mainBox(cells, size);
    actions.push({ ...input, settle: last == null || !box ? input.end : Math.max(input.end, last), box, fill: box ? fillOf(cells) : 0 });
  });
  // 沒有輸入卻自己變的：通知、載入完成、動畫
  let run = null;
  const flush = () => { if (run) { const box = mainBox(run.cells, size); if (box) actions.push({ kind: 'auto', t: run.from, end: run.from, settle: run.to, box, fill: fillOf(run.cells) }); } run = null; };
  changes.forEach((ch, i) => {
    if (used.has(i)) return flush();
    if (run && ch.t - run.to > 0.6) flush();
    if (!run) run = { from: ch.t, to: ch.t, cells: [] };
    run.to = ch.t; run.cells = run.cells.concat(ch.cells);
  });
  flush();
  actions.sort((a, b) => a.t - b.t);
  // 點了之後過幾秒才出現、又在點擊附近的變化（沒有進度顯示的等待）：算這次點擊的結果
  for (let i = 0; i + 1 < actions.length; i++) {
    const a = actions[i], b = actions[i + 1];
    if (a.kind !== 'click' || a.box || b.kind !== 'auto' || !b.box || b.fill >= 0.45 || b.t - a.end > 8) continue;
    if (Math.hypot((b.box[0] + b.box[2]) / 2 - a.x, (b.box[1] + b.box[3]) / 2 - a.y) > 0.25 * size.width) continue;
    a.box = b.box; a.fill = b.fill; a.settle = b.settle; a.late = b.t - a.end; actions.splice(i + 1, 1);
  }
  return actions.sort((a, b) => a.t - b.t).map((a) => ({ ...a, t: round(Math.max(0, a.t)), end: round(a.end), settle: round(Math.min(duration, a.settle)), fill: Math.round(a.fill * 1000) / 1000 }));
}

/**
 * 依動作決定鏡頭。回傳推近的區間 [{ from, to, x, y, scale }]，沒列到的時間是全景。
 *   - 幾乎整個畫面都變（跳出視窗、換頁）→ 全景
 *   - 其他 → 推近到「點擊位置＋變化範圍」，倍數看範圍大小；輸入還在進行、畫面還在變就不拉遠
 *   - 點了但量不到變化 → 對著點擊的位置推近（和舊版一樣）
 *   - 沒人操作的變化 → 離上一次點擊近才當成那次操作的結果，否則不理
 */
function planCams(actions, size, duration) {
  const LEAD = 0.8, STAY = 1.5, cams = [];
  let lastClick = null;
  for (const a of actions) {
    if (a.kind === 'click') lastClick = a;
    if (a.box && a.fill >= 0.45) continue;
    if (!a.box && a.kind !== 'click') continue;
    // 點了但量不到變化（變化太小或太慢）：照舊對著點擊的位置輕輕推近
    let [x0, y0, x1, y1] = a.box || [a.x - 0.3 * size.width, a.y - 0.3 * size.height, a.x + 0.3 * size.width, a.y + 0.3 * size.height];
    if (a.kind === 'auto') {
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
      if (a.fill < 0.008 || !lastClick || a.t - lastClick.t > 8 || Math.hypot(cx - lastClick.x, cy - lastClick.y) > 0.2 * size.width) continue;
    }
    if (a.x2 != null) { x0 = Math.min(x0, a.x2 - 0.05 * size.width); x1 = Math.max(x1, a.x2 + 0.05 * size.width); y0 = Math.min(y0, a.y2 - 0.06 * size.height); y1 = Math.max(y1, a.y2 + 0.06 * size.height); } // 拖曳：起點和終點都要在畫面裡
    if (a.x != null) { x0 = Math.min(x0, a.x - 0.05 * size.width); x1 = Math.max(x1, a.x + 0.05 * size.width); y0 = Math.min(y0, a.y - 0.06 * size.height); y1 = Math.max(y1, a.y + 0.06 * size.height); }
    let fit = 0.9 * Math.min(size.width / (x1 - x0), size.height / (y1 - y0)), from = a.t - LEAD;
    if (fit < 1.15 && a.box && a.x != null) {
      // 點擊和結果離得遠，框不進同一個鏡頭：點的那一下用全景，點完把鏡頭帶到結果
      [x0, y0, x1, y1] = a.box; fit = 0.9 * Math.min(size.width / (x1 - x0), size.height / (y1 - y0)); from = a.end + 0.3;
    }
    if (fit < 1.15) continue; // 範圍太大，推近也沒差
    const cam = { from: round(Math.max(0, from)), to: round(Math.min(duration, Math.max(a.end, a.settle) + STAY)), x: Math.round((x0 + x1) / 2), y: Math.round((y0 + y1) / 2), scale: round(Math.min(1.8, Math.max(1.2, fit))) };
    const prev = cams[cams.length - 1];
    if (prev && cam.from - prev.to < 3 && Math.hypot(cam.x - prev.x, cam.y - prev.y) < 0.12 * size.width) { prev.to = cam.to; continue; } // 位置差不多、隔沒多久：併成一次，中間不拉遠
    if (prev && cam.from - prev.to < 0.6) { // 兩次推近接在一起：前一個讓位
      prev.to = round(Math.min(prev.to, cam.from));
      if (prev.to - prev.from < 0.6) cams.pop();
    }
    cams.push(cam);
  }
  return cams;
}

/**
 * 規則拿不準的地方：沒有人操作、畫面卻有一塊自己變了（跳出通知、結果算出來、動畫）。
 * 該不該讓觀眾看清楚要看內容，所以列出來讓人（或模型）看圖決定。最多 4 個。
 */
function maybeCams(actions, cams, size, duration) {
  const list = [];
  for (const a of actions) {
    if (a.kind !== 'auto' || !a.box || a.fill < 0.012 || a.fill >= 0.45) continue;
    if (cams.some((c) => a.t >= c.from - 0.3 && a.t <= c.to + 0.3)) continue;
    const [x0, y0, x1, y1] = a.box, fit = 0.9 * Math.min(size.width / (x1 - x0), size.height / (y1 - y0));
    if (fit < 1.15) continue;
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const where = (cx < size.width / 3 ? '左' : cx > size.width * 2 / 3 ? '右' : '') + (cy < size.height / 3 ? '上' : cy > size.height * 2 / 3 ? '下' : '');
    if (list.some((m) => a.t - m.t < 10 && Math.abs(m.cam.x - cx) < 0.08 * size.width && Math.abs(m.cam.y - cy) < 0.08 * size.height)) continue; // 同一塊地方出現後又消失：只問出現的那一次
    list.push({ t: a.t, settle: a.settle, fill: a.fill, where: where ? `畫面的${where}${where.length === 1 ? '邊' : '角'}` : '畫面中間', cam: { from: round(Math.max(0, a.t - 0.5)), to: round(Math.min(duration, a.settle + 2)), x: Math.round(cx), y: Math.round(cy), scale: round(Math.min(1.8, Math.max(1.2, fit))) } });
  }
  return list.sort((a, b) => b.fill - a.fill).slice(0, 4).sort((a, b) => a.t - b.t);
}

/** 使用者在忙的時間（輸入到畫面靜下來）：這些時間不快轉，切點也不落在裡面。 */
const busyOf = (actions) => actions.filter((a) => a.kind !== 'auto' || a.fill >= 0.008).map((a) => [round(Math.max(0, a.t - 0.3)), round(Math.max(a.end, a.settle) + 0.8)]);

/** 給模型看的一行說明。 */
function describe(a, size) {
  const where = a.box ? (a.fill >= 0.45 ? '幾乎整個畫面都變了' : `畫面有一塊變了（佔整個畫面約 ${Math.max(1, Math.round(a.fill * 100))}%）`) : '畫面沒有變化';
  const what = a.kind === 'click' && a.x2 != null ? '按住滑鼠拖曳' : a.kind === 'click' ? `點了一下滑鼠${a.keys ? `，接著打字（${a.keys} 個鍵）` : ''}` : a.kind === 'type' ? `打字（${a.keys} 個鍵）` : a.kind === 'hotkey' ? `按了快捷鍵 ${a.combo}` : '沒有人操作';
  if (a.late) return `${a.t.toFixed(1)} 秒：${what} → 過了 ${a.late.toFixed(1)} 秒，點擊附近有一塊變了`;
  return `${a.t.toFixed(1)} 秒：${what} → ${where}${a.box && a.settle - a.end > 2.5 ? `，過了 ${(a.settle - a.end).toFixed(1)} 秒才靜下來` : ''}`;
}

module.exports = { changeMap, buildActions, planCams, maybeCams, busyOf, describe };
