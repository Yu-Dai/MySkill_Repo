const $ = (id) => document.getElementById(id);
const main = $('main');

let lib = { notes: [], pages: [], log: [], trash: [], canUndo: false, dataDir: '' };
let cfg = {};
let view = { type: 'pending' };
let open = null; // 目前開著的筆記：{ rel, meta, ed, dirty, timer }
let P = null; // 整理預覽：{ results, pageIds, cur, level, custom }
let pv = null; // 預覽畫面的編輯器
let busy = false;
let searchResults = null;

const IMG = '../../assets/';
const hasContent = (p) => p.text.trim() || p.images.length;
const pending = () => lib.pages.filter(hasContent);
const sameTitle = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
const fail = (e) => toast(e.message || String(e), { kind: 'error' });
const categories = () => [...new Set(lib.notes.map((n) => n.category))];

async function reload() {
  [lib, cfg] = await Promise.all([api.listNotes(), api.getConfig()]);
  renderNav();
}

// ---------- 編輯器 ----------
const COLORS = [['red', '紅色'], ['blue', '藍色'], ['green', '綠色'], ['orange', '橘色'], ['gray', '灰色']];
const HIGHLIGHTS = [['yellow', '黃色'], ['green', '綠色'], ['blue', '藍色']];
const SIZES = [['large', '大'], [null, '一般'], ['small', '小']];
const bubble = el('div', { class: 'bubble', role: 'toolbar', 'aria-label': '文字格式', hidden: true });
document.body.append(bubble);
let bubbleFor = null;

function hideBubble() {
  bubble.hidden = true;
  bubbleFor = null;
}

// 選取文字時浮出的小工具列
function showBubble(ed) {
  const ctx = ed.context();
  if (!ctx.hasSelection || openMenu) return openMenu ? null : hideBubble();
  bubbleFor = ed;
  bubble.textContent = '';
  const btn = (label, onClick, active) => {
    const b = el('button', { type: 'button', class: 'bubble-btn' + (active ? ' is-on' : ''), textContent: label, 'aria-pressed': String(!!active) });
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => onClick(b));
    return b;
  };
  const pick = (title, list, cmd, clearLabel) => (b) =>
    showMenu(b, [...list.map(([v, label]) => ({ label, onPick: () => ed.run(cmd, v) })), ...(clearLabel ? [{ separator: true }, { label: clearLabel, onPick: () => ed.run(cmd, null) }] : [])], { focusBack: () => ed.focus() });
  bubble.append(
    btn('粗體', () => ed.run('bold'), ctx.active('bold')),
    btn('斜體', () => ed.run('italic'), ctx.active('italic')),
    btn('行內碼', () => ed.run('inlineCode'), ctx.active('code')),
    btn('螢光', pick('螢光', HIGHLIGHTS, 'highlight', '取消螢光'), ctx.active('highlight')),
    btn('顏色', pick('顏色', COLORS, 'color', '恢復預設顏色'), ctx.active('textColor')),
    btn('大小', pick('大小', SIZES, 'size'), ctx.active('textSize')),
    btn('連結', () => editLink(ed), !!ctx.link)
  );
  bubble.hidden = false;
  const r = ed.selectionRect();
  const w = bubble.offsetWidth;
  const top = r.top - bubble.offsetHeight - 8;
  bubble.style.left = Math.max(8, Math.min((r.left + r.right) / 2 - w / 2, innerWidth - w - 8)) + 'px';
  bubble.style.top = (top < 8 ? r.bottom + 8 : top) + 'px';
}

async function editLink(ed) {
  const ctx = ed.context();
  const v = await showDialog({ title: ctx.link ? '修改連結' : '加上連結', fields: [{ name: 'href', label: '網址', value: ctx.link, placeholder: 'https://', hint: '留空並確認可以移除連結。按住 Ctrl 點連結可以開啟。' }], confirmText: '套用' });
  if (!v) return;
  if (v.href && !/^https?:\/\//i.test(v.href)) return toast('連結要以 http:// 或 https:// 開頭。', { kind: 'error' });
  ed.run('link', v.href || null);
}

// 右鍵選單的貼上：瀏覽器不讓頁面自己觸發貼上，所以請殼層讀剪貼簿。圖片請用 Ctrl+V。
async function pasteInto(ed, plain) {
  let clip = null;
  try {
    clip = await api.readClipboard();
    if (!clip) clip = { text: await navigator.clipboard.readText(), html: '' };
  } catch {
    clip = null;
  }
  if (!clip || (!clip.text && !clip.html)) return toast('剪貼簿裡沒有文字。要貼圖片請按 Ctrl+V。');
  if (!plain && clip.html) ed.run('insertHtml', sanitize(clip.html));
  else ed.run('insertHtml', clip.text.split(/\r?\n/).map((line) => `<p>${escapeHtml(line)}</p>`).join(''));
}

function contextItems(ed) {
  const ctx = ed.context();
  const items = [];
  const clip = (cmd) => () => {
    ed.focus();
    document.execCommand(cmd);
  };
  if (ctx.hasSelection) items.push({ label: '剪下', hint: 'Ctrl+X', onPick: clip('cut') }, { label: '複製', hint: 'Ctrl+C', onPick: clip('copy') });
  items.push(
    { label: '貼上', hint: 'Ctrl+V', onPick: () => pasteInto(ed, false) },
    { label: '貼成純文字', hint: 'Ctrl+Shift+V', onPick: () => pasteInto(ed, true) },
    { separator: true },
    { label: '把這一段轉成', hint: '小節、清單、待辦、程式碼、重點框', children: [
      { label: '內文', onPick: () => ed.run('paragraph') },
      { label: '小節標題', hint: '也可以在行首打 ## 加空白', onPick: () => ed.run('h2') },
      { label: '子小節標題', hint: '行首打 ### 加空白', onPick: () => ed.run('h3') },
      { separator: true },
      { label: '項目清單', hint: '行首打 - 加空白', onPick: () => ed.run('bullet') },
      { label: '編號清單', hint: '行首打 1. 加空白', onPick: () => ed.run('ordered') },
      { label: '待辦清單', hint: '行首打 [ ] 加空白', onPick: () => ed.run('todo') },
      { label: '程式碼區塊', hint: '行首打 ``` 加空白', onPick: () => ed.run('code') },
      { separator: true },
      { label: '提示框', onPick: () => ed.run('callout', 'tip') },
      { label: '注意框', onPick: () => ed.run('callout', 'warn') },
      { label: '結論框', onPick: () => ed.run('callout', 'key') },
    ] },
    { label: '插入表格', onPick: () => ed.run('table') }
  );
  if (ctx.inCallout) items.push({ label: '拆掉重點框', onPick: () => ed.run('unwrapCallout') });
  if (ctx.inTable) {
    items.push({ separator: true }, { label: '在下面加一列', onPick: () => ed.run('rowAfter') }, { label: '在右邊加一欄', onPick: () => ed.run('colAfter') }, { label: '刪除這一列', onPick: () => ed.run('deleteRow') }, { label: '刪除這一欄', onPick: () => ed.run('deleteCol') }, { label: '刪除整個表格', danger: true, onPick: () => ed.run('deleteTable') });
  }
  if (ctx.onFigure) {
    items.push({ separator: true }, { label: '修改圖片說明', onPick: async () => {
      const v = await showDialog({ title: '圖片說明', fields: [{ name: 'caption', label: '顯示在圖片下方的說明', value: ctx.onFigure.caption }, { name: 'alt', label: '圖片內容描述', value: ctx.onFigure.alt, hint: '搜尋與知識庫會用到這段文字。' }], confirmText: '套用' });
      if (v) ed.run('figureAttrs', v);
    } }, { label: '刪除這張圖片', danger: true, onPick: () => ed.run('deleteSelection') });
  }
  items.push({ separator: true }, { label: '復原', hint: 'Ctrl+Z', disabled: !ed.can('undo'), onPick: () => ed.run('undo') }, { label: '重做', hint: 'Ctrl+Y', disabled: !ed.can('redo'), onPick: () => ed.run('redo') });
  if (ctx.hasSelection) items.push({ label: '清除文字格式', onPick: () => ed.run('clearFormat') });
  return items;
}

function mountEditor(host, { html, oldHtml, placeholder, onUpdate }) {
  const ed = QNEditor.create({
    element: host,
    html: sanitize(html),
    oldHtml,
    placeholder,
    resolveImage: (src) => (src.startsWith(IMG) ? api.assetUrl(lib.dataDir, src) : src),
    onUpdate,
    onSelection: () => setTimeout(() => showBubble(ed), 0),
    onLink: (href) => api.openExternal(href),
    onImages: async (files) => {
      for (const f of files) {
        const url = await new Promise((res) => {
          const r = new FileReader();
          r.onload = () => res(r.result);
          r.onerror = () => res(null);
          r.readAsDataURL(f);
        });
        const name = url && (await api.addAsset(url).catch(() => null));
        if (name) ed.run('figure', { src: IMG + name, alt: '', caption: '' });
        else toast('這張圖片沒辦法加入。支援 PNG、JPG、GIF、WebP。', { kind: 'error' });
      }
    },
  });
  host.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    ed.selectAt(e.clientX, e.clientY);
    hideBubble();
    showMenu({ x: e.clientX, y: e.clientY }, contextItems(ed), { focusBack: () => ed.focus() });
  });
  return ed;
}
const htmlOf = (ed) => sanitize(ed.getHTML());

// ---------- 自動儲存 ----------
function setSaved(text) {
  const s = $('saveState');
  if (s) s.textContent = text;
}
async function flush() {
  if (!open) return;
  clearTimeout(open.timer);
  if (!open.dirty) return;
  open.dirty = false;
  const o = open;
  try {
    const html = htmlOf(o.ed);
    await api.writeNote({ rel: o.rel, title: o.meta.title, category: o.meta.category, tags: o.meta.tags, summary: o.meta.summary, html, md: htmlToMarkdown(html) });
    if (open === o) setSaved('已儲存');
  } catch (e) {
    o.dirty = true;
    setSaved('沒有存成功');
    fail(e);
  }
}
function touch() {
  if (!open) return;
  open.dirty = true;
  setSaved('儲存中');
  clearTimeout(open.timer);
  open.timer = setTimeout(flush, 800);
}
async function closeOpen() {
  await flush();
  open?.ed.destroy();
  open = null;
  hideBubble();
}

// 離開目前畫面前：筆記先存好；整理結果還沒存檔就先問
async function leaveOk() {
  if (busy) return false;
  if (P && !(await showDialog({ title: '離開整理結果？', message: '整理結果還沒存檔。離開後隨手記會保持原樣，可以之後再整理。', confirmText: '離開，不存檔', danger: true }))) return false;
  P = null;
  await closeOpen();
  return true;
}

async function go(next) {
  if (!(await leaveOk())) return;
  view = next;
  render();
}

// ---------- 側欄 ----------
function setCollapsed(on) {
  document.body.classList.toggle('side-collapsed', on);
  try {
    localStorage.setItem('qn.sideCollapsed', on ? '1' : '');
  } catch {}
}
const collapsed = () => document.body.classList.contains('side-collapsed');

function navItem(active, iconName, title, extra, onClick) {
  return el('button', { class: 'nav-item' + (active ? ' is-active' : ''), onclick: onClick }, iconName ? el('span', { html: icon(iconName) }) : null, el('span', { class: 't', textContent: title }), extra || null);
}

async function moveNote(rel, category) {
  try {
    const wasOpen = open?.rel === rel;
    if (wasOpen) await closeOpen();
    const next = await api.relocateNote(rel, { category });
    await reload();
    if (wasOpen || view.rel === rel) {
      view = { type: 'note', rel: next };
      render();
    }
  } catch (e) {
    fail(e);
  }
}

function noteMenu(note) {
  const others = categories().filter((c) => c !== note.category);
  return [
    { label: '開啟', onPick: () => go({ type: 'note', rel: note.rel }) },
    { label: '在檔案總管中顯示', onPick: () => api.revealNote(note.rel) },
    { label: '複製內容', hint: '複製成 Markdown 文字', onPick: () => copyNote(note.rel) },
    { separator: true },
    { label: '改名', onPick: () => renameNote(note) },
    { label: '移到其他分類', children: [
      ...others.map((c) => ({ label: c, onPick: () => moveNote(note.rel, c) })),
      ...(others.length ? [{ separator: true }] : []),
      { label: '新的分類', onPick: async () => {
        const v = await showDialog({ title: `把「${note.title}」移到新的分類`, fields: [{ name: 'category', label: '分類名稱' }], confirmText: '移過去' });
        if (v && v.category) moveNote(note.rel, v.category);
      } },
    ] },
    { separator: true },
    { label: '刪除', hint: '30 天內可以從「最近刪除」還原', danger: true, onPick: () => removeNote(note) },
  ];
}

function categoryMenu(cat) {
  return [
    { label: '改分類名稱', onPick: async () => {
      const v = await showDialog({ title: '改分類名稱', fields: [{ name: 'name', label: '分類名稱', value: cat }], confirmText: '儲存' });
      if (!v || !v.name || v.name === cat) return;
      try {
        const rel = open?.rel;
        const title = open?.meta.title;
        await closeOpen();
        await api.renameCategory(cat, v.name);
        await reload();
        if (rel) view = { type: 'note', rel: lib.notes.find((n) => n.title === title)?.rel };
        render();
      } catch (e) {
        fail(e);
      }
    } },
    { label: '在檔案總管中顯示', onPick: () => api.revealCategory(cat) },
  ];
}

function renderNav() {
  const nav = $('nav');
  nav.textContent = '';
  if (searchResults) {
    nav.append(el('div', { class: 'nav-group', textContent: searchResults.length ? `找到 ${searchResults.length} 份` : '找不到符合的筆記' }));
    for (const r of searchResults) {
      nav.append(navItem(view.rel === r.rel, 'book', r.title, el('small', { textContent: r.category }), () => go({ type: 'note', rel: r.rel })));
      if (r.snippet) nav.append(el('div', { class: 'nav-snippet', textContent: r.snippet }));
    }
    return;
  }
  const n = pending().length;
  nav.append(navItem(view.type === 'pending' || view.type === 'preview', 'inbox', '待整理的隨手記', n ? el('span', { class: 'count', textContent: n, 'aria-label': `${n} 頁待整理` }) : null, () => go({ type: 'pending' })));
  nav.append(navItem(view.type === 'log', 'clock', '整理紀錄', null, () => go({ type: 'log' })));
  if (lib.trash.length) nav.append(navItem(view.type === 'trash', 'trash', '最近刪除', el('small', { textContent: lib.trash.length }), () => go({ type: 'trash' })));
  let cat = null;
  for (const note of lib.notes) {
    if (note.category !== cat) {
      const name = (cat = note.category);
      const head = el('div', { class: 'nav-group', textContent: name });
      head.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        showMenu({ x: e.clientX, y: e.clientY }, categoryMenu(name));
      });
      // 把筆記拖到分類名稱上就會移過去
      head.addEventListener('dragover', (e) => {
        e.preventDefault();
        head.classList.add('is-drop');
      });
      head.addEventListener('dragleave', () => head.classList.remove('is-drop'));
      head.addEventListener('drop', (e) => {
        e.preventDefault();
        head.classList.remove('is-drop');
        const rel = e.dataTransfer.getData('text/qn-note');
        if (rel && lib.notes.find((x) => x.rel === rel)?.category !== name) moveNote(rel, name);
      });
      nav.append(head);
    }
    const item = navItem(view.type === 'note' && view.rel === note.rel, null, note.title, el('small', { textContent: note.updated.slice(5) }), () => go({ type: 'note', rel: note.rel }));
    item.draggable = true;
    item.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/qn-note', note.rel));
    item.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      showMenu({ x: e.clientX, y: e.clientY }, noteMenu(note));
    });
    nav.append(item);
  }
}

// ---------- 畫面骨架 ----------
function frame({ title, meta, actions = [], band, notice, body, foot }) {
  main.textContent = '';
  const expand = el('button', { class: 'iconbtn side-expand', 'aria-label': '展開側邊欄', html: icon('sidebar'), onclick: () => setCollapsed(false) });
  main.append(el('div', { class: 'topbar' }, expand, el('b', { textContent: title }), el('span', { class: 'meta grow', textContent: meta || '' }), ...actions));
  if (band) main.append(band);
  if (notice) main.append(el('div', { class: 'notice' }, el('span', { html: icon('alert') }), el('span', { textContent: notice })));
  main.append(el('div', { class: 'scroll' }, body));
  if (foot) main.append(foot);
}
const center = (...kids) => el('div', { class: 'center' }, ...kids);

function render() {
  hideBubble();
  pv?.destroy();
  pv = null;
  renderNav();
  if (view.type === 'working') return frame({ title: '整理中', body: center(el('span', { class: 'spinner' }), el('h2', { id: 'workMsg', textContent: view.message || '正在整理' }), el('p', { textContent: '視內容多寡，可能需要一兩分鐘。' })) });
  if (view.type === 'preview' && P) return renderPreview();
  if (view.type === 'log') return renderLog();
  if (view.type === 'trash') return renderTrash();
  if (view.type === 'note' && view.rel) return renderNoteView(view.rel);
  renderPending();
}

// ---------- 待整理 ----------
function renderPending() {
  const list = pending();
  if (!list.length) {
    return frame({
      title: '待整理的隨手記',
      body: center(el('h2', { textContent: '目前沒有待整理的內容' }), el('p', { textContent: `按 ${cfg.hotkey || '快捷鍵'} 叫出隨手記，想到什麼就寫。寫完回到這裡，或直接在隨手記上按「整理」。` })),
    });
  }
  const box = el('div', { class: 'listing' });
  list.forEach((p) => {
    const card = el('div', { class: 'card' },
      el('div', { class: 'card-head' }, el('span', { class: 'grow', textContent: `第 ${lib.pages.indexOf(p) + 1} 頁` }), el('button', { class: 'btn btn-sm', textContent: '只整理這一頁', onclick: () => startOrganize({ scope: 'page', pageId: p.id }) })),
      el('p', { class: 'raw', textContent: p.text.trim() })
    );
    for (const f of p.images) card.append(el('img', { src: api.assetUrl(lib.dataDir, f), alt: '貼上的圖片' }));
    box.append(card);
  });
  frame({
    title: '待整理的隨手記',
    meta: `${list.length} 頁`,
    actions: [el('button', { class: 'btn btn-primary', textContent: `整理全部（${list.length} 頁）`, onclick: () => startOrganize({ scope: 'all' }) })],
    body: box,
  });
}

// ---------- 整理 ----------
const opts = () => ({ level: P ? P.level : cfg.level, custom: P ? P.custom : cfg.customPrompt });

async function work(message, fn) {
  const back = view;
  busy = true;
  view = { type: 'working', message };
  render();
  try {
    return await fn();
  } catch (e) {
    view = back.type === 'working' ? { type: 'pending' } : back;
    throw e;
  } finally {
    busy = false;
  }
}

async function startOrganize({ scope, pageId }) {
  if (busy) return toast('上一次整理還在進行。');
  if (!(await leaveOk())) return;
  await reload();
  const pageIds = scope === 'page' && pageId ? [pageId] : pending().map((p) => p.id);
  try {
    const r = await work('正在整理', () => api.organize(pageIds, opts()));
    P = { results: r.results, pageIds: r.pageIds, cur: 0, level: cfg.level, custom: cfg.customPrompt };
    if (cfg.skipPreview) return await commit();
    view = { type: 'preview' };
    render();
  } catch (e) {
    render();
    fail(e);
  }
}

// 目前這一份在畫面上的內容先收起來，切換分頁或存檔前呼叫
function stash() {
  if (pv && P) P.results[P.cur].edited = htmlOf(pv);
}
const anyDirty = () => P.results.some((r) => r.dirty);
const confirmRedo = () => !anyDirty() || showDialog({ title: '重新整理會蓋掉你的修改', message: '你在預覽裡改過的文字會被新的整理結果取代。', confirmText: '重新整理', danger: true });

async function redo(index, group) {
  stash();
  const keep = P;
  try {
    const r = await work(`正在重新整理：${group.title}`, () => api.remerge(group, { level: keep.level, custom: keep.custom }));
    keep.results[index] = r;
  } catch (e) {
    fail(e);
  }
  P = keep;
  view = { type: 'preview' };
  render();
}

async function retarget(title, category) {
  const r = P.results[P.cur];
  if (sameTitle(title, r.title) && !r.saveAs) return;
  if (!(await confirmRedo())) return render();
  const other = P.results.findIndex((x, i) => i !== P.cur && sameTitle(x.title, title));
  if (other >= 0) {
    // 這次整理裡已經有同一個主題：兩份合成一份
    const o = P.results[other];
    const group = { ...o.group, items: [...o.group.items, ...r.group.items], images: [...o.group.images, ...r.group.images] };
    P.results.splice(P.cur, 1);
    P.cur = other > P.cur ? other - 1 : other;
    return redo(P.cur, group);
  }
  redo(P.cur, { ...r.group, title, category: category || r.group.category });
}

async function changeLevel(level) {
  if (level === 5) {
    const v = await showDialog({ title: '自訂整理要求', fields: [{ name: 'custom', label: '希望 AI 怎麼整理', value: P.custom, multiline: true, placeholder: '例如：整理成會議紀錄，先列結論，再列待辦與負責人。' }], confirmText: '用這個要求重新整理' });
    if (!v || !v.custom) return render();
    P.custom = v.custom;
  }
  if (!(await confirmRedo())) return render();
  P.level = level;
  stash();
  const keep = P;
  try {
    await work('正在用新的方式重新整理', async () => {
      for (let i = 0; i < keep.results.length; i++) keep.results[i] = await api.remerge(keep.results[i].group, { level: keep.level, custom: keep.custom });
    });
  } catch (e) {
    fail(e);
  }
  P = keep;
  view = { type: 'preview' };
  render();
}

// 另存：整理結果存成獨立的新筆記，原本的筆記不動
async function saveAsNew() {
  const r = P.results[P.cur];
  const v = await showDialog({
    title: '另存成新筆記',
    message: '整理結果會存成獨立的一份，原本的筆記保持不變。存檔後可以在筆記本裡瀏覽和編輯。',
    fields: [{ name: 'title', label: '新筆記的名稱', value: `${r.title}（${new Date().toISOString().slice(5, 10)} 整理）` }, { name: 'category', label: '分類', value: r.category }],
    confirmText: '改成另存',
  });
  if (!v || !v.title) return;
  if (lib.notes.some((n) => sameTitle(n.title, v.title)) || P.results.some((x, i) => i !== P.cur && sameTitle(x.title, v.title))) return toast(`已經有一份叫「${v.title}」的筆記，請換個名稱。`, { kind: 'error' });
  stash();
  Object.assign(r, { rel: null, title: v.title, category: v.category || r.category, isNew: true, saveAs: true, oldHtml: '' });
  render();
}

function renderPreview() {
  const r = P.results[P.cur];
  const many = P.results.length > 1;

  const topic = createSelect({
    label: '歸到哪個主題',
    value: r.title,
    options: () => [
      ...(lib.notes.some((n) => sameTitle(n.title, r.title)) ? [] : [{ value: r.title, label: r.title, hint: r.saveAs ? '另存的新筆記' : '新主題' }]),
      ...lib.notes.map((n) => ({ value: n.title, label: n.title, hint: n.category })),
      { separator: true },
      { value: '', label: '建立新主題', action: async () => {
        const v = await showDialog({ title: '建立新主題', fields: [{ name: 'title', label: '主題名稱', value: r.isNew ? r.title : '' }, { name: 'category', label: '分類', value: r.category }], confirmText: '歸到這個新主題' });
        if (v && v.title) retarget(v.title, v.category);
      } },
    ],
    onChange: (title) => retarget(title, lib.notes.find((n) => sameTitle(n.title, title))?.category),
  });
  const level = createSelect({
    label: '整理方式',
    value: P.level,
    align: 'right',
    options: [1, 2, 3, 4, 5].map((v) => ({ value: v, label: LEVEL_NAMES[v], hint: LEVEL_HINTS[v] })),
    onChange: (v, prev) => {
      level.set(prev);
      changeLevel(v);
    },
  });

  const band = el('div', { class: 'band' });
  if (many) {
    const tabs = el('div', { class: 'tabs', role: 'tablist', 'aria-label': '整理出來的筆記' });
    P.results.forEach((x, i) => tabs.append(el('button', { class: 'tab', role: 'tab', 'aria-selected': String(i === P.cur), textContent: x.title, onclick: () => {
      stash();
      P.cur = i;
      render();
    } })));
    band.append(tabs);
  }
  band.append(el('span', { class: 'lbl', textContent: '歸到' }), topic.el, el('span', { class: 'badge' + (r.isNew ? ' is-new' : ''), textContent: r.saveAs ? '另存成新筆記' : r.isNew ? '新主題' : '併入現有筆記' }), el('span', { class: 'lbl', textContent: r.category }), el('span', { class: 'grow' }), el('span', { class: 'lbl', textContent: '整理方式' }), level.el);

  const host = el('div');
  const msg = r.saveAs ? '會存成獨立的新筆記，原本的筆記不動。可以直接點進去修改。' : r.isNew ? '這是新主題，內容全部是這次整理出來的。可以直接點進去修改。' : '綠色是這次新增的內容。可以直接點進去修改，按右鍵有更多功能。';
  frame({
    title: '整理結果',
    meta: many ? `${P.results.length} 份筆記` : '',
    band,
    notice: r.fallback ? 'AI 合併時漏了原本筆記的內容，所以沒有採用它的版本。原本的筆記保持不變，新內容以原文附在最後，你可以自己調整位置。' : '',
    body: el('div', { class: 'sheet' }, el('div', { class: 'note' }, el('h1', { textContent: r.title })), host),
    foot: el('div', { class: 'footbar' }, el('span', { class: 'msg', textContent: msg }),
      el('button', { class: 'btn', textContent: '取消，先不整理', onclick: () => {
        P = null;
        view = { type: 'pending' };
        render();
      } }),
      r.isNew ? null : el('button', { class: 'btn', textContent: '另存成新筆記', onclick: saveAsNew }),
      el('button', { class: 'btn btn-primary', textContent: many ? `全部存檔（${P.results.length} 份）` : '存檔', onclick: () => commit().catch(fail) })),
  });
  pv = mountEditor(host, { html: r.edited ?? r.html, oldHtml: r.oldHtml, onUpdate: () => (r.dirty = true) });
}

async function commit() {
  stash();
  const items = P.results.map((r) => {
    const html = r.edited ?? sanitize(r.html);
    return { rel: r.rel, title: r.title, category: r.category, tags: r.tags, summary: r.summary, digest: r.digest, html, md: htmlToMarkdown(html) };
  });
  const saved = await api.commit(items, P.pageIds);
  P = null;
  await reload();
  view = { type: 'note', rel: saved[0].rel };
  render();
  toast(saved.length > 1 ? `已存檔 ${saved.length} 份筆記` : `已存檔：${saved[0].title}`, { action: { label: '復原', run: undo }, duration: 9000 });
}

async function undo() {
  if (!(await showDialog({ title: '復原最近一次整理？', message: '那次整理寫入的筆記會回到整理前的樣子，隨手記的頁面會放回去。', confirmText: '復原' }))) return;
  try {
    await closeOpen();
    await api.undo();
    await reload();
    view = { type: 'pending' };
    render();
    toast('已復原，隨手記的頁面放回去了');
  } catch (e) {
    fail(e);
  }
}

// ---------- 整理紀錄、最近刪除 ----------
function renderLog() {
  const box = el('div', { class: 'listing' });
  let day = '';
  for (const l of lib.log) {
    const d = l.at.slice(0, 10);
    if (d !== day) box.append(el('div', { class: 'logday', textContent: (day = d) }));
    const exists = lib.notes.some((n) => n.rel === l.rel);
    box.append(el('button', { class: 'logrow', disabled: !exists, onclick: () => go({ type: 'note', rel: l.rel }) }, el('b', { textContent: l.title }), el('span', { textContent: l.digest || (l.isNew ? '建立新主題' : '併入新內容') })));
  }
  frame({
    title: '整理紀錄',
    actions: lib.canUndo ? [el('button', { class: 'btn', textContent: '復原最近一次整理', onclick: undo })] : [],
    body: lib.log.length ? box : center(el('h2', { textContent: '還沒有整理紀錄' }), el('p', { textContent: '每次整理存檔後，這裡會列出動過哪些主題。' })),
  });
}

function renderTrash() {
  const box = el('div', { class: 'listing' }, el('p', { textContent: '刪除的筆記會在這裡保留 30 天，之後自動清掉。' }));
  for (const t of lib.trash) {
    const left = Math.max(1, 30 - Math.floor((Date.now() - new Date(t.deletedAt).getTime()) / 86400000));
    box.append(el('div', { class: 'card' }, el('div', { class: 'card-head' },
      el('span', { class: 'grow' }, el('b', { class: 'trash-title', textContent: t.title }), el('span', { textContent: `　${t.category}，還會保留 ${left} 天` })),
      el('button', { class: 'btn btn-sm', textContent: '還原', onclick: async () => {
        try {
          const rel = await api.restoreTrash(t.id);
          await reload();
          view = { type: 'note', rel };
          render();
          toast('筆記已還原');
        } catch (e) {
          fail(e);
        }
      } }),
      el('button', { class: 'btn btn-sm', textContent: '永久刪除', onclick: async () => {
        if (!(await showDialog({ title: `永久刪除「${t.title}」？`, message: '刪除後無法還原。', confirmText: '永久刪除', danger: true }))) return;
        await api.purgeTrash(t.id).catch(fail);
        await reload();
        if (!lib.trash.length) view = { type: 'pending' };
        render();
      } }))));
  }
  frame({ title: '最近刪除', meta: `${lib.trash.length} 份`, body: box });
}

// ---------- 筆記 ----------
async function copyNote(rel) {
  try {
    if (open?.rel === rel) await flush();
    const n = await api.readNote(rel);
    await navigator.clipboard.writeText(`# ${n.meta.title}\n\n${htmlToMarkdown(sanitize(n.html))}`);
    toast('已複製成 Markdown 文字');
  } catch (e) {
    fail(e);
  }
}

async function renderNoteView(rel) {
  if (open) await closeOpen();
  let note;
  try {
    note = await api.readNote(rel);
  } catch {
    view = { type: 'pending' };
    return render();
  }
  if (view.rel !== rel) return; // 讀檔期間使用者已經切到別的畫面
  const meta = { ...lib.notes.find((n) => n.rel === rel), ...note.meta };
  const host = el('div');
  const sheet = el('div', { class: 'sheet' }, el('div', { class: 'note' }, el('h1', { textContent: meta.title })), meta.tags?.length ? el('div', { class: 'tags' }, ...meta.tags.map((t) => el('span', { class: 'tag', textContent: t }))) : null, host);

  const undoBtn = el('button', { class: 'iconbtn', 'aria-label': '復原', 'data-tip': '復原 Ctrl+Z', html: icon('undo'), onclick: () => open?.ed.run('undo') });
  const redoBtn = el('button', { class: 'iconbtn', 'aria-label': '重做', 'data-tip': '重做 Ctrl+Y', html: icon('redo'), onclick: () => open?.ed.run('redo') });
  const more = el('button', { class: 'iconbtn', 'aria-label': '更多動作', 'aria-haspopup': 'menu', html: icon('more') });
  more.addEventListener('click', () => showMenu(more, noteMenu(meta).slice(1), { align: 'right' }));
  frame({
    title: meta.category,
    meta: `更新於 ${meta.updated || ''}`,
    actions: [el('span', { class: 'save-state', id: 'saveState', role: 'status' }), undoBtn, redoBtn, more],
    body: sheet,
  });
  const ed = mountEditor(host, {
    html: note.html,
    placeholder: '直接開始打字。行首打 ## 加空白是小節，- 加空白是清單，[ ] 加空白是待辦。按右鍵有更多功能。',
    onUpdate: () => {
      touch();
      undoBtn.disabled = !ed.can('undo');
      redoBtn.disabled = !ed.can('redo');
    },
  });
  undoBtn.disabled = redoBtn.disabled = true;
  open = { rel, meta, ed, dirty: false, timer: null };
}

async function renameNote(note) {
  const v = await showDialog({ title: '改名', fields: [{ name: 'title', label: '主題名稱', value: note.title }], confirmText: '儲存' });
  if (!v || !v.title || v.title === note.title) return;
  const clash = lib.notes.find((n) => n.rel !== note.rel && sameTitle(n.title, v.title));
  if (clash) return toast(`已經有一份叫「${clash.title}」的筆記，請換個名稱。`, { kind: 'error' });
  try {
    const wasOpen = open?.rel === note.rel;
    if (wasOpen) await closeOpen();
    const next = await api.relocateNote(note.rel, { title: v.title });
    await reload();
    if (wasOpen || view.rel === note.rel) {
      view = { type: 'note', rel: next };
      render();
    }
  } catch (e) {
    fail(e);
  }
}

async function removeNote(note) {
  if (!(await showDialog({ title: `刪除「${note.title}」？`, message: '筆記會移到「最近刪除」，30 天內可以還原。', confirmText: '刪除這份筆記', danger: true }))) return;
  try {
    const wasOpen = open?.rel === note.rel;
    if (wasOpen) await closeOpen();
    await api.deleteNote(note.rel);
    await reload();
    if (wasOpen || view.rel === note.rel) view = { type: 'pending' };
    render();
    toast('筆記已移到「最近刪除」');
  } catch (e) {
    fail(e);
  }
}

async function newNote() {
  if (!(await leaveOk())) return;
  const v = await showDialog({ title: '新增主題', fields: [{ name: 'title', label: '主題名稱', placeholder: '例如：VPN 連線問題' }, { name: 'category', label: '分類', placeholder: '例如：IT 環境', value: lib.notes[0]?.category || '' }], confirmText: '建立並開始寫' });
  if (!v || !v.title) return render();
  const clash = lib.notes.find((n) => sameTitle(n.title, v.title));
  if (clash) {
    toast(`已經有「${clash.title}」這份筆記，直接幫你打開。`);
    view = { type: 'note', rel: clash.rel };
    return render();
  }
  try {
    const rel = await api.writeNote({ title: v.title, category: v.category, tags: [], summary: '', html: '', md: '' });
    await reload();
    view = { type: 'note', rel };
    renderNav();
    await renderNoteView(rel);
    open?.ed.focus();
  } catch (e) {
    fail(e);
  }
}

// ---------- 事件 ----------
let searchTimer;
$('search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(async () => {
    const q = $('search').value.trim();
    searchResults = q ? await api.search(q) : null;
    renderNav();
  }, 200);
});
$('btnNew').addEventListener('click', newNote);
$('btnSettings').addEventListener('click', () => api.openSettings());
$('btnCollapse').addEventListener('click', () => setCollapsed(true));
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.key === '\\') {
    e.preventDefault();
    setCollapsed(!collapsed());
  }
});
document.addEventListener('scroll', () => bubbleFor && showBubble(bubbleFor), true); // 捲動時工具列跟著選取的文字走
addEventListener('blur', flush);
addEventListener('beforeunload', () => {
  flush();
});

api.onProgress((p) => {
  const m = $('workMsg');
  if (m && p.message) m.textContent = p.message;
});
api.onDataChanged(async () => {
  await reload();
  if (busy || P || open) return;
  if (view.type === 'note' && !lib.notes.some((n) => n.rel === view.rel)) view = { type: 'pending' };
  if (view.type !== 'note') render();
});
api.onCommand((cmd) => {
  if (cmd.type === 'organize') startOrganize(cmd);
  else if (cmd.type === 'open') go({ type: 'note', rel: cmd.rel });
});

try {
  if (localStorage.getItem('qn.sideCollapsed')) setCollapsed(true);
} catch {}
reload().then(() => {
  if (busy || P) return;
  if (!pending().length && lib.notes.length) view = { type: 'note', rel: lib.notes[0].rel };
  render();
});
