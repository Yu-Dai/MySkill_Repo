// AI 整理流程（OpenAI 相容 /chat/completions，可接公司內部的 qwen 等模型）
//
// 兩階段，讓中小型模型也穩定：
//   1. 分派：每則隨手記歸到哪個主題（輸出 JSON）
//   2. 合併：逐主題把新內容併入現有筆記（輸出純 Markdown）
// 加上程式端的保險：圖片不可遺失、合併後內容不可大幅縮水、覆寫前一律備份。
const fs = require('fs');
const { dateStr, timeStr } = require('./store');

const IMG_PREFIX = '../../assets/'; // notes/<分類>/<主題>.md 相對於 assets/
const REWRITE_LIMIT = 6000; // 現有筆記超過此長度就改用「只產生新段落再附加」，避免模型重寫時漏內容

const ROUTE_SYSTEM = `你是筆記歸檔助手。使用者工作時隨手記下零散的條目，你要把每一則分派到「主題筆記」。

規則：
1. 內容相關的條目放進同一個主題，即使它們是不同時間寫的。
2. 優先歸入「現有主題」；歸入現有主題時 title 必須一字不差照抄。確實無關才建立新主題。
3. 主題是一個專案、系統、工具、議題或會議系列。不要用日期當主題，不要建立「雜記」「其他」這種主題，除非內容真的無法歸類。
4. category 盡量沿用現有分類，整體分類數量保持精簡（建議不超過 8 個）。
5. 每個條目 id 必須出現、且只能出現在一個主題。
6. summary：這份主題筆記是關於什麼的一句話。digest：這次新增了什麼的一句話。兩者都只描述事實，不加建議。
7. 使用繁體中文。

只輸出 JSON，不要任何其他文字，格式：
{"groups":[{"title":"主題名稱","category":"分類","is_new":true,"tags":["標籤"],"summary":"…","digest":"…","entry_ids":["id1","id2"]}]}`;

const MERGE_RULES = `你是筆記整理員。你只負責整理，不是顧問。

嚴格規則：
1. 只輸出筆記內文的 Markdown。不要開場白、結語、說明、建議、提問、「以下是整理後的筆記」這類句子。
2. 不得加入原文沒有的資訊、推測、建議、延伸說明或下一步。原文有寫待辦才列待辦。
3. 不得遺漏原文的任何事實。數字、名稱、指令、路徑、網址、程式碼、錯誤訊息必須原樣保留。
4. 可以做的事：修正錯字與不通順的句子、刪除重複、把相關內容歸到同一小節、調整順序。
5. 用「## 小節」「### 子小節」、條列、表格、程式碼區塊讓筆記清楚好讀。不要輸出一級標題（#）與 frontmatter。
6. 圖片：用提供的圖片語法原樣插入到相關段落，每張圖都必須出現，不可改路徑。可為圖片加一句簡短說明。
7. 看不懂或無法判斷意思的內容，原文照抄放到最後的「## 未整理」小節，不要猜。
8. 使用原文的語言（繁體中文為主），專有名詞維持原樣。`;

function stripThink(s) {
  return String(s || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

function stripFence(s) {
  const m = /^```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/i.exec(s.trim());
  return (m ? m[1] : s).trim();
}

function parseJson(s) {
  s = stripThink(s);
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('模型沒有回傳 JSON：' + s.slice(0, 200));
  return JSON.parse(s.slice(a, b + 1));
}

function imageSyntax(file) {
  return `![圖片](${IMG_PREFIX}${file})`;
}

function entryText(e) {
  const imgs = e.images.map(imageSyntax).join('\n');
  return `[id: ${e.id}] ${dateStr(e.ts)} ${timeStr(e.ts)}\n${e.text || '（僅圖片）'}${imgs ? '\n' + imgs : ''}`;
}

class Organizer {
  // cfg: { apiBase, apiKey, model, vision }；fetchImpl 可注入（Electron 用 net.fetch 以套用系統 Proxy）
  constructor(store, cfg, fetchImpl = fetch) {
    this.store = store;
    this.cfg = cfg;
    this.fetch = fetchImpl;
  }

  async chat(system, text, images = []) {
    const { apiBase, apiKey, model } = this.cfg;
    if (!apiBase || !model) throw new Error('尚未設定 AI：請到「設定」填入 API 網址與模型名稱。');
    let content = text;
    if (this.cfg.vision && images.length) {
      content = [{ type: 'text', text }];
      for (const f of images.slice(0, 12)) {
        const ext = f.split('.').pop().replace('jpg', 'jpeg');
        const b64 = fs.readFileSync(this.store.p('assets', f)).toString('base64');
        content.push({ type: 'image_url', image_url: { url: `data:image/${ext};base64,${b64}` } });
      }
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 300000);
    try {
      const res = await this.fetch(apiBase.replace(/\/+$/, '') + '/chat/completions', {
        method: 'POST',
        signal: ctrl.signal,
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({
          model,
          temperature: 0.2,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content },
          ],
        }),
      });
      const raw = await res.text();
      if (!res.ok) throw new Error(`API 回應 ${res.status}：${raw.slice(0, 300)}`);
      const out = JSON.parse(raw).choices?.[0]?.message?.content;
      if (!out) throw new Error('API 回應沒有內容：' + raw.slice(0, 300));
      return stripThink(out);
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('API 逾時（超過 5 分鐘沒有回應）');
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  async test() {
    const out = await this.chat('你是連線測試。', '請只回覆兩個字：正常');
    return out.slice(0, 100);
  }

  async route(entries, notes) {
    const existing = notes.length
      ? notes.map((n) => `- [${n.category}] ${n.title}：${n.summary}`).join('\n')
      : '（目前沒有任何主題）';
    const user = `# 現有主題\n${existing}\n\n# 待分派的條目\n\n${entries.map(entryText).join('\n\n---\n\n')}`;
    const images = entries.flatMap((e) => e.images);
    const json = parseJson(await this.chat(ROUTE_SYSTEM, user, images));

    // 程式端驗證：每則條目恰好屬於一個主題，漏掉的集中到「未分類」
    const byId = new Map(entries.map((e) => [e.id, e]));
    const used = new Set();
    const groups = [];
    for (const g of Array.isArray(json.groups) ? json.groups : []) {
      const ids = (g.entry_ids || []).filter((id) => byId.has(id) && !used.has(id));
      if (!ids.length || !g.title) continue;
      ids.forEach((id) => used.add(id));
      groups.push({
        title: String(g.title).trim(),
        category: String(g.category || '未分類').trim(),
        tags: Array.isArray(g.tags) ? g.tags.map(String) : [],
        summary: String(g.summary || '').trim(),
        digest: String(g.digest || '').trim(),
        entries: ids.map((id) => byId.get(id)),
      });
    }
    const left = entries.filter((e) => !used.has(e.id));
    if (left.length) {
      groups.push({ title: '未分類雜記', category: '未分類', tags: [], summary: 'AI 無法歸類的條目', digest: '', entries: left });
    }
    return groups;
  }

  async merge(group, existing) {
    const images = group.entries.flatMap((e) => e.images);
    const fresh = group.entries.map(entryText).join('\n\n---\n\n');
    const oldBody = existing ? existing.body.replace(/^\s*# .*\r?\n/, '').trim() : '';
    const appendOnly = oldBody.length > REWRITE_LIMIT;

    let task;
    if (!oldBody) {
      task = `請把下面的隨手記整理成主題「${group.title}」的筆記內文。\n\n# 隨手記\n\n${fresh}`;
    } else if (appendOnly) {
      task = `主題「${group.title}」已有筆記，現有小節如下：\n${(oldBody.match(/^##+ .*$/gm) || []).join('\n')}\n\n請只把下面的新隨手記整理成要附加的內容（不要重複輸出舊筆記）。\n\n# 新隨手記\n\n${fresh}`;
    } else {
      task = `請把「新隨手記」併入主題「${group.title}」的「現有筆記」，輸出合併後的完整筆記內文。現有筆記的內容必須全部保留，新內容要併入相關小節，而不是全部堆在最後。\n\n# 現有筆記\n\n${oldBody}\n\n# 新隨手記\n\n${fresh}`;
    }

    let out = stripFence(await this.chat(MERGE_RULES, task, images)).replace(/^\s*# .*\r?\n/, '');
    out = out.replace(/\[id: [\w-]+\]\s*/g, '');

    let body;
    if (!oldBody) {
      body = out;
    } else if (appendOnly) {
      body = `${oldBody}\n\n## ${dateStr()} 新增\n\n${out}`;
    } else if (out.length < oldBody.length * 0.7 || missingImages(oldBody, out).length) {
      // 模型合併時疑似漏掉舊內容 → 不採用重寫結果，改為保留舊筆記並附加原始新內容
      body = `${oldBody}\n\n## ${dateStr()} 新增（待併入）\n\n${group.entries.map(plainEntry).join('\n\n')}`;
    } else {
      body = out;
    }

    // 保險：新圖片一張都不能少
    const lost = images.filter((f) => !body.includes(f));
    if (lost.length) body += `\n\n## 附圖\n\n${lost.map(imageSyntax).join('\n\n')}`;
    return body;
  }

  async run(onProgress = () => {}) {
    const entries = this.store.listEntries();
    if (!entries.length) return { groups: [], count: 0 };

    onProgress({ step: 'route', message: `分析 ${entries.length} 則隨手記…` });
    const groups = await this.route(entries, this.store.listNotes());

    const results = [];
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      onProgress({ step: 'merge', message: `整理主題 ${i + 1}/${groups.length}：${g.title}` });
      const found = this.store.findNote(g.title);
      const existing = found ? this.store.readNote(found.rel) : null;
      const body = await this.merge(g, existing);
      const rel = this.store.writeNote({
        rel: found?.rel,
        title: found?.title || g.title,
        category: found?.category || g.category,
        tags: [...new Set([...(found?.tags || []), ...g.tags])].slice(0, 8),
        summary: g.summary || found?.summary || '',
        body,
      });

      // 每個主題完成就立刻封存，途中失敗也不會重複整理已完成的部分
      const byDate = {};
      for (const e of g.entries) (byDate[dateStr(e.ts)] ||= []).push(e);
      for (const [d, items] of Object.entries(byDate)) {
        const link = `[${found?.title || g.title}](../${encodeURI(rel)})`;
        this.store.appendJournal(d, [`- ${link}：${g.digest || `新增 ${items.length} 則記錄`}`]);
      }
      this.store.archiveEntries(g.entries.map((e) => e.id));
      results.push({ rel, title: found?.title || g.title, isNew: !found, count: g.entries.length });
    }
    onProgress({ step: 'done', message: `完成：${entries.length} 則 → ${results.length} 個主題` });
    return { groups: results, count: entries.length };
  }
}

function plainEntry(e) {
  return `${e.text}${e.images.length ? '\n\n' + e.images.map(imageSyntax).join('\n\n') : ''}`.trim();
}

function missingImages(oldBody, newBody) {
  const imgs = [...oldBody.matchAll(/\]\(([^)]*assets\/[^)]+)\)/g)].map((m) => m[1]);
  return imgs.filter((p) => !newBody.includes(p));
}

module.exports = { Organizer, parseJson, stripThink, stripFence };
