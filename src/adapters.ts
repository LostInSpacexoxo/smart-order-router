import { credentials, sdk, type ClientOverrides } from './clients.js';
import { instrumentRules, orderBook } from './market-data.js';
import { submit, cancel, type OrderContext } from './orders.js';
import {
  check,
  exchanges,
  exchange,
  RouterError,
  type Exchange,
  type Market,
  type Snapshot,
  type Child,
  type Skipped,
} from './model.js';

async function safe<T>(work: () => Promise<T>, message: string): Promise<T> {
  try {
    return await work();
  } catch (e) {
    throw e instanceof RouterError ? e : new RouterError(message);
  }
}
export function createAdapters({ clients = {} }: { clients?: ClientOverrides } = {}) {
  const publicSdk = sdk(clients);
  return {
    fetchOrderBook: (venue: Exchange, symbol: string, market: Market) =>
      safe(() => orderBook(publicSdk, venue, symbol, market), 'Public order book unavailable'),
    fetchInstrumentRules: (venue: Exchange, symbol: string, market: Market) =>
      safe(() => instrumentRules(publicSdk, venue, symbol, market), 'Public instrument rules unavailable'),
    async submit(ctx: OrderContext, child: Child, clientId: string) {
      const keys = credentials(child.exchange, ctx.market);
      return safe(
        () => submit(sdk(clients, keys), ctx, child, clientId, keys.accountId),
        'Order submission unconfirmed',
      );
    },
    async cancel(ctx: OrderContext, child: Child, orderId: string) {
      return safe(
        () => cancel(sdk(clients, credentials(child.exchange, ctx.market)), ctx, child, orderId),
        'Cancellation unconfirmed',
      );
    },
  };
}
export type Adapters = ReturnType<typeof createAdapters>;
export const { fetchOrderBook, fetchInstrumentRules } = createAdapters();
export async function fetchSnapshots(
  symbol: string,
  market: Market,
  venues: readonly Exchange[] = exchanges,
  adapters = createAdapters(),
) {
  check(
    venues.length > 0 && venues.length <= 10 && new Set(venues).size === venues.length,
    'Select distinct exchanges',
  );
  const results = await Promise.all(
    venues.map(async (venue) => {
      exchange(venue);
      try {
        const [book, rules] = await Promise.all([
          adapters.fetchOrderBook(venue, symbol, market),
          adapters.fetchInstrumentRules(venue, symbol, market),
        ]);
        return { snapshot: { ...book, rules, symbol, market, exchange: venue } };
      } catch (e) {
        return {
          skipped: {
            exchange: venue,
            reason: e instanceof RouterError ? e.message : 'Public data unavailable',
          },
        };
      }
    }),
  );
  const books: Snapshot[] = [],
    skipped: Skipped[] = [];
  for (const r of results)
    if (r.snapshot) books.push(r.snapshot);
    else skipped.push(r.skipped);
  return { books, skipped };
}
