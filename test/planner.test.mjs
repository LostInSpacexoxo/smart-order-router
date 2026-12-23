import test from 'node:test';
import assert from 'node:assert/strict';
import { planSmartRoute } from '../dist/planner.js';

export const req = {
  symbol: 'BTC/USDT',
  market: 'spot',
  side: 'buy',
  quantity: '1',
  maxSlippageBps: 1000,
  venues: { gate: { feeBps: 0 }, okx: { feeBps: 0 }, bybit: { feeBps: 0 } },
};
export const book = (exchange, asks, bids = [[90, 10]], rules = {}) => ({
  exchange,
  symbol: req.symbol,
  market: 'spot',
  asks,
  bids,
  rules: { stepSize: '.01', tickSize: '.01', multiplier: 1, ...rules },
});
test('buy, savings, stable tie order and fee-adjusted re-ranking', () => {
  const books = [
    book('gate', [
      [100, '.4'],
      [103, 2],
    ]),
    book('okx', [[101, 2]]),
  ];
  const p = planSmartRoute(req, books);
  assert.deepEqual(
    p.children.map((c) => [c.exchange, c.quantity]),
    [
      ['gate', '0.4'],
      ['okx', '0.6'],
    ],
  );
  assert.equal(p.effectiveVwap, '100.6');
  assert.equal(p.slippageBps, '60');
  assert.equal(p.bestSingle.exchange, 'okx');
  assert.equal(p.savingsUsd, '0.4');
  assert.deepEqual(planSmartRoute(req, books.toReversed()), p);
  const fees = planSmartRoute({ ...req, venues: { gate: { feeBps: 200 }, okx: { feeBps: 0 } } }, books);
  assert.equal(fees.children[0].exchange, 'okx');
  assert.equal(fees.children.length, 1);
});
test('sell ranks net proceeds, protection rounds down', () => {
  const p = planSmartRoute(
    { ...req, side: 'sell', protectionBps: '1', venues: { gate: { feeBps: 20 }, okx: { feeBps: 0 } } },
    [
      book('gate', [], [[101, 1]]),
      book(
        'okx',
        [],
        [
          [101, 0.5],
          [99, 1],
        ],
      ),
    ],
  );
  assert.equal(p.quantity, '1');
  assert.equal(p.fees, '0.101');
  assert.equal(p.effectiveVwap, '100.899');
  assert.equal(p.children[0].limitPrice, '100.98');
});
test('lot crossing depth, multiplier, minimum and blocked cap', () => {
  const pr = { ...req, symbol: 'BTC-PERP', market: 'perp', quantity: '.06' };
  const b = {
    ...book(
      'gate',
      [
        [100, 1],
        [101, 3],
      ],
      [],
      { stepSize: 2, multiplier: '.01', minSize: 4, minNotional: 4 },
    ),
    market: pr.market,
    symbol: pr.symbol,
  };
  const p = planSmartRoute(pr, [b]);
  assert.equal(p.children[0].nativeSize, '4');
  assert.equal(p.children[0].quantity, '0.04');
  assert.equal(p.notional, '4.03');
  assert.equal(p.unfilled, '0.02');
  assert.equal(p.bestSingle, null);
  assert.equal(planSmartRoute({ ...pr, maxVenueNotional: 4 }, [b]).children.length, 0);
});
test('max venues compares executable subsets and protected limits obey hard guard', () => {
  const books = [book('gate', [[100, 0.01]]), book('okx', [[101, 1]]), book('bybit', [[100.5, 0.5]])];
  const p = planSmartRoute({ ...req, maxVenues: 1 }, books);
  assert.equal(p.children[0].exchange, 'okx');
  const g = planSmartRoute({ ...req, maxSlippageBps: 0, protectionBps: 1 }, books);
  assert.equal(g.unfilled, '1');
  const cap = planSmartRoute(
    { ...req, venues: { gate: { feeBps: 0, maxQuantity: '.001' }, okx: { feeBps: 0, maxNotional: 50 } } },
    books.slice(0, 2),
  );
  assert.equal(cap.quantity, '0.49');
});
test('rejects crossed books, invalid decimals, unsupported settlement and duplicate venues', () => {
  const b = book('gate', [[90, 2]], [[100, 2]]);
  assert.match(planSmartRoute(req, [b]).skipped[0].reason, /Crossed/);
  assert.throws(() => planSmartRoute({ ...req, quantity: 'NaN' }, [b]));
  assert.throws(() => planSmartRoute(req, [b, b]));
  assert.match(
    planSmartRoute({ ...req, market: 'perp', symbol: 'BTC/USDC:USDC' }, [b]).skipped[0].reason,
    /settlement/,
  );
});
test('minimum spanning two levels consumes the second level and reports binding guard', () => {
  const b = book(
    'gate',
    [
      [100, '.99'],
      [102, 2],
    ],
    [],
    { minNotional: 100 },
  );
  const p = planSmartRoute(req, [b]);
  assert.equal(p.notional, '100.02');
  assert.equal(p.children[0].worstBookPrice, '102');
  assert.match(
    planSmartRoute({ ...req, protectionBps: 5, maxSlippageBps: 1 }, [b]).skipped[0].reason,
    /slippage/,
  );
});
test('reserves an executable lot when the cheapest venue would strand base quantity', () => {
  const p = planSmartRoute({ ...req, quantity: 10 }, [
    book('gate', [[100, 8]], [], { stepSize: 4 }),
    book('okx', [[101, 9]], [], { stepSize: 3 }),
  ]);
  assert.equal(p.unfilled, '0');
  assert.deepEqual(
    p.children.map((c) => c.quantity),
    ['4', '6'],
  );
});
test('price protection uses the active tier when rounding crosses a tick threshold', () => {
  const b = book('okx', [[99.99, 2]], [], { tickSize: '.01', priceTiers: [{ from: 100, tickSize: '.5' }] });
  const p = planSmartRoute({ ...req, protectionBps: 3 }, [b]);
  assert.equal(p.children[0].limitPrice, '100.5');
});
