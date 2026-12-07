const $ = (id) => document.getElementById(id);
let level = 2;

function msg(text, kind = '') {
  $('msg').textContent = text;
  $('msg').className = 'msg' + (kind ? ' is-' + kind : '');
}

const levelSelect = createSelect({
  label: '預設的整理程度',
  value: level,
  options: [1, 2, 3, 4, 5].map((v) => ({ value: v, label: LEVEL_NAMES[v], hint: LEVEL_HINTS[v] })),
  onChange: (v) => {
    level = v;
    showLevel();
  },
});
$('levelSlot').append(levelSelect.el);
function showLevel() {
  $('levelHint').textContent = LEVEL_HINTS[level];
  $('customField').hidden = level !== 5;
}

function fill(c) {
  $('apiBase').value = c.apiBase;
  $('model').value = c.model;
  $('apiKey').value = '';
  $('apiKey').placeholder = c.hasApiKey ? '已儲存。留空表示不變更' : '貼上公司提供的 API Key';
  $('keyHint').textContent = c.keyEncrypted ? '用 Windows 帳號加密後存在這台電腦，不會寫進筆記資料夾。' : '這台電腦不是 Windows，金鑰沒有加密，只適合開發測試。';
  $('apiKeyHeader').value = c.apiKeyHeader;
  $('contextLength').value = c.contextLength || '';
  $('maxOutputTokens').value = c.maxOutputTokens || '';
  $('timeoutSeconds').value = c.timeoutSeconds || '';
  $('vision').checked = c.vision;
  level = c.level;
  levelSelect.set(level);
  showLevel();
  $('customPrompt').value = c.customPrompt;
  $('skipPreview').checked = c.skipPreview;
  $('hotkey').value = c.hotkey;
  $('autoLaunch').checked = c.autoLaunch;
  $('dataDir').value = c.dataDir;
}

async function save() {
  const c = await api.setConfig({
    apiBase: $('apiBase').value,
    model: $('model').value,
    apiKey: $('apiKey').value,
    apiKeyHeader: $('apiKeyHeader').value,
    contextLength: $('contextLength').value.trim(),
    maxOutputTokens: $('maxOutputTokens').value.trim(),
    timeoutSeconds: $('timeoutSeconds').value.trim(),
    vision: $('vision').checked,
    level,
    customPrompt: $('customPrompt').value,
    skipPreview: $('skipPreview').checked,
    hotkey: $('hotkey').value,
    autoLaunch: $('autoLaunch').checked,
    dataDir: $('dataDir').value,
  });
  fill(c);
  return c;
}

$('btnSave').addEventListener('click', async () => {
  try {
    const c = await save();
    if (!c.hotkeyOk) msg('設定已儲存，但快捷鍵沒有生效：' + c.hotkeyError, 'error');
    else if (c.warning) msg('設定已儲存。' + c.warning, 'error');
    else msg('設定已儲存', 'ok');
  } catch (e) {
    msg(e.message, 'error');
  }
});

$('btnTest').addEventListener('click', async () => {
  $('btnTest').disabled = true;
  msg('正在連線');
  try {
    await save();
    msg(await api.testAi(), 'ok');
  } catch (e) {
    msg(e.message, 'error');
  }
  $('btnTest').disabled = false;
});

$('btnPick').addEventListener('click', async () => {
  const d = await api.pickDir();
  if (d) $('dataDir').value = d;
});

api.getConfig().then(fill);
