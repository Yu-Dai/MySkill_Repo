/**
 * 依一段錄影的時間範圍與滑鼠點擊，排出這一段的播放步驟。
 * 後製指令（Node）和審片頁（瀏覽器）共用同一份，改了範圍或速度都用它重新產生。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(); else root.DemoSteps = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const round = (n) => Math.round(n * 100) / 100;

  /**
   * 點擊之前先推近到那個位置，沒有操作的長空檔用快轉帶過。
   * clicks 的座標已經換算成影片像素。speed 是整段的加速倍數，zoom 是推近的倍數。
   */
  function footageSteps(start, end, clicks, options) {
    if (options && Array.isArray(options.cams)) return cameraSteps(start, end, clicks, options);
    const speed = Math.max(1, Number(options && options.speed) || 1), scale = Number(options && options.zoom) || 1.5;
    const LEAD = 1.0, IDLE = 2.5, NEAR = 260;
    const steps = [];
    let cursor = start, focus = null;
    const play = (to, rate) => { const r = Math.min(16, rate * speed); if (to - cursor > 0.05) steps.push({ do: 'play', from: round(cursor), to: round(to), ...(r > 1 ? { rate: r } : {}) }); cursor = Math.max(cursor, to); };
    const fast = (to) => { const gap = to - cursor; play(to, gap > IDLE ? Math.min(8, Math.max(2, Math.round(gap / 1.2))) : 1); };
    for (const click of clicks.filter((c) => c.t >= start && c.t < end)) {
      fast(click.t - LEAD);
      if (!focus || Math.hypot(click.x - focus.x, click.y - focus.y) > NEAR) { steps.push({ do: 'zoom', at: [Math.round(click.x), Math.round(click.y)], scale, hold: 0 }); focus = click; }
      play(click.t, 1);
      steps.push({ do: 'tap', at: [Math.round(click.x), Math.round(click.y)], move: false });
    }
    if (focus && end - cursor > 1.5) { play(cursor + 1.5, 1); if (end - cursor > 0.3) steps.push({ do: 'unzoom' }); }
    fast(end);
    return steps;
  }

  /**
   * 照鏡頭區間排：cams 是 [{ from, to, x, y, scale }]（錄影的秒數與像素），沒列到的時間是全景。
   * busy 是使用者在忙的時間 [[from, to]]：其他超過 2.5 秒的空檔用快轉帶過。zoom 是整體的強弱（1.5 是原樣）。
   */
  function cameraSteps(start, end, clicks, options) {
    const speed = Math.max(1, Number(options.speed) || 1), factor = (Number(options.zoom) || 1.5) / 1.5, IDLE = 2.5;
    const busy = (options.busy || clicks.map((c) => [c.t - 1, c.t + 1.5])).map((b) => [Math.max(start, b[0]), Math.min(end, b[1])]).filter((b) => b[1] > b[0]).sort((a, b) => a[0] - b[0]);
    const cams = options.cams.map((c) => ({ ...c, from: Math.max(start, c.from), to: Math.min(end, c.to) })).filter((c) => c.to - c.from >= 0.6).sort((a, b) => a.from - b.from);
    const steps = [];
    let cursor = start;
    const piece = (to, rate) => {
      const r = Math.min(16, rate * speed), last = steps[steps.length - 1];
      if (to - cursor > 0.05) { if (last && last.do === 'play' && (last.rate || 1) === r && Math.abs(last.to - cursor) < 0.02) last.to = round(to); else steps.push({ do: 'play', from: round(cursor), to: round(to), ...(r > 1 ? { rate: r } : {}) }); }
      cursor = Math.max(cursor, to);
    };
    // 播到 to：中間沒人在忙、又夠長的空檔快轉（頭尾各留半秒正常速度）
    const go = (to) => {
      for (const b of busy) { if (b[1] <= cursor || b[0] >= to) continue; idle(Math.min(to, b[0])); piece(Math.min(to, b[1]), 1); }
      idle(to);
    };
    const idle = (to) => { const gap = to - cursor; if (gap > IDLE) { piece(cursor + 0.5, 1); piece(to - 0.5, Math.min(8, Math.max(2, Math.round(gap / 1.2)))); } piece(to, 1); };
    // 時間點：推近、拉遠、點擊，照時間排
    const marks = [];
    // 下一次放大在 PAN 秒內就開始時不先拉遠：鏡頭維持放大，直接平移過去（不然畫面會一直放大又縮小）。
    // 平移時兩邊的倍數也不要差太多
    const PAN = 4;
    cams.forEach((c, i) => {
      const prev = cams[i - 1], next = cams[i + 1];
      if (prev && c.from - prev.to <= PAN) c.scale = Math.min(prev.scale + 0.15, Math.max(prev.scale - 0.15, c.scale));
      marks.push({ t: c.from, zoom: c });
      if (!next || next.from - c.to > PAN) marks.push({ t: c.to, unzoom: true });
    });
    for (const c of clicks) if (c.t >= start && c.t < end) marks.push({ t: c.t, tap: c });
    marks.sort((a, b) => a.t - b.t);
    for (const m of marks) {
      go(m.t);
      if (m.zoom) steps.push({ do: 'zoom', at: [Math.round(m.zoom.x), Math.round(m.zoom.y)], scale: round(Math.min(2.4, Math.max(1.1, (Number(m.zoom.scale) || 1.5) * factor))), hold: 0 });
      else if (m.unzoom) { if (end - m.t > 0.3) steps.push({ do: 'unzoom' }); }
      else steps.push({ do: 'tap', at: [Math.round(m.tap.x), Math.round(m.tap.y)], move: false });
    }
    go(end);
    return steps;
  }

  /** 場景對應錄影的哪一段：優先用 _range，沒有就從 play 步驟推回來。 */
  function rangeOf(scene) {
    if (Array.isArray(scene._range) && scene._range.length === 2) return [Number(scene._range[0]), Number(scene._range[1])];
    const plays = (scene.steps || []).filter((s) => s.do === 'play' && s.from != null && s.to != null);
    return plays.length ? [Math.min(...plays.map((s) => s.from)), Math.max(...plays.map((s) => s.to))] : null;
  }
  const timeLabel = (range) => `${range[0].toFixed(1)}–${range[1].toFixed(1)} 秒`;

  return { footageSteps, rangeOf, timeLabel, round };
});
