const $ = (id) => document.getElementById(id);
const PENDING = '#pending';

let state = { notes: [], journal: [], dataDir: '', entries: [] };
let current = null; // rel 或 PENDING
let editing = false;
let organizing = false;
let searchResults = null;

function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  Object.assign(e, props);
  e.append(...kids);
  return e;
}

function setMeta(text, err = false) {
  $('meta').textContent = text;
  $('meta').title = text;
  $('meta').classList.toggle('err', err);
}

async function load() {
  const [lib, entries] = await Promise.all([api.listNotes(), api.listEntries()]);
  state = { ...lib, entries };
  renderNav();
}

function navItem(rel, title, extra) {
  const a = el('a', { className: rel === current ? 'active' : '' }, el('span', { className: 't', textContent: title }));
  if (extra) a.append(el('small', { textContent: extra }));
  a.onclick = () => open(rel);
  return a;
}

function renderNav() {
  const nav = $('nav');
  nav.textContent = '';
  if (searchResults) {
    nav.append(el('div', { className: 'group', textContent: `搜尋結果（${searchResults.length}）` }));
    for (const r of searchResults) {
      nav.append(navItem(r.rel, r.title, r.category));
      if (r.snippet) nav.append(el('span', { className: 'snippet', textContent: '…' + r.snippet + '…' }));
    }
    return;
  }
  nav.append(navItem(PENDING, '待整理', String(state.entries.length)));
  let cat = null;
  for (const n of state.notes) {
    if (n.category !== cat) {
      cat = n.category;
      nav.append(el('div', { className: 'group', textContent: cat }));
    }
    nav.append(navItem(n.rel, n.title, n.updated.slice(5)));
  }
  if (state.journal.length) {
    nav.append(el('div', { className: 'group', textContent: '每日日誌' }));
    for (const j of state.journal.slice(0, 60)) nav.append(navItem(j.rel, j.title));
  }
}

async function open(rel) {
  if (editing && !confirm('尚未儲存的修改會遺失，確定離開？')) return;
  editing = false;
  current = rel;
  renderNav();
  if (rel === PENDING) return renderPending();
  try {
    renderDoc(rel, await api.readDoc(rel));
  } catch {
    current = PENDING;
    renderNav();
    renderPending();
  }
}

function stripFrontmatter(raw) {
  return raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
}

function renderDoc(rel, raw) {
  const note = state.notes.find((n) => n.rel === rel);
  const doc = el('div', { className: 'doc' });
  doc.innerHTML = api.renderMarkdown(stripFrontmatter(raw));

  // 相對路徑的圖片與筆記連結
  const base = api.baseUrl(state.dataDir, rel);
  for (const img of doc.querySelectorAll('img')) {
    const src = img.getAttribute('src') || '';
    if (!/^[a-z]+:/i.test(src)) img.src = new URL(src, base).href;
  }
  for (const a of doc.querySelectorAll('a')) {
    const href = a.getAttribute('href') || '';
    a.onclick = (e) => {
      e.preventDefault();
      if (/^[a-z]+:/i.test(href)) return; // 外部連結不在 App 內開啟
      const target = decodeURIComponent(new URL(href, base).href).slice(decodeURIComponent(api.baseUrl(state.dataDir, 'x')).length);
      if (target.endsWith('.md')) open(target);
    };
  }
  if (note?.tags.length) {
    const tags = el('p');
    note.tags.forEach((t) => tags.append(el('span', { className: 'tag', textContent: t })));
    doc.querySelector('h1')?.after(tags);
  }

  $('content').replaceChildren(doc);
  $('content').scrollTop = 0;
  setMeta(note ? `${note.category} ／ 更新於 ${note.updated}` : rel);

  const btnCopy = el('button', { textContent: '複製 Markdown' });
  btnCopy.onclick = async () => {
    await navigator.clipboard.writeText(stripFrontmatter(raw).trim());
    btnCopy.textContent = '已複製 ✓';
    setTimeout(() => (btnCopy.textContent = '複製 Markdown'), 1500);
  };
  const btnEdit = el('button', { textContent: '編輯' });
  btnEdit.onclick = () => renderEditor(rel, raw);
  const btnReveal = el('button', { textContent: '在資料夾顯示' });
  btnReveal.onclick = () => api.revealDoc(rel);
  const btnDel = el('button', { className: 'danger', textContent: '刪除' });
  btnDel.onclick = async () => {
    if (!confirm('刪除這份筆記？（備份會保留在 .history 資料夾）')) return;
    await api.deleteDoc(rel);
    current = PENDING;
    await load();
    renderPending();
  };
  $('actions').replaceChildren(btnCopy, ' ', btnEdit, ' ', btnReveal, ' ', btnDel);
}

function renderEditor(rel, raw) {
  editing = true;
  const ta = el('textarea', { className: 'editor', value: raw, spellcheck: false });
  $('content').replaceChildren(ta);
  ta.focus();
  const btnSave = el('button', { className: 'primary', textContent: '儲存' });
  btnSave.onclick = async () => {
    await api.saveDoc(rel, ta.value);
    editing = false;
    await load();
    renderDoc(rel, ta.value);
  };
  const btnCancel = el('button', { textContent: '取消' });
  btnCancel.onclick = () => {
    editing = false;
    renderDoc(rel, raw);
  };
  $('actions').replaceChildren(btnCancel, ' ', btnSave);
  setMeta('編輯中：' + rel);
}

function fmtTime(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function renderPending() {
  const box = el('div', { className: 'pending' });
  if (!state.entries.length) {
    box.append(
      el('div', { className: 'empty' }, '沒有待整理的隨手記。', el('br'), '在便利貼寫點東西，按 Ctrl+Enter 存入。')
    );
  } else {
    box.append(
      el('h2', { textContent: `待整理（${state.entries.length}）` }),
      el('p', { className: 'hint', textContent: '點文字可直接修改。按「交給 AI 整理」後，內容會併入對應的主題筆記。' })
    );
    for (const e of state.entries) {
      const text = el('div', { className: 'text', textContent: e.text, contentEditable: 'plaintext-only' });
      text.onblur = () => {
        if (text.innerText.trim() !== e.text) api.updateEntry(e.id, text.innerText);
      };
      const del = el('button', { className: 'ghost', textContent: '刪除' });
      del.onclick = () => api.deleteEntry(e.id);
      const card = el('div', { className: 'entry' }, el('div', { className: 'head' }, el('span', { textContent: fmtTime(e.ts) }), del), text);
      for (const f of e.images) card.append(el('img', { src: api.assetUrl(state.dataDir, f), alt: '貼上的圖片' }));
      box.append(card);
    }
  }
  $('content').replaceChildren(box);
  if (!organizing) setMeta('便利貼存入的內容會先放在這裡');
  const btn = el('button', { className: 'primary', textContent: organizing ? '整理中…' : '交給 AI 整理', disabled: organizing || !state.entries.length });
  btn.onclick = organize;
  $('actions').replaceChildren(btn);
}

async function organize() {
  organizing = true;
  renderPending();
  try {
    const r = await api.organize();
    organizing = false;
    await load();
    if (r.groups[0]) await open(r.groups[0].rel);
    setMeta(`已整理：${r.groups.map((g) => (g.isNew ? '＋' : '') + g.title).join('、')}`);
  } catch (e) {
    organizing = false;
    await load();
    if (current === PENDING) renderPending();
    setMeta(e.message, true);
  }
}

let searchTimer;
$('search').oninput = () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(async () => {
    const q = $('search').value.trim();
    searchResults = q ? await api.search(q) : null;
    renderNav();
  }, 200);
};
$('btnFolder').onclick = () => api.openDataDir();
$('btnSettings').onclick = () => api.openSettings();

api.onProgress((p) => {
  if (p.step === 'route' || p.step === 'merge') setMeta(p.message);
});
api.onDataChanged(async () => {
  await load();
  if (current === PENDING && !editing) renderPending();
});
api.onNotebookOpen((rel) => open(rel));
api.organizeBusy().then((b) => (organizing = b));

load().then(() => {
  const want = decodeURIComponent(location.hash.slice(1));
  open(want || (state.entries.length || !state.notes.length ? PENDING : state.notes[0].rel));
});
