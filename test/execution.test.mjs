import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { executeRoute, cancelRoute, RouteJournal, planSmartRoute } from '../dist/index.js';

const books = ['gate', 'okx'].map((exchange, i) => ({
  exchange,
  market: 'spot',
  symbol: 'BTC/USDT',
  asks: [['10', i ? '10' : '1']],
  bids: [['9', '2']],
  rules: { tickSize: '.1', stepSize: '1', multiplier: '1' },
}));
const plan = planSmartRoute(
  {
    symbol: 'BTC/USDT',
    market: 'spot',
    side: 'buy',
    quantity: '2',
    venues: { gate: { feeBps: 0 }, okx: { feeBps: 0, maxQuantity: 1 } },
  },
  books,
);
async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'router-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { journal: new RouteJournal(join(dir, 'journal.jsonl')), routeId: 'test-route' };
}
const keys = () => {
  for (const k of ['GATE_API_KEY', 'GATE_API_SECRET', 'OKX_API_KEY', 'OKX_API_SECRET', 'OKX_API_PASSPHRASE'])
    process.env[k] = 'fixture';
};
test('default simulation, replay and scoped simulated cancel never call private clients', async (t) => {
  const opts = { ...(await setup(t)), adapters: {} };
  const first = await executeRoute(plan, opts);
  assert.deepEqual(
    first.receipts.map((c) => c.state),
    ['simulated', 'simulated'],
  );
  assert.deepEqual(await executeRoute(undefined, opts), first);
  await executeRoute(plan, { ...opts, routeId: 'other' });
  const { route } = await cancelRoute(opts.routeId, opts);
  assert.ok(route.receipts.every((c) => c.state === 'canceled'));
  const status = await opts.journal.status();
  assert.ok(status.routes[1].receipts.every((c) => c.state === 'simulated'));
  assert.equal(status.daily.simulated, '40');
  assert.equal(status.daily.live, '0');
  await assert.rejects(executeRoute(plan, opts), /halted/);
});
test('caps, allowlists, mode and payload consistency fail before submission', async (t) => {
  const opts = await setup(t);
  for (const [cap, error] of [
    [{ maxDailyNotional: 19 }, /daily/],
    [{ maxNotional: 19 }, /Parent/],
    [{ maxVenueNotional: 9 }, /venue notional/],
    [{ maxVenues: 1 }, /count/],
    [{ allowSymbols: ['ETH/USDT'] }, /Symbol/],
    [{ allowExchanges: ['gate'] }, /Venue/],
  ]) {
    await assert.rejects(executeRoute(plan, { ...opts, ...cap }), error);
  }
  const bad = structuredClone(plan);
  bad.children[0].nativeSize = '100';
  await assert.rejects(executeRoute(bad, opts), /units/);
  const slip = structuredClone(plan);
  slip.children[0].limitPrice = '11';
  await assert.rejects(executeRoute(slip, opts), /slippage/);
  assert.equal((await opts.journal.status()).routes.length, 0);
  await executeRoute(plan, opts);
  await assert.rejects(executeRoute(plan, { ...opts, live: true }), /mode/);
  await assert.rejects(executeRoute(plan, { ...opts, routeId: 'next', maxDailyNotional: 39 }), /daily/);
  const changed = structuredClone(plan);
  changed.children[0].limitPrice = '10.01';
  await assert.rejects(executeRoute(changed, opts), /different plan/);
});
test('all credentials checked up front, ambiguous submissions quarantined and sanitized', async (t) => {
  const opts = { ...(await setup(t)), live: true };
  keys();
  delete process.env.OKX_API_PASSPHRASE;
  let calls = 0;
  const adapters = {
    fetchInstrumentRules: async () => books[0].rules,
    async submit() {
      calls++;
      throw Error('sensitive exchange diagnostic');
    },
  };
  await assert.rejects(executeRoute(plan, { ...opts, adapters }), /OKX_API_PASSPHRASE/);
  assert.equal(calls, 0);
  assert.equal((await opts.journal.status()).routes.length, 0);
  keys();
  await assert.rejects(executeRoute(plan, { ...opts, adapters }), /unconfirmed/);
  await assert.rejects(executeRoute(undefined, { ...opts, adapters }), /Reconcile/);
  assert.equal(calls, 1);
  assert.doesNotMatch(await readFile(opts.journal.path, 'utf8'), /sensitive|fixture/);
  assert.equal((await opts.journal.status()).routes[0].receipts[0].state, 'unknown');
});
test('kernel lock excludes another process and survives holder exit without stale lock', async (t) => {
  const opts = await setup(t);
  const code = `import fs from 'node:fs'; import lock from 'fs-native-extensions'; const fd=fs.openSync(process.argv[1],'a+'); process.exit(lock.tryLock(fd)?0:23);`;
  const run = () =>
    spawnSync(process.execPath, [
      '--import',
      './test/offline.mjs',
      '--input-type=module',
      '-e',
      code,
      opts.journal.path,
    ]).status;
  await opts.journal.transaction(async () => assert.equal(run(), 23));
  assert.equal(run(), 0);
  await executeRoute(plan, opts);
});
test('crash after parent or first receipt resumes only outstanding children; lost receipt never resubmits', async (t) => {
  const opts = { ...(await setup(t)), live: true };
  keys();
  const calls = [];
  const adapters = {
    fetchInstrumentRules: async () => books[0].rules,
    async submit(_, c) {
      calls.push(c.exchange);
      return 'order-' + c.exchange;
    },
    async cancel(_, c, id) {
      calls.push([c.exchange, id]);
    },
  };
  await executeRoute(plan, { ...opts, adapters });
  const lines = (await readFile(opts.journal.path, 'utf8')).trimEnd().split('\n');
  await writeFile(opts.journal.path, lines.slice(0, 3).join('\n') + '\n');
  calls.length = 0;
  await executeRoute(undefined, { ...opts, adapters });
  assert.deepEqual(calls, ['okx']);
  await executeRoute(plan, { ...opts, routeId: 'other', adapters });
  calls.length = 0;
  assert.equal((await cancelRoute(opts.routeId, { ...opts, live: false, adapters })).preview, true);
  assert.equal(calls.length, 0);
  await cancelRoute(opts.routeId, { ...opts, adapters });
  assert.deepEqual(calls, [
    ['gate', 'order-gate'],
    ['okx', 'order-okx'],
  ]);
  assert.ok((await opts.journal.status()).routes[1].receipts.every((c) => c.state === 'submitted'));
  await writeFile(opts.journal.path, lines.slice(0, 2).join('\n') + '\n');
  calls.length = 0;
  await assert.rejects(executeRoute(undefined, { ...opts, adapters }), /Reconcile/);
  assert.equal(calls.length, 0);
});
test('UTC reservations expire and torn writes block new orders', async (t) => {
  const opts = await setup(t);
  await executeRoute(plan, opts);
  const parent = JSON.parse((await readFile(opts.journal.path, 'utf8')).split('\n')[0]);
  parent.at = '2020-01-01T00:00:00.000Z';
  await writeFile(opts.journal.path, JSON.stringify(parent) + '\n');
  await assert.rejects(executeRoute(undefined, opts), /expired/);
  await executeRoute(plan, { ...opts, routeId: 'today', maxDailyNotional: 20 });
  assert.equal((await opts.journal.status()).daily.simulated, '20');
  await writeFile(opts.journal.path, '{"type":"parent"');
  await assert.rejects(executeRoute(plan, opts), /damaged/);
});
test('live preflight checks all current rules before any child or reservation', async (t) => {
  keys();
  let calls = 0;
  const opts = {
    ...(await setup(t)),
    live: true,
    adapters: {
      fetchInstrumentRules: async (venue) => ({ ...books[0].rules, stepSize: venue === 'okx' ? 2 : 1 }),
      submit: async () => {
        calls++;
        return '123';
      },
    },
  };
  await assert.rejects(executeRoute(plan, opts), /current instrument rules/);
  assert.equal(calls, 0);
  assert.equal((await opts.journal.status()).routes.length, 0);
});
