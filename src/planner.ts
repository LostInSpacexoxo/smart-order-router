import type { Decimal } from 'decimal.js';
import { D, check, dec, exchange, pair, RouterError } from './model.js';
import type { Child, Estimate, Exchange, RoutePlan, RouteRequest, Skipped, Snapshot } from './model.js';

/** Planning assumptions in bps. Account tiers and builder fees can differ. */
export const defaultFees: Record<Exchange, number> = {
  gate: 10,
  kucoin: 10,
  coinbase: 60,
  hyperliquid: 17,
  kraken: 40,
  htx: 20,
  binance: 10,
  bybit: 10,
  okx: 10,
  bitget: 10,
};
const zero = new D(0);
const bps = new D(10000);
function rate(v: unknown) {
  const x = dec(v, 'basis points', true);
  check(x.lt(bps), 'Basis points must be below 10000');
  return x;
}
function prepare(req: RouteRequest, book: Snapshot) {
  pair(req.symbol, req.market, exchange(book.exchange));
  check(book.symbol === req.symbol && book.market === req.market, 'Instrument mismatch');
  const buy = req.side === 'buy';
  const rules = book.rules,
    policy = req.venues?.[book.exchange] ?? {};
  const multiplier = dec(rules.multiplier, 'contract multiplier');
  check(req.market === 'perp' || multiplier.eq(1), 'Invalid spot multiplier');
  const levels = (rows: Snapshot['asks'], ascending: boolean) =>
    rows
      .map(([p, q]) => ({
        price: dec(p, 'book price'),
        size: dec(q, 'book size').mul(multiplier),
      }))
      .sort((a, b) => a.price.cmp(b.price) * (ascending ? 1 : -1));
  const asks = levels(book.asks, true),
    bids = levels(book.bids, false);
  check(!(asks.length && bids.length && bids[0].price.gt(asks[0].price)), 'Crossed book');
  const depth = buy ? asks : bids;
  check(depth.length, 'Empty book side');
  const fee = rate(policy.feeBps ?? defaultFees[book.exchange]);
  return {
    exchange: book.exchange,
    depth,
    fee,
    multiplier,
    buy,
    factor: new D(1).plus(fee.div(bps).mul(buy ? 1 : -1)),
    step: dec(rules.stepSize, 'lot size').mul(multiplier),
    tick: dec(rules.tickSize, 'tick size'),
    minSize: dec(rules.minSize ?? 0, 'minimum size', true).mul(multiplier),
    minNotional: dec(rules.minNotional ?? 0, 'minimum notional', true),
    capQuantity: dec(policy.maxQuantity ?? req.quantity, 'venue quantity cap', true),
    capNotional: D.min(
      policy.maxNotional === undefined ? Infinity : dec(policy.maxNotional, 'venue cap', true),
      req.maxVenueNotional === undefined ? Infinity : dec(req.maxVenueNotional, 'venue cap', true),
    ),
    protection: rate(req.protectionBps ?? 0).div(bps),
    guard: D.min(rate(req.maxSlippageBps ?? 50), rate(policy.maxSlippageBps ?? req.maxSlippageBps ?? 50)),
  };
}
type Venue = ReturnType<typeof prepare>;
type Position = {
  v: Venue;
  index: number;
  used: Decimal;
  qty: Decimal;
  cost: Decimal;
  limit: Decimal;
  worst: Decimal;
};
function start(v: Venue): Position {
  return { v, index: 0, used: zero, qty: zero, cost: zero, limit: zero, worst: zero };
}
function limitAt(v: Venue, price: Decimal) {
  const raw = price.mul(new D(1).plus(v.protection.mul(v.buy ? 1 : -1)));
  const tick = v.exchange === 'hyperliquid' ? D.max(v.tick, D.min(1, new D(10).pow(raw.e - 4))) : v.tick;
  const ticks = raw.div(tick);
  return (v.buy ? ticks.ceil() : ticks.floor()).mul(tick);
}
function slippage(effective: Decimal, top: Decimal, buy: boolean) {
  return effective
    .minus(top)
    .div(top)
    .mul(buy ? 10000 : -10000);
}
/** Price the next executable lot (including any initial minimum), even across L2 rows. */
function next(p: Position, remaining: Decimal, top: Decimal, bulk = true) {
  const { v } = p;
  const bound = D.min(remaining, v.capQuantity.minus(p.qty));
  let available = zero,
    cost = zero;
  for (let i = p.index; i < v.depth.length; i++) {
    const { price, size } = v.depth[i],
      unused = size.minus(i === p.index ? p.used : 0);
    const limit = limitAt(v, price);
    if (!limit.gt(0) || slippage(limit.mul(v.factor), top, v.buy).gt(v.guard)) return;
    const reservePrice = v.buy ? limit : top;
    const cap = D.min(bound, v.capNotional.div(reservePrice).minus(p.qty));
    const maxLots = D.min(cap, available.plus(unused)).div(v.step).floor();
    const missingValue = v.minNotional.minus(p.cost).minus(cost);
    const needed = D.max(
      v.minSize.minus(p.qty),
      v.minNotional.div(limit).minus(p.qty),
      available.plus(missingValue.div(price)),
    );
    // A lot ending on this row must consume some of it.
    const minLots = D.max(available.div(v.step).floor().plus(1), needed.div(v.step).ceil());
    if (maxLots.gte(minLots)) {
      // Only equal marginal prices can be consumed in bulk without re-ranking.
      const qty = (bulk && available.isZero() && minLots.eq(1) ? maxLots : minLots).mul(v.step);
      const last = qty.minus(available);
      const delta = cost.plus(last.mul(price));
      const exhausted = last.eq(unused);
      return {
        score: delta.div(qty).mul(v.factor),
        qty,
        after: {
          v,
          index: exhausted ? i + 1 : i,
          used: exhausted ? zero : size.minus(unused).plus(last),
          qty: p.qty.plus(qty),
          cost: p.cost.plus(delta),
          worst: price,
          limit,
        },
      };
    }
    available = available.plus(unused);
    cost = cost.plus(unused.mul(price));
    if (available.gte(cap)) return;
  }
}
function exclusion(v: Venue, target: Decimal, top: Decimal) {
  if (next(start(v), target, top)) return 'Outside selected allocation';
  const limit = limitAt(v, v.depth[0].price);
  if (!limit.gt(0) || slippage(limit.mul(v.factor), top, v.buy).gt(v.guard))
    return 'Protected price exceeds slippage guard';
  const minimum = D.max(v.step, v.minSize);
  if (target.lt(minimum)) return 'Parent quantity below venue minimum lot';
  if (v.capQuantity.lt(minimum)) return 'Venue quantity cap below minimum lot';
  if (v.capNotional.lt(D.max(v.minNotional, minimum.mul(v.buy ? limit : top))))
    return 'Venue notional cap below executable minimum';
  if (v.minNotional.gt(0)) return 'Insufficient eligible liquidity for minimum notional';
  return 'Insufficient eligible depth for minimum lot';
}
function allocate(venues: Venue[], target: Decimal, top: Decimal, seed?: Position) {
  const positions = venues.map(start);
  if (seed) positions[venues.indexOf(seed.v)] = seed;
  let remaining = target.minus(seed?.qty ?? 0);
  while (remaining.gt(0)) {
    let pick: ReturnType<typeof next>,
      index = -1;
    for (let i = 0; i < positions.length; i++) {
      const offer = next(positions[i], remaining, top);
      if (offer && (!pick || offer.score.cmp(pick.score) * (venues[i].buy ? 1 : -1) < 0)) {
        pick = offer;
        index = i;
      }
    }
    if (!pick) break;
    positions[index] = pick.after;
    remaining = remaining.minus(pick.qty);
  }
  return positions.filter((p) => p.qty.gt(0));
}
function child(p: Position): Child {
  return {
    exchange: p.v.exchange,
    nativeSize: p.qty.div(p.v.multiplier).toFixed(),
    multiplier: p.v.multiplier.toFixed(),
    quantity: p.qty.toFixed(),
    limitPrice: p.limit.toFixed(),
    worstBookPrice: p.worst.toFixed(),
    estimatedNotional: p.cost.toFixed(),
    feeBps: p.v.fee.toFixed(),
    estimatedFee: p.cost.mul(p.v.fee).div(bps).toFixed(),
  };
}
function summarize(positions: Position[], top: Decimal | null, buy: boolean): Estimate {
  let qty = zero,
    cost = zero,
    fees = zero;
  for (const p of positions) {
    qty = qty.plus(p.qty);
    cost = cost.plus(p.cost);
    fees = fees.plus(p.cost.mul(p.v.fee).div(bps));
  }
  const vwap = qty.gt(0) ? cost.plus(buy ? fees : fees.neg()).div(qty) : null;
  return {
    quantity: qty.toFixed(),
    notional: cost.toFixed(),
    fees: fees.toFixed(),
    effectiveVwap: vwap?.toFixed() ?? null,
    slippageBps: vwap && top ? slippage(vwap, top, buy).toFixed() : null,
  };
}
export function planSmartRoute(
  req: RouteRequest,
  books: readonly Snapshot[],
  unavailable: readonly Skipped[] = [],
): RoutePlan {
  check(req.side === 'buy' || req.side === 'sell', 'Invalid side');
  const target = dec(req.quantity, 'parent quantity'),
    buy = req.side === 'buy';
  const max = req.maxVenues ?? 10;
  check(Number.isInteger(max) && max > 0 && max <= 10, 'Invalid maximum venue count');
  check(
    new Set(books.map((b) => b.exchange)).size === books.length && books.length <= 10,
    'Duplicate or excessive venues',
  );
  const skipped = [...unavailable];
  const venues: Venue[] = [];
  for (const book of [...books].sort((a, b) => a.exchange.localeCompare(b.exchange))) {
    try {
      venues.push(prepare(req, book));
    } catch (e) {
      skipped.push({
        exchange: book.exchange,
        reason: e instanceof RouterError ? e.message : 'Invalid snapshot',
      });
    }
  }
  const tops = venues.map((v) => v.depth[0].price);
  const top = tops.length ? (buy ? D.min(...tops) : D.max(...tops)) : null;
  let best: Position[] = [],
    stats = summarize([], top, buy);
  let single: RoutePlan['bestSingle'] = null;
  function consider(positions: Position[]) {
    const s = summarize(positions, top, buy);
    if (!s.effectiveVwap) return;
    const better = (x: Estimate) =>
      !x.effectiveVwap || new D(s.effectiveVwap!).cmp(x.effectiveVwap) * (buy ? 1 : -1) < 0;
    if (positions.length === 1 && target.eq(s.quantity) && (!single || better(single)))
      single = { ...s, exchange: positions[0].v.exchange };
    const filled = new D(s.quantity).cmp(stats.quantity);
    if (
      filled > 0 ||
      (filled === 0 &&
        (better(stats) || (s.effectiveVwap === stats.effectiveVwap && positions.length < best.length)))
    ) {
      best = positions;
      stats = s;
    }
  }
  const singles = venues.map((v) => allocate([v], target, top!));
  for (const positions of singles) consider(positions);
  const totalAvailable = singles.flat().reduce((n, p) => n.plus(p.qty), zero);
  function trySet(subset: Venue[]) {
    const positions = allocate(subset, target, top!);
    consider(positions);
    // A cheaper venue can leave dust that fits no other venue's lot. Try
    // reserving the smallest executable block on each venue before the walk.
    if (positions.reduce((n, p) => n.plus(p.qty), zero).lt(target) && totalAvailable.gte(target)) {
      for (const v of subset) {
        const seed = next(start(v), target, top!, false);
        if (seed) consider(allocate(subset, target, top!, seed.after));
      }
    }
  }
  // Enumerate candidate venue sets when the count binds. Also try excluding venues
  // if lot granularity leaves a remainder in the unconstrained greedy walk.
  if (venues.length <= max && venues.length > 1) trySet(venues);
  if (venues.length > max || (totalAvailable.gte(target) && !target.eq(stats.quantity))) {
    for (let mask = 1; mask < (1 << venues.length) - 1; mask++) {
      const subset = venues.filter((_, i) => mask & (1 << i));
      if (subset.length >= 2 && subset.length <= max) trySet(subset);
    }
  }
  const benchmark = single as RoutePlan['bestSingle'];
  const savings =
    benchmark && target.eq(stats.quantity)
      ? new D(benchmark.notional)
          .minus(stats.notional)
          .mul(buy ? 1 : -1)
          .plus(benchmark.fees)
          .minus(stats.fees)
      : null;
  for (const v of venues)
    if (!best.some((p) => p.v === v)) {
      skipped.push({ exchange: v.exchange, reason: exclusion(v, target, top!) });
    }
  return {
    ...stats,
    requested: target.toFixed(),
    unfilled: target.minus(stats.quantity).toFixed(),
    top: top?.toFixed() ?? null,
    symbol: req.symbol,
    market: req.market,
    side: req.side,
    children: best.map(child),
    skipped,
    bestSingle: benchmark,
    savingsUsd: savings?.toFixed() ?? null,
    savingsBps:
      savings && benchmark
        ? savings.div(new D(benchmark.effectiveVwap!).mul(target)).mul(bps).toFixed()
        : null,
  };
}
