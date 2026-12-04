// 資料層：所有筆記都是磁碟上的純檔案（Markdown + 圖片），不依賴 Electron，方便測試與日後建知識庫。
//
// <dataDir>/
//   inbox/pending.json        尚未整理的隨手記
//   inbox/archive/DATE.json   已整理過的原始條目（保留原文，不刪）
//   assets/                   所有貼上的圖片
//   notes/<分類>/<主題>.md     AI 整理後的主題筆記
//   journal/DATE.md           每日日誌（連回主題筆記）
//   .history/                 每次覆寫前的備份
const fs = require('fs');
const path = require('path');

const pad = (n) => String(n).padStart(2, '0');
function dateStr(d = new Date()) {
  d = new Date(d);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function timeStr(d = new Date()) {
  d = new Date(d);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function stamp(d = new Date()) {
  return `${dateStr(d).replace(/-/g, '')}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

// Windows 檔名不允許的字元
function safeName(s) {
  const n = String(s || '')
    .replace(/[\\/:*?"<>|\r\n\t]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[. ]+|[. ]+$/g, '')
    .slice(0, 80);
  return n || '未命名';
}

function parseNote(raw) {
  const meta = {};
  let body = raw;
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
  if (m) {
    body = raw.slice(m[0].length);
    for (const line of m[1].split(/\r?\n/)) {
      const i = line.indexOf(':');
      if (i < 0) continue;
      const k = line.slice(0, i).trim();
      let v = line.slice(i + 1).trim();
      if (k === 'tags') {
        v = v.replace(/^\[|\]$/g, '').split(',').map((t) => t.trim()).filter(Boolean);
      }
      meta[k] = v;
    }
  }
  return { meta, body: body.replace(/^\s+/, '') };
}

function formatNote(meta, body) {
  const one = (s) => String(s || '').replace(/\r?\n/g, ' ').trim();
  const tags = (meta.tags || []).map((t) => one(t).replace(/[,\[\]]/g, '')).filter(Boolean);
  return [
    '---',
    `title: ${one(meta.title)}`,
    `category: ${one(meta.category)}`,
    `tags: [${tags.join(', ')}]`,
    `updated: ${one(meta.updated)}`,
    `summary: ${one(meta.summary)}`,
    '---',
    '',
    `# ${one(meta.title)}`,
    '',
    String(body || '').replace(/^\s*# .*\r?\n/, '').trim(),
    '',
  ].join('\n');
}

class Store {
  constructor(dataDir) {
    this.dir = dataDir;
    for (const d of ['inbox/archive', 'assets', 'notes', 'journal', '.history']) {
      fs.mkdirSync(path.join(dataDir, d), { recursive: true });
    }
  }

  p(...parts) {
    return path.join(this.dir, ...parts);
  }

  // 只允許讀寫 dataDir 內的 notes/ 與 journal/
  resolveDoc(rel) {
    const abs = path.resolve(this.dir, rel);
    const ok = ['notes', 'journal'].some((d) => abs.startsWith(this.p(d) + path.sep));
    if (!ok || !abs.endsWith('.md')) throw new Error('不允許的路徑：' + rel);
    return abs;
  }

  writeAtomic(file, content) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, content);
    fs.renameSync(tmp, file);
  }

  // ---------- 隨手記（inbox） ----------
  listEntries() {
    try {
      return JSON.parse(fs.readFileSync(this.p('inbox', 'pending.json'), 'utf8'));
    } catch {
      return [];
    }
  }

  saveEntries(list) {
    this.writeAtomic(this.p('inbox', 'pending.json'), JSON.stringify(list, null, 2));
  }

  // images: [dataURL 字串]
  addEntry({ text, images = [] }) {
    const now = new Date();
    const id = `${stamp(now)}-${Math.random().toString(36).slice(2, 6)}`;
    const files = [];
    images.forEach((dataUrl, i) => {
      const m = /^data:image\/(\w+);base64,(.+)$/s.exec(dataUrl || '');
      if (!m) return;
      const ext = m[1] === 'jpeg' ? 'jpg' : m[1].toLowerCase();
      const name = `${id}-${i + 1}.${ext}`;
      fs.writeFileSync(this.p('assets', name), Buffer.from(m[2], 'base64'));
      files.push(name);
    });
    const entry = { id, ts: now.toISOString(), text: String(text || '').trim(), images: files };
    if (!entry.text && !files.length) return null;
    const list = this.listEntries();
    list.push(entry);
    this.saveEntries(list);
    return entry;
  }

  updateEntry(id, text) {
    const list = this.listEntries();
    const e = list.find((x) => x.id === id);
    if (e) {
      e.text = String(text || '').trim();
      this.saveEntries(list);
    }
    return e;
  }

  deleteEntry(id) {
    const list = this.listEntries();
    const e = list.find((x) => x.id === id);
    if (!e) return;
    for (const f of e.images) fs.rmSync(this.p('assets', f), { force: true });
    this.saveEntries(list.filter((x) => x.id !== id));
  }

  // 整理完成：原始條目搬到 archive（保留原文以便追查）
  archiveEntries(ids) {
    const set = new Set(ids);
    const list = this.listEntries();
    const done = list.filter((e) => set.has(e.id));
    const byDate = {};
    for (const e of done) (byDate[dateStr(e.ts)] ||= []).push(e);
    for (const [d, items] of Object.entries(byDate)) {
      const f = this.p('inbox', 'archive', `${d}.json`);
      let old = [];
      try {
        old = JSON.parse(fs.readFileSync(f, 'utf8'));
      } catch {}
      this.writeAtomic(f, JSON.stringify(old.concat(items), null, 2));
    }
    this.saveEntries(list.filter((e) => !set.has(e.id)));
  }

  // ---------- 主題筆記 ----------
  listNotes() {
    const out = [];
    const root = this.p('notes');
    for (const cat of fs.readdirSync(root, { withFileTypes: true })) {
      if (!cat.isDirectory()) continue;
      for (const f of fs.readdirSync(path.join(root, cat.name))) {
        if (!f.endsWith('.md')) continue;
        const rel = `notes/${cat.name}/${f}`;
        const { meta } = parseNote(fs.readFileSync(path.join(root, cat.name, f), 'utf8'));
        out.push({
          rel,
          title: meta.title || f.slice(0, -3),
          category: meta.category || cat.name,
          tags: meta.tags || [],
          updated: meta.updated || '',
          summary: meta.summary || '',
        });
      }
    }
    return out.sort((a, b) => a.category.localeCompare(b.category, 'zh-Hant') || a.title.localeCompare(b.title, 'zh-Hant'));
  }

  findNote(title) {
    const t = String(title || '').trim().toLowerCase();
    return this.listNotes().find((n) => n.title.trim().toLowerCase() === t);
  }

  readDoc(rel) {
    return fs.readFileSync(this.resolveDoc(rel), 'utf8');
  }

  readNote(rel) {
    return parseNote(this.readDoc(rel));
  }

  backup(rel) {
    const abs = this.resolveDoc(rel);
    if (!fs.existsSync(abs)) return;
    const name = `${stamp()}__${rel.replace(/[\\/]/g, '__')}`;
    fs.copyFileSync(abs, this.p('.history', name));
  }

  // 使用者手動編輯整份檔案
  saveDoc(rel, raw) {
    this.backup(rel);
    this.writeAtomic(this.resolveDoc(rel), raw);
  }

  deleteDoc(rel) {
    this.backup(rel);
    fs.rmSync(this.resolveDoc(rel), { force: true });
  }

  // AI 整理後寫入；回傳 rel
  writeNote({ rel, title, category, tags, summary, body }) {
    if (!rel) {
      const base = `notes/${safeName(category || '未分類')}/${safeName(title)}`;
      rel = `${base}.md`;
      for (let i = 2; fs.existsSync(this.p(rel)); i++) rel = `${base} (${i}).md`;
    }
    this.backup(rel);
    this.writeAtomic(
      this.resolveDoc(rel),
      formatNote({ title, category, tags, summary, updated: dateStr() }, body)
    );
    return rel;
  }

  // ---------- 日誌 ----------
  listJournal() {
    return fs
      .readdirSync(this.p('journal'))
      .filter((f) => f.endsWith('.md'))
      .sort()
      .reverse()
      .map((f) => ({ rel: `journal/${f}`, title: f.slice(0, -3) }));
  }

  appendJournal(date, lines) {
    const f = this.p('journal', `${date}.md`);
    const head = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').replace(/\s+$/, '') + '\n' : `# ${date} 日誌\n\n`;
    this.writeAtomic(f, head + lines.join('\n') + '\n');
  }

  // ---------- 搜尋 ----------
  search(q) {
    q = String(q || '').trim().toLowerCase();
    if (!q) return [];
    const docs = [...this.listNotes(), ...this.listJournal()];
    const out = [];
    for (const d of docs) {
      const raw = this.readDoc(d.rel);
      const i = raw.toLowerCase().indexOf(q);
      if (i < 0 && !d.title.toLowerCase().includes(q)) continue;
      const snippet = i < 0 ? '' : raw.slice(Math.max(0, i - 30), i + 60).replace(/\s+/g, ' ');
      out.push({ rel: d.rel, title: d.title, category: d.category || '日誌', snippet });
    }
    return out;
  }
}

module.exports = { Store, parseNote, formatNote, safeName, dateStr, timeStr };
