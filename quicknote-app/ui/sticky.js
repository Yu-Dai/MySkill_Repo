const $ = (id) => document.getElementById(id);
const text = $('text');
let pages = [];
let cur = 0;
let dataDir = '';
let saveTimer = null;
let dirty = false;

const page = () => pages[cur];
const hasContent = (p) => p.text.trim() || p.images.length;

function status(message, isError = false) {
  $('status').textContent = message;
  $('foot').classList.toggle('is-error', isError);
}

async function flush() {
  clearTimeout(saveTimer);
  if (!dirty || !page()) return;
  dirty = false;
  page().text = text.value;
  try {
    await api.updatePage(page().id, text.value);
    status('已自動儲存');
  } catch (e) {
    status('沒有存成功：' + e.message, true);
  }
}

function render() {
  const p = page();
  text.value = p.text;
  $('pager').textContent = `${cur + 1} / ${pages.length}`;
  $('btnPrev').disabled = cur === 0;
  $('btnNext').disabled = cur === pages.length - 1;
  const box = $('thumbs');
  box.textContent = '';
  for (const f of p.images) {
    box.append(
      el('div', { class: 'thumb' }, el('img', { src: api.assetUrl(dataDir, f), alt: '貼上的圖片' }),
        el('button', { class: 'iconbtn', 'aria-label': '移除這張圖', html: icon('close'), onclick: async () => {
          pages[cur] = await api.removeImage(p.id, f);
          render();
        } }))
    );
  }
  api.rememberPage(p.id);
}

async function load(keepId) {
  const r = await api.listPages();
  // 等待期間使用者可能已經翻頁，所以這時候才看目前在哪一頁
  const want = keepId || page()?.id || r.lastPage;
  pages = r.pages;
  dataDir = r.dataDir;
  cur = Math.max(0, pages.findIndex((p) => p.id === want));
  render();
  status('');
}

async function go(i) {
  if (i < 0 || i >= pages.length) return;
  await flush();
  cur = i;
  render();
  text.focus();
}

async function addPage() {
  await flush();
  const p = await api.addPage();
  await load(p.id);
  text.focus();
}

async function addFiles(files) {
  const urls = await Promise.all(
    [...files].filter((f) => f && f.type.startsWith('image/')).map((f) => new Promise((res) => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.onerror = () => res(null);
      r.readAsDataURL(f);
    }))
  );
  if (!urls.filter(Boolean).length) return;
  await flush();
  pages[cur] = await api.addImages(page().id, urls.filter(Boolean));
  render();
  status('圖片已加入');
}

async function organize(scope) {
  await flush();
  await api.requestOrganize(scope, page().id);
  api.hideSticky();
}

text.addEventListener('input', () => {
  dirty = true;
  status('');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 500);
});
text.addEventListener('paste', (e) => {
  const files = [...e.clipboardData.items].filter((i) => i.kind === 'file').map((i) => i.getAsFile());
  if (files.length) {
    e.preventDefault();
    addFiles(files);
  }
});
document.addEventListener('dragover', (e) => {
  e.preventDefault();
  document.body.classList.add('dragover');
});
document.addEventListener('dragleave', () => document.body.classList.remove('dragover'));
document.addEventListener('drop', (e) => {
  e.preventDefault();
  document.body.classList.remove('dragover');
  addFiles(e.dataTransfer.files);
});
document.addEventListener('keydown', async (e) => {
  if (e.key === 'Escape') {
    await flush();
    api.hideSticky();
  } else if (e.ctrlKey && e.key.toLowerCase() === 'n') {
    e.preventDefault();
    addPage();
  } else if (e.altKey && e.key === 'ArrowLeft') go(cur - 1);
  else if (e.altKey && e.key === 'ArrowRight') go(cur + 1);
});
addEventListener('blur', flush);

$('btnPrev').addEventListener('click', () => go(cur - 1));
$('btnNext').addEventListener('click', () => go(cur + 1));
$('btnAdd').addEventListener('click', addPage);
$('btnHide').addEventListener('click', async () => {
  await flush();
  api.hideSticky();
});
$('btnOrganize').addEventListener('click', async () => {
  await flush();
  const n = pages.filter(hasContent).length;
  showMenu($('btnOrganize'), [
    { label: '整理這一頁', disabled: !hasContent(page()), onPick: () => organize('page') },
    { label: `整理全部（${n} 頁）`, disabled: !n, onPick: () => organize('all') },
  ], { align: 'right' });
});
$('btnMore').addEventListener('click', () =>
  showMenu($('btnMore'), [
    { label: '開啟筆記本', onPick: () => api.openNotebook() },
    { label: '設定', onPick: () => api.openSettings() },
    { separator: true },
    { label: '刪除這一頁', danger: true, disabled: pages.length === 1 && !hasContent(page()), onPick: async () => {
      const ok = !hasContent(page()) || (await showDialog({ title: '刪除這一頁？', message: '這一頁的文字和圖片會一起刪掉，無法復原。', confirmText: '刪除這一頁', danger: true }));
      if (!ok) return;
      dirty = false;
      await api.deletePage(page().id);
      await load();
    } },
  ], { align: 'right' })
);

// 讓殼層知道隨手記是不是正在使用：快捷鍵要靠這個決定是收起還是叫出來
addEventListener('focus', () => api.stickyFocus(true));
addEventListener('blur', () => api.stickyFocus(false));
if (document.hasFocus()) api.stickyFocus(true);

// 拖右下角的把手調整視窗大小
const grip = $('grip');
let resizing = null;
let resizeQueued = false;
grip.addEventListener('pointerdown', (e) => {
  resizing = { x: e.screenX, y: e.screenY, w: innerWidth, h: innerHeight, nw: innerWidth, nh: innerHeight };
  grip.setPointerCapture(e.pointerId);
  e.preventDefault();
});
grip.addEventListener('pointermove', (e) => {
  if (!resizing) return;
  resizing.nw = resizing.w + e.screenX - resizing.x;
  resizing.nh = resizing.h + e.screenY - resizing.y;
  if (resizeQueued) return;
  resizeQueued = true;
  requestAnimationFrame(() => {
    resizeQueued = false;
    if (resizing) api.resizeSticky(Math.round(resizing.nw), Math.round(resizing.nh));
  });
});
const endResize = () => (resizing = null);
grip.addEventListener('pointerup', endResize);
grip.addEventListener('pointercancel', endResize);

api.onStickyShown(() => text.focus());
api.onDataChanged(() => {
  if (!dirty) load();
});
api.onProgress((p) => p.message && status(p.message));
load().then(() => text.focus());
