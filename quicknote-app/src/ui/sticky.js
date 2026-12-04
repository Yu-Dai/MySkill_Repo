const $ = (id) => document.getElementById(id);
const text = $('text');
let images = []; // dataURL
let busy = false;
let flashTimer;

function setStatus(msg, isErr = false, sticky = false) {
  clearTimeout(flashTimer);
  $('status').textContent = msg;
  $('status').title = msg;
  $('status').classList.toggle('err', isErr);
  if (!sticky) flashTimer = setTimeout(refresh, 2500);
}

async function refresh() {
  if (busy) return;
  const n = (await api.listEntries()).length;
  $('status').classList.remove('err');
  $('status').textContent = n ? `待整理 ${n} 則` : '沒有待整理的內容';
  $('btnOrganize').disabled = !n;
}

function renderThumbs() {
  const box = $('thumbs');
  box.textContent = '';
  images.forEach((src, i) => {
    const d = document.createElement('div');
    d.className = 'thumb';
    const img = document.createElement('img');
    img.src = src;
    img.alt = `圖片 ${i + 1}`;
    const x = document.createElement('button');
    x.textContent = '×';
    x.title = '移除這張圖';
    x.onclick = () => {
      images.splice(i, 1);
      renderThumbs();
    };
    d.append(img, x);
    box.append(d);
  });
}

function addFiles(files) {
  for (const f of files) {
    if (!f || !f.type.startsWith('image/')) continue;
    const r = new FileReader();
    r.onload = () => {
      images.push(r.result);
      renderThumbs();
    };
    r.readAsDataURL(f);
  }
}

async function save() {
  if (!text.value.trim() && !images.length) return;
  try {
    await api.addEntry({ text: text.value, images });
    text.value = '';
    images = [];
    renderThumbs();
    setStatus('已存入 ✓');
  } catch (e) {
    setStatus(e.message, true);
  }
  text.focus();
}

async function organize() {
  if (busy) return;
  busy = true;
  $('btnOrganize').disabled = true;
  try {
    const r = await api.organize();
    busy = false;
    setStatus(`已整理成 ${r.groups.length} 個主題`, false, true);
    $('btnOrganize').disabled = true;
    if (r.groups[0]) api.openNotebook(r.groups[0].rel);
  } catch (e) {
    busy = false;
    setStatus(e.message, true, true);
    $('btnOrganize').disabled = false;
  }
}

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
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    save();
  } else if (e.key === 'Escape') api.hideSticky();
});

$('btnSave').onclick = save;
$('btnOrganize').onclick = organize;
$('btnNotebook').onclick = () => api.openNotebook();
$('btnSettings').onclick = () => api.openSettings();
$('btnHide').onclick = () => api.hideSticky();

api.onStickyFocus(() => text.focus());
api.onDataChanged(refresh);
api.onProgress((p) => {
  if (p.step === 'route' || p.step === 'merge') {
    busy = true;
    $('btnOrganize').disabled = true;
    setStatus(p.message, false, true);
  } else {
    busy = false;
    if (p.step === 'error') setStatus(p.message, true, true);
    else refresh();
  }
});
refresh();
