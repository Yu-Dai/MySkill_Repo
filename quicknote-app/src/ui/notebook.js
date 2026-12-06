const $ = (id) => document.getElementById(id);
const main = $('main');

let lib = { notes: [], pages: [], log: [], canUndo: false, dataDir: '' };
let cfg = {};
let view = { type: 'pending' };
let editing = null; // { rel, dirty }
let P = null; // 整理預覽：{ results, pageIds, cur, level, custom }
let busy = false;
let searchResults = null;

const hasContent = (p) => p.text.trim() || p.images.length;
const pending = () => lib.pages.filter(hasContent);
const sameTitle = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
const fail = (e) => toast(e.message || String(e), { kind: 'error' });

async function reload() {
  [lib, cfg] = await Promise.all([api.listNotes(), api.getConfig()]);
  renderNav();
}

// 有還沒存的修改時先問
async function leaveOk() {
  if (busy) return false;
  if (editing?.dirty && !(await showDialog({ title: '放棄還沒儲存的修改？', message: '這份筆記有修改還沒儲存。', confirmText: '放棄修改', danger: true }))) return false;
  if (P && !(await showDialog({ title: '離開整理結果？', message: '整理結果還沒存檔。離開後隨手記會保持原樣，可以之後再整理。', confirmText: '離開，不存檔', danger: true }))) return false;
  editing = null;
  P = null;
  return true;
}

async function go(next) {
  if (!(await leaveOk())) return;
  view = next;
  render();
}

// ---------- 側欄 ----------
function navItem(active, iconName, title, extra, onClick) {
  return el('button', { class: 'nav-item' + (active ? ' is-active' : ''), onclick: onClick }, iconName ? el('span', { html: icon(iconName) }) : null, el('span', { class: 't', textContent: title }), extra || null);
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
  let cat = null;
  for (const note of lib.notes) {
    if (note.category !== cat) nav.append(el('div', { class: 'nav-group', textContent: (cat = note.category) }));
    nav.append(navItem(view.type === 'note' && view.rel === note.rel, null, note.title, el('small', { textContent: note.updated.slice(5) }), () => go({ type: 'note', rel: note.rel })));
  }
}

// ---------- 畫面骨架 ----------
function frame({ title, meta, actions = [], band, notice, tools, body, foot }) {
  main.textContent = '';
  const top = el('div', { class: 'topbar' }, el('b', { textContent: title }), el('span', { class: 'meta grow', textContent: meta || '' }), ...actions);
  main.append(top);
  if (band) main.append(band);
  if (notice) main.append(el('div', { class: 'notice' }, el('span', { html: icon('alert') }), el('span', { textContent: notice })));
  if (tools) main.append(tools);
  main.append(el('div', { class: 'scroll' }, body));
  if (foot) main.append(foot);
}
const center = (...kids) => el('div', { class: 'center' }, ...kids);

function render() {
  renderNav();
  if (view.type === 'working') return frame({ title: '整理中', body: center(el('span', { class: 'spinner' }), el('h2', { id: 'workMsg', textContent: view.message || '正在整理' }), el('p', { textContent: '視內容多寡，可能需要一兩分鐘。' })) });
  if (view.type === 'preview' && P) return renderPreview();
  if (view.type === 'log') return renderLog();
  if (view.type === 'note') return renderNoteView(view.rel);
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
  const ed = document.querySelector('#pvNote');
  if (ed && P) P.results[P.cur].edited = readNoteHtml(ed);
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
  if (sameTitle(title, r.title)) return;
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

function renderPreview() {
  const r = P.results[P.cur];
  const many = P.results.length > 1;

  const topic = createSelect({
    label: '歸到哪個主題',
    value: r.title,
    options: () => [
      ...(lib.notes.some((n) => sameTitle(n.title, r.title)) ? [] : [{ value: r.title, label: r.title, hint: '新主題' }]),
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
  band.append(el('span', { class: 'lbl', textContent: '歸到' }), topic.el, el('span', { class: 'badge' + (r.isNew ? ' is-new' : ''), textContent: r.isNew ? '新主題' : '併入現有筆記' }), el('span', { class: 'lbl', textContent: r.category }), el('span', { class: 'grow' }), el('span', { class: 'lbl', textContent: '整理方式' }), level.el);

  const note = el('div', { class: 'note marks', id: 'pvNote' });
  renderNote(note, r.edited ?? r.html, lib.dataDir);
  const added = markNew(note, r.oldHtml);
  makeEditable(note, () => (r.dirty = true));
  bindTodo(note, () => (r.dirty = true));

  const msg = r.isNew ? '這是新主題，內容全部是這次整理出來的。可以直接點進去修改。' : added ? '綠色是這次新增的內容。可以直接點進去修改。' : '可以直接點進去修改。';
  frame({
    title: '整理結果',
    meta: many ? `${P.results.length} 份筆記` : '',
    band,
    notice: r.fallback ? 'AI 合併時漏了原本筆記的內容，所以沒有採用它的版本。原本的筆記保持不變，新內容以原文附在最後，你可以自己調整位置。' : '',
    body: el('div', { class: 'sheet' }, el('div', { class: 'note' }, el('h1', { textContent: r.title })), note),
    foot: el('div', { class: 'footbar' }, el('span', { class: 'msg', textContent: msg }),
      el('button', { class: 'btn', textContent: '取消，先不整理', onclick: () => {
        P = null;
        view = { type: 'pending' };
        render();
      } }),
      el('button', { class: 'btn btn-primary', textContent: many ? `全部存檔（${P.results.length} 份）` : '存檔', onclick: () => commit().catch(fail) })),
  });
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
    await api.undo();
    await reload();
    view = { type: 'pending' };
    render();
    toast('已復原，隨手記的頁面放回去了');
  } catch (e) {
    fail(e);
  }
}

// ---------- 整理紀錄 ----------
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

// ---------- 筆記 ----------
async function saveNote(rel, meta, html) {
  return api.writeNote({ rel, title: meta.title, category: meta.category, tags: meta.tags, summary: meta.summary, html, md: htmlToMarkdown(html) });
}

async function renderNoteView(rel, startEditing = false) {
  let note;
  try {
    note = await api.readNote(rel);
  } catch {
    view = { type: 'pending' };
    return render();
  }
  const meta = { ...lib.notes.find((n) => n.rel === rel), ...note.meta };
  const body = el('div', { class: 'note' });
  renderNote(body, note.html, lib.dataDir);
  body.addEventListener('click', (e) => {
    const a = e.target.closest('a[href]');
    if (a) {
      e.preventDefault();
      if (!editing) api.openExternal(a.getAttribute('href'));
    }
  });
  bindTodo(body, async () => {
    if (editing) return (editing.dirty = true);
    try {
      await saveNote(rel, meta, readNoteHtml(body)); // 檢視時勾待辦，直接存
    } catch (e) {
      fail(e);
    }
  });
  const sheet = el('div', { class: 'sheet' }, el('div', { class: 'note' }, el('h1', { textContent: meta.title })), meta.tags?.length ? el('div', { class: 'tags' }, ...meta.tags.map((t) => el('span', { class: 'tag', textContent: t }))) : null, body);

  const show = () => {
    const isEdit = editing?.rel === rel;
    sheet.classList.toggle('is-editing', isEdit);
    let tools = null;
    let actions;
    if (isEdit) {
      tools = el('div', { class: 'tools' });
      buildToolbar(tools, body, () => (editing.dirty = true));
      if (!body.children.length) body.append(el('p', { html: '<br>' }));
      makeEditable(body, () => (editing.dirty = true));
      actions = [
        el('button', { class: 'btn', textContent: '取消', onclick: async () => {
          if (editing.dirty && !(await showDialog({ title: '放棄還沒儲存的修改？', confirmText: '放棄修改', danger: true }))) return;
          editing = null;
          renderNoteView(rel);
        } }),
        el('button', { class: 'btn btn-primary', textContent: '儲存筆記', onclick: async () => {
          try {
            await saveNote(rel, meta, readNoteHtml(body));
            editing = null;
            await reload();
            renderNoteView(rel);
            toast('筆記已儲存');
          } catch (e) {
            fail(e);
          }
        } }),
      ];
    } else {
      const more = el('button', { class: 'iconbtn', 'aria-label': '更多動作', 'aria-haspopup': 'menu', html: icon('more') });
      more.addEventListener('click', () => showMenu(more, [
        { label: '改名或換分類', onPick: () => renameNote(rel, meta, note.html) },
        { label: '在資料夾中顯示', onPick: () => api.revealNote(rel) },
        { separator: true },
        { label: '刪除這份筆記', danger: true, onPick: () => removeNote(rel, meta) },
      ], { align: 'right' }));
      actions = [
        el('button', { class: 'btn', textContent: '複製內容', onclick: async () => {
          try {
            await navigator.clipboard.writeText(`# ${meta.title}\n\n${htmlToMarkdown(readNoteHtml(body))}`);
            toast('已複製成 Markdown 文字');
          } catch (e) {
            fail(e);
          }
        } }),
        el('button', { class: 'btn btn-primary', textContent: '編輯', onclick: () => {
          editing = { rel, dirty: false };
          show();
          body.focus();
        } }),
        more,
      ];
    }
    frame({ title: isEdit ? '編輯中' : meta.category, meta: isEdit ? '只要改內容，排版用上面的按鈕切換' : `更新於 ${meta.updated || ''}`, actions, tools, body: sheet });
  };
  if (startEditing) editing = { rel, dirty: false };
  show();
}

async function renameNote(rel, meta, html) {
  const v = await showDialog({ title: '改名或換分類', fields: [{ name: 'title', label: '主題名稱', value: meta.title }, { name: 'category', label: '分類', value: meta.category }], confirmText: '儲存' });
  if (!v || !v.title) return;
  const clash = lib.notes.find((n) => n.rel !== rel && sameTitle(n.title, v.title));
  if (clash) return toast(`已經有一份叫「${clash.title}」的筆記，請換個名稱。`, { kind: 'error' });
  try {
    const next = await saveNote(rel, { ...meta, title: v.title, category: v.category || meta.category }, html);
    await reload();
    view = { type: 'note', rel: next };
    render();
  } catch (e) {
    fail(e);
  }
}

async function removeNote(rel, meta) {
  if (!(await showDialog({ title: `刪除「${meta.title}」？`, message: '筆記會從筆記本移除。資料夾的 .history 裡會留一份備份。', confirmText: '刪除這份筆記', danger: true }))) return;
  try {
    await api.deleteNote(rel);
    await reload();
    view = { type: 'pending' };
    render();
    toast('筆記已刪除');
  } catch (e) {
    fail(e);
  }
}

async function newNote() {
  if (!(await leaveOk())) return;
  const v = await showDialog({ title: '新增主題', fields: [{ name: 'title', label: '主題名稱', placeholder: '例如：VPN 連線問題' }, { name: 'category', label: '分類', placeholder: '例如：IT 環境', value: lib.notes[0]?.category || '' }], confirmText: '建立並開始寫' });
  if (!v || !v.title) return;
  const clash = lib.notes.find((n) => sameTitle(n.title, v.title));
  if (clash) {
    toast(`已經有「${clash.title}」這份筆記，直接幫你打開。`);
    return go({ type: 'note', rel: clash.rel });
  }
  try {
    const rel = await api.writeNote({ title: v.title, category: v.category, tags: [], summary: '', html: '', md: '' });
    await reload();
    view = { type: 'note', rel };
    renderNav();
    renderNoteView(rel, true);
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

api.onProgress((p) => {
  const m = $('workMsg');
  if (m && p.message) m.textContent = p.message;
});
api.onDataChanged(async () => {
  await reload();
  if (busy || P || editing) return;
  if (view.type === 'note' && !lib.notes.some((n) => n.rel === view.rel)) view = { type: 'pending' };
  if (view.type !== 'note') render();
});
api.onCommand((cmd) => {
  if (cmd.type === 'organize') startOrganize(cmd);
  else if (cmd.type === 'open') go({ type: 'note', rel: cmd.rel });
});

reload().then(() => {
  if (busy || P) return;
  if (!pending().length && lib.notes.length) view = { type: 'note', rel: lib.notes[0].rel };
  render();
});
