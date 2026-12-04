const { contextBridge, ipcRenderer } = require('electron');
const { pathToFileURL } = require('url');
const path = require('path');
const { marked } = require('marked');

async function call(channel, ...args) {
  const r = await ipcRenderer.invoke(channel, ...args);
  if (!r.ok) throw new Error(r.error);
  return r.data;
}
const on = (channel) => (fn) => ipcRenderer.on(channel, (_e, payload) => fn(payload));

contextBridge.exposeInMainWorld('api', {
  addEntry: (payload) => call('entry:add', payload),
  listEntries: () => call('entry:list'),
  updateEntry: (id, text) => call('entry:update', id, text),
  deleteEntry: (id) => call('entry:delete', id),
  organize: () => call('organize:run'),
  organizeBusy: () => call('organize:busy'),
  listNotes: () => call('notes:list'),
  readDoc: (rel) => call('doc:read', rel),
  saveDoc: (rel, raw) => call('doc:save', rel, raw),
  deleteDoc: (rel) => call('doc:delete', rel),
  revealDoc: (rel) => call('doc:reveal', rel),
  search: (q) => call('search', q),
  getConfig: () => call('config:get'),
  setConfig: (c) => call('config:set', c),
  pickDir: () => call('config:pickDir'),
  testAi: () => call('ai:test'),
  openNotebook: (rel) => call('win:notebook', rel),
  openSettings: () => call('win:settings'),
  openDataDir: () => call('win:dataDir'),
  hideSticky: () => call('sticky:hide'),

  onProgress: on('organize:progress'),
  onDataChanged: on('data:changed'),
  onStickyFocus: on('sticky:focus'),
  onNotebookOpen: on('notebook:open'),

  renderMarkdown: (md) => marked.parse(md, { gfm: true, breaks: true }),
  // 文件所在資料夾的 file:// 網址，讓筆記裡的相對圖片路徑能顯示
  baseUrl: (dataDir, rel) => pathToFileURL(path.join(dataDir, path.dirname(rel))).href + '/',
  assetUrl: (dataDir, file) => pathToFileURL(path.join(dataDir, 'assets', file)).href,
});
