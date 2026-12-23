import { Decimal } from 'decimal.js';

export const exchanges = [
  'gate',
  'kucoin',
  'coinbase',
  'hyperliquid',
  'kraken',
  'htx',
  'binance',
  'bybit',
  'okx',
  'bitget',
] as const;
export type Exchange = (typeof exchanges)[number];
export type Market = 'spot' | 'perp';
export type Side = 'buy' | 'sell';
export type Numeric = string | number;
export const D = Decimal.clone({ precision: 100 });
export class RouterError extends Error {}
export function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new RouterError(message);
}
export function dec(value: unknown, label: string, zero = false): Decimal {
  check(
    (typeof value === 'string' || typeof value === 'number') &&
      /^\d*\.?\d+(e[+-]?\d+)?$/i.test(String(value)),
    'Invalid ' + label,
  );
  const x = new D(value);
  check(x.isFinite() && x.sd() <= 60 && Math.abs(x.e) <= 64 && (zero || x.gt(0)), 'Invalid ' + label);
  return x;
}
export function exact(x: string) {
  const d = dec(x, 'SDK numeric parameter');
  check(
    d.eq(d.toNumber()) && (!d.isInteger() || Number.isSafeInteger(d.toNumber())),
    'Value exceeds SDK numeric precision',
  );
  return d.toNumber();
}
export function exchange(value: string): Exchange {
  check(exchanges.includes(value as Exchange), 'Unknown exchange');
  return value as Exchange;
}
export function pair(input: string, market: Market, venue: Exchange) {
  check(market === 'spot' || market === 'perp', 'Invalid market');
  const raw = input.toUpperCase();
  const match = /^([A-Z0-9]{1,24})(?:-(PERP)|\/(USDT|USDC|USD)(?::(USDT|USDC|USD))?)$/.exec(raw);
  check(
    match && (!(match[2] || match[4]) || market === 'perp') && (!match[4] || match[3] === match[4]),
    'Invalid symbol or market',
  );
  const settlement =
    venue === 'kraken' ? 'USD' : ['hyperliquid', 'coinbase'].includes(venue) ? 'USDC' : 'USDT';
  const base = match[1],
    quote = match[3] ?? settlement;
  check(base !== quote, 'Base equals quote');
  check(market === 'spot' || quote === settlement, 'Unsupported settlement currency');
  const perp = market === 'perp',
    xbt = base === 'BTC' ? 'XBT' : base;
  const symbols: Record<Exchange, string> = {
    gate: base + '_' + quote,
    kucoin: perp ? xbt + quote + 'M' : base + '-' + quote,
    coinbase: perp ? base + '_USDC-PERPETUAL' : base + '-' + quote,
    kraken: perp ? 'PF_' + xbt + quote : base + '/' + quote,
    hyperliquid: perp ? base : base + '/' + quote,
    htx: perp ? base + '-' + quote : (base + quote).toLowerCase(),
    okx: base + '-' + quote + (perp ? '-SWAP' : ''),
    bitget: base + quote,
    binance: base + quote,
    bybit: base + quote,
  };
  return { base, quote, instrument: symbols[venue] };
}

export interface Rules {
  tickSize: Numeric;
  priceTiers?: readonly { from: Numeric; tickSize: Numeric }[];
  /** Step and minimum size in native order units. */
  stepSize: Numeric;
  multiplier: Numeric;
  minSize?: Numeric;
  minNotional?: Numeric;
}
/** Compile the venue's price grid, including thresholds crossed by outward rounding. */
export function priceRounder(venue: Exchange, rules: Rules) {
  const baseTick = dec(rules.tickSize, 'tick size');
  const tiers = (rules.priceTiers ?? [])
    .map((t) => ({ from: dec(t.from, 'tick threshold', true), tick: dec(t.tickSize, 'tier tick size') }))
    .sort((a, b) => a.from.cmp(b.from));
  return (price: Decimal, buy: boolean) => {
    const round = (tick: Decimal) => {
      const ticks = price.div(tick);
      return (buy ? ticks.ceil() : ticks.floor()).mul(tick);
    };
    let limit = round(
      venue === 'hyperliquid' ? D.max(baseTick, D.min(1, new D(10).pow(price.e - 4))) : baseTick,
    );
    for (const tier of tiers) {
      if (D.max(price, limit).lt(tier.from)) break;
      limit = round(tier.tick);
    }
    return limit;
  };
}
export type Level = readonly [price: Numeric, nativeSize: Numeric];
export interface Book {
  bids: readonly Level[];
  asks: readonly Level[];
}
export interface Snapshot extends Book {
  exchange: Exchange;
  symbol: string;
  market: Market;
  rules: Rules;
}
export interface VenueOptions {
  feeBps?: Numeric;
  maxQuantity?: Numeric;
  maxNotional?: Numeric;
  maxSlippageBps?: Numeric;
}
export interface RouteRequest {
  symbol: string;
  market: Market;
  side: Side;
  quantity: Numeric;
  venues?: Partial<Record<Exchange, VenueOptions>>;
  maxVenues?: number;
  maxVenueNotional?: Numeric;
  maxSlippageBps?: Numeric;
  protectionBps?: Numeric;
}
export interface Child {
  exchange: Exchange;
  nativeSize: string;
  multiplier: string;
  quantity: string;
  limitPrice: string;
  worstBookPrice: string;
  estimatedNotional: string;
  feeBps: string;
  estimatedFee: string;
}
export interface Skipped {
  exchange: Exchange;
  reason: string;
}
export interface Estimate {
  quantity: string;
  notional: string;
  fees: string;
  effectiveVwap: string | null;
  slippageBps: string | null;
}
export interface RoutePlan extends Estimate {
  symbol: string;
  market: Market;
  side: Side;
  requested: string;
  unfilled: string;
  top: string | null;
  children: Child[];
  skipped: Skipped[];
  bestSingle: (Estimate & { exchange: Exchange }) | null;
  savingsUsd: string | null;
  savingsBps: string | null;
}
