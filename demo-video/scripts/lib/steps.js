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

  /** 場景對應錄影的哪一段：優先用 _range，沒有就從 play 步驟推回來。 */
  function rangeOf(scene) {
    if (Array.isArray(scene._range) && scene._range.length === 2) return [Number(scene._range[0]), Number(scene._range[1])];
    const plays = (scene.steps || []).filter((s) => s.do === 'play' && s.from != null && s.to != null);
    return plays.length ? [Math.min(...plays.map((s) => s.from)), Math.max(...plays.map((s) => s.to))] : null;
  }
  const timeLabel = (range) => `${range[0].toFixed(1)}–${range[1].toFixed(1)} 秒`;

  return { footageSteps, rangeOf, timeLabel, round };
});
