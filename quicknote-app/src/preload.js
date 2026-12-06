const { contextBridge, ipcRenderer } = require('electron');
const { pathToFileURL } = require('url');
const path = require('path');

async function call(channel, ...args) {
  const r = await ipcRenderer.invoke(channel, ...args);
  if (!r.ok) throw new Error(r.error);
  return r.data;
}
const on = (channel) => (fn) => ipcRenderer.on(channel, (_e, payload) => fn(payload));

contextBridge.exposeInMainWorld('api', {
  listPages: () => call('pages:list'),
  addPage: () => call('pages:add'),
  updatePage: (id, text) => call('pages:update', id, text),
  addImages: (id, urls) => call('pages:addImages', id, urls),
  removeImage: (id, file) => call('pages:removeImage', id, file),
  deletePage: (id) => call('pages:delete', id),
  rememberPage: (id) => call('pages:remember', id),

  requestOrganize: (scope, pageId) => call('organize:request', scope, pageId),
  organize: (pageIds, opts) => call('organize:run', pageIds, opts),
  remerge: (group, opts) => call('organize:merge', group, opts),
  commit: (items, pageIds) => call('organize:commit', items, pageIds),
  undo: () => call('organize:undo'),

  listNotes: () => call('notes:list'),
  readNote: (rel) => call('notes:read', rel),
  writeNote: (note) => call('notes:write', note),
  deleteNote: (rel) => call('notes:delete', rel),
  revealNote: (rel) => call('notes:reveal', rel),
  search: (q) => call('notes:search', q),
  relocateNote: (rel, to) => call('notes:relocate', rel, to),
  renameCategory: (from, to) => call('notes:renameCategory', from, to),
  revealCategory: (name) => call('notes:revealCategory', name),
  restoreTrash: (id) => call('trash:restore', id),
  purgeTrash: (id) => call('trash:purge', id),
  addAsset: (dataUrl) => call('assets:add', dataUrl),
  editCommand: (cmd) => call('edit:cmd', cmd),

  getConfig: () => call('config:get'),
  setConfig: (c) => call('config:set', c),
  pickDir: () => call('config:pickDir'),
  testAi: () => call('ai:test'),

  openNotebook: (message) => call('win:notebook', message),
  openSettings: () => call('win:settings'),
  openDataDir: () => call('win:dataDir'),
  openExternal: (url) => call('win:external', url),
  hideSticky: () => call('sticky:hide'),

  onProgress: on('organize:progress'),
  onDataChanged: on('data:changed'),
  onStickyShown: on('sticky:shown'),
  onCommand: on('notebook:command'),

  assetUrl: (dataDir, file) => pathToFileURL(path.join(dataDir, 'assets', path.basename(file))).href,
});
