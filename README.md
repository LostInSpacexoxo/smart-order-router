# smart-order-router

## Install

Use Node.js 20 or newer. Install from npm:

```sh
npm install @lostinspacexoxo/smart-order-router
npx -p @lostinspacexoxo/smart-order-router smart-order-router --help
```

Or install from GitHub:

```sh
npm install github:LostInSpacexoxo/smart-order-router
# or from a checkout:
git clone https://github.com/LostInSpacexoxo/smart-order-router.git
cd smart-order-router
npm install
node dist/cli.js --help
```

The router walks L2 liquidity across ten exchanges and builds a fee-adjusted split of a parent quantity into protected limit orders. Public planning and simulated execution are keyless. It uses the Siebly SDKs because their request signing, typed models and consistent exchange wrappers are easy to use. Runtime dependencies install directly from npm.

## Plan, execute and inspect

```sh
node dist/cli.js plan --symbol BTC/USDT --side buy --quantity 0.001 --exchanges gate,okx,bybit --format table
node dist/cli.js plan --symbol BTC-PERP --side sell --quantity 0.002 --max-venues 3 --format json
node dist/cli.js execute --route-id example --symbol ETH/USDT --side buy --quantity 0.005 --exchanges gate,okx --journal orders.jsonl
node dist/cli.js status --route-id example --journal orders.jsonl
node dist/cli.js cancel --route-id example --journal orders.jsonl
```

`execute` (alias `route`) journals simulations by default. To submit authenticated orders, supply the listed environment variables and add `--live` to an execute command with a fresh route ID. Live execution rechecks pending child sizes, contract multipliers, minimums and protected prices against current instrument rules before sending any child. Every selected child uses an immediate-or-cancel limit. A submission receipt acknowledges the request. Actual fills and fees come from the venue's trade history.

### Captured CLI output

This reproducible example uses the offline Gate SDK fixture supplied in the checkout. Its two ask levels show how the protected limit and the fee-adjusted average can differ.

```sh
node --import ./test/offline.mjs --import ./test/cli-fixture.mjs dist/cli.js plan --symbol BTC/USDT --exchanges gate --side buy --quantity 0.5
```

```text
buy 0.5 BTC/USDT (spot)  |  routed 0.5  |  unfilled 0
┌─────────┬──────────┬────────┬───────┬─────────┬──────────┬───────────┐
│ (index) │ exchange │ native │ base  │ limit   │ notional │ fee       │
├─────────┼──────────┼────────┼───────┼─────────┼──────────┼───────────┤
│ 0       │ 'gate'   │ '0.5'  │ '0.5' │ '100.2' │ '50.05'  │ '0.05005' │
└─────────┴──────────┴────────┴───────┴─────────┴──────────┴───────────┘
Effective VWAP 100.2001  |  slippage 20.01 bps  |  fees 0.05005
Best single gate  |  VWAP 100.2001  |  savings 0 USD (0 bps)
```

## Sizing and price protection

- Quantities are in base units. Explicit pairs such as `BTC/USDT` or `BTC/USDT:USDT` constrain the quote and settlement currency. `--market perp` also accepts an explicit pair. `BTC-PERP` selects each venue's listed linear settlement in the table below. Spot pairs must be listed under their actual token names.
- USD, USDC and USDT count at par for comparisons and exposure. Funding, FX basis, transfers, balances and changes to the book after sampling can affect realized results.
- The planner ranks the next executable block by marginal price including taker fees. It batches equal-price lots, walks multiple levels to meet a minimum, and converts contract counts using the venue multiplier. It evaluates single-venue alternatives, candidate venue subsets when the count binds, and alternative starting lots for stranded quantity. This greedy approach is deterministic. Discrete lots and minimums can prevent a globally optimal allocation.
- `effectiveVwap` is total quote cost including fees per base unit for buys, or net proceeds per base unit for sells. Adverse slippage is positive and uses the best raw ask or bid across valid snapshots. Savings compare full routes of equal size. A missing full-size single-venue benchmark yields `null` savings. Partial plans report `unfilled` and cannot execute.
- A child's `worstBookPrice` is the last consumed level. Its `limitPrice` is its worst permitted fill price after the protection offset and outward tick rounding. The guard checks each fee-adjusted protected limit. This can exclude a venue on fees alone.

| Option | Unit or default |
| --- | --- |
| `--fee-bps gate=8` | Repeat per venue. Defaults below are planning estimates, adjustable to the account tier and market. |
| `--venue-quantity gate=0.01` | Base asset cap at that venue |
| `--venue-notional gate=40` | USD-equivalent cap at that venue |
| `--venue-slippage gate=25` | Venue guard in bps, subject to the parent guard |
| `--protection-bps` | Limit offset, default 0 |
| `--max-notional` | 100 USD per parent |
| `--max-venue-notional` | Per-child USD cap, also bounded by parent cap |
| `--max-daily-notional` | 500 USD per UTC day |
| `--max-slippage-bps` | 50 bps |
| `--max-venues` | 10 children, at most one per exchange |
| `--allow-exchanges`, `--allow-symbols` | Comma-separated allowlists |

## Exchanges and live credentials

The planner reads native size increments, tick sizes and instrument minimums from public SDK responses. Below, the currency is the supported linear perp settlement. Spot uses the requested quote. Keep credentials in the process environment.

| Exchange ID | Perp | Fee estimate (bps) | Environment variables for live operations | Pinned SDK |
| --- | --- | ---: | --- | --- |
| `gate` | USDT | 10 | `GATE_API_KEY`, `GATE_API_SECRET` | [gateio-api 1.8.0](https://www.npmjs.com/package/gateio-api/v/1.8.0) · [GitHub](https://github.com/sieblyio/gateio-api) |
| `kucoin` | USDT | 10 | `KUCOIN_API_KEY`, `KUCOIN_API_SECRET`, `KUCOIN_API_PASSPHRASE` | [kucoin-api 2.8.0](https://www.npmjs.com/package/kucoin-api/v/2.8.0) · [GitHub](https://github.com/sieblyio/kucoin-api) |
| `coinbase` | USDC | 60 | `COINBASE_API_KEY`, `COINBASE_API_SECRET` (CDP key name and private key) | [coinbase-api 1.5.0](https://www.npmjs.com/package/coinbase-api/v/1.5.0) · [GitHub](https://github.com/sieblyio/coinbase-api) |
| `hyperliquid` | USDC | 17 | `HYPERLIQUID_PRIVATE_KEY` | [@siebly/hyperliquid-api 1.1.0](https://www.npmjs.com/package/@siebly/hyperliquid-api/v/1.1.0) · [GitHub](https://github.com/sieblyio/hyperliquid-api) |
| `kraken` | USD | 40 | `KRAKEN_API_KEY`, `KRAKEN_API_SECRET` | [@siebly/kraken-api 1.3.0](https://www.npmjs.com/package/@siebly/kraken-api/v/1.3.0) · [GitHub](https://github.com/sieblyio/kraken-api) |
| `htx` | USDT | 20 | `HTX_API_KEY`, `HTX_API_SECRET`, plus `HTX_ACCOUNT_ID` for spot | [@siebly/htx-api 1.2.0](https://www.npmjs.com/package/@siebly/htx-api/v/1.2.0) · [GitHub](https://github.com/sieblyio/htx-api) |
| `binance` | USDT | 10 | `BINANCE_API_KEY`, `BINANCE_API_SECRET` | [binance 3.8.0](https://www.npmjs.com/package/binance/v/3.8.0) · [GitHub](https://github.com/sieblyio/binance) |
| `bybit` | USDT | 10 | `BYBIT_API_KEY`, `BYBIT_API_SECRET` | [bybit-api 4.10.1](https://www.npmjs.com/package/bybit-api/v/4.10.1) · [GitHub](https://github.com/sieblyio/bybit-api) |
| `okx` | USDT | 10 | `OKX_API_KEY`, `OKX_API_SECRET`, `OKX_API_PASSPHRASE` | [okx-api 3.3.1](https://www.npmjs.com/package/okx-api/v/3.3.1) · [GitHub](https://github.com/sieblyio/okx-api) |
| `bitget` | USDT | 10 | `BITGET_API_KEY`, `BITGET_API_SECRET`, `BITGET_API_PASSPHRASE` | [bitget-api 3.4.0](https://www.npmjs.com/package/bitget-api/v/3.4.0) · [GitHub](https://github.com/sieblyio/bitget-api) |

Coinbase perpetuals use the Advanced Trade Global client. The pinned Hyperliquid SDK can set a referral on first trading activity and attempt a builder-fee approval of up to 0.1% with a main-wallet key. Include any applicable builder fee in the override. [Hyperliquid SDK referral and builder details](https://github.com/sieblyio/hyperliquid-api#referral--builder-codes-4-fee-discount)

## Journal, retries and budgets

Use one persistent local journal per account set and budget. The OS locks the journal file across processes and releases it on exit. Keep the file in place while the router is running. Each parent reserves exposure for its entire plan. Buys reserve base quantity times the protected limit. Sells reserve base quantity times the global top bid at planning. Notional excludes fees and measures submission exposure. Sell price improvement can increase actual proceeds. Simulated and live reservations accumulate separately, including canceled and unconfirmed routes.

Use the same journal, mode and route ID on a retry. The following command resumes the recorded simulation using its original sizes and limits. For a live route, include `--live` and the same risk settings. A new route ID represents a new parent order.

```sh
node dist/cli.js execute --route-id example --journal orders.jsonl
```

The router syncs the parent, each child intent with its wire client ID, and each receipt to disk. A completed child is skipped on replay. A child in `submitting` or `unknown` requires reconciliation in the venue's order history using its journaled identifier. Automatic submissions stop at that child. Untouched children expire at UTC midnight. A torn JSONL record blocks further execution until the file is reconciled. Use `status` to recover an automatically generated route ID or inspect remaining budget under a particular `--max-daily-notional`.

Canceling a simulation marks its children locally. Canceling a live route defaults to a preview. With `cancel --live --route-id ID`, the router halts outstanding submissions for that route and sends individual cancellation requests using confirmed venue order IDs. An exchange may decline a cancellation after an IOC order has filled or expired.

## ESM library

```js
import { fetchSnapshots, planSmartRoute, executeRoute, RouteJournal } from 'smart-order-router';

const request = {
  symbol: 'BTC/USDT', market: 'spot', side: 'buy', quantity: '0.001',
  venues: { gate: { feeBps: '8', maxNotional: '40' } },
};
const { books, skipped } = await fetchSnapshots(request.symbol, request.market, ['gate', 'okx']);
const plan = planSmartRoute(request, books, skipped);
if (plan.unfilled === '0') {
  await executeRoute(plan, { journal: new RouteJournal('orders.jsonl'), routeId: 'example' });
}
```

`fetchOrderBook(exchange, symbol, market)` and `fetchInstrumentRules(exchange, symbol, market)` are individually available. L2 rows are `[price, nativeSize]`; multiply native size by the rule's `multiplier` to obtain base quantity. Supply decimal strings when constructing snapshots. `createAdapters({ clients })` accepts SDK-shaped overrides such as `{ gate: mockGate, kucoinPerp: mockFuturesClient }`. Pass the resulting adapters to `fetchSnapshots` or in execution options. `cancelRoute(routeId, { journal })` uses the same scoped behavior as the CLI.

## Verification

```sh
npm run typecheck
npm run build
npm test
npm run verify:package
```

The test suite blocks TCP and uses SDK-shaped fixtures. Package verification installs both a tarball and the current Git commit into temporary consumer projects. An opt-in `npm run test:live` checks public books, rules and routing on all twenty markets. It needs public endpoint access and uses no private operations. Unavailable markets or regional restrictions produce a nonzero result.

MIT licensed. See [LICENSE](LICENSE).
