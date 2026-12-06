const { app, BrowserWindow, Tray, Menu, globalShortcut, ipcMain, nativeImage, shell, dialog, safeStorage, net, screen } = require('electron');
const fs = require('fs');
const path = require('path');
const { Store } = require('./store');
const { Organizer } = require('./ai');

const UI = (...f) => path.join(__dirname, 'ui', ...f);
const ICON = UI('assets', 'logo.png');
const STYLE = { brandCss: UI('assets', 'sam-brand.css'), noteCss: UI('note.css'), fontsDir: UI('assets', 'fonts') };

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
  vision: true,
  level: 2,
  customPrompt: '',
  skipPreview: false,
  hotkey: 'Alt+`',
  autoLaunch: false,
  stickyBounds: null,
  lastPage: null,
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
// API Key 用作業系統的加密（Windows DPAPI）保存，不以明文寫入磁碟，也不放進筆記資料夾
function getApiKey() {
  if (!cfg.apiKeyEnc) return '';
  try {
    return safeStorage.decryptString(Buffer.from(cfg.apiKeyEnc, 'base64'));
  } catch {
    return '';
  }
}
function setApiKey(key) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('這台電腦無法加密保存 API Key，其他設定已儲存。');
  cfg.apiKeyEnc = safeStorage.encryptString(key).toString('base64');
}
function publicCfg() {
  const { apiKeyEnc, ...rest } = cfg;
  return { ...rest, hasApiKey: !!apiKeyEnc };
}
const organizer = () => new Organizer(store, { apiBase: cfg.apiBase, model: cfg.model, vision: cfg.vision, apiKey: getApiKey() }, (u, o) => net.fetch(u, o));

// ---------- 視窗 ----------
const webPreferences = { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false };
const alive = (w) => w && !w.isDestroyed();

function broadcast(channel, payload) {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send(channel, payload);
}

function onScreen(b) {
  return !!b && screen.getAllDisplays().some(({ workArea: a }) => b.x + 80 > a.x && b.x < a.x + a.width - 80 && b.y >= a.y && b.y < a.y + a.height - 60);
}

function createSticky() {
  const area = screen.getPrimaryDisplay().workArea;
  const b = onScreen(cfg.stickyBounds) ? cfg.stickyBounds : { width: 360, height: 320, x: area.x + area.width - 384, y: area.y + area.height - 344 };
  sticky = new BrowserWindow({ ...b, minWidth: 280, minHeight: 200, frame: false, alwaysOnTop: true, skipTaskbar: true, show: false, icon: ICON, webPreferences });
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
    if (quitting) return;
    e.preventDefault();
    sticky.hide();
  });
}

function toggleSticky() {
  if (sticky.isVisible() && sticky.isFocused()) return sticky.hide();
  sticky.show();
  sticky.focus();
  sticky.webContents.send('sticky:shown');
}

// 開啟筆記本；message 會在視窗準備好之後送達
function openNotebook(message) {
  const send = () => message && notebook.webContents.send('notebook:command', message);
  if (alive(notebook)) {
    notebook.show();
    notebook.focus();
    return send();
  }
  notebook = new BrowserWindow({ width: 1120, height: 760, minWidth: 760, minHeight: 480, icon: ICON, autoHideMenuBar: true, title: 'QuickNote 筆記本', webPreferences });
  notebook.loadFile(UI('notebook.html'));
  notebook.webContents.once('did-finish-load', send);
}

function openSettings() {
  if (alive(settings)) return settings.focus();
  settings = new BrowserWindow({ width: 560, height: 720, minWidth: 460, minHeight: 480, icon: ICON, autoHideMenuBar: true, title: 'QuickNote 設定', webPreferences });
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
  tray?.destroy();
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
  tray.setToolTip('QuickNote');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `顯示或收起隨手記${cfg.hotkey ? `（${cfg.hotkey}）` : ''}`, click: toggleSticky },
      { label: '開啟筆記本', click: () => openNotebook() },
      { label: '整理全部隨手記', click: () => openNotebook({ type: 'organize', scope: 'all' }) },
      { type: 'separator' },
      { label: '開啟筆記資料夾', click: () => shell.openPath(cfg.dataDir) },
      { label: '設定', click: openSettings },
      { type: 'separator' },
      { label: '結束 QuickNote', click: () => app.quit() },
    ])
  );
  tray.on('click', toggleSticky);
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
const changed = () => broadcast('data:changed');

async function guarded(fn) {
  if (organizing) throw new Error('上一次整理還在進行，請等它完成。');
  organizing = true;
  try {
    return await fn();
  } finally {
    organizing = false;
    broadcast('organize:progress', { message: '' });
  }
}

function registerIpc() {
  // 隨手記
  handle('pages:list', () => ({ pages: store.listPages(), lastPage: cfg.lastPage, dataDir: cfg.dataDir }));
  handle('pages:add', () => {
    const p = store.addPage();
    changed();
    return p;
  });
  handle('pages:update', (id, text) => {
    store.updatePage(id, text);
    for (const w of [notebook, settings]) if (alive(w)) w.webContents.send('data:changed');
  });
  handle('pages:addImages', (id, urls) => {
    const p = store.addImages(id, urls);
    changed();
    return p;
  });
  handle('pages:removeImage', (id, file) => {
    const p = store.removeImage(id, file);
    changed();
    return p;
  });
  handle('pages:delete', (id) => {
    store.deletePage(id);
    changed();
  });
  handle('pages:remember', (id) => {
    cfg.lastPage = id;
    saveCfg();
  });

  // 整理
  handle('organize:request', (scope, pageId) => openNotebook({ type: 'organize', scope, pageId }));
  handle('organize:run', (pageIds, opts) =>
    guarded(() => {
      const ids = new Set(pageIds);
      const pages = store.listPages().filter((p) => !pageIds || ids.has(p.id));
      return organizer().run(pages, opts, (p) => broadcast('organize:progress', p));
    })
  );
  handle('organize:merge', (group, opts) =>
    guarded(() => {
      broadcast('organize:progress', { message: `正在重新整理：${group.title}` });
      return organizer().merge(group, opts);
    })
  );
  handle('organize:commit', (items, pageIds) => {
    const saved = store.commit(items, pageIds);
    changed();
    return saved;
  });
  handle('organize:undo', () => {
    const ok = store.undo();
    changed();
    return ok;
  });

  // 筆記
  handle('notes:list', () => ({ notes: store.listNotes(), pages: store.listPages(), log: store.listLog().slice(0, 60), trash: store.listTrash(), canUndo: store.canUndo(), dataDir: cfg.dataDir }));
  handle('notes:read', (rel) => store.readNote(rel));
  handle('notes:write', (note) => {
    const rel = store.writeNote(note);
    changed();
    return rel;
  });
  handle('notes:delete', (rel) => {
    store.deleteNote(rel);
    changed();
  });
  handle('notes:relocate', (rel, to) => {
    const next = store.relocate(rel, to);
    changed();
    return next;
  });
  handle('notes:renameCategory', (from, to) => {
    store.renameCategory(from, to);
    changed();
  });
  handle('notes:revealCategory', (name) => shell.openPath(path.join(cfg.dataDir, 'notes', path.basename(String(name)))));
  handle('trash:list', () => store.listTrash());
  handle('trash:restore', (id) => {
    const rel = store.restoreTrash(id);
    changed();
    return rel;
  });
  handle('trash:purge', (id) => {
    store.purgeTrash(id);
    changed();
  });
  handle('assets:add', (dataUrl) => store.addAsset(dataUrl));
  // 右鍵選單的剪貼簿動作交給 Electron，行為與 Ctrl+X/C/V 一致
  ipcMain.handle('edit:cmd', (e, cmd) => {
    const wc = e.sender;
    const map = { cut: () => wc.cut(), copy: () => wc.copy(), paste: () => wc.paste(), pastePlain: () => wc.pasteAndMatchStyle() };
    map[cmd]?.();
    return { ok: true };
  });
  handle('notes:reveal', (rel) => shell.showItemInFolder(store.resolveNote(rel)));
  handle('notes:search', (q) => store.search(q));

  // 設定
  handle('config:get', publicCfg);
  handle('config:set', (next) => {
    for (const k of ['apiBase', 'model', 'vision', 'level', 'customPrompt', 'skipPreview', 'hotkey', 'autoLaunch', 'dataDir']) {
      if (k in next) cfg[k] = typeof next[k] === 'string' ? next[k].trim() : next[k];
    }
    if (!cfg.dataDir) cfg.dataDir = DEFAULTS().dataDir;
    store = new Store(cfg.dataDir, STYLE);
    saveCfg();
    const hotkeyOk = registerHotkey();
    if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: !!cfg.autoLaunch });
    createTray();
    changed();
    // Key 最後處理：就算加密失敗，其他設定也已經存好
    if (typeof next.apiKey === 'string' && next.apiKey) {
      setApiKey(next.apiKey);
      saveCfg();
    }
    return { ...publicCfg(), hotkeyOk };
  });
  handle('config:pickDir', async () => {
    const r = await dialog.showOpenDialog(settings, { properties: ['openDirectory', 'createDirectory'], defaultPath: cfg.dataDir });
    return r.canceled ? null : r.filePaths[0];
  });
  handle('ai:test', () => organizer().test());

  handle('win:notebook', (message) => openNotebook(message));
  handle('win:settings', openSettings);
  handle('win:dataDir', () => shell.openPath(cfg.dataDir));
  handle('win:external', (url) => (/^https?:\/\//i.test(url) ? shell.openExternal(url) : null));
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
    store = new Store(cfg.dataDir, STYLE);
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
