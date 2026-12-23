#!/usr/bin/env node
import { parseArgs } from 'node:util';
import {
  cancelRoute,
  executeRoute,
  fetchSnapshots,
  planSmartRoute,
  RouteJournal,
  exchanges,
} from './index.js';
import {
  check,
  dec,
  exchange,
  pair,
  RouterError,
  type Exchange,
  type RoutePlan,
  type VenueOptions,
} from './model.js';

const help = `smart-order-router 0.1.0

  smart-order-router plan|execute --symbol BTC/USDT --side buy --quantity 0.001 [options]
  smart-order-router execute --route-id ID [--live] [--journal FILE]
  smart-order-router status [--route-id ID] [--journal FILE]
  smart-order-router cancel --route-id ID [--live] [--journal FILE]

Routing
  --market spot|perp          Infer from symbol when omitted
  --exchanges LIST            Comma-separated exchange IDs (default: all ten)
  --fee-bps VENUE=BPS         Repeatable venue fee override
  --venue-quantity VENUE=QTY  Repeatable base quantity cap
  --venue-notional VENUE=USD  Repeatable venue notional cap
  --venue-slippage VENUE=BPS  Repeatable venue slippage guard
  --protection-bps BPS        Limit offset from worst consumed level (default: 0)

Execution and output
  --live                      Enable authenticated operations (default: simulate)
  --route-id ID               Stable retry identity (default: generated)
  --journal FILE              Default: smart-order-router.jsonl
  --max-notional USD          Parent cap (default: 100)
  --max-venue-notional USD    Cap each child
  --max-daily-notional USD    UTC-day cap (default: 500)
  --max-slippage-bps BPS      Fee-adjusted protected price guard (default: 50)
  --max-venues COUNT          Maximum child orders (default: 10)
  --allow-exchanges LIST      Permitted venue IDs
  --allow-symbols LIST        Permitted canonical symbols
  --format table|json         Default: table
  --help                      Show usage

Venues: ${exchanges.join(', ')}
`;
const string = { type: 'string' } as const,
  repeat = { ...string, multiple: true } as const;
const options = {
  help: { type: 'boolean', short: 'h' },
  live: { type: 'boolean' },
  market: string,
  symbol: string,
  side: string,
  quantity: string,
  exchanges: string,
  'route-id': string,
  journal: string,
  format: string,
  'protection-bps': string,
  'fee-bps': repeat,
  'venue-quantity': repeat,
  'venue-notional': repeat,
  'venue-slippage': repeat,
  'max-notional': string,
  'max-venue-notional': string,
  'max-daily-notional': string,
  'max-slippage-bps': string,
  'max-venues': string,
  'allow-exchanges': string,
  'allow-symbols': string,
} as const;
function table(plan: RoutePlan) {
  console.log(
    `${plan.side} ${plan.requested} ${plan.symbol} (${plan.market})  |  routed ${plan.quantity}  |  unfilled ${plan.unfilled}`,
  );
  console.table(
    plan.children.map((c) => ({
      exchange: c.exchange,
      native: c.nativeSize,
      base: c.quantity,
      limit: c.limitPrice,
      notional: c.estimatedNotional,
      fee: c.estimatedFee,
    })),
  );
  console.log(
    `Effective VWAP ${plan.effectiveVwap ?? '—'}  |  slippage ${plan.slippageBps ?? '—'} bps  |  fees ${plan.fees}`,
  );
  console.log(
    `Best single ${plan.bestSingle?.exchange ?? '—'}  |  VWAP ${plan.bestSingle?.effectiveVwap ?? '—'}  |  savings ${plan.savingsUsd ?? '—'} USD (${plan.savingsBps ?? '—'} bps)`,
  );
  for (const { exchange, reason } of plan.skipped) console.log(`${exchange}: ${reason}`);
}
async function main() {
  let parsed: ReturnType<typeof parse>;
  function parse() {
    return parseArgs({ options, allowPositionals: true, strict: true });
  }
  try {
    parsed = parse();
  } catch {
    throw new RouterError('Invalid arguments. See --help');
  }
  const { values: v, positionals } = parsed;
  if (v.help || process.argv.length === 2) {
    process.stdout.write(help);
    return;
  }
  const [cmd] = positionals;
  check(
    positionals.length === 1 && ['plan', 'execute', 'route', 'status', 'cancel'].includes(cmd),
    'Unknown command. See --help',
  );
  const json = v.format === 'json';
  check(!v.format || json || v.format === 'table', 'Unknown output format');
  const emit = (value: unknown) => console.log(JSON.stringify(value, null, 2));
  const journal = new RouteJournal(v.journal),
    routeId = v['route-id'];
  if (cmd === 'status') {
    const { daily, routes } = await journal.status(v['max-daily-notional']);
    const selected = routeId ? routes.filter((r) => r.routeId === routeId) : routes;
    check(!routeId || selected.length, 'Unknown route ID');
    if (json) emit({ daily, routes: selected });
    else {
      console.log(
        `UTC ${daily.day}  |  reserved USD  live ${daily.live}  simulated ${daily.simulated}  |  daily cap ${daily.limit}`,
      );
      for (const r of selected)
        console.log(
          r.routeId,
          r.live ? 'live' : 'simulated',
          r.intent.symbol,
          r.reserved,
          r.receipts.map((c) => c.exchange + '=' + c.state).join(' '),
        );
    }
    return;
  }
  if (cmd === 'cancel') {
    check(routeId, 'Specify --route-id');
    const { preview, route } = await cancelRoute(routeId, { journal, live: v.live });
    if (json) emit({ preview, route });
    else {
      console.log(route.routeId, preview ? 'cancellation preview' : 'halted');
      console.table(route.receipts);
    }
    return;
  }
  const caps = {
    maxNotional: v['max-notional'],
    maxDailyNotional: v['max-daily-notional'],
    maxVenueNotional: v['max-venue-notional'],
    maxSlippageBps: v['max-slippage-bps'],
    maxVenues: v['max-venues'] === undefined ? undefined : Number(v['max-venues']),
    allowExchanges: v['allow-exchanges']?.split(',').map(exchange),
    allowSymbols: v['allow-symbols']?.toUpperCase().split(','),
  };
  const execute = cmd !== 'plan';
  check(execute || !v.live, 'Live mode requires execute or cancel');
  let plan: RoutePlan | undefined;
  const resume = execute && routeId && !v.symbol && !v.side && !v.quantity;
  if (resume) {
    const routingOptions = [
      v.exchanges,
      v.market,
      v['fee-bps'],
      v['venue-quantity'],
      v['venue-notional'],
      v['venue-slippage'],
      v['protection-bps'],
    ];
    check(
      routingOptions.every((value) => value === undefined),
      'Resuming uses the recorded allocation. Supply routing options with a new plan',
    );
  } else {
    const symbol = v.symbol?.toUpperCase(),
      side = v.side;
    check(
      symbol && (side === 'buy' || side === 'sell') && v.quantity,
      'Specify --symbol, --side and --quantity',
    );
    const market = v.market ?? (symbol.endsWith('-PERP') || symbol.includes(':') ? 'perp' : 'spot');
    check(market === 'spot' || market === 'perp', 'Unknown market');
    dec(v.quantity, 'parent quantity');
    check(!caps.allowSymbols || caps.allowSymbols.includes(symbol), 'Symbol outside allowlist');
    const selected = v.exchanges?.split(',').map(exchange) ?? caps.allowExchanges ?? exchanges;
    check(
      !caps.allowExchanges || selected.every((x) => caps.allowExchanges!.includes(x)),
      'Venue outside allowlist',
    );
    // Reject malformed canonical input even when every venue would skip it.
    check(
      selected.some((venue) => {
        try {
          pair(symbol, market, venue);
          return true;
        } catch {
          return false;
        }
      }),
      'Unsupported symbol or settlement on selected venues',
    );
    const venues: Partial<Record<Exchange, VenueOptions>> = {};
    function overrides(entries: string[] | undefined, field: keyof VenueOptions) {
      for (const entry of entries ?? []) {
        const parts = entry.split('=');
        check(parts.length === 2, 'Expected VENUE=value');
        const venue = exchange(parts[0]);
        check(selected.includes(venue), 'Override targets an unselected venue');
        (venues[venue] ??= {})[field] = dec(parts[1], field, true).toFixed();
      }
    }
    overrides(v['fee-bps'], 'feeBps');
    overrides(v['venue-quantity'], 'maxQuantity');
    overrides(v['venue-notional'], 'maxNotional');
    overrides(v['venue-slippage'], 'maxSlippageBps');
    const { books, skipped } = await fetchSnapshots(symbol, market, selected);
    plan = planSmartRoute(
      { symbol, market, side, quantity: v.quantity, venues, ...caps, protectionBps: v['protection-bps'] },
      books,
      skipped,
    );
  }
  if (!execute) {
    if (json) emit(plan);
    else table(plan!);
    return;
  }
  const route = await executeRoute(plan, { ...caps, routeId, journal, live: v.live });
  if (json) emit(route);
  else {
    console.log(route.routeId, route.live ? 'live' : 'simulated', route.intent.symbol);
    console.table(route.receipts);
  }
}
main().catch((e) => {
  console.error(
    e instanceof RouterError
      ? e.message
      : 'Operation failed. Check journal path, permissions and command options',
  );
  process.exitCode = 1;
});
