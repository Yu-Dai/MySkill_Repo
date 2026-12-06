// AI 整理流程（OpenAI 相容 /chat/completions）
//
// 兩階段，讓中小型模型也穩定：
//   1. 分派（route）：隨手記的內容各自歸到哪個主題，一頁可以拆成多個主題。輸出 JSON。
//   2. 合併（merge）：逐主題把新內容併入現有筆記。輸出受限的 HTML 片段。
// 模型不一定可靠，所以程式端另外把關：原文不可漏、圖片不可漏、舊筆記不可縮水。
const fs = require('fs');
const { htmlToText, escAttr, dateStr } = require('./store');

const IMG_PREFIX = '../../assets/'; // notes/<分類>/<主題>.html 相對於 assets/
const REWRITE_LIMIT = 8000; // 現有筆記超過這個字數就不讓模型重寫，只附加新段落

const LEVELS = {
  1: '【整理程度：只排版歸類】使用者寫的每一個字都必須原樣保留：不改寫、不修錯字、不刪減、不增加任何內容。你只能決定每句話放在哪個小節、用哪種元件呈現，以及替小節取標題。',
  2: '【整理程度：修正語句】可以修正錯字、標點與不通順的句子，補上省略的主詞讓句子完整。不可刪減資訊、不可濃縮、不可加入原文沒有的資訊。',
  3: '【整理程度：濃縮改寫】可以合併重複內容、精簡語句、重新組織段落。所有事實（數字、名稱、指令、路徑、日期、人名）必須保留。可以用結論框標出重點，但只能是原文已經有的結論。不可加入原文沒有的資訊或建議。',
  4: '【整理程度：可自行補充】可以濃縮改寫（所有事實必須保留），另外可以補充你確定的相關背景或說明。你補充的內容必須全部放在 <aside class="callout ai"> 裡，不可混進其他段落。',
};

const ROUTE_SYSTEM = `你是筆記歸檔助手。使用者工作時在便利貼上隨手記東西，你要判斷每一頁的內容該歸到哪個「主題筆記」。

規則：
1. 優先歸入「現有主題」，title 必須一字不差照抄。確實無關才建立新主題。
2. 主題是一個專案、系統、工具、議題或會議系列。不要用日期當主題。
3. 一頁通常是一個主題。只有當一頁明顯寫了互不相干的事，才把它拆到不同主題。
4. 不同頁寫的是同一件事，就歸到同一個主題。
5. text 必須是從原文逐字複製的片段，不可改寫。每一頁的每一行都要出現在某個主題裡。
6. category 盡量沿用現有分類，分類數量保持精簡。
7. summary 是這份主題筆記在講什麼的一句話；digest 是這次新增了什麼的一句話。只描述事實。
8. 使用繁體中文。

只輸出 JSON，不要任何其他文字：
{"groups":[{"title":"主題名稱","category":"分類","tags":["標籤"],"summary":"…","digest":"…","items":[{"page":"頁面 id","text":"原文片段"}],"images":["圖片檔名"]}]}`;

const MERGE_SYSTEM = `你是筆記整理員，負責把使用者的隨手記整理成筆記。你不是顧問，不要給建議。

輸出格式：
- 只輸出筆記內文的 HTML 片段。不要開場白、結語、說明，不要 Markdown，不要 \`\`\` 包裹。
- 只能使用這些標籤：<h2> <h3> <p> <ul> <ol> <li> <table> <thead> <tbody> <tr> <th> <td> <pre> <code> <strong> <mark> <a href> <figure> <img> <figcaption> <details> <summary> <aside>
- 待辦清單：<ul class="todo"><li>未完成</li><li class="done">已完成</li></ul>
- 重點框：<aside class="callout"><p>提示</p></aside>、<aside class="callout warn"><p>注意</p></aside>、<aside class="callout key"><p>結論</p></aside>
- 不要輸出 <h1>、<html>、<body>、<style>、<script>，不要寫 style 屬性。
- 用 <h2> 分小節。指令、路徑、程式碼用 <code> 或 <pre><code>。成對的資料用表格。

內容規則：
- 數字、名稱、指令、路徑、網址、程式碼、錯誤訊息必須原樣保留。
- 圖片：把提供的 <figure> 標籤原樣放進相關段落，每一張都要出現，不可修改 src。
- 看不懂或無法判斷意思的內容，原文照抄放到最後的 <h2>未整理</h2> 小節，不要猜。
- 使用原文的語言，專有名詞維持原樣。`;

function stripThink(s) {
  return String(s || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

function stripFence(s) {
  const m = /^```[a-z]*\s*\n([\s\S]*?)\n```\s*$/i.exec(String(s).trim());
  return (m ? m[1] : String(s)).trim();
}

function parseJson(s) {
  s = stripThink(s);
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('AI 沒有回傳可用的結果，請再試一次。原始回應：' + s.slice(0, 160));
  try {
    return JSON.parse(s.slice(a, b + 1));
  } catch {
    throw new Error('AI 回傳的格式有誤，請再試一次。');
  }
}

const escHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const textToHtml = (text) =>
  String(text || '')
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${escHtml(p).replace(/\n/g, '<br>')}</p>`)
    .join('\n');

// 模型沒照規定輸出 HTML 而是 Markdown 時的保底轉換
function markdownToHtml(md) {
  const out = [];
  let list = null;
  const inline = (s) => escHtml(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  const close = () => {
    if (list) out.push(`</${list}>`);
    list = null;
  };
  for (const line of String(md).split(/\r?\n/)) {
    let m;
    if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) {
      close();
      out.push(`<${m[1].length <= 2 ? 'h2' : 'h3'}>${inline(m[2])}</${m[1].length <= 2 ? 'h2' : 'h3'}>`);
    } else if ((m = /^\s*([-*]|\d+\.)\s+(.*)$/.exec(line))) {
      const tag = /\d/.test(m[1]) ? 'ol' : 'ul';
      if (list !== tag) {
        close();
        out.push(`<${tag}>`);
        list = tag;
      }
      out.push(`<li>${inline(m[2])}</li>`);
    } else if (line.trim()) {
      close();
      out.push(`<p>${inline(line.trim())}</p>`);
    } else close();
  }
  close();
  return out.join('\n');
}

const figure = (file) => `<figure><img src="${IMG_PREFIX}${escAttr(file)}" alt=""></figure>`;
const norm = (s) => String(s || '').replace(/\s+/g, '');
const imagesIn = (html) => [...String(html || '').matchAll(/assets\/([\w.-]+)"/g)].map((m) => m[1]);

class Organizer {
  // cfg: { apiBase, apiKey, model, vision }；fetchImpl 可注入（Electron 用 net.fetch 以套用系統 Proxy）
  constructor(store, cfg, fetchImpl = fetch) {
    this.store = store;
    this.cfg = cfg;
    this.fetch = fetchImpl;
  }

  async chat(system, text, images = []) {
    const { apiBase, apiKey, model } = this.cfg;
    if (!apiBase || !model) throw new Error('還沒設定 AI。請到「設定」填入 API 網址與模型名稱。');
    let content = text;
    if (this.cfg.vision && images.length) {
      content = [{ type: 'text', text }];
      for (const f of images.slice(0, 12)) {
        const file = this.store.p('assets', f);
        if (!fs.existsSync(file)) continue;
        const ext = f.split('.').pop().replace('jpg', 'jpeg');
        content.push({ type: 'image_url', image_url: { url: `data:image/${ext};base64,${fs.readFileSync(file).toString('base64')}` } });
      }
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 300000);
    try {
      const res = await this.fetch(apiBase.replace(/\/+$/, '') + '/chat/completions', {
        method: 'POST',
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
        body: JSON.stringify({ model, temperature: 0.2, messages: [{ role: 'system', content: system }, { role: 'user', content }] }),
      });
      const raw = await res.text();
      if (!res.ok) throw new Error(`AI 服務回應 ${res.status}：${raw.slice(0, 240)}`);
      let out;
      try {
        out = JSON.parse(raw).choices?.[0]?.message?.content;
      } catch {}
      if (!out) throw new Error('AI 服務的回應沒有內容：' + raw.slice(0, 240));
      return stripThink(out);
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('AI 服務超過 5 分鐘沒有回應，請稍後再試。');
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  async test() {
    return (await this.chat('你是連線測試。', '請只回覆兩個字：正常')).slice(0, 80);
  }

  // pages → groups（每個 group 是一個主題，帶著要併入的原文與圖片）
  async route(pages, notes) {
    const existing = notes.length ? notes.map((n) => `- [${n.category}] ${n.title}：${n.summary}`).join('\n') : '（目前沒有任何主題）';
    const body = pages
      .map((p) => `[頁面 id: ${p.id}]\n${p.text.trim() || '（只有圖片）'}${p.images.length ? `\n圖片檔名：${p.images.join('、')}` : ''}`)
      .join('\n\n=====\n\n');
    const json = parseJson(await this.chat(ROUTE_SYSTEM, `# 現有主題\n${existing}\n\n# 便利貼頁面\n\n${body}`, pages.flatMap((p) => p.images)));

    const byId = new Map(pages.map((p) => [p.id, p]));
    const groups = [];
    const usedImages = new Set();
    for (const g of Array.isArray(json.groups) ? json.groups : []) {
      const items = (Array.isArray(g.items) ? g.items : [])
        .filter((it) => it && byId.has(String(it.page)) && String(it.text || '').trim())
        .map((it) => ({ page: String(it.page), text: String(it.text).trim() }));
      const images = (Array.isArray(g.images) ? g.images : []).map(String).filter((f) => pages.some((p) => p.images.includes(f)) && !usedImages.has(f));
      if (!g.title || (!items.length && !images.length)) continue;
      images.forEach((f) => usedImages.add(f));
      groups.push({
        title: String(g.title).trim(),
        category: String(g.category || '未分類').trim(),
        tags: (Array.isArray(g.tags) ? g.tags : []).map(String).slice(0, 6),
        summary: String(g.summary || '').trim(),
        digest: String(g.digest || '').trim(),
        items,
        images,
      });
    }

    // 保險：每一頁的每一行、每一張圖都必須被分派到。漏掉的補進該頁所屬的主題。
    for (const p of pages) {
      const mine = groups.filter((g) => g.items.some((it) => it.page === p.id) || g.images.some((f) => p.images.includes(f)));
      let home = mine[0];
      const covered = norm(mine.flatMap((g) => g.items.filter((it) => it.page === p.id).map((it) => it.text)).join(''));
      const lost = p.text.split(/\r?\n/).filter((line) => norm(line) && !covered.includes(norm(line)));
      const lostImages = p.images.filter((f) => !usedImages.has(f));
      if (!lost.length && !lostImages.length) continue;
      if (!home) {
        home = { title: (p.text.trim().split(/\r?\n/)[0] || '未命名').slice(0, 24), category: '未分類', tags: [], summary: '', digest: '', items: [], images: [] };
        groups.push(home);
      }
      if (lost.length) home.items.push({ page: p.id, text: lost.join('\n') });
      home.images.push(...lostImages);
    }

    // 同名主題合併成一組
    const merged = [];
    for (const g of groups) {
      const same = merged.find((m) => m.title.toLowerCase() === g.title.toLowerCase());
      if (same) {
        same.items.push(...g.items);
        same.images.push(...g.images);
      } else merged.push(g);
    }
    return merged;
  }

  // 把一組新內容併入主題，回傳預覽用的結果（還沒寫入磁碟）
  async merge(group, { level = 2, custom = '' } = {}) {
    const found = this.store.findNote(group.title);
    const old = found ? this.store.readNote(found.rel) : null;
    const oldHtml = old ? old.html : '';
    const oldText = htmlToText(oldHtml);
    const raw = group.items.map((it) => it.text).join('\n\n');
    const figures = group.images.map(figure);
    const appendOnly = oldText.length > REWRITE_LIMIT;

    const rule = level === 5 && custom.trim() ? `【使用者指定的整理方式】\n${custom.trim()}` : LEVELS[level] || LEVELS[2];
    const imgNote = figures.length
      ? `\n\n# 要放進筆記的圖片（原樣使用這些標籤${this.cfg.vision ? '，並在 alt 填入一句描述圖片內容的話' : ''}）\n${figures.join('\n')}`
      : '';
    let task;
    if (!oldText) {
      task = `把下面的隨手記整理成主題「${group.title}」的筆記內文。\n\n# 隨手記\n${raw}${imgNote}`;
    } else if (appendOnly) {
      const heads = (oldHtml.match(/<h2[^>]*>[\s\S]*?<\/h2>/g) || []).map(htmlToText).join('、');
      task = `主題「${group.title}」已有筆記（小節：${heads}）。只把下面的新隨手記整理成要附加的內容，不要重複輸出舊筆記。\n\n# 新隨手記\n${raw}${imgNote}`;
    } else {
      task = `把「新隨手記」併入主題「${group.title}」的「現有筆記」，輸出合併後的完整筆記內文。現有筆記的內容與標籤必須全部保留、不要改寫；新內容放進相關的小節，沒有相關小節才新增。整理程度的規定只適用於新隨手記。\n\n# 現有筆記\n${oldHtml}\n\n# 新隨手記\n${raw}${imgNote}`;
    }

    let out = stripFence(await this.chat(`${MERGE_SYSTEM}\n\n${rule}`, task, group.images));
    if (!/<(p|h2|h3|ul|ol|table|pre|aside|figure)\b/i.test(out)) out = markdownToHtml(out);
    out = out.replace(/<h1[^>]*>[\s\S]*?<\/h1>/gi, '').trim();

    let html;
    let fallback = false;
    if (!oldText) html = out;
    else if (appendOnly) html = `${oldHtml}\n<h2>${dateStr()} 新增</h2>\n${out}`;
    else if (htmlToText(out).length < oldText.length * 0.7 || imagesIn(oldHtml).some((f) => !out.includes(f))) {
      // 模型合併時疑似漏掉舊內容：不採用，保留舊筆記並把新內容原文附加
      html = `${oldHtml}\n<h2>${dateStr()} 新增</h2>\n${textToHtml(raw)}`;
      fallback = true;
    } else html = out;

    const lost = group.images.filter((f) => !html.includes(f));
    if (lost.length) html += `\n${lost.map(figure).join('\n')}`;

    return {
      rel: found ? found.rel : null,
      title: found ? found.title : group.title,
      category: found ? found.category : group.category,
      tags: [...new Set([...(found ? found.tags : []), ...group.tags])].slice(0, 8),
      summary: group.summary || (found ? found.summary : ''),
      digest: group.digest,
      isNew: !found,
      html,
      oldHtml,
      fallback,
      group,
    };
  }

  async run(pages, opts, onProgress = () => {}) {
    pages = pages.filter((p) => p.text.trim() || p.images.length);
    if (!pages.length) throw new Error('沒有可以整理的內容。先在隨手記寫點東西。');
    onProgress({ message: `正在看 ${pages.length} 頁隨手記該歸到哪裡` });
    const groups = await this.route(pages, this.store.listNotes());
    const results = [];
    for (let i = 0; i < groups.length; i++) {
      onProgress({ message: `正在整理 ${i + 1}/${groups.length}：${groups[i].title}` });
      results.push(await this.merge(groups[i], opts));
    }
    return { results, pageIds: pages.map((p) => p.id) };
  }
}

module.exports = { Organizer, LEVELS, parseJson, stripThink, stripFence, markdownToHtml, textToHtml };
