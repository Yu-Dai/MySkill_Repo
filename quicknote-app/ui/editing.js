// 筆記編輯器的操作介面：選取文字時的浮動工具列、右鍵選單、貼上。筆記本與隨手記共用。
// 編輯器本身（有哪些元件）在 editor/index.js。

const IMG = '../../assets/';
const FIGURE_SIZE_NAMES = [['s', '小'], ['m', '中'], ['l', '大'], ['', '原本的寬度']];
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
    const size = ctx.onFigure.size || '';
    items.push({ separator: true }, { label: '圖片大小', hint: FIGURE_SIZE_NAMES.find(([v]) => v === size)?.[1], children: FIGURE_SIZE_NAMES.map(([v, label]) => ({ label, selected: v === size, onPick: () => ed.run('figureAttrs', { size: v }) })) },
      { label: '修改圖片說明', onPick: async () => {
      const v = await showDialog({ title: '圖片說明', fields: [{ name: 'caption', label: '顯示在圖片下方的說明', value: ctx.onFigure.caption }, { name: 'alt', label: '圖片內容描述', value: ctx.onFigure.alt, hint: '搜尋與知識庫會用到這段文字。' }], confirmText: '套用' });
      if (v) ed.run('figureAttrs', v);
    } }, { label: '刪除這張圖片', danger: true, onPick: () => ed.run('deleteSelection') });
  }
  items.push({ separator: true }, { label: '復原', hint: 'Ctrl+Z', disabled: !ed.can('undo'), onPick: () => ed.run('undo') }, { label: '重做', hint: 'Ctrl+Y', disabled: !ed.can('redo'), onPick: () => ed.run('redo') });
  if (ctx.hasSelection) items.push({ label: '清除文字格式', onPick: () => ed.run('clearFormat') });
  return items;
}

// dataDir：回傳筆記資料夾位置的函式（圖片要靠它找到實際檔案）
function mountNoteEditor(host, { html, oldHtml, placeholder, onUpdate, dataDir }) {
  // 圖片存進筆記資料夾的 assets/，再插在游標所在的位置
  const insertImages = async (files) => {
    for (const f of files) {
      const url = await new Promise((res) => {
        const r = new FileReader();
        r.onload = () => res(r.result);
        r.onerror = () => res(null);
        r.readAsDataURL(f);
      });
      const name = url && (await api.addAsset(url).catch(() => null));
      if (name) ed.run('figure', { src: IMG + name, alt: '', caption: '', size: '' });
      else toast('這張圖片沒辦法加入。支援 PNG、JPG、GIF、WebP。', { kind: 'error' });
    }
  };
  const ed = QNEditor.create({
    element: host,
    html: sanitize(html),
    oldHtml,
    placeholder,
    resolveImage: (src) => (src.startsWith(IMG) ? api.assetUrl(dataDir(), src) : src),
    onUpdate,
    onSelection: () => setTimeout(() => showBubble(ed), 0),
    onLink: (href) => api.openExternal(href),
    onImages: insertImages,
  });
  host.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    ed.selectAt(e.clientX, e.clientY);
    hideBubble();
    showMenu({ x: e.clientX, y: e.clientY }, contextItems(ed), { focusBack: () => ed.focus() });
  });
  ed.insertImages = insertImages;
  return ed;
}
const htmlOf = (ed) => sanitize(ed.getHTML());

// 只顯示、不能編輯的筆記內容（例如待整理清單裡的隨手記）
function renderNoteHtml(html, dataDir) {
  const box = el('div', { class: 'note', html: sanitize(html) });
  for (const img of box.querySelectorAll('img')) {
    const src = img.getAttribute('src') || '';
    if (src.startsWith(IMG)) img.src = api.assetUrl(dataDir, src);
  }
  return box;
}

document.addEventListener('scroll', () => bubbleFor && showBubble(bubbleFor), true); // 捲動時工具列跟著選取的文字走
