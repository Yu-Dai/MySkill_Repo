// 以假的 AI 回應驗證資料層與整理流程：node test/core.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store, parseNoteFile } = require('../src/store');
const { Organizer, markdownToHtml } = require('../src/ai');

const PNG = 'data:image/png;base64,' + fs.readFileSync(path.join(__dirname, '../src/ui/assets/logo.png')).toString('base64');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quicknote-'));
const store = new Store(dir);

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
const userText = (b) => (typeof b.messages[1].content === 'string' ? b.messages[1].content : b.messages[1].content[0].text);

(async () => {
  // --- 隨手記頁面 ---
  const p1 = store.listPages()[0];
  assert.equal(store.addPage().id, p1.id, '已有空白頁時不再新增');
  store.updatePage(p1.id, 'vpn又連不上 重開gp就好了\nlog在 C:\\Logs\\gp.log\n順便：週會改週四');
  const img = store.addImages(p1.id, [PNG, 'not-an-image']).images;
  assert.equal(img.length, 1);
  const p2 = store.addPage();
  assert.notEqual(p2.id, p1.id);
  store.updatePage(p2.id, 'Q1報表 12/20前交');
  assert.equal(store.listPages().length, 2);

  // --- 整理：模型拆頁、漏掉一行、漏掉圖片、還包了 think 與 code fence ---
  let api = fakeApi([
    (b) => {
      assert.ok(Array.isArray(b.messages[1].content), 'vision 開啟時附上圖片');
      return '<think>…</think>```json\n' + JSON.stringify({ groups: [
        { title: 'VPN 連線問題', category: 'IT 環境', tags: ['vpn'], summary: 'VPN 排除', digest: '重開 GP', items: [{ page: p1.id, text: 'vpn又連不上 重開gp就好了' }], images: [] },
        { title: '週會', category: '會議', summary: '例會', digest: '改週四', items: [{ page: p1.id, text: '順便：週會改週四' }, { page: 'nope', text: 'x' }] },
        { title: 'Q1 報表', category: '專案', summary: '報表', digest: '期限', items: [{ page: p2.id, text: 'Q1報表 12/20前交' }] },
      ] }) + '\n```';
    },
    (b) => {
      assert.ok(userText(b).includes('C:\\Logs\\gp.log'), '模型漏掉的那一行要補回同一頁的主題');
      assert.ok(b.messages[0].content.includes('修正語句'));
      return '```html\n<h1>VPN</h1><h2>排除步驟</h2><ol><li>重開 GlobalProtect</li></ol><p>記錄檔在 <code>C:\\Logs\\gp.log</code></p>\n```';
    },
    '## 時間\n- 改到**週四**',
    '<h2>時程</h2><ul class="todo"><li>12/20 前繳交</li></ul>',
  ]);
  const org = new Organizer(store, cfg, api);
  let run = await org.run(store.listPages(), { level: 2 });
  assert.equal(api.calls[0].url, 'http://x/v1/chat/completions');
  assert.equal(run.results.length, 3);
  const vpn = run.results[0];
  assert.ok(vpn.isNew && !vpn.html.includes('<h1'));
  assert.ok(vpn.html.includes(img[0]), '模型漏掉的圖片要補回');
  assert.ok(run.results[1].html.includes('<li>改到<strong>週四</strong></li>'), 'Markdown 回應要轉成 HTML');
  assert.equal(store.listNotes().length, 0, '預覽階段不寫入');

  // --- 存檔 ---
  const saved = store.commit(run.results.map((r) => ({ ...r, md: '## 排除步驟' })), run.pageIds);
  assert.equal(saved.length, 3);
  assert.equal(store.listNotes().length, 3);
  const pagesAfter = store.listPages();
  assert.ok(pagesAfter.length === 1 && !pagesAfter[0].text, '整理過的頁面清掉，留一張空白頁');
  const vpnRel = store.findNote('vpn 連線問題').rel;
  const file = fs.readFileSync(store.p(vpnRel), 'utf8');
  assert.ok(file.startsWith('<!DOCTYPE html>') && file.includes('_style/note.css'));
  assert.deepEqual(store.readNote(vpnRel).meta.tags, ['vpn']);
  assert.ok(fs.readFileSync(store.kbPath(vpnRel), 'utf8').includes('category: IT 環境'), '同步寫出知識庫用的 Markdown');
  assert.equal(JSON.parse(fs.readFileSync(store.p('archive', fs.readdirSync(store.p('archive'))[0]))).length, 2, '原文留底');
  assert.equal(store.listLog().length, 3);

  // --- 復原 ---
  assert.ok(store.undo());
  assert.equal(store.listNotes().length, 0);
  assert.equal(store.listPages().length, 2, '頁面回來了');
  assert.equal(store.listLog().length, 0);
  assert.ok(!store.canUndo());
  store.commit(run.results, run.pageIds);

  // --- 併入現有筆記：正常合併 ---
  const p3 = store.listPages()[0];
  store.updatePage(p3.id, '還不行就 ipconfig /flushdns');
  api = fakeApi([
    (b) => {
      assert.ok(userText(b).includes('[IT 環境] VPN 連線問題'));
      return JSON.stringify({ groups: [{ title: 'vpn 連線問題', category: '別的', tags: ['dns'], digest: '清 DNS', items: [{ page: p3.id, text: '還不行就 ipconfig /flushdns' }] }] });
    },
    (b) => {
      assert.ok(userText(b).includes('重開 GlobalProtect'), '提供現有筆記');
      return `<h2>排除步驟</h2><ol><li>重開 GlobalProtect</li><li>清 DNS：<code>ipconfig /flushdns</code></li></ol><p>記錄檔在 <code>C:\\Logs\\gp.log</code></p><figure><img src="../../assets/${img[0]}" alt="畫面"></figure>`;
    },
  ]);
  run = await new Organizer(store, cfg, api).run(store.listPages(), { level: 3 });
  const m = run.results[0];
  assert.ok(!m.isNew && m.rel === vpnRel && m.category === 'IT 環境' && !m.fallback);
  assert.deepEqual(m.tags, ['vpn', 'dns']);
  assert.ok(m.oldHtml.includes('GlobalProtect'));
  store.commit([m], run.pageIds);
  assert.ok(store.readNote(vpnRel).html.includes('flushdns'));

  // --- 併入現有筆記：模型把舊內容弄丟 → 不採用 ---
  const p4 = store.listPages()[0];
  store.updatePage(p4.id, 'jira 要連vpn才能進');
  api = fakeApi([
    JSON.stringify({ groups: [{ title: 'VPN 連線問題', items: [{ page: p4.id, text: 'jira 要連vpn才能進' }] }] }),
    '<h2>重點</h2><p>要連 VPN</p>',
  ]);
  run = await new Organizer(store, cfg, api).run(store.listPages(), { level: 2 });
  assert.ok(run.results[0].fallback);
  assert.ok(run.results[0].html.includes('flushdns') && run.results[0].html.includes(img[0]) && run.results[0].html.includes('jira 要連vpn才能進'));

  // --- 自訂 Prompt、API 失敗 ---
  api = fakeApi([JSON.stringify({ groups: [{ title: 'X', items: [{ page: p4.id, text: 'jira 要連vpn才能進' }] }] }), '<p>ok</p>']);
  await new Organizer(store, cfg, api).run(store.listPages(), { level: 5, custom: '用條列' });
  assert.ok(api.calls[1].body.messages[0].content.includes('用條列'));
  const bad = async () => ({ ok: false, status: 500, text: async () => 'boom' });
  await assert.rejects(new Organizer(store, cfg, bad).run(store.listPages(), {}), /500/);
  assert.equal(store.listPages()[0].text, 'jira 要連vpn才能進', '失敗時隨手記原封不動');

  // --- 改名、搬分類、刪除、搜尋、路徑防護 ---
  const moved = store.writeNote({ ...store.readNote(vpnRel).meta, rel: vpnRel, title: 'VPN/連線:問題?', category: '網路', html: store.readNote(vpnRel).html });
  assert.ok(moved !== vpnRel && !fs.existsSync(store.p(vpnRel)) && !/[:?]/.test(moved));
  assert.ok(!fs.existsSync(store.p('notes', 'IT 環境')), '空的分類資料夾要清掉');
  assert.equal(parseNoteFile(fs.readFileSync(store.p(moved), 'utf8')).meta.title, 'VPN/連線:問題?');
  assert.equal(store.search('flushdns')[0].rel, moved);
  const cat = store.relocate(moved, { category: '基礎建設' });
  assert.ok(cat.startsWith('notes/基礎建設/') && fs.readFileSync(store.kbPath(cat), 'utf8').includes('flushdns') && !fs.readFileSync(store.kbPath(cat), 'utf8').includes('title: VPN\n# '), '搬分類時知識庫內容跟著走');
  store.renameCategory('基礎建設', '網路');
  const back = store.findNote('VPN/連線:問題?').rel;
  assert.ok(back.startsWith('notes/網路/'));
  store.deleteNote(back);
  assert.ok(!fs.existsSync(store.p(back)) && !fs.existsSync(store.kbPath(back)) && fs.readdirSync(store.p('.history')).length > 0);
  const trash = store.listTrash();
  assert.equal(trash.length, 1);
  const restored = store.restoreTrash(trash[0].id);
  assert.ok(store.readNote(restored).html.includes('flushdns') && store.listTrash().length === 0, '最近刪除可以還原');
  store.deleteNote(restored);
  store.purgeTrash(store.listTrash()[0].id);
  assert.equal(store.listTrash().length, 0);
  assert.throws(() => store.purgeTrash('../x'));
  assert.ok(store.addAsset('data:image/png;base64,AAAA').endsWith('.png') && store.addAsset('x') === null);
  assert.throws(() => store.readNote('../x.html'));
  assert.throws(() => store.readNote('notes/../../x.html'));
  assert.ok(markdownToHtml('1. a\n2. b').startsWith('<ol>'));

  fs.rmSync(dir, { recursive: true, force: true });
  console.log('全部通過');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
