// Integration test. Requires the setup prerequisites and network access to the pinned delegate.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('setup preserves local edits and links both clients to the checkout', () => {
  const root = realpathSync(join(import.meta.dirname, '..'));
  const home = mkdtempSync(join(tmpdir(), 'review setup '));
  const env = {
    ...process.env,
    GH_CONFIG_DIR: process.env.GH_CONFIG_DIR || join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'gh'),
    HOME: home,
    USERPROFILE: home,
  };
  const setup = (...args) => spawnSync(process.execPath, [join(root, 'setup-review.mjs'), ...args], {
    cwd: home, env, encoding: 'utf8',
  });
  const old = join(home, '.agents', 'skills', 'local-review');
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, 'SKILL.md'), 'Custom review');

  const conflict = setup();
  assert.equal(conflict.status, 1);
  assert.match(conflict.stderr, /--migrate/);
  assert.equal(existsSync(join(home, '.claude', 'skills')), false);
  assert.equal(readFileSync(join(old, 'SKILL.md'), 'utf8'), 'Custom review');

  for (const args of [['--no-links'], ['--no-links', '--check']]) {
    const result = setup(...args);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(existsSync(join(home, '.claude', 'skills')), false);
    assert.equal(readFileSync(join(old, 'SKILL.md'), 'utf8'), 'Custom review');
    assert.equal(existsSync(join(home, '.agents', 'skills', 'nf-pr')), false);
  }

  for (const args of [['--migrate'], [], ['--check']]) {
    const result = setup(...args);
    assert.equal(result.status, 0, result.stderr);
    for (const client of ['.claude', '.agents']) {
      for (const name of ['local-review', 'nf-pr']) {
        assert.equal(realpathSync(join(home, client, 'skills', name)), join(root, 'skills', name));
      }
    }
  }

  const dir = join(home, '.agents', 'skill-backups');
  const backups = readdirSync(dir);
  assert.equal(backups.length, 1);
  assert.equal(readFileSync(join(dir, backups[0], 'local-review', 'SKILL.md'), 'utf8'), 'Custom review');
  const file = join(home, '.nf-review', '1.14.5', 'open-code-review-delegate', 'SKILL.md');
  writeFileSync(file, 'Unexpected content');
  assert.match(setup('--check').stderr, /Unexpected delegate content/);
});
