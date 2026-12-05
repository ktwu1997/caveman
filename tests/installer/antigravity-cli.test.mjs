// Antigravity CLI (`agy`): the installer stages a plugin (plugin.json, skills,
// rules/AGENTS.md) and hands it to `agy plugin install`, which copies it into
// agy's own plugin root. A stub `agy` records argv and snapshots the staged
// directory, since the installer deletes its staging copy afterwards.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nodeStub, stubEnv } from '../../packages/cli/tests/harness/stub-bin.mjs';
import { isolatedEnv } from './_isolated-env.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const INSTALLER = path.join(ROOT, 'installer/install.js');
const SKILLS = ['caveman', 'ultracave', 'megacave', 'caveman-commit', 'caveman-review', 'caveman-help', 'caveman-stats', 'caveman-compress', 'cavecrew'];

function fixture(t, { defaultLocation = false, gemini = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'caveman agy '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  const bin = path.join(dir, 'bin');
  const localAppData = path.join(home, 'AppData', 'Local');
  const defaultBin = process.platform === 'win32' ? path.join(localAppData, 'agy', 'bin') : path.join(home, '.local', 'bin');
  const log = path.join(dir, 'cli.log');
  const installed = path.join(dir, 'installed');
  const record = `
import fs from 'node:fs';
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(ARGV) + '\\n');
`;
  if (gemini) {
    nodeStub(bin, 'gemini', record + `if (ARGV[0] === '--help') console.log('--skip-trust');`);
  } else {
    nodeStub(defaultLocation ? defaultBin : bin, 'agy', record + `
if (ARGV[1] === 'install') {
  if (process.env.AGY_FAIL === '1') process.exit(1);
  fs.rmSync(${JSON.stringify(installed)}, { recursive: true, force: true });
  fs.cpSync(ARGV[2], ${JSON.stringify(installed)}, { recursive: true });
}
if (ARGV[1] === 'list') console.log(JSON.stringify({ imports: fs.existsSync(${JSON.stringify(installed)}) ? [{ name: 'caveman', source: 'antigravity' }] : null }, null, 2));
if (ARGV[1] === 'uninstall') fs.rmSync(${JSON.stringify(installed)}, { recursive: true, force: true });
`);
  }
  const env = stubEnv({ ...isolatedEnv(home), LOCALAPPDATA: localAppData }, bin);
  if (process.platform !== 'win32') {
    fs.symlinkSync('/bin/sh', path.join(bin, 'sh'));
    env.PATH = bin;
  }
  // Keep macOS system apps (Cursor.app etc.) out of detection.
  const preload = path.join(dir, 'hide-system-apps.cjs');
  fs.writeFileSync(preload, `const fs = require('fs'); const exists = fs.existsSync; fs.existsSync = p => String(p).startsWith('/Applications/') ? false : exists(p);`);
  const run = (args, extra = {}) => spawnSync(process.execPath,
    ['--require', preload, INSTALLER, ...args, '--non-interactive'], {
      encoding: 'utf8', cwd: dir, env: { ...env, ...extra },
    });
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []);
  return { run, calls, installed };
}

test('stages the plugin with skills and the always-on rule, then hands it to agy', (t) => {
  const { run, calls, installed } = fixture(t);
  const r = run(['--only', 'antigravity-cli']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const [install] = calls().filter((argv) => argv[1] === 'install');
  assert.deepEqual(install.slice(0, 2), ['plugin', 'install']);
  assert.equal(path.basename(install[2]), 'caveman');
  assert.equal(fs.existsSync(install[2]), false, 'staging copy is cleaned up');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(installed, 'plugin.json'), 'utf8')).name, 'caveman');
  for (const id of SKILLS) assert.ok(fs.existsSync(path.join(installed, 'skills', id, 'SKILL.md')), id);
  assert.equal(
    fs.readFileSync(path.join(installed, 'rules', 'AGENTS.md'), 'utf8'),
    fs.readFileSync(path.join(ROOT, 'src/rules/caveman-activate.md'), 'utf8'),
  );
});

test('`agy` on PATH is detected without --only', (t) => {
  const { run, calls } = fixture(t);
  const r = run([]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Antigravity CLI detected/);
  assert.doesNotMatch(r.stdout, /Gemini CLI detected/);
  assert.ok(calls().some((argv) => argv[1] === 'install'));
});

test('`agy` in its default install location is detected before PATH is updated', (t) => {
  const { run, calls, installed } = fixture(t, { defaultLocation: true });
  const r = run([]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Antigravity CLI detected/, r.stdout);
  assert.doesNotMatch(r.stdout, /Gemini CLI detected/);
  assert.ok(calls().some((argv) => argv[1] === 'install'));
  assert.equal(run(['--uninstall']).status, 0);
  assert.deepEqual(calls().filter((argv) => argv[1] === 'uninstall'), [['plugin', 'uninstall', 'caveman']]);
  assert.equal(fs.existsSync(installed), false);
});

test('`gemini` without `agy` is detected as Gemini CLI', (t) => {
  const { run, calls } = fixture(t, { gemini: true });
  const r = run([]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Gemini CLI detected/);
  assert.doesNotMatch(r.stdout, /Antigravity CLI detected/);
  assert.deepEqual(calls().find((argv) => argv[1] === 'install')?.slice(0, 2), ['extensions', 'install']);
});

test('a failed agy install is reported', (t) => {
  const { run } = fixture(t);
  const r = run(['--only', 'antigravity-cli'], { AGY_FAIL: '1' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /antigravity-cli/);
});

test('uninstall removes the plugin only when agy lists it', (t) => {
  const { run, calls, installed } = fixture(t);
  assert.equal(run(['--uninstall']).status, 0);
  assert.equal(calls().some((argv) => argv[1] === 'uninstall'), false);
  assert.equal(run(['--only', 'antigravity-cli']).status, 0);
  assert.equal(run(['--uninstall']).status, 0);
  assert.deepEqual(calls().filter((argv) => argv[1] === 'uninstall'), [['plugin', 'uninstall', 'caveman']]);
  assert.equal(fs.existsSync(installed), false);
});
