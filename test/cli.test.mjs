import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
const cli = (...args) =>
  spawnSync(
    process.execPath,
    ['--import', './test/offline.mjs', '--import', './test/cli-fixture.mjs', 'dist/cli.js', ...args],
    { encoding: 'utf8' },
  );
test('CLI plan, execute, resume, inspect and cancel', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'router-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const route = ['--symbol', 'BTC/USDT', '--exchanges', 'gate', '--side', 'buy', '--quantity', '0.5'];
  const state = ['--route-id', 'example', '--journal', join(dir, 'journal.jsonl'), '--format', 'json'];
  function json(...args) {
    const r = cli(...args);
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  }
  assert.match(cli('--help').stdout, /0\.1\.0/);
  assert.equal(json('plan', ...route, '--format', 'json').effectiveVwap, '100.2001');
  assert.match(cli('plan', ...route).stdout, /Best single gate/);
  assert.equal(json('execute', ...route, ...state).receipts[0].state, 'simulated');
  assert.equal(json('execute', ...state).receipts[0].state, 'simulated');
  assert.equal(cli('execute', ...state, '--venue-notional', 'gate=1').status, 1);
  assert.equal(json('status', ...state).daily.simulated, '50.1');
  assert.equal(json('cancel', ...state).route.receipts[0].state, 'canceled');
  assert.equal(cli('execute', ...route, ...state, '--live').status, 1);
  assert.equal(cli('plan', ...route, '--venue-notional', 'invalid').status, 1);
});
