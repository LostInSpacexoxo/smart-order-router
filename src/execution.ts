import { randomUUID } from 'node:crypto';
import { createAdapters, type Adapters } from './adapters.js';
import { credentials } from './clients.js';
import {
  D,
  check,
  dec,
  exchange,
  pair,
  priceRounder,
  RouterError,
  type Child,
  type Exchange,
  type Numeric,
  type RoutePlan,
} from './model.js';
import { RouteJournal, dailyUsage, validId, type Intent } from './journal.js';
import { newClientId, receipt } from './orders.js';

export interface RiskCaps {
  maxNotional?: Numeric;
  maxVenueNotional?: Numeric;
  maxDailyNotional?: Numeric;
  maxSlippageBps?: Numeric;
  maxVenues?: number;
  allowExchanges?: readonly Exchange[];
  allowSymbols?: readonly string[];
}
export interface ExecutionOptions extends RiskCaps {
  journal?: RouteJournal;
  adapters?: Adapters;
  routeId?: string;
  live?: boolean;
}
const timestamp = () => new Date().toISOString();
function checkedIntent(intent: Intent, caps: RiskCaps) {
  const top = dec(intent.top, 'top of book'),
    requested = dec(intent.requested, 'requested quantity');
  check(intent.side === 'buy' || intent.side === 'sell', 'Invalid side');
  const buy = intent.side === 'buy',
    max = caps.maxVenues ?? 10;
  check(
    Number.isInteger(max) &&
      max >= 1 &&
      max <= 10 &&
      intent.children.length > 0 &&
      intent.children.length <= max,
    'Venue count exceeds cap',
  );
  check(new Set(intent.children.map((c) => c.exchange)).size === intent.children.length, 'Duplicate venue');
  check(!caps.allowSymbols || caps.allowSymbols.includes(intent.symbol), 'Symbol outside allowlist');
  let qty = new D(0),
    reserve = new D(0);
  const guard = dec(caps.maxSlippageBps ?? 50, 'slippage cap', true);
  check(guard.lt(10000), 'Invalid slippage cap');
  const children = intent.children.map((c): Child => {
    const venue = exchange(c.exchange);
    pair(intent.symbol, intent.market, venue);
    check(!caps.allowExchanges || caps.allowExchanges.includes(venue), 'Venue outside allowlist');
    const native = dec(c.nativeSize, 'native size'),
      unit = dec(c.multiplier, 'contract multiplier');
    const size = dec(c.quantity, 'child quantity'),
      limit = dec(c.limitPrice, 'limit price');
    const worst = dec(c.worstBookPrice, 'worst book price'),
      cost = dec(c.estimatedNotional, 'child notional');
    const fee = dec(c.feeBps, 'fee bps', true);
    check(
      fee.lt(10000) && size.eq(native.mul(unit)) && (intent.market === 'perp' || unit.eq(1)),
      'Inconsistent child units',
    );
    const avg = cost.div(size);
    check(
      buy
        ? limit.gte(worst) && worst.gte(avg) && avg.gte(top)
        : limit.lte(worst) && worst.lte(avg) && avg.lte(top),
      'Inconsistent child prices',
    );
    const slip = limit
      .mul(new D(1).plus(fee.div(10000).mul(buy ? 1 : -1)))
      .minus(top)
      .div(top)
      .mul(buy ? 10000 : -10000);
    check(slip.lte(guard), 'Protected price exceeds slippage cap');
    const amount = size.mul(buy ? limit : top);
    if (caps.maxVenueNotional !== undefined)
      check(amount.lte(dec(caps.maxVenueNotional, 'venue cap', true)), 'Child exceeds venue notional cap');
    reserve = reserve.plus(amount);
    qty = qty.plus(size);
    return {
      exchange: venue,
      nativeSize: native.toFixed(),
      multiplier: unit.toFixed(),
      quantity: size.toFixed(),
      limitPrice: limit.toFixed(),
      worstBookPrice: worst.toFixed(),
      estimatedNotional: cost.toFixed(),
      feeBps: fee.toFixed(),
      estimatedFee: cost.mul(fee).div(10000).toFixed(),
    };
  });
  check(qty.eq(requested), 'Only complete plans can execute');
  check(reserve.lte(dec(caps.maxNotional ?? 100, 'parent cap', true)), 'Parent exceeds notional cap');
  return {
    reserved: reserve.toFixed(),
    intent: {
      symbol: intent.symbol,
      market: intent.market,
      side: intent.side,
      requested: requested.toFixed(),
      top: top.toFixed(),
      children,
    },
  };
}

/** Pass undefined and an existing routeId to resume a durable parent without fetching new books. */
export async function executeRoute(plan: RoutePlan | undefined, options: ExecutionOptions = {}) {
  const journal = options.journal ?? new RouteJournal(),
    live = options.live ?? false;
  check(typeof live === 'boolean', 'Invalid execution mode');
  const id = options.routeId ?? randomUUID();
  validId(id);
  const adapters = options.adapters ?? createAdapters();
  return journal.transaction(async (tx) => {
    const existing = tx.routes.get(id);
    check(!existing || existing.live === live, 'Route mode mismatch');
    check(!existing?.halted, 'Route has been halted');
    check(plan || existing, 'Unknown route ID');
    if (plan) check(plan.unfilled === '0' && plan.top, 'Only complete plans can execute');
    const input = plan ? { ...plan, top: plan.top! } : existing!.intent;
    const { intent, reserved } = checkedIntent(input, options);
    check(
      !existing || JSON.stringify(intent) === JSON.stringify(existing.intent),
      'Route ID already belongs to a different plan',
    );
    const now = timestamp(),
      day = now.slice(0, 10);
    if (live) for (const child of intent.children) credentials(child.exchange, intent.market);
    const used = dailyUsage(tx.routes.values(), day);
    const total = new D(live ? used.live : used.simulated).plus(existing ? 0 : reserved);
    check(
      total.lte(dec(options.maxDailyNotional ?? 500, 'daily cap', true)),
      'Route exceeds UTC daily notional cap',
    );
    check(
      !existing?.receipts.some((c) => ['submitting', 'unknown'].includes(c.state)),
      'Unconfirmed submission. Reconcile child before continuing',
    );
    if (live) {
      const pending = intent.children.filter(
        (c) => !existing || existing.receipts.some((r) => r.exchange === c.exchange && r.state === 'ready'),
      );
      await Promise.all(
        pending.map(async (child) => {
          const rules = await adapters.fetchInstrumentRules(child.exchange, intent.symbol, intent.market);
          const size = new D(child.nativeSize),
            limit = new D(child.limitPrice);
          check(
            new D(child.multiplier).eq(dec(rules.multiplier, 'contract multiplier')) &&
              size.mod(dec(rules.stepSize, 'lot size')).isZero() &&
              size.gte(dec(rules.minSize ?? 0, 'minimum size', true)) &&
              limit.eq(priceRounder(child.exchange, rules)(limit, intent.side === 'buy')) &&
              limit.mul(child.quantity).gte(dec(rules.minNotional ?? 0, 'minimum notional', true)),
            'Child conflicts with current instrument rules. Replan before submitting',
          );
        }),
      );
    }
    if (!existing) await tx.append({ type: 'parent', routeId: id, at: now, live, reserved, intent });
    const route = tx.routes.get(id)!;
    for (const c of route.receipts) {
      if (c.state !== 'ready') continue;
      check(
        route.created.startsWith(timestamp().slice(0, 10)),
        'Unsubmitted child reservation expired at UTC midnight',
      );
      const child = intent.children.find((i) => i.exchange === c.exchange)!;
      const clientId = newClientId(c.exchange, intent.market);
      const entry = { type: 'child', routeId: id, exchange: c.exchange } as const;
      await tx.append({ ...entry, at: timestamp(), state: 'submitting', clientId });
      let orderId: string;
      try {
        orderId = live ? receipt(await adapters.submit(intent, child, clientId)) : 'sim-' + clientId;
      } catch {
        await tx.append({ ...entry, at: timestamp(), state: 'unknown' });
        throw new RouterError('Order submission unconfirmed. Reconcile journaled child');
      }
      await tx.append({ ...entry, at: timestamp(), state: live ? 'submitted' : 'simulated', orderId });
    }
    return route;
  });
}

export async function cancelRoute(
  routeId: string,
  {
    journal = new RouteJournal(),
    live = false,
    adapters = createAdapters(),
  }: Pick<ExecutionOptions, 'journal' | 'live' | 'adapters'> = {},
) {
  validId(routeId);
  check(typeof live === 'boolean', 'Invalid execution mode');
  return journal.transaction(async (tx) => {
    const route = tx.routes.get(routeId);
    check(route, 'Unknown route ID');
    if (route.live && !live) return { preview: true, route };
    check(route.live === live, 'Route mode mismatch');
    const targets = route.receipts.filter((c) => ['submitted', 'simulated', 'canceling'].includes(c.state));
    if (live) for (const c of targets) credentials(c.exchange, route.intent.market);
    if (!route.halted) await tx.append({ type: 'halt', at: timestamp(), routeId });
    let failed = false;
    for (const c of targets) {
      const entry = { type: 'child', routeId, exchange: c.exchange } as const;
      await tx.append({ ...entry, at: timestamp(), state: 'canceling' });
      if (live) {
        try {
          await adapters.cancel(
            route.intent,
            route.intent.children.find((i) => i.exchange === c.exchange)!,
            receipt(c.orderId),
          );
        } catch {
          failed = true;
          continue;
        }
      }
      await tx.append({ ...entry, at: timestamp(), state: 'canceled' });
    }
    check(!failed, 'Cancellation unconfirmed. Inspect journal and reconcile');
    return { preview: false, route };
  });
}
