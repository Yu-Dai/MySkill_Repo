// 資料層：全部是磁碟上的一般檔案，不依賴 Electron。
//
// <dataDir>/
//   pages.json                 隨手記的頁面（還沒整理的）
//   assets/                    貼上的圖片
//   notes/<分類>/<主題>.html    整理後的筆記（可直接用瀏覽器開）
//   kb/<分類>/<主題>.md         給知識庫用的 Markdown，每次存檔自動同步
//   archive/DATE.json          整理過的隨手記原文（永久留底）
//   log.json                   整理紀錄
//   undo.json                  最近一次整理的復原資料
//   .history/                  每次覆寫前的備份
//   .trash/                    最近刪除的筆記，保留 30 天
//   _style/                    筆記檔案用的樣式（由 App 寫入）
const fs = require('fs');
const path = require('path');

const pad = (n) => String(n).padStart(2, '0');
function dateStr(d = new Date()) {
  d = new Date(d);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function stamp(d = new Date()) {
  return `${dateStr(d).replace(/-/g, '')}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}
const uid = () => `${stamp()}-${Math.random().toString(36).slice(2, 6)}`;

// Windows 檔名不允許的字元
function safeName(s) {
  const n = String(s || '')
    .replace(/[\\/:*?"<>|\r\n\t]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[. ]+|[. ]+$/g, '')
    .slice(0, 80);
  return n || '未命名';
}

const escAttr = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r?\n/g, ' ');
const unesc = (s) => String(s ?? '').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const htmlToText = (html) => unesc(String(html || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ')).replace(/\s+/g, ' ').trim();

const BODY_OPEN = '<!--qn:body-->';
const BODY_CLOSE = '<!--/qn:body-->';

function formatNoteFile(meta, body) {
  const m = (name, v) => `<meta name="qn:${name}" content="${escAttr(v)}">`;
  return `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<title>${escAttr(meta.title)}</title>
${m('title', meta.title)}
${m('category', meta.category)}
${m('tags', (meta.tags || []).join(','))}
${m('summary', meta.summary)}
${m('updated', meta.updated)}
<link rel="stylesheet" href="../../_style/sam-brand.css">
<link rel="stylesheet" href="../../_style/note.css">
</head>
<body class="note-file">
<article class="note">
<h1>${escAttr(meta.title)}</h1>
${BODY_OPEN}
${String(body || '').trim()}
${BODY_CLOSE}
</article>
</body>
</html>
`;
}

function parseNoteFile(raw) {
  const meta = {};
  for (const m of raw.matchAll(/<meta name="qn:(\w+)" content="([^"]*)">/g)) meta[m[1]] = unesc(m[2]);
  meta.tags = meta.tags ? meta.tags.split(',').map((t) => t.trim()).filter(Boolean) : [];
  const a = raw.indexOf(BODY_OPEN);
  const b = raw.lastIndexOf(BODY_CLOSE);
  const html = a >= 0 && b > a ? raw.slice(a + BODY_OPEN.length, b).trim() : '';
  return { meta, html };
}

class Store {
  constructor(dataDir, styleFrom) {
    this.dir = dataDir;
    for (const d of ['assets', 'notes', 'kb', 'archive', '.history', '.trash', '_style']) {
      fs.mkdirSync(path.join(dataDir, d), { recursive: true });
    }
    if (styleFrom) this.installStyle(styleFrom);
  }

  // 讓 notes/ 裡的 HTML 檔單獨用瀏覽器開也有樣式
  installStyle({ brandCss, noteCss, fontsDir }) {
    try {
      fs.copyFileSync(brandCss, this.p('_style', 'sam-brand.css'));
      fs.copyFileSync(noteCss, this.p('_style', 'note.css'));
      fs.mkdirSync(this.p('_style', 'fonts'), { recursive: true });
      for (const f of fs.readdirSync(fontsDir)) fs.copyFileSync(path.join(fontsDir, f), this.p('_style', 'fonts', f));
    } catch {
      /* 樣式複製失敗不影響筆記本身 */
    }
  }

  p(...parts) {
    return path.join(this.dir, ...parts);
  }

  readJson(file, fallback) {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return fallback;
    }
  }

  writeAtomic(file, content) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, content);
    fs.renameSync(tmp, file);
  }

  // 只允許存取 notes/ 內的 .html
  resolveNote(rel) {
    const abs = path.resolve(this.dir, String(rel));
    if (!abs.startsWith(this.p('notes') + path.sep) || !abs.endsWith('.html')) throw new Error('不允許的路徑：' + rel);
    return abs;
  }

  kbPath(rel) {
    return this.p('kb', rel.replace(/^notes[\\/]/, '').replace(/\.html$/, '.md'));
  }

  // ---------- 隨手記頁面 ----------
  listPages() {
    let pages = this.readJson(this.p('pages.json'), []);
    if (!pages.length) {
      pages = [{ id: uid(), text: '', images: [], updated: new Date().toISOString() }];
      this.savePages(pages);
    }
    return pages;
  }

  savePages(pages) {
    this.writeAtomic(this.p('pages.json'), JSON.stringify(pages, null, 2));
  }

  addPage() {
    const pages = this.listPages();
    // 已經有空白頁就直接用它，避免空白頁越積越多
    const blank = pages.find((p) => !p.text.trim() && !p.images.length);
    if (blank) return blank;
    const page = { id: uid(), text: '', images: [], updated: new Date().toISOString() };
    pages.push(page);
    this.savePages(pages);
    return page;
  }

  updatePage(id, text) {
    const pages = this.listPages();
    const page = pages.find((p) => p.id === id);
    if (!page) return null;
    page.text = String(text ?? '');
    page.updated = new Date().toISOString();
    this.savePages(pages);
    return page;
  }

  // 把貼上的圖片存進 assets/，回傳檔名；不是圖片就回傳 null
  addAsset(dataUrl) {
    const m = /^data:image\/(png|jpeg|gif|webp|bmp);base64,(.+)$/s.exec(dataUrl || '');
    if (!m) return null;
    const name = `${uid()}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`;
    fs.writeFileSync(this.p('assets', name), Buffer.from(m[2], 'base64'));
    return name;
  }

  addImages(id, dataUrls) {
    const pages = this.listPages();
    const page = pages.find((p) => p.id === id);
    if (!page) return null;
    for (const dataUrl of dataUrls || []) {
      const name = this.addAsset(dataUrl);
      if (name) page.images.push(name);
    }
    page.updated = new Date().toISOString();
    this.savePages(pages);
    return page;
  }

  removeImage(id, file) {
    const pages = this.listPages();
    const page = pages.find((p) => p.id === id);
    if (!page || !page.images.includes(file)) return page;
    page.images = page.images.filter((f) => f !== file);
    fs.rmSync(this.p('assets', path.basename(file)), { force: true });
    this.savePages(pages);
    return page;
  }

  deletePage(id) {
    const pages = this.listPages();
    const page = pages.find((p) => p.id === id);
    if (!page) return;
    for (const f of page.images) fs.rmSync(this.p('assets', path.basename(f)), { force: true });
    this.savePages(pages.filter((p) => p.id !== id));
    this.listPages(); // 確保至少留一頁
  }

  // ---------- 筆記 ----------
  listNotes() {
    const out = [];
    const root = this.p('notes');
    for (const cat of fs.readdirSync(root, { withFileTypes: true })) {
      if (!cat.isDirectory()) continue;
      for (const f of fs.readdirSync(path.join(root, cat.name))) {
        if (!f.endsWith('.html')) continue;
        const { meta } = parseNoteFile(fs.readFileSync(path.join(root, cat.name, f), 'utf8'));
        out.push({
          rel: `notes/${cat.name}/${f}`,
          title: meta.title || f.slice(0, -5),
          category: meta.category || cat.name,
          tags: meta.tags,
          summary: meta.summary || '',
          updated: meta.updated || '',
        });
      }
    }
    return out.sort((a, b) => a.category.localeCompare(b.category, 'zh-Hant') || a.title.localeCompare(b.title, 'zh-Hant'));
  }

  findNote(title) {
    const t = String(title || '').trim().toLowerCase();
    return this.listNotes().find((n) => n.title.trim().toLowerCase() === t);
  }

  readNote(rel) {
    return { rel, ...parseNoteFile(fs.readFileSync(this.resolveNote(rel), 'utf8')) };
  }

  backup(rel) {
    const abs = this.resolveNote(rel);
    if (fs.existsSync(abs)) fs.copyFileSync(abs, this.p('.history', `${stamp()}__${rel.replace(/[\\/]/g, '__')}`));
  }

  // 新增或覆寫。標題或分類改了就搬檔案。回傳新的 rel。
  writeNote({ rel, title, category, tags, summary, html, md }) {
    title = String(title || '').trim() || '未命名';
    category = String(category || '').trim() || '未分類';
    const wanted = `notes/${safeName(category)}/${safeName(title)}`;
    let target = rel;
    if (!rel || rel.replace(/( \(\d+\))?\.html$/, '') !== wanted) {
      target = `${wanted}.html`;
      for (let i = 2; fs.existsSync(this.p(target)) && target !== rel; i++) target = `${wanted} (${i}).html`;
    }
    if (rel) this.backup(rel);
    this.writeAtomic(this.resolveNote(target), formatNoteFile({ title, category, tags: tags || [], summary: summary || '', updated: dateStr() }, html));
    if (rel && rel !== target) this.removeFiles(rel);
    const front = ['---', `title: ${title}`, `category: ${category}`, `tags: [${(tags || []).join(', ')}]`, `updated: ${dateStr()}`, `summary: ${String(summary || '').replace(/\r?\n/g, ' ')}`, '---', '', `# ${title}`, '', String(md || htmlToText(html)).trim(), ''];
    this.writeAtomic(this.kbPath(target), front.join('\n'));
    return target;
  }

  removeFiles(rel) {
    fs.rmSync(this.resolveNote(rel), { force: true });
    fs.rmSync(this.kbPath(rel), { force: true });
    for (const base of ['notes', 'kb']) {
      const dir = path.dirname(base === 'notes' ? this.resolveNote(rel) : this.kbPath(rel));
      try {
        if (!fs.readdirSync(dir).length) fs.rmdirSync(dir);
      } catch {}
    }
  }

  // 知識庫 Markdown 的內文（去掉開頭的資料欄位與標題）
  kbBody(rel) {
    try {
      return fs.readFileSync(this.kbPath(rel), 'utf8').replace(/^---\n[\s\S]*?\n---\n+/, '').replace(/^# .*\n+/, '');
    } catch {
      return undefined;
    }
  }

  // 改名或換分類：內容不動，只搬位置
  relocate(rel, { title, category }) {
    const { meta, html } = this.readNote(rel);
    return this.writeNote({ rel, title: title || meta.title, category: category || meta.category, tags: meta.tags, summary: meta.summary, html, md: this.kbBody(rel) });
  }

  renameCategory(from, to) {
    to = String(to || '').trim();
    if (!to || to === from) return;
    for (const n of this.listNotes().filter((x) => x.category === from)) this.relocate(n.rel, { category: to });
  }

  // 刪除：搬到 .trash/，30 天內可以還原
  deleteNote(rel) {
    const { meta, html } = this.readNote(rel);
    const id = uid();
    this.writeAtomic(this.p('.trash', `${id}.json`), JSON.stringify({ id, deletedAt: new Date().toISOString(), meta, html, md: this.kbBody(rel) }));
    this.removeFiles(rel);
  }

  listTrash() {
    const out = [];
    for (const f of fs.readdirSync(this.p('.trash'))) {
      if (!f.endsWith('.json')) continue;
      const t = this.readJson(this.p('.trash', f), null);
      if (!t) continue;
      if (Date.now() - new Date(t.deletedAt).getTime() > 30 * 86400000) fs.rmSync(this.p('.trash', f), { force: true });
      else out.push({ id: t.id, title: t.meta.title, category: t.meta.category, deletedAt: t.deletedAt });
    }
    return out.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
  }

  trashFile(id) {
    if (!/^[\w-]+$/.test(String(id))) throw new Error('不允許的項目：' + id);
    return this.p('.trash', `${id}.json`);
  }

  restoreTrash(id) {
    const t = this.readJson(this.trashFile(id), null);
    if (!t) throw new Error('這份筆記已經不在「最近刪除」裡。');
    let title = t.meta.title;
    for (let i = 2; this.findNote(title); i++) title = `${t.meta.title} (${i})`;
    const rel = this.writeNote({ title, category: t.meta.category, tags: t.meta.tags, summary: t.meta.summary, html: t.html, md: t.md });
    fs.rmSync(this.trashFile(id), { force: true });
    return rel;
  }

  purgeTrash(id) {
    fs.rmSync(this.trashFile(id), { force: true });
  }

  search(q) {
    q = String(q || '').trim().toLowerCase();
    if (!q) return [];
    const out = [];
    for (const n of this.listNotes()) {
      const text = htmlToText(this.readNote(n.rel).html);
      const i = text.toLowerCase().indexOf(q);
      if (i < 0 && !n.title.toLowerCase().includes(q)) continue;
      out.push({ ...n, snippet: i < 0 ? '' : text.slice(Math.max(0, i - 24), i + 56) });
    }
    return out;
  }

  // ---------- 整理：寫入、紀錄、復原 ----------
  // items: [{ rel?, title, category, tags, summary, html, md, digest }]；pageIds: 這次整理掉的隨手記頁面
  commit(items, pageIds) {
    const ids = new Set(pageIds);
    const pages = this.listPages();
    const done = pages.filter((p) => ids.has(p.id));
    const undo = { at: new Date().toISOString(), pages: done, notes: [] };
    const log = this.readJson(this.p('log.json'), []);
    const saved = [];
    for (const it of items) {
      const prev = it.rel && fs.existsSync(this.resolveNote(it.rel)) ? fs.readFileSync(this.resolveNote(it.rel), 'utf8') : null;
      const prevMd = prev !== null && fs.existsSync(this.kbPath(it.rel)) ? fs.readFileSync(this.kbPath(it.rel), 'utf8') : null;
      const rel = this.writeNote(it);
      undo.notes.push({ rel, prevRel: prev === null ? null : it.rel, prev, prevMd });
      log.unshift({ at: undo.at, rel, title: it.title, digest: it.digest || '', isNew: prev === null });
      saved.push({ rel, title: it.title });
    }
    if (done.length) {
      const f = this.p('archive', `${dateStr()}.json`);
      this.writeAtomic(f, JSON.stringify(this.readJson(f, []).concat(done.map((p) => ({ ...p, organizedAt: undo.at }))), null, 2));
    }
    this.savePages(pages.filter((p) => !ids.has(p.id)));
    this.listPages();
    this.writeAtomic(this.p('log.json'), JSON.stringify(log.slice(0, 500), null, 2));
    this.writeAtomic(this.p('undo.json'), JSON.stringify(undo));
    return saved;
  }

  canUndo() {
    return fs.existsSync(this.p('undo.json'));
  }

  undo() {
    const u = this.readJson(this.p('undo.json'), null);
    if (!u) return false;
    for (const n of u.notes) {
      this.backup(n.rel);
      this.removeFiles(n.rel);
      if (n.prev !== null) {
        this.writeAtomic(this.resolveNote(n.prevRel), n.prev);
        if (n.prevMd !== null) this.writeAtomic(this.kbPath(n.prevRel), n.prevMd);
      }
    }
    const pages = this.listPages().filter((p) => p.text.trim() || p.images.length);
    this.savePages([...u.pages, ...pages]);
    this.writeAtomic(this.p('log.json'), JSON.stringify(this.readJson(this.p('log.json'), []).filter((l) => l.at !== u.at), null, 2));
    fs.rmSync(this.p('undo.json'), { force: true });
    return true;
  }

  listLog() {
    return this.readJson(this.p('log.json'), []);
  }
}

module.exports = { Store, formatNoteFile, parseNoteFile, safeName, dateStr, htmlToText, escAttr };
