const $ = (id) => document.getElementById(id);

function msg(t, err = false) {
  $('msg').textContent = t;
  $('msg').classList.toggle('err', err);
}

function collect() {
  return {
    apiBase: $('apiBase').value,
    model: $('model').value,
    apiKey: $('apiKey').value,
    vision: $('vision').checked,
    hotkey: $('hotkey').value,
    autoLaunch: $('autoLaunch').checked,
    dataDir: $('dataDir').value,
  };
}

function fill(c) {
  $('apiBase').value = c.apiBase;
  $('model').value = c.model;
  $('apiKey').value = '';
  $('apiKey').placeholder = c.hasApiKey ? '已儲存（留空表示不變更）' : '貼上公司提供的 API Key';
  $('keyHint').textContent = 'Key 會用 Windows 帳號加密後存在本機，不會寫進筆記資料夾。';
  $('vision').checked = c.vision;
  $('hotkey').value = c.hotkey;
  $('autoLaunch').checked = c.autoLaunch;
  $('dataDir').value = c.dataDir;
}

async function save() {
  const c = await api.setConfig(collect());
  fill(c);
  return c;
}

$('btnSave').onclick = async () => {
  try {
    const c = await save();
    if (c.hotkeyOk) msg('已儲存');
    else msg('已儲存，但快捷鍵註冊失敗（可能被其他程式占用或格式不對）', true);
  } catch (e) {
    msg(e.message, true);
  }
};

$('btnTest').onclick = async () => {
  $('btnTest').disabled = true;
  msg('測試中…');
  try {
    await save();
    msg('連線成功，模型回覆：' + (await api.testAi()));
  } catch (e) {
    msg(e.message, true);
  }
  $('btnTest').disabled = false;
};

$('btnPick').onclick = async () => {
  const d = await api.pickDir();
  if (d) $('dataDir').value = d;
};

api.getConfig().then(fill);
