const { app, BrowserWindow, Tray, Menu, globalShortcut, ipcMain, nativeImage, shell, dialog, safeStorage, net, screen } = require('electron');
const fs = require('fs');
const path = require('path');
const { Store } = require('./store');
const { Organizer } = require('./ai');

const ICON = path.join(__dirname, '..', 'assets', 'icon.png');
const UI = (f) => path.join(__dirname, 'ui', f);

let cfg, store, sticky, notebook, settings, tray;
let organizing = false;
let quitting = false;

// ---------- 設定 ----------
const cfgFile = () => path.join(app.getPath('userData'), 'config.json');
const DEFAULTS = () => ({
  dataDir: path.join(app.getPath('documents'), 'QuickNote'),
  apiBase: '',
  model: '',
  apiKeyEnc: '',
  vision: false,
  hotkey: 'Alt+`',
  autoLaunch: false,
  stickyBounds: null,
});

function loadCfg() {
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(cfgFile(), 'utf8'));
  } catch {}
  cfg = { ...DEFAULTS(), ...saved };
}
function saveCfg() {
  fs.mkdirSync(path.dirname(cfgFile()), { recursive: true });
  fs.writeFileSync(cfgFile(), JSON.stringify(cfg, null, 2));
}
// API Key 用作業系統的加密（Windows DPAPI）保存，不以明文寫入磁碟
function getApiKey() {
  if (!cfg.apiKeyEnc) return '';
  try {
    return safeStorage.decryptString(Buffer.from(cfg.apiKeyEnc, 'base64'));
  } catch {
    return '';
  }
}
function setApiKey(key) {
  if (!key) cfg.apiKeyEnc = '';
  else if (safeStorage.isEncryptionAvailable()) cfg.apiKeyEnc = safeStorage.encryptString(key).toString('base64');
  else throw new Error('此系統無法加密保存 API Key');
}
function publicCfg() {
  const { apiKeyEnc, ...rest } = cfg;
  return { ...rest, hasApiKey: !!apiKeyEnc };
}

function organizer() {
  return new Organizer(store, { apiBase: cfg.apiBase, model: cfg.model, vision: cfg.vision, apiKey: getApiKey() }, (u, o) => net.fetch(u, o));
}

// ---------- 視窗 ----------
const webPreferences = { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false };

function broadcast(channel, payload) {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send(channel, payload);
}

function onScreen(b) {
  if (!b) return false;
  return screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return b.x + 60 > a.x && b.x < a.x + a.width - 60 && b.y >= a.y && b.y < a.y + a.height - 40;
  });
}

function createSticky() {
  const area = screen.getPrimaryDisplay().workArea;
  const b = onScreen(cfg.stickyBounds) ? cfg.stickyBounds : { width: 340, height: 300, x: area.x + area.width - 364, y: area.y + area.height - 324 };
  sticky = new BrowserWindow({
    ...b,
    minWidth: 240,
    minHeight: 160,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
    icon: ICON,
    backgroundColor: '#fff3b0',
    webPreferences,
  });
  sticky.setAlwaysOnTop(true, 'floating');
  sticky.loadFile(UI('sticky.html'));
  sticky.once('ready-to-show', () => sticky.show());
  const remember = () => {
    cfg.stickyBounds = sticky.getBounds();
    saveCfg();
  };
  sticky.on('moved', remember);
  sticky.on('resized', remember);
  sticky.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      sticky.hide();
    }
  });
}

function toggleSticky() {
  if (sticky.isVisible() && sticky.isFocused()) sticky.hide();
  else {
    sticky.show();
    sticky.focus();
    sticky.webContents.send('sticky:focus');
  }
}

function openNotebook(rel) {
  if (notebook && !notebook.isDestroyed()) {
    notebook.show();
    notebook.focus();
    if (rel) notebook.webContents.send('notebook:open', rel);
    return;
  }
  notebook = new BrowserWindow({ width: 1080, height: 720, minWidth: 720, minHeight: 420, icon: ICON, autoHideMenuBar: true, title: 'QuickNote 筆記本', webPreferences });
  notebook.loadFile(UI('notebook.html'), rel ? { hash: encodeURIComponent(rel) } : undefined);
}

function openSettings() {
  if (settings && !settings.isDestroyed()) return settings.focus();
  settings = new BrowserWindow({ width: 520, height: 640, resizable: false, icon: ICON, autoHideMenuBar: true, title: 'QuickNote 設定', webPreferences });
  settings.loadFile(UI('settings.html'));
}

function registerHotkey() {
  globalShortcut.unregisterAll();
  if (!cfg.hotkey) return true;
  try {
    return globalShortcut.register(cfg.hotkey, toggleSticky);
  } catch {
    return false;
  }
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
  tray.setToolTip('QuickNote');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `顯示／隱藏便利貼${cfg.hotkey ? `（${cfg.hotkey}）` : ''}`, click: toggleSticky },
      { label: '開啟筆記本', click: () => openNotebook() },
      { label: '立即整理', click: () => runOrganize().catch(() => {}) },
      { type: 'separator' },
      { label: '開啟筆記資料夾', click: () => shell.openPath(cfg.dataDir) },
      { label: '設定', click: openSettings },
      { type: 'separator' },
      { label: '結束', click: () => app.quit() },
    ])
  );
  tray.on('click', toggleSticky);
}

// ---------- 整理 ----------
async function runOrganize() {
  if (organizing) throw new Error('正在整理中');
  organizing = true;
  try {
    const result = await organizer().run((p) => broadcast('organize:progress', p));
    broadcast('data:changed');
    return result;
  } catch (e) {
    broadcast('organize:progress', { step: 'error', message: e.message });
    broadcast('data:changed'); // 可能已完成部分主題
    throw e;
  } finally {
    organizing = false;
  }
}

// ---------- IPC ----------
function handle(name, fn) {
  ipcMain.handle(name, async (_e, ...args) => {
    try {
      return { ok: true, data: await fn(...args) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });
}

function registerIpc() {
  handle('entry:add', (payload) => {
    const e = store.addEntry(payload);
    broadcast('data:changed');
    return e;
  });
  handle('entry:list', () => store.listEntries());
  handle('entry:update', (id, text) => {
    store.updateEntry(id, text);
    broadcast('data:changed');
  });
  handle('entry:delete', (id) => {
    store.deleteEntry(id);
    broadcast('data:changed');
  });
  handle('organize:run', runOrganize);
  handle('organize:busy', () => organizing);

  handle('notes:list', () => ({ notes: store.listNotes(), journal: store.listJournal(), dataDir: cfg.dataDir }));
  handle('doc:read', (rel) => store.readDoc(rel));
  handle('doc:save', (rel, raw) => {
    store.saveDoc(rel, raw);
    broadcast('data:changed');
  });
  handle('doc:delete', (rel) => {
    store.deleteDoc(rel);
    broadcast('data:changed');
  });
  handle('doc:reveal', (rel) => shell.showItemInFolder(store.resolveDoc(rel)));
  handle('search', (q) => store.search(q));

  handle('config:get', publicCfg);
  handle('config:set', (next) => {
    for (const k of ['apiBase', 'model', 'vision', 'hotkey', 'autoLaunch', 'dataDir']) {
      if (k in next) cfg[k] = typeof next[k] === 'string' ? next[k].trim() : next[k];
    }
    if (!cfg.dataDir) cfg.dataDir = DEFAULTS().dataDir;
    store = new Store(cfg.dataDir);
    saveCfg();
    // Key 最後處理：就算加密失敗，其他設定也已經存好
    if (typeof next.apiKey === 'string' && next.apiKey) {
      setApiKey(next.apiKey);
      saveCfg();
    }
    const hotkeyOk = registerHotkey();
    if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: !!cfg.autoLaunch });
    tray?.destroy();
    createTray();
    broadcast('data:changed');
    return { ...publicCfg(), hotkeyOk };
  });
  handle('config:pickDir', async () => {
    const r = await dialog.showOpenDialog(settings, { properties: ['openDirectory', 'createDirectory'], defaultPath: cfg.dataDir });
    return r.canceled ? null : r.filePaths[0];
  });
  handle('ai:test', () => organizer().test());

  handle('win:notebook', (rel) => openNotebook(rel));
  handle('win:settings', openSettings);
  handle('win:dataDir', () => shell.openPath(cfg.dataDir));
  handle('sticky:hide', () => sticky.hide());
}

// ---------- 啟動 ----------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    sticky?.show();
    sticky?.focus();
  });
  app.whenReady().then(() => {
    loadCfg();
    store = new Store(cfg.dataDir);
    registerIpc();
    createSticky();
    createTray();
    registerHotkey();
    if (!cfg.apiBase) openSettings();
  });
  app.on('before-quit', () => (quitting = true));
  app.on('will-quit', () => globalShortcut.unregisterAll());
  app.on('window-all-closed', () => {}); // 常駐系統匣
}
