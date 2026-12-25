/* 攝影棚的控制：錄影引擎用 page.evaluate 呼叫 window.stage 的方法。座標有兩種：畫面座標（1920x1080）與桌面座標（1600x900，鏡頭放大前）。 */
(() => {
  const DESK = { w: 1600, h: 900, scale: 1.2, taskbar: 44 };
  const $ = (id) => document.getElementById(id);
  const cam = $('cam'), windows = $('windows'), cursor = $('cursor');
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  /** 文字裡用 *星號* 包起來的部分會上強調色。 */
  const fmt = (s) => esc(s).replace(/\*([^*]+)\*/g, '<em>$1</em>');
  let camNow = { x: 0, y: 0, s: DESK.scale };
  let z = 10, brand = { name: '', logo: '' };
  const logoDot = () => (brand.logo ? `<span class="logo-dot img"><img src="${brand.logo}"></span>` : `<span class="logo-dot">${esc([...(brand.name || '•')][0])}</span>`);

  const api = {
    DESK, fmt, esc,
    init(cfg) {
      brand = { name: cfg.name || '', logo: cfg.logo || '' };
      document.body.classList.toggle('plain', cfg.desktop === false);
      if (cfg.accent) document.documentElement.style.setProperty('--hl', cfg.accent);
      document.querySelector('.tray-app').innerHTML = logoDot();
      document.querySelector('.tb-clock').innerHTML = esc(cfg.clock || '10:24') + '<br>' + esc(cfg.date || '');
      $('chip-logo').innerHTML = brand.logo ? logoDot() : '';
      $('chip-name').textContent = brand.name;
    },
    brand: () => brand,
    logoDot,
    /** 建立視窗（先不顯示）。def：{ url, x, y, w, h, title, style: app|browser|none, round }，位置與大小是桌面座標。 */
    winMake(name, def) {
      if ($('w-' + name)) $('w-' + name).remove();
      const style = def.style || 'app';
      const bar = style === 'app' ? 34 : style === 'browser' ? 40 : 0;
      const availH = DESK.h - (document.body.classList.contains('plain') ? 0 : DESK.taskbar);
      const w = Math.min(def.w || 1180, DESK.w), h = Math.min(def.h || 720, availH - bar);
      const x = def.x != null ? def.x : Math.round((DESK.w - w) / 2), y = def.y != null ? def.y : Math.max(0, Math.min(Math.max(Math.round((availH - h - bar) / 2), 84), availH - h - bar - 12)); // 上方留位置給左上角的標籤
      const el = document.createElement('div');
      el.className = 'win ' + style + (def.round ? ' round' : '');
      el.id = 'w-' + name;
      Object.assign(el.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + bar + 'px' });
      if (def.round) el.style.borderRadius = def.round + 'px';
      if (style === 'app') el.innerHTML = `<div class="bar">${logoDot()}<span class="bar-title">${esc(def.title || brand.name)}</span><span class="bar-btns"><i>&#x2013;</i><i>&#x25A1;</i><i>&#x2715;</i></span></div>`;
      if (style === 'browser') el.innerHTML = `<div class="bar"><span class="bar-dots"><i></i><i></i><i></i></span><span class="bar-url">${esc(def.title || def.url)}</span></div>`;
      const frame = document.createElement('iframe');
      frame.name = 'studio-' + name; frame.src = def.url; frame.style.height = h + 'px';
      el.appendChild(frame); windows.appendChild(el);
    },
    winShow(name) { const el = $('w-' + name); el.style.zIndex = ++z; void el.offsetWidth; el.classList.add('on'); },
    winHide(name) { const el = $('w-' + name); if (el) el.classList.remove('on'); },
    winRemove(name) { const el = $('w-' + name); if (el) el.remove(); },
    winRect(name) { const r = $('w-' + name).getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; },
    /** 鏡頭：以桌面座標 (cx, cy) 為中心放大 s 倍；cx 給 null 就回到全景。 */
    cam(cx, cy, s = 1, ms = 900) {
      if (cx == null) { cx = DESK.w / 2; cy = DESK.h / 2; s = 1; }
      const S = DESK.scale * s;
      let x = 960 - cx * S, y = 540 - cy * S;
      x = Math.min(0, Math.max(1920 - DESK.w * S, x)); y = Math.min(0, Math.max(1080 - DESK.h * S, y));
      camNow = { x, y, s: S };
      cam.style.transition = `transform ${ms}ms cubic-bezier(.45,.05,.2,1), opacity .5s`;
      cam.style.transform = `translate(${x}px, ${y}px) scale(${S})`;
    },
    camState: () => ({ ...camNow, zoom: camNow.s / DESK.scale }),
    /** 畫面座標 → 桌面座標。 */
    toDesk: (sx, sy) => [(sx - camNow.x) / camNow.s, (sy - camNow.y) / camNow.s],
    cursorTo(sx, sy, ms = 650) {
      const [x, y] = api.toDesk(sx, sy);
      cursor.style.transition = `left ${ms}ms cubic-bezier(.3,.1,.2,1), top ${ms}ms cubic-bezier(.3,.1,.2,1), opacity .3s`;
      cursor.style.opacity = 1; cursor.style.left = x + 'px'; cursor.style.top = y + 'px';
    },
    cursorHide() { cursor.style.opacity = 0; },
    ripple() {
      const r = document.createElement('div'); r.className = 'ripple'; r.style.left = cursor.style.left; r.style.top = cursor.style.top;
      $('desk').appendChild(r); setTimeout(() => r.remove(), 700);
    },
    /** 字幕。pos：''（下方）、top、left、right。 */
    caption(main, sub = '', pos = '') {
      const cap = $('cap');
      if (!main) { cap.classList.remove('on'); return; }
      const wasOn = cap.classList.contains('on');
      cap.classList.remove('on');
      setTimeout(() => { $('cap-main').innerHTML = fmt(main); $('cap-sub').innerHTML = fmt(sub); $('cap-sub').style.display = sub ? '' : 'none'; cap.classList.remove('left', 'top', 'right'); if (pos) cap.classList.add(pos); void cap.offsetWidth; cap.classList.add('on'); }, wasOn ? 260 : 0);
    },
    captionMove(pos) { const cap = $('cap'); cap.classList.remove('left', 'top', 'right'); if (pos) cap.classList.add(pos); },
    /** 字幕最後會停在哪裡（畫面座標）。字幕沒顯示時回傳 null。 */
    captionRect() {
      const cap = $('cap'); if (!cap.classList.contains('on') && !$('cap-main').textContent) return null;
      const w = cap.offsetWidth, h = cap.offsetHeight;
      if (cap.classList.contains('left')) return { x: 90, y: 540 - h / 2, width: w, height: h, pos: 'left' };
      if (cap.classList.contains('right')) return { x: 1830 - w, y: 540 - h / 2, width: w, height: h, pos: 'right' };
      if (cap.classList.contains('top')) return { x: 960 - w / 2, y: 120, width: w, height: h, pos: 'top' };
      return { x: 960 - w / 2, y: 1080 - 54 - h, width: w, height: h, pos: '' };
    },
    captionFits() { const m = $('cap-main'), s = $('cap-sub'); return { main: m.scrollWidth <= 1620, sub: s.scrollWidth <= 1620 }; },
    chip(text) { $('chip-text').textContent = text || ''; $('chip').classList.toggle('on', !!text); },
    ff(on) { $('ff').classList.toggle('on', !!on); },
    keys(list, ms = 1700) { const k = $('keys'); k.innerHTML = list.map((t) => `<kbd>${esc(t)}</kbd>`).join('<span>+</span>'); k.classList.add('on'); setTimeout(() => k.classList.remove('on'), ms); },
    /** 黃色標註框。rect 是畫面座標。 */
    markAdd(rect, pad = 8) {
      const [x, y] = api.toDesk(rect.x, rect.y), s = camNow.s;
      const el = document.createElement('div'); el.className = 'mk';
      Object.assign(el.style, { left: x - pad + 'px', top: y - pad + 'px', width: rect.width / s + pad * 2 + 'px', height: rect.height / s + pad * 2 + 'px' });
      $('marks').appendChild(el); void el.offsetWidth; el.classList.add('on');
    },
    markClear() { for (const el of [...$('marks').children]) { el.classList.remove('on'); setTimeout(() => el.remove(), 350); } },
    desk(on) { cam.classList.toggle('off', !on); },
    /** 全螢幕說明卡。回傳動畫播完需要的秒數。type 給 null 就收起來。 */
    card(type, data) {
      const host = $('cards');
      for (const el of host.querySelectorAll('.card.on')) { el.classList.remove('on'); setTimeout(() => el.remove(), 700); }
      if (!type) return 0;
      const made = window.cards.render(type, data || {});
      const el = document.createElement('section'); el.className = 'card'; el.innerHTML = made.html;
      host.appendChild(el); void el.offsetWidth; el.classList.add('on');
      return made.seconds;
    },
    /** 說明卡有沒有東西超出畫面。 */
    cardOverflow() {
      const el = document.querySelector('#cards .card.on'); if (!el) return [];
      const out = [];
      for (const node of el.querySelectorAll('*')) { const r = node.getBoundingClientRect(); if (r.width && (r.left < -2 || r.right > 1922 || r.top < -2 || r.bottom > 1082)) { out.push((node.textContent || node.tagName).trim().slice(0, 20)); if (out.length >= 3) break; } }
      return out;
    },
    /** 把頁面上所有動畫的速度改成 rate 倍（慢動作錄影用）。 */
    rate(rate) { for (const a of document.getAnimations()) a.playbackRate = rate; },
  };
  api.cam(null, null, 1, 0);
  window.stage = api;
})();
