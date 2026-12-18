import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, delimiter, dirname } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: {
  migrate: { type: 'boolean' },
  check: { type: 'boolean' },
  'no-links': { type: 'boolean' },
} });
const home = homedir();
const version = '1.14.5';
const tools = join(home, '.nf-review', version);
const bin = join(tools, 'node_modules', '.bin');
const delegate = join(tools, 'open-code-review-delegate', 'SKILL.md');
const digest = '4e804ebeaf5938eafa3b2b40a079c41066150438f916bd0294119f395804add4';
const windows = process.platform === 'win32';
process.env.OCR_NO_UPDATE = '1';

function run(command, args) {
  return spawnSync(command, args, { encoding: 'utf8', shell: windows && ['npm', 'ocr'].includes(command) });
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function oldTeamCopy(path) {
  const hash = createHash('sha256');
  const files = readdirSync(path, { withFileTypes: true });
  if (files.length !== 9 || files.some(f => !f.isFile())) return false;
  for (const name of files.map(f => f.name).sort()) {
    const file = join(path, name);
    if (lstatSync(file).size > 65536) return false;
    hash.update(name + '\0' + readFileSync(file, 'utf8').replaceAll('\r\n', '\n') + '\0');
  }
  return hash.digest('hex') === 'b52498b17e8471050b1f593e94d0219907ef540f2789bbd7866446c55d9ea25f';
}

if (Number(process.versions.node.split('.')[0]) < 22) fail('Install Node.js 22 or newer.');
const [, major, minor] = run('git', ['--version']).stdout?.match(/git version (\d+)\.(\d+)/) ?? [];
if (!major || +major < 2 || (+major === 2 && +minor < 41)) fail('Install Git 2.41 or newer.');
if (run('gh', ['auth', 'status', '--hostname', 'github.com']).status !== 0) fail('Install gh and run gh auth login for github.com.');

const changes = [];
const clients = values['no-links'] ? [] : ['.claude', '.agents'];
for (const client of clients) {
  for (const name of ['local-review', 'nf-pr']) {
    const target = realpathSync(join(import.meta.dirname, 'skills', name));
    const path = join(home, client, 'skills', name);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat && existsSync(path) && realpathSync(path) === target) continue;
    if (values.check) fail('Run setup-review.mjs to link ' + path);
    if (stat && !values.migrate && !(name === 'local-review' && stat.isDirectory() && oldTeamCopy(path))) {
      fail('Existing installation at ' + path + '. Inspect it first. Use --migrate to back up and replace existing skills.');
    }
    changes.push({ path, name, target, client, stat });
  }
}

function pinned() {
  return run('ocr', ['--version']).stdout?.split(/\s+/).includes('v' + version);
}

if (!pinned()) {
  process.env.PATH = bin + delimiter + process.env.PATH;
  if (!pinned()) {
    if (values.check) fail('Run setup-review.mjs to install ocr ' + version);
    mkdirSync(tools, { recursive: true });
    const install = spawnSync('npm', ['install', '--prefix', '.', '--no-audit', '--no-fund', '--no-save', '@alibaba-group/open-code-review@' + version],
      { cwd: tools, stdio: 'inherit', shell: windows });
    if (install.status !== 0 || !pinned()) fail('Could not install ocr ' + version + '. Check npm and network access.');
  }
  console.log('Prepend to PATH for every reviewer: ' + bin);
}

const verified = data => createHash('sha256').update(data).digest('hex') === digest;
if (existsSync(delegate)) {
  if (!verified(readFileSync(delegate))) fail('Unexpected delegate content at ' + delegate);
} else {
  if (values.check) fail('Run setup-review.mjs to download the matching delegate.');
  const url = 'https://raw.githubusercontent.com/alibaba/open-code-review/v' + version + '/skills/open-code-review-delegate/SKILL.md';
  const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
  const data = Buffer.from(await response.arrayBuffer());
  if (!response.ok || !verified(data)) fail('Could not verify ' + url);
  mkdirSync(dirname(delegate), { recursive: true });
  writeFileSync(delegate, data, { flag: 'wx' });
}

for (const { path, name, target, client, stat } of changes) {
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path) && realpathSync(path) === target) continue;
  let backup;
  if (stat) {
    const parent = join(home, client, 'skill-backups');
    mkdirSync(parent, { recursive: true });
    backup = join(mkdtempSync(join(parent, 'review-')), name);
    renameSync(path, backup);
    console.log('Backup: ' + backup);
  }
  try {
    symlinkSync(target, path, windows ? 'junction' : 'dir');
  } catch (error) {
    if (backup && !lstatSync(path, { throwIfNoEntry: false })) renameSync(backup, path);
    throw error;
  }
}

console.log('Use OCR_NO_UPDATE=1 and this delegate: ' + delegate);
console.log(clients.length ? 'Ready: local-review and nf-pr in Claude Code and Codex.' :
  'Use the SKILL.md files in ' + join(import.meta.dirname, 'skills') + ' via your agent instructions.');
