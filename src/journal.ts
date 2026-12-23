import { open, type FileHandle } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import fsx from 'fs-native-extensions';
import { D, check, dec, RouterError, type Child, type Exchange, type Market, type Side } from './model.js';

export interface Intent {
  symbol: string;
  market: Market;
  side: Side;
  requested: string;
  top: string;
  children: Child[];
}
export type ChildState =
  | 'ready'
  | 'submitting'
  | 'submitted'
  | 'simulated'
  | 'unknown'
  | 'canceling'
  | 'canceled';
export interface ChildReceipt {
  exchange: Exchange;
  state: ChildState;
  clientId?: string;
  orderId?: string;
}
export interface JournalRoute {
  routeId: string;
  live: boolean;
  created: string;
  reserved: string;
  intent: Intent;
  halted: boolean;
  receipts: ChildReceipt[];
}
type Parent = {
  type: 'parent';
  routeId: string;
  at: string;
  live: boolean;
  reserved: string;
  intent: Intent;
};
type Update = { type: 'child'; routeId: string; at: string } & ChildReceipt;
type Halt = { type: 'halt'; routeId: string; at: string };
type Entry = Parent | Update | Halt;
export function validId(id: string) {
  check(typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(id), 'Invalid route ID');
}
function apply(routes: Map<string, JournalRoute>, event: Entry) {
  validId(event.routeId);
  check(new Date(event.at).toISOString() === event.at, 'Invalid timestamp');
  if (event.type === 'parent') {
    check(
      !routes.has(event.routeId) && typeof event.live === 'boolean' && new D(event.reserved).gt(0),
      'Invalid parent entry',
    );
    routes.set(event.routeId, {
      routeId: event.routeId,
      live: event.live,
      created: event.at,
      reserved: event.reserved,
      intent: event.intent,
      halted: false,
      receipts: event.intent.children.map(({ exchange }) => ({ exchange, state: 'ready' })),
    });
    return;
  }
  const route = routes.get(event.routeId);
  check(route, 'Missing parent entry');
  if (event.type === 'halt') {
    route.halted = true;
    return;
  }
  check(event.type === 'child', 'Invalid journal entry');
  const current = route.receipts.find((c) => c.exchange === event.exchange);
  check(current, 'Missing child intent');
  const allowed: Record<ChildState, ChildState[]> = {
    ready: ['submitting'],
    submitting: ['submitted', 'simulated', 'unknown'],
    submitted: ['canceling'],
    simulated: ['canceling'],
    unknown: [],
    canceling: ['canceling', 'canceled'],
    canceled: [],
  };
  check(allowed[current.state].includes(event.state), 'Invalid child transition');
  current.state = event.state;
  if (event.clientId) current.clientId = event.clientId;
  if (event.orderId) current.orderId = event.orderId;
}
function replay(raw: string) {
  const routes = new Map<string, JournalRoute>();
  try {
    check(!raw || raw.endsWith('\n'), 'Torn journal record');
    for (const line of raw.split('\n').slice(0, -1)) apply(routes, JSON.parse(line));
  } catch {
    throw new RouterError('Journal is damaged. Reconcile before continuing');
  }
  return routes;
}
export function dailyUsage(routes: Iterable<JournalRoute>, day: string) {
  let live = new D(0),
    simulated = new D(0);
  for (const route of routes)
    if (route.created.startsWith(day)) {
      if (route.live) live = live.plus(route.reserved);
      else simulated = simulated.plus(route.reserved);
    }
  return { day, live: live.toFixed(), simulated: simulated.toFixed() };
}
class Transaction {
  constructor(
    readonly routes: Map<string, JournalRoute>,
    private file: FileHandle,
  ) {}
  async append(event: Entry) {
    apply(this.routes, event);
    await this.file.appendFile(JSON.stringify(event) + '\n');
    await this.file.sync();
  }
}
export class RouteJournal {
  readonly path: string;
  constructor(path = 'smart-order-router.jsonl') {
    this.path = resolve(path);
  }

  /** Hold an OS lock on the journal inode through reservation, private calls and receipts. */
  async transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T> {
    const file = await open(this.path, 'a+', 0o600);
    try {
      check(fsx.tryLock(file.fd), 'Journal is busy. Retry with the same route ID');
      if (process.platform !== 'win32' && (await file.stat()).size === 0) {
        const dir = await open(dirname(this.path), 'r');
        try {
          await dir.sync();
        } finally {
          await dir.close();
        }
      }
      const routes = replay(await file.readFile('utf8'));
      return await work(new Transaction(routes, file));
    } finally {
      await file.close();
    }
  }
  status(maxDailyNotional: string | number = 500) {
    const cap = dec(maxDailyNotional, 'daily cap', true);
    return this.transaction(async (tx) => {
      const used = dailyUsage(tx.routes.values(), new Date().toISOString().slice(0, 10));
      return {
        daily: {
          ...used,
          limit: cap.toFixed(),
          remainingLive: D.max(0, cap.minus(used.live)).toFixed(),
          remainingSimulated: D.max(0, cap.minus(used.simulated)).toFixed(),
        },
        routes: [...tx.routes.values()],
      };
    });
  }
}
