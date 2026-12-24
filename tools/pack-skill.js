#!/usr/bin/env node
'use strict';

/**
 * 把一個 skill 資料夾打包成可以上傳的 ZIP：<輸出目錄>/<skill>.zip，裡面是 <skill>/SKILL.md…
 * 用法：node tools/pack-skill.js <skill> [<skill>…] [--out=dist]
 * 也可以雙擊 skill 資料夾裡的 pack.bat，它會替那個 skill 執行這支程式。
 * 收 skill 資料夾裡的所有檔案，但照它的 .gitignore 排除，所以 config.json、執行環境、錄影檔不會進去。
 * 不需要 git：從 GitHub 下載 ZIP 解開的資料夾也能用。
 * 只用 Node 內建模組；ZIP 是自己寫的最小實作（deflate，不支援超過 4 GB）。
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const MAX_ZIP_BYTES = 100 * 1024 * 1024;
const FLAGGED_EXT = /\.(exe|bat|cmd|ps1|sh|dll|so|jar)$/i;
const VERSION_RE = /^\d+\.\d+\.\d+$/;

// 不放進 ZIP 的路徑（相對於 skill 資料夾）。結尾是 / 表示整個資料夾。
const EXCLUDE_ALWAYS = ['.gitignore', '.gitattributes', 'pack.bat'];
const EXCLUDE = {
  'to-markdown': ['tests/'],
};

class PackError extends Error {}

function skills() {
  return fs.readdirSync(ROOT, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && fs.existsSync(path.join(ROOT, entry.name, 'SKILL.md')))
    .map(entry => entry.name).sort();
}

function excluded(skill, file) {
  return [...EXCLUDE_ALWAYS, ...(EXCLUDE[skill] || [])].some(rule => (rule.endsWith('/') ? file.startsWith(rule) : file === rule));
}

function frontmatter(text) {
  const block = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
  const fields = {};
  for (const line of block ? block[1].split(/\r?\n/) : []) {
    const pair = /^([A-Za-z_-]+):\s*(.*)$/.exec(line);
    if (pair) fields[pair[1]] = pair[2].trim();
  }
  return fields;
}

function checkSkillFile(skill) {
  const fields = frontmatter(fs.readFileSync(path.join(ROOT, skill, 'SKILL.md'), 'utf8'));
  if (fields.name !== skill) throw new PackError(`${skill}/SKILL.md 的 name 是「${fields.name || ''}」，要和資料夾名稱 ${skill} 相同`);
  if (!fields.description) throw new PackError(`${skill}/SKILL.md 的 frontmatter 缺少 description`);
  if (!VERSION_RE.test(fields.version || '')) throw new PackError(`${skill}/SKILL.md 的 frontmatter 缺少 version（格式 1.0.0）`);
  return fields.version;
}

/**
 * 讀 skill 資料夾的 .gitignore。只支援這裡用得到的寫法：檔名或路徑、* 萬用字元、結尾 / 表示資料夾。
 * @returns {Array<{dirOnly: boolean, anchored: boolean, pattern: RegExp}>}
 */
function ignoreRules(skill) {
  const file = path.join(ROOT, skill, '.gitignore');
  if (!fs.existsSync(file)) return [];
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  return lines.map(line => {
    if (/^!|\*\*|[?[]/.test(line)) throw new PackError(`${skill}/.gitignore 的「${line}」是這支打包程式不支援的寫法，沒辦法確定哪些檔案該排除`);
    const body = line.replace(/^\//, '').replace(/\/$/, '');
    const pattern = new RegExp(`^${body.split('*').map(part => part.replace(/[.+^${}()|\\]/g, '\\$&')).join('[^/]*')}$`);
    return { dirOnly: line.endsWith('/'), anchored: body.includes('/') || line.startsWith('/'), pattern };
  });
}

/** @returns {string[]} 要放進 ZIP 的檔案，路徑相對於 skill 資料夾 */
function listFiles(skill) {
  const rules = ignoreRules(skill);
  const ignored = (file, isDir) => rules.some(rule => (isDir || !rule.dirOnly) && rule.pattern.test(rule.anchored ? file : path.posix.basename(file)));
  const walk = dir => fs.readdirSync(path.join(ROOT, skill, dir), { withFileTypes: true }).flatMap(entry => {
    const file = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return ignored(file, true) || excluded(skill, `${file}/`) ? [] : walk(file);
    return entry.isFile() && !ignored(file, false) && !excluded(skill, file) ? [file] : [];
  });
  return walk('').sort();
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buffer) {
  if (zlib.crc32) return zlib.crc32(buffer);
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zip(entries) {
  const UTF8_FLAG = 0x0800;
  const DEFLATE = 8;
  // 固定的時間戳（1980-01-01）：同樣的內容打包出來的 ZIP 完全相同
  const DOS_TIME = 0;
  const DOS_DATE = 0x21;
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBytes = Buffer.from(name);
    const packed = zlib.deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(UTF8_FLAG, 6);
    local.writeUInt16LE(DEFLATE, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    locals.push(local, nameBytes, packed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(UTF8_FLAG, 8);
    central.writeUInt16LE(DEFLATE, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + packed.length;
  }
  const centralSize = centrals.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}

/** @returns {{zipFile: string, version: string, files: string[], flagged: string[], bytes: number}} */
function pack(skill, outDir) {
  if (!skills().includes(skill)) throw new PackError(`找不到 skill「${skill}」。可以打包的有：${skills().join('、')}`);
  const version = checkSkillFile(skill);
  const files = listFiles(skill);
  const data = zip(files.map(file => ({ name: `${skill}/${file}`, data: fs.readFileSync(path.join(ROOT, skill, file)) })));
  if (data.length > MAX_ZIP_BYTES) throw new PackError(`${skill}.zip 有 ${(data.length / 1048576).toFixed(1)} MB，超過上傳上限 100 MB`);
  fs.mkdirSync(outDir, { recursive: true });
  const zipFile = path.join(outDir, `${skill}.zip`);
  fs.writeFileSync(zipFile, data);
  return { zipFile, version, files, flagged: files.filter(file => FLAGGED_EXT.test(file)), bytes: data.length };
}

function main(argv) {
  const names = argv.filter(arg => !arg.startsWith('--'));
  const outFlag = argv.find(arg => arg.startsWith('--out='));
  const outDir = path.resolve(outFlag ? outFlag.slice('--out='.length) : path.join(ROOT, 'dist'));
  if (!names.length) {
    console.log('用法：node tools/pack-skill.js <skill> [<skill>…] [--out=dist]');
    console.log(`可以打包的 skill：${skills().join('、')}`);
    return;
  }
  for (const skill of names) {
    const result = pack(skill.replace(/[\\/]+$/, ''), outDir);
    const size = result.bytes >= 1048576 ? `${(result.bytes / 1048576).toFixed(1)} MB` : `${Math.ceil(result.bytes / 1024)} KB`;
    console.log(`[完成] ${result.zipFile}（版本 ${result.version}，${result.files.length} 個檔案，${size}）`);
    if (result.flagged.length) {
      console.log(`[提醒] 有 ${result.flagged.length} 個檔案的副檔名會被審查標記，用途要寫在 SKILL.md：`);
      for (const file of result.flagged) console.log(`         ${file}`);
    }
  }
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof PackError)) throw error;
    console.error(`[失敗] ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { pack, skills };
