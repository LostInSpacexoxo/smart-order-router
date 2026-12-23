// Public market data only. Keep this script separate from the offline suite.
import { Decimal } from 'decimal.js';
import { exchanges, fetchSnapshots, planSmartRoute } from '../dist/index.js';
for (const exchange of exchanges) {
  for (const market of ['spot', 'perp']) {
    const symbol =
      market === 'perp'
        ? 'BTC-PERP'
        : exchange === 'hyperliquid'
          ? 'PURR/USDC'
          : ['coinbase', 'kraken'].includes(exchange)
            ? 'BTC/USD'
            : 'BTC/USDT';
    const { books, skipped } = await fetchSnapshots(symbol, market, [exchange]);
    if (skipped.length) {
      console.error(exchange, market, skipped[0].reason);
      process.exitCode = 1;
      continue;
    }
    const { asks, bids, rules } = books[0];
    if (!asks.length || !bids.length) {
      console.error(exchange, market, 'Empty book');
      process.exitCode = 1;
      continue;
    }
    const unit = new Decimal(rules.multiplier),
      step = unit.mul(rules.stepSize);
    const quantity = Decimal.max(
      step,
      unit.mul(rules.minSize ?? 0),
      new Decimal(rules.minNotional ?? 0).div(asks[0][0]),
    )
      .div(step)
      .ceil()
      .mul(step)
      .toFixed();
    const plan = planSmartRoute({ symbol, market, side: 'buy', quantity, maxSlippageBps: 500 }, books);
    console.log(exchange, market, symbol, 'routed', plan.quantity, 'effective VWAP', plan.effectiveVwap);
    if (plan.unfilled !== '0') process.exitCode = 1;
  }
}
