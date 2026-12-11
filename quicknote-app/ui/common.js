// 所有視窗共用：圖示、自訂控制項（下拉、對話框、通知）、筆記內容的過濾與轉換、編輯工具列。
// 依 sam-brand 規範：不用瀏覽器原生控制項，圖示一律用 SVG。

const LEVEL_NAMES = { 1: '只排版歸類', 2: '修正語句', 3: '濃縮改寫', 4: '可自行補充', 5: '自訂 Prompt' };
const LEVEL_HINTS = { 1: '原字不改，只分小節', 2: '修錯字，讓句子通順', 3: '合併重複，精簡內容', 4: 'AI 補充的內容會另外標示', 5: '用你自己寫的整理要求' };

// ---------- 圖示 ----------
const ICONS = {
  left: '<path d="M15 5l-7 7 7 7"/>',
  right: '<path d="M9 5l7 7-7 7"/>',
  down: '<path d="M6 9l6 6 6-6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  grip: '<path d="M20 12 12 20M20 17l-3 3"/>',
  more: '<circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.2 2.2M16.2 16.2l2.2 2.2M5.6 18.4l2.2-2.2M16.2 7.8l2.2-2.2"/>',
  book: '<path d="M5 4h11a3 3 0 013 3v13H8a3 3 0 01-3-3V4z"/><path d="M5 17a3 3 0 013-3h11"/>',
  inbox: '<path d="M4 13l2.5-8h11L20 13v6H4v-6z"/><path d="M4 13h5a3 3 0 006 0h5"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  alert: '<path d="M12 4l9 16H3L12 4z"/><path d="M12 10v4.5M12 17.2v.3"/>',
  bell: '<path d="M6.5 16.5V11a5.5 5.5 0 0111 0v5.5l1.5 2H5l1.5-2z"/><path d="M10 20.5a2.2 2.2 0 004 0"/>',
  undo: '<path d="M8 5L4 9l4 4"/><path d="M4 9h10a5 5 0 010 10h-3"/>',
  redo: '<path d="M16 5l4 4-4 4"/><path d="M20 9H10a5 5 0 000 10h3"/>',
  sidebar: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M9.5 5v14"/>',
  trash: '<path d="M5 7h14M10 7V4.5h4V7M7 7l1 12.5h8L17 7"/>',
};
function icon(name) {
  return `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
}
function hydrateIcons(root = document) {
  for (const n of root.querySelectorAll('[data-icon]')) {
    n.innerHTML = icon(n.dataset.icon);
    n.removeAttribute('data-icon');
  }
}

function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k === 'html') e.innerHTML = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k in e && k !== 'list') e[k] = v;
    else e.setAttribute(k, v);
  }
  e.append(...kids.filter((k) => k !== null && k !== undefined && k !== false));
  return e;
}
const escapeHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// ---------- 浮動選單（也是自訂下拉的選單） ----------
let openMenu = null;
function closeMenu() {
  openMenu?.remove();
  openMenu = null;
}
// items: [{ label, hint, value, selected, danger, separator, onPick }]
// anchor 可以是元素，或右鍵位置 { x, y }。項目有 children 時點了會換成子選單。
// focusBack：選完或按 Esc 後焦點要回到哪裡，預設回到 anchor。
function showMenu(anchor, items, { align = 'left', onPick, role = 'menu', focusBack } = {}) {
  closeMenu();
  const back = () => (focusBack ? focusBack() : anchor.focus?.());
  const isPoint = !(anchor instanceof Element);
  const menu = el('div', { class: 'menu', role });
  const options = [];
  for (const it of items) {
    if (it.separator) {
      menu.append(el('div', { class: 'menu-sep', role: 'separator' }));
      continue;
    }
    const b = el(
      'button',
      { type: 'button', class: 'menu-item' + (it.danger ? ' is-danger' : ''), role: role === 'listbox' ? 'option' : 'menuitem', 'aria-selected': it.selected ? 'true' : 'false', disabled: !!it.disabled },
      el('span', { class: 'menu-check', html: it.selected ? icon('check') : '' }),
      el('span', { class: 'menu-text' }, el('span', { textContent: it.label }), it.hint ? el('small', { textContent: it.hint }) : null)
    );
    b.addEventListener('click', () => {
      if (it.children) return showMenu(anchor, it.children, { align, onPick, role, focusBack });
      closeMenu();
      (it.onPick || onPick)?.(it.value, it);
      if (!isPoint || focusBack) back();
    });
    options.push(b);
    menu.append(b);
  }
  document.body.append(menu);
  const r = isPoint ? { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y - 4 } : anchor.getBoundingClientRect();
  const w = menu.offsetWidth;
  const h = menu.offsetHeight;
  let x = align === 'right' ? r.right - w : r.left;
  let y = r.bottom + 4;
  if (y + h > innerHeight - 8) y = Math.max(8, r.top - h - 4);
  x = Math.max(8, Math.min(x, innerWidth - w - 8));
  menu.style.left = x + 'px';
  menu.style.top = y + 'px';
  menu.addEventListener('keydown', (e) => {
    const live = options.filter((o) => !o.disabled);
    const i = live.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') live[(i + 1) % live.length]?.focus();
    else if (e.key === 'ArrowUp') live[(i - 1 + live.length) % live.length]?.focus();
    else if (e.key === 'Escape') {
      closeMenu();
      if (!isPoint || focusBack) back();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  });
  (options.find((o) => o.getAttribute('aria-selected') === 'true') || options.find((o) => !o.disabled))?.focus();
  openMenu = menu;
}
document.addEventListener('pointerdown', (e) => {
  if (openMenu && !openMenu.contains(e.target)) closeMenu();
});
addEventListener('blur', closeMenu);

// 自訂下拉：options 可以是陣列或回傳陣列的函式
function createSelect({ label, value, options, onChange, align }) {
  const text = el('span', { class: 'select-value' });
  const btn = el('button', { type: 'button', class: 'select', 'aria-haspopup': 'listbox', 'aria-label': label }, text, el('span', { html: icon('down') }));
  const list = () => (typeof options === 'function' ? options() : options);
  const api = {
    el: btn,
    get value() {
      return value;
    },
    set(v, labelText) {
      value = v;
      text.textContent = labelText ?? list().find((o) => o.value === v)?.label ?? String(v ?? '');
    },
  };
  btn.addEventListener('click', () =>
    showMenu(btn, list().map((o) => ({ ...o, selected: o.value === value })), {
      role: 'listbox',
      align,
      onPick: (v, it) => {
        if (it.action) return it.action();
        const prev = value;
        api.set(v);
        if (v !== prev) onChange?.(v, prev);
      },
    })
  );
  api.set(value);
  return api;
}

// ---------- 對話框（取代 alert / confirm / prompt） ----------
// fields: [{ name, label, value, placeholder, multiline, hint }]；回傳 Promise：確認時為欄位值物件，取消為 null
function showDialog({ title, message, fields = [], confirmText = '好', cancelText = '取消', danger = false }) {
  return new Promise((resolve) => {
    const inputs = {};
    const form = el('form', { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': title });
    form.append(el('h2', { textContent: title }));
    if (message) form.append(el('p', { class: 'dialog-msg', textContent: message }));
    fields.forEach((f, i) => {
      const id = `dlg-${f.name}`;
      const input = el(f.multiline ? 'textarea' : 'input', { id, class: 'input', value: f.value || '', placeholder: f.placeholder || '', spellcheck: false });
      if (f.multiline) input.rows = 5;
      inputs[f.name] = input;
      form.append(el('div', { class: 'field' }, el('label', { class: 'label', htmlFor: id, textContent: f.label }), input, f.hint ? el('span', { class: 'hint', textContent: f.hint }) : null));
      if (i === 0) setTimeout(() => (input.focus(), input.select?.()), 0);
    });
    const done = (result) => {
      overlay.remove();
      document.removeEventListener('keydown', onKey, true);
      resolve(result);
    };
    const ok = el('button', { type: 'submit', class: 'btn ' + (danger ? 'btn-danger' : 'btn-primary'), textContent: confirmText });
    form.append(el('div', { class: 'dialog-actions' }, el('button', { type: 'button', class: 'btn', textContent: cancelText, onclick: () => done(null) }), ok));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      done(Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value.trim()])));
    });
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        done(null);
      }
    };
    document.addEventListener('keydown', onKey, true);
    const overlay = el('div', { class: 'overlay', onpointerdown: (e) => e.target === overlay && done(null) }, form);
    document.body.append(overlay);
    if (!fields.length) ok.focus();
  });
}

// ---------- 通知 ----------
function toast(message, { kind = 'info', action, duration = 5000 } = {}) {
  let box = document.querySelector('.toasts');
  if (!box) document.body.append((box = el('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' })));
  const t = el('div', { class: `toast is-${kind}` }, el('span', { html: icon(kind === 'error' ? 'alert' : 'check') }), el('span', { class: 'toast-text', textContent: message }));
  if (action) t.append(el('button', { type: 'button', class: 'btn btn-sm', textContent: action.label, onclick: () => (t.remove(), action.run()) }));
  t.append(el('button', { type: 'button', class: 'iconbtn', 'aria-label': '關閉通知', html: icon('close'), onclick: () => t.remove() }));
  box.append(t);
  if (duration) setTimeout(() => t.remove(), kind === 'error' ? duration * 2 : duration);
}

// ---------- 提醒的時間 ----------
// 提醒時間在程式裡的寫法是 2026-01-31T14:30（使用者電腦的當地時間）；畫面上的輸入欄寫成 2026-01-31 14:30。
const DEFAULT_REMINDER_TIME = '09:00';
const WEEKDAYS = '日一二三四五六';
const pad2 = (n) => String(n).padStart(2, '0');
const dayKey = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const dueOf = (d) => `${dayKey(d)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
const dueInput = (due) => String(due || '').replace('T', ' ');
// 使用者打的時間 → 程式的寫法；看不懂回傳 null。只打日期時用預設時間。
function parseDueInput(text) {
  const m = String(text || '').trim().match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T]+(\d{1,2})[:：](\d{2}))?$/);
  if (!m) return null;
  const [hh, mm] = m[4] ? [Number(m[4]), Number(m[5])] : DEFAULT_REMINDER_TIME.split(':').map(Number);
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), hh, mm);
  if (d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3]) || hh > 23 || mm > 59) return null;
  return dueOf(d);
}
// 給人看的時間：今天 14:30、明天 09:00、1/31（六）14:30
function formatDue(due) {
  const d = new Date(due);
  if (Number.isNaN(d.getTime())) return String(due || '');
  const today = new Date();
  const days = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(today.getFullYear(), today.getMonth(), today.getDate())) / 86400000);
  const near = { '-1': '昨天', 0: '今天', 1: '明天', 2: '後天' }[days];
  const year = d.getFullYear() === today.getFullYear() ? '' : `${d.getFullYear()}/`;
  return `${near || `${year}${d.getMonth() + 1}/${d.getDate()}（${WEEKDAYS[d.getDay()]}）`} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

// ---------- 筆記內容：只允許固定的一組元件 ----------
const ALLOWED = {
  H2: [], H3: [], P: [], UL: ['todo'], OL: [], LI: ['done'], TABLE: [], THEAD: [], TBODY: [], TR: [], TH: [], TD: [],
  PRE: [], CODE: [], STRONG: [], EM: [], MARK: ['hl-green', 'hl-blue'], BR: [], FIGURE: ['w-s', 'w-m', 'w-l'], FIGCAPTION: [], IMG: [], A: [],
  DETAILS: [], SUMMARY: [], ASIDE: ['callout', 'warn', 'key', 'ai'],
  SPAN: ['c-red', 'c-blue', 'c-green', 'c-orange', 'c-gray', 's-large', 's-small'],
};
const DROP = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META', 'TITLE', 'HEAD', 'SVG', 'FORM', 'INPUT', 'BUTTON', 'TEXTAREA', 'H1']);
const BLOCKS = new Set(['H2', 'H3', 'P', 'UL', 'OL', 'TABLE', 'PRE', 'FIGURE', 'DETAILS', 'ASIDE']);

// 存檔與顯示前都會經過這裡。不在名單上的標籤、屬性、class 一律拿掉。
function sanitize(html) {
  const box = new DOMParser().parseFromString(`<body>${html || ''}</body>`, 'text/html').body;
  const walk = (node) => {
    for (const e of [...node.children]) {
      if (DROP.has(e.tagName.toUpperCase())) {
        e.remove();
        continue;
      }
      let cur = e;
      if (e.tagName === 'B' || e.tagName === 'I') {
        cur = document.createElement(e.tagName === 'B' ? 'strong' : 'em');
        cur.append(...e.childNodes);
        e.replaceWith(cur);
      }
      walk(cur);
      const classes = ALLOWED[cur.tagName];
      if (!classes) {
        // 區塊容器（div 等）拆掉外殼，行內的直接攤平
        cur.replaceWith(...cur.childNodes);
        continue;
      }
      const keep = [...cur.classList].filter((c) => classes.includes(c));
      if (cur.tagName === 'SPAN' && !keep.length) {
        cur.replaceWith(...cur.childNodes);
        continue;
      }
      const src = cur.tagName === 'IMG' ? cur.dataset.src || cur.getAttribute('src') || '' : '';
      const alt = cur.getAttribute('alt') || '';
      const href = cur.getAttribute('href') || '';
      for (const a of [...cur.attributes]) cur.removeAttribute(a.name);
      if (keep.length) cur.className = keep.join(' ');
      if (cur.tagName === 'IMG') {
        if (!/^\.\.\/\.\.\/assets\/[\w.-]+$/.test(src)) {
          cur.remove();
          continue;
        }
        cur.setAttribute('src', src);
        cur.setAttribute('alt', alt);
      }
      if (cur.tagName === 'A') {
        if (/^https?:\/\//i.test(href)) cur.setAttribute('href', href);
        else cur.replaceWith(...cur.childNodes);
      }
    }
  };
  walk(box);
  // 最外層散落的文字與行內元素包成段落；落單的圖片包成 figure
  let run = null;
  for (const n of [...box.childNodes]) {
    const isBlock = n.nodeType === 1 && BLOCKS.has(n.tagName);
    if (isBlock) {
      run = null;
      if (n.tagName === 'FIGURE' && !n.querySelector('img')) n.remove();
      continue;
    }
    if (n.nodeType === 1 && n.tagName === 'IMG') {
      const f = document.createElement('figure');
      n.replaceWith(f);
      f.append(n);
      run = null;
      continue;
    }
    if (n.nodeType !== 1 && !n.textContent.trim()) {
      if (!run) n.remove();
      continue;
    }
    if (!run) {
      run = document.createElement('p');
      n.replaceWith(run);
    }
    run.append(n);
  }
  for (const e of box.querySelectorAll('p, h2, h3, li')) if (!e.textContent.trim() && !e.querySelector('img')) e.remove();
  return [...box.children].map((n) => n.outerHTML).join('\n');
}

// ---------- HTML → Markdown ----------
// 預設是給知識庫用的 Markdown。capture 為 true 時是隨手記送給 AI 的文字：
// 螢光寫成 ==重點==，圖片寫成 [圖片: 檔名]（留在原本的位置，AI 才知道圖片在哪句話旁邊）。
const imageMarker = (img) => `[圖片: ${(img.getAttribute('src') || '').split('/').pop()}]`;
function htmlToMarkdown(html, { capture = false } = {}) {
  const root = new DOMParser().parseFromString(`<body>${html || ''}</body>`, 'text/html').body;
  const inline = (node) =>
    [...node.childNodes]
      .map((n) => {
        if (n.nodeType === 3) return n.textContent.replace(/\s+/g, ' ');
        if (n.nodeType !== 1) return '';
        const t = inline(n);
        switch (n.tagName) {
          case 'STRONG': return t.trim() ? `**${t.trim()}**` : '';
          case 'EM': return t.trim() ? `*${t.trim()}*` : '';
          case 'MARK': return !t.trim() ? '' : capture ? `==${t.trim()}==` : `**${t.trim()}**`;
          case 'CODE': return '`' + n.textContent + '`';
          case 'A': return `[${t}](${n.getAttribute('href')})`;
          case 'BR': return '\n';
          case 'IMG': return capture ? imageMarker(n) : `![${n.getAttribute('alt') || '圖片'}](${n.getAttribute('src')})`;
          case 'UL': case 'OL': return '\n' + list(n, 1);
          default: return t;
        }
      })
      .join('');
  const list = (node, depth) =>
    [...node.children]
      .filter((li) => li.tagName === 'LI')
      .map((li, i) => {
        const mark = node.tagName === 'OL' ? `${i + 1}.` : node.classList.contains('todo') ? (li.classList.contains('done') ? '- [x]' : '- [ ]') : '-';
        return `${'  '.repeat(depth)}${mark} ${inline(li).trim().replace(/\n(?! )/g, '\n' + '  '.repeat(depth + 1))}`;
      })
      .join('\n');
  const cell = (c) => inline(c).trim().replace(/\|/g, '\\|').replace(/\n/g, ' ');
  const block = (n) => {
    switch (n.tagName) {
      case 'H2': return `## ${inline(n).trim()}`;
      case 'H3': return `### ${inline(n).trim()}`;
      case 'P': return inline(n).trim();
      case 'UL': case 'OL': return list(n, 0);
      case 'PRE': return '```\n' + n.textContent.replace(/\n$/, '') + '\n```';
      case 'TABLE': {
        const rows = [...n.querySelectorAll('tr')].map((r) => [...r.children].map(cell));
        if (!rows.length) return '';
        const head = `| ${rows[0].join(' | ')} |\n| ${rows[0].map(() => '---').join(' | ')} |`;
        return [head, ...rows.slice(1).map((r) => `| ${r.join(' | ')} |`)].join('\n');
      }
      case 'FIGURE': {
        const img = n.querySelector('img');
        const cap = n.querySelector('figcaption');
        if (capture) return [img ? imageMarker(img) : '', cap ? inline(cap).trim() : ''].filter(Boolean).join('\n');
        return [img ? `![${img.getAttribute('alt') || '圖片'}](${img.getAttribute('src')})` : '', cap ? `*${inline(cap).trim()}*` : ''].filter(Boolean).join('\n');
      }
      case 'ASIDE': {
        const kind = n.classList.contains('ai') ? 'AI 補充' : n.classList.contains('warn') ? '注意' : n.classList.contains('key') ? '結論' : '提示';
        return [`> [!${kind}]`, ...blocks(n).split('\n').map((l) => `> ${l}`)].join('\n');
      }
      case 'DETAILS': {
        const sum = n.querySelector('summary');
        const rest = [...n.children].filter((c) => c !== sum).map(block).filter(Boolean).join('\n\n');
        return `**${sum ? inline(sum).trim() : '詳細內容'}**\n\n${rest}`;
      }
      default: return inline(n).trim();
    }
  };
  const blocks = (node) => [...node.children].map(block).filter(Boolean).join('\n\n');
  return blocks(root).trim();
}

document.addEventListener('DOMContentLoaded', () => hydrateIcons());
