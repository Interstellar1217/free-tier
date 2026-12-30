#!/usr/bin/env node
/**
 * privacy-scan —— 公开前的隐私与密钥体检（不联网、不改文件）。
 *
 * 扫两类：
 *   1. 通用泄漏模式：API key 形态、Windows 绝对用户路径、个人配置目录、私有包名；
 *   2. 可选本地词表：仓库根或上级的 `.privacy-words`（每行一个词，# 开头为注释）。
 *      公开仓库不带这个词表；需要时自己创建（已加入 .gitignore）。
 *
 * 用法：node scripts/privacy-scan.mjs [--verbose]
 * 退出码：0 = 干净，1 = 有命中。
 */
import { readFile, readdir, stat } from 'node:fs/promises';
import { join, relative, dirname, sep, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIRS = new Set(['.git', 'node_modules', '.venv', 'venv', 'logs', '__pycache__', '.idea', '.vscode']);
const TEXT_EXT = new Set(['.md', '.mjs', '.js', '.json', '.jsonl', '.py', '.bat', '.cmd', '.ps1', '.sh', '.txt', '.yml', '.yaml', '.toml', '.ini', '.example', '.nvmrc', '.gitignore', '.gitattributes', '']);
const SELF = 'privacy-scan.mjs';

const GENERIC_RULES = [
  { name: 'API key（sk-）', re: /\bsk-[A-Za-z0-9]{20,}\b/ },
  { name: 'API key（gsk_）', re: /\bgsk_[A-Za-z0-9]{20,}\b/ },
  { name: 'Google API key（AIza）', re: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  { name: '智谱 key（id.secret）', re: /\b[0-9a-f]{32}\.[A-Za-z0-9]{16,}\b/ },
  { name: 'API key（tvly-）', re: /\btvly-[A-Za-z0-9]{16,}\b/ },
  { name: 'GitHub token', re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { name: 'AWS key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: '私钥块', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'Windows 用户绝对路径', re: /[A-Za-z]:[\\/]+Users[\\/]+[A-Za-z0-9_.-]+/ },
  { name: '个人配置目录 .dsh', re: /\.dsh(?:[\\/]|['"`])/ },
  { name: '原仓库目录 C://dev', re: /[A-Za-z]:[\\/]+dev(?:[\\/]|['"`])/ },
  // 归属声明里会写上游项目名；只拦把它当路径/import 用的残留
  { name: '私有包路径 dsh-qq-*/lib', re: /dsh-qq-[a-z-]+\/(?:lib|dist)\b/ },
];

async function readWords() {
  const words = [];
  for (const file of [join(ROOT, '.privacy-words'), join(dirname(ROOT), '.privacy-words')]) {
    if (!existsSync(file)) continue;
    const raw = await readFile(file, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const w = line.trim();
      if (w !== '' && !w.startsWith('#')) words.push(w);
    }
  }
  return [...new Set(words)];
}

async function walk(dir, out) {
  for (const ent of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, ent.name);
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name)) continue;
      await walk(p, out);
      continue;
    }
    if (!ent.isFile()) continue;
    if (ent.name === SELF) continue;
    const st = await stat(p);
    if (st.size > 2 * 1024 * 1024) continue;
    const ext = ent.name.includes('.') ? ent.name.slice(ent.name.lastIndexOf('.')) : '';
    if (!TEXT_EXT.has(ext) && !TEXT_EXT.has(ent.name)) continue;
    out.push(p);
  }
}

// 优先用 git ls-files：扫已跟踪和未忽略的新文件，且能发现被误跟踪的 .env；不在 git 仓库里再退回目录遍历。
async function trackedFiles() {
  try {
    const { stdout } = await execFileAsync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, maxBuffer: 16 * 1024 * 1024 });
    return stdout.split('\0').filter((f) => f !== '' && basename(f) !== SELF).map((f) => join(ROOT, f));
  } catch { return null; }
}

const words = await readWords();
const files = [];
const hits = [];
const tracked = await trackedFiles();
if (tracked !== null) {
  files.push(...tracked);
  for (const f of tracked) {
    if (basename(f) === '.env') hits.push({ file: relative(ROOT, f).split(sep).join('/'), line: 1, why: '被 git 跟踪的 .env', text: '' });
  }
} else {
  await walk(ROOT, files);
}
for (const file of files) {
  const buf = await readFile(file);
  if (buf.includes(0)) continue; // 二进制
  const text = buf.toString('utf8');
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    for (const rule of GENERIC_RULES) {
      if (rule.re.test(line)) hits.push({ file: relative(ROOT, file).split(sep).join('/'), line: i + 1, why: rule.name, text: line.trim().slice(0, 120) });
    }
    for (const w of words) {
      if (line.includes(w)) hits.push({ file: relative(ROOT, file).split(sep).join('/'), line: i + 1, why: '隐私词表：' + w, text: line.trim().slice(0, 120) });
    }
  }
}

if (hits.length === 0) {
  console.log('[OK] privacy-scan：扫描 ' + files.length + ' 个文件，0 命中' + (words.length === 0 ? '（未提供 .privacy-words 词表）' : '（词表 ' + words.length + ' 条）'));
  process.exit(0);
}
console.log('privacy-scan 命中 ' + hits.length + ' 处：');
for (const h of hits.slice(0, 80)) console.log('  ' + h.file + ':' + h.line + '  [' + h.why + ']  ' + h.text);
if (hits.length > 80) console.log('  … 其余 ' + (hits.length - 80) + ' 处省略');
process.exit(1);
