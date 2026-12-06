// 三個視窗共用：圖示、自訂控制項（下拉、對話框、通知）、筆記內容的過濾與轉換、編輯工具列。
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
  more: '<circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.2 2.2M16.2 16.2l2.2 2.2M5.6 18.4l2.2-2.2M16.2 7.8l2.2-2.2"/>',
  book: '<path d="M5 4h11a3 3 0 013 3v13H8a3 3 0 01-3-3V4z"/><path d="M5 17a3 3 0 013-3h11"/>',
  inbox: '<path d="M4 13l2.5-8h11L20 13v6H4v-6z"/><path d="M4 13h5a3 3 0 006 0h5"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  alert: '<path d="M12 4l9 16H3L12 4z"/><path d="M12 10v4.5M12 17.2v.3"/>',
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
function showMenu(anchor, items, { align = 'left', onPick, role = 'menu' } = {}) {
  closeMenu();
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
      closeMenu();
      (it.onPick || onPick)?.(it.value, it);
      anchor.focus?.();
    });
    options.push(b);
    menu.append(b);
  }
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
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
      anchor.focus?.();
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

// ---------- 筆記內容：只允許固定的一組元件 ----------
const ALLOWED = {
  H2: [], H3: [], P: [], UL: ['todo'], OL: [], LI: ['done'], TABLE: [], THEAD: [], TBODY: [], TR: [], TH: [], TD: [],
  PRE: [], CODE: [], STRONG: [], EM: [], MARK: [], BR: [], FIGURE: [], FIGCAPTION: [], IMG: [], A: [],
  DETAILS: [], SUMMARY: [], ASIDE: ['callout', 'warn', 'key', 'ai'],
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
  for (const e of box.querySelectorAll('p, h2, h3, li')) if (!e.textContent.trim() && !e.querySelector('img, br')) e.remove();
  return [...box.children].map((n) => n.outerHTML).join('\n');
}

// 把過濾後的內容放進畫面，並把圖片的相對路徑換成這台電腦上的實際位置
function renderNote(target, html, dataDir) {
  target.innerHTML = sanitize(html);
  for (const img of target.querySelectorAll('img')) {
    const src = img.getAttribute('src');
    img.dataset.src = src;
    img.src = api.assetUrl(dataDir, src);
  }
}
const readNoteHtml = (target) => sanitize(target.innerHTML);

// 標出這次新增的內容：新版裡找不到對應舊內容的區塊
const normText = (s) => String(s || '').replace(/\s+/g, '');
function markNew(target, oldHtml) {
  if (!oldHtml) return 0;
  const old = new DOMParser().parseFromString(`<body>${oldHtml}</body>`, 'text/html').body;
  const key = (e) => (e.tagName === 'FIGURE' ? e.querySelector('img')?.dataset.src || e.querySelector('img')?.getAttribute('src') : normText(e.textContent));
  const sel = 'h2, h3, p, li, pre, tr, figure, summary';
  const seen = new Set([...old.querySelectorAll(sel)].map((e) => (e.tagName === 'FIGURE' ? e.querySelector('img')?.getAttribute('src') : normText(e.textContent))));
  let count = 0;
  for (const e of target.querySelectorAll(sel)) {
    if (e.tagName === 'P' && e.closest('li')) continue;
    if (!seen.has(key(e))) {
      e.dataset.new = '1';
      count++;
    }
  }
  return count;
}

// ---------- HTML → Markdown（給知識庫用） ----------
function htmlToMarkdown(html) {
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
          case 'MARK': return t.trim() ? `**${t.trim()}**` : '';
          case 'CODE': return '`' + n.textContent + '`';
          case 'A': return `[${t}](${n.getAttribute('href')})`;
          case 'BR': return '\n';
          case 'IMG': return `![${n.getAttribute('alt') || '圖片'}](${n.getAttribute('src')})`;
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

// ---------- 編輯工具列：使用者只改內容，結構由按鈕切換 ----------
function topBlock(ed) {
  let n = getSelection().anchorNode;
  if (!n || n === ed || !ed.contains(n)) return null;
  while (n.parentNode !== ed) n = n.parentNode;
  return n;
}
function wrapInline(ed, tag) {
  const sel = getSelection();
  if (!sel.rangeCount || !ed.contains(sel.anchorNode)) return;
  const at = sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement;
  const inside = at.closest(tag);
  if (inside && ed.contains(inside)) return inside.replaceWith(...inside.childNodes);
  if (sel.isCollapsed) return;
  try {
    sel.getRangeAt(0).surroundContents(document.createElement(tag));
  } catch {
    /* 選取範圍跨了區塊，不處理 */
  }
}
function applyBlock(ed, type) {
  ed.focus();
  if (type === 'bold') return document.execCommand('bold');
  if (type === 'mark' || type === 'code') return wrapInline(ed, type);
  const b = topBlock(ed);
  if (type === 'table') {
    const t = el('table', { html: '<thead><tr><th>項目</th><th>內容</th></tr></thead><tbody><tr><td><br></td><td><br></td></tr></tbody>' });
    return b ? b.after(t) : ed.append(t);
  }
  if (type === 'row') {
    const at = getSelection().anchorNode;
    const tr = (at?.nodeType === 1 ? at : at?.parentElement)?.closest('tr');
    if (!tr || !ed.contains(tr)) return toast('先把游標放在表格裡，再按「加一列」。', { kind: 'error' });
    const row = el('tr');
    for (let i = 0; i < tr.children.length; i++) row.append(el('td', { html: '<br>' }));
    return (tr.closest('thead') ? tr.closest('table').querySelector('tbody') || tr.closest('table').appendChild(el('tbody')) : tr.parentNode).insertBefore(row, tr.closest('thead') ? null : tr.nextSibling);
  }
  if (!b) return;
  const callout = b.nodeType === 1 && b.matches('aside.callout') ? b : null;
  if (['tip', 'warn', 'key'].includes(type)) {
    const cls = 'callout' + (type === 'tip' ? '' : ' ' + type);
    if (callout) return void (callout.className = cls);
    const aside = el('aside', { class: cls });
    b.replaceWith(aside);
    if (b.nodeType === 1 && /^(P|UL|OL)$/.test(b.tagName)) aside.append(b);
    else aside.append(el('p', { textContent: b.textContent }));
    return;
  }
  if (type === 'p' && callout) return callout.replaceWith(...callout.childNodes);
  if (type === 'pre') return b.replaceWith(el('pre', {}, el('code', { textContent: b.textContent })));
  if (type === 'ul' || type === 'todo') {
    const here = () => (getSelection().anchorNode?.parentElement || ed).closest('ul');
    if (!here()) document.execCommand('insertUnorderedList');
    here()?.classList.toggle('todo', type === 'todo');
    return;
  }
  if (type === 'ol') return document.execCommand('insertOrderedList');
  document.execCommand('formatBlock', false, type);
}
const TOOLS = [['p', '內文'], ['h2', '小節'], ['h3', '子小節'], null, ['ul', '清單'], ['ol', '編號'], ['todo', '待辦'], null, ['tip', '提示框'], ['warn', '注意框'], ['key', '結論框'], ['pre', '程式碼'], null, ['table', '表格'], ['row', '加一列'], null, ['bold', '粗體'], ['mark', '螢光'], ['code', '行內碼']];
function buildToolbar(bar, ed, onChange) {
  bar.textContent = '';
  for (const t of TOOLS) {
    if (!t) {
      bar.append(el('span', { class: 'tool-sep' }));
      continue;
    }
    const b = el('button', { type: 'button', class: 'tool', textContent: t[1] });
    b.addEventListener('mousedown', (e) => e.preventDefault()); // 保留筆記裡的選取範圍
    b.addEventListener('click', () => {
      applyBlock(ed, t[0]);
      onChange?.();
    });
    bar.append(b);
  }
}
// 讓一塊區域可以編輯：貼上轉純文字、待辦可點選
function makeEditable(ed, onChange) {
  ed.contentEditable = 'true';
  ed.spellcheck = false;
  ed.addEventListener('input', () => onChange?.());
  ed.addEventListener('paste', (e) => {
    e.preventDefault();
    document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
  });
}
// 待辦清單點左邊方框切換（檢視與編輯時都可以）
function bindTodo(root, onChange) {
  root.addEventListener('click', (e) => {
    const li = e.target.closest?.('ul.todo > li');
    if (li && e.clientX < li.getBoundingClientRect().left + 26) {
      li.classList.toggle('done');
      onChange?.(li);
    }
  });
}

document.addEventListener('DOMContentLoaded', () => hydrateIcons());
