// 以假的 AI 回應驗證整理流程與各項保險機制：node test/store.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store, parseNote } = require('../src/store');
const { Organizer, parseJson } = require('../src/ai');

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quicknote-'));
const store = new Store(dir);

// 依序回傳預先準備的回應，並記錄送出的請求
function fakeApi(replies) {
  const calls = [];
  const fn = async (url, opt) => {
    const body = JSON.parse(opt.body);
    calls.push({ url, body });
    const r = replies.shift();
    const content = typeof r === 'function' ? r(body) : r;
    return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content } }] }) };
  };
  fn.calls = calls;
  return fn;
}
const cfg = { apiBase: 'http://x/v1/', apiKey: 'k', model: 'm', vision: true };
const userText = (body) => {
  const c = body.messages[1].content;
  return typeof c === 'string' ? c : c[0].text;
};

(async () => {
  // --- 收集 ---
  const a = store.addEntry({ text: 'VPN 連不上要先重開 GlobalProtect', images: [PNG] });
  const b = store.addEntry({ text: '週會：Q1 報表 12/20 前交' });
  const c = store.addEntry({ text: 'vpn log 在 C:\\Logs\\gp.log' });
  assert.equal(store.addEntry({ text: '  ', images: [] }), null, '空白不存');
  assert.equal(store.listEntries().length, 3);
  assert.ok(fs.existsSync(store.p('assets', a.images[0])));

  // --- 第一次整理：兩個新主題；模型漏掉條目 c、漏掉圖片、還多了 think 與 code fence ---
  let api = fakeApi([
    (body) => {
      assert.ok(Array.isArray(body.messages[1].content), 'vision 開啟時應附圖片');
      return `<think>hmm</think>\n\`\`\`json\n${JSON.stringify({
        groups: [
          { title: 'VPN 連線', category: 'IT 環境', is_new: true, tags: ['vpn'], summary: 'VPN 問題排除', digest: '重開 GlobalProtect', entry_ids: [a.id] },
          { title: '週會', category: '會議', is_new: true, tags: [], summary: '每週例會', digest: 'Q1 報表期限', entry_ids: [b.id, a.id, 'nope'] },
        ],
      })}\n\`\`\``;
    },
    '```markdown\n# VPN 連線\n## 排除步驟\n- 連不上時先重開 GlobalProtect\n```',
    '## 待辦\n- Q1 報表 12/20 前交',
    '## 內容\n- vpn log 在 `C:\\Logs\\gp.log`',
  ]);
  let r = await new Organizer(store, cfg, api).run();
  assert.equal(api.calls[0].url, 'http://x/v1/chat/completions');
  assert.equal(r.groups.length, 3, '漏掉的條目應進入未分類');
  assert.equal(store.listEntries().length, 0, '全部封存');

  const vpn = store.findNote('vpn 連線');
  assert.equal(vpn.category, 'IT 環境');
  const vpnNote = store.readNote(vpn.rel);
  assert.ok(vpnNote.body.includes(a.images[0]), '模型漏掉的圖片要補回');
  assert.equal((store.readDoc(vpn.rel).match(/^# /gm) || []).length, 1, '只有一個一級標題');
  assert.ok(!store.readNote(store.findNote('週會').rel).body.includes(a.id), '條目不可重複分派');
  const journal = store.readDoc(store.listJournal()[0].rel);
  assert.ok(journal.includes('VPN') && journal.includes('Q1 報表期限'));
  assert.equal(JSON.parse(fs.readFileSync(store.p('inbox', 'archive', store.listJournal()[0].title + '.json'))).length, 3);

  // --- 第二次整理：併入現有主題（正常合併） ---
  const d = store.addEntry({ text: 'VPN 還是不行就清 DNS：ipconfig /flushdns' });
  api = fakeApi([
    (body) => {
      assert.ok(userText(body).includes('[IT 環境] VPN 連線'), '應提供現有主題清單');
      return JSON.stringify({ groups: [{ title: 'VPN 連線', category: '別的分類', tags: ['dns'], summary: 'VPN 問題排除', digest: '清 DNS', entry_ids: [d.id] }] });
    },
    (body) => {
      assert.ok(userText(body).includes('重開 GlobalProtect'), '應提供現有筆記');
      return `## 排除步驟\n1. 連不上時先重開 GlobalProtect\n2. 仍不行就清 DNS：\`ipconfig /flushdns\`\n\n![圖片](../../assets/${a.images[0]})`;
    },
  ]);
  r = await new Organizer(store, cfg, api).run();
  assert.equal(r.groups[0].isNew, false);
  const merged = store.readNote(vpn.rel);
  assert.ok(merged.body.includes('flushdns') && merged.body.includes('GlobalProtect'));
  assert.equal(merged.meta.category, 'IT 環境', '現有主題不改分類');
  assert.deepEqual(merged.meta.tags, ['vpn', 'dns']);
  assert.ok(fs.readdirSync(store.p('.history')).length >= 1, '覆寫前要備份');

  // --- 第三次整理：模型合併時把舊內容弄丟 → 不採用，保留舊筆記並附加原文 ---
  const e = store.addEntry({ text: '公司 wifi 也要連 VPN 才能進 Jira' });
  api = fakeApi([
    JSON.stringify({ groups: [{ title: 'VPN 連線', category: 'IT 環境', entry_ids: [e.id] }] }),
    '## 重點\n- 要連 VPN',
  ]);
  await new Organizer(store, cfg, api).run();
  const safe = store.readNote(vpn.rel).body;
  assert.ok(safe.includes('flushdns') && safe.includes(a.images[0]), '舊內容不可遺失');
  assert.ok(safe.includes('公司 wifi 也要連 VPN 才能進 Jira'), '新內容以原文附加');

  // --- API 失敗：隨手記必須原封不動 ---
  store.addEntry({ text: '不能掉的內容' });
  const bad = async () => ({ ok: false, status: 500, text: async () => 'boom' });
  await assert.rejects(new Organizer(store, cfg, bad).run(), /500/);
  assert.equal(store.listEntries().length, 1);

  // --- 其他 ---
  assert.deepEqual(parseJson('好的：{"a":1} 以上'), { a: 1 });
  assert.equal(store.search('flushdns')[0].rel, vpn.rel);
  assert.throws(() => store.readDoc('../secret.md'));
  assert.throws(() => store.saveDoc('notes/../../x.md', ''));
  const odd = store.writeNote({ title: 'A/B:測試?', category: 'x<y>', tags: [], summary: '', body: 'hi' });
  assert.ok(fs.existsSync(store.p(odd)) && !/[:?<>]/.test(odd), '檔名需避開 Windows 禁用字元');
  assert.equal(parseNote(store.readDoc(odd)).meta.title, 'A/B:測試?');

  fs.rmSync(dir, { recursive: true, force: true });
  console.log('全部通過');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
