// Fast static check used by the "Syntax check on save" Kiro hook:
// node --check on every JS file, plus the risk policy must compile.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPolicy } from '../src/core/policy.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dirs = ['src', 'scripts', 'public', 'examples'];
const files = [];
const walk = (dir) => {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith('.js')) files.push(full);
  }
};
dirs.forEach((d) => walk(path.join(root, d)));

let failed = 0;
for (const file of files) {
  const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (r.status !== 0) {
    failed++;
    console.error(`✗ ${path.relative(root, file)}\n${r.stderr}`);
  }
}
try {
  loadPolicy(path.join(root, 'config', 'policy.json'));
} catch (err) {
  failed++;
  console.error(`✗ config/policy.json: ${err.message}`);
}

if (failed) {
  console.error(`${failed} problem(s) found`);
  process.exit(1);
}
console.log(`✓ ${files.length} JS files parse; policy compiles`);
