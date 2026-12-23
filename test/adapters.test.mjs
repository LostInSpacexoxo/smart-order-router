import test from 'node:test';
import assert from 'node:assert/strict';
import { newClientId } from '../dist/orders.js';
import { createAdapters, fetchSnapshots } from '../dist/adapters.js';

const depth = {
  asks: [
    ['101', '8'],
    ['100', '4'],
  ],
  bids: [['99', '2']],
};
const data = (x) => ({ data: x }),
  result = (x) => ({ result: x });
const filters = [
  { filterType: 'PRICE_FILTER', tickSize: '.1' },
  { filterType: 'LOT_SIZE', minQty: '.01', stepSize: '.01' },
  { filterType: 'MIN_NOTIONAL', minNotional: '5' },
];
const gateDepth = Object.fromEntries(
  Object.entries(depth).map(([k, vs]) => [k, vs.map(([p, s]) => ({ p, s }))]),
);
const cbDepth = Object.fromEntries(
  Object.entries(depth).map(([k, vs]) => [k, vs.map(([price, size]) => ({ price, size }))]),
);
const hlDepth = { levels: [depth.bids, depth.asks].map((v) => v.map(([px, sz]) => ({ px, sz }))) };
const spotBinance = { symbol: 'BTCUSDT', baseAsset: 'BTC', quoteAsset: 'USDT', status: 'TRADING', filters };
const bybit = {
  symbol: 'BTCUSDT',
  status: 'Trading',
  priceFilter: { tickSize: '.1' },
  lotSizeFilter: {
    basePrecision: '.01',
    minOrderAmt: '5',
    qtyStep: '.01',
    minOrderQty: '.01',
    minNotionalValue: '5',
  },
};
const rows = [
  [
    'gate',
    'spot',
    'gate',
    'getSpotCurrencyPair',
    { id: 'BTC_USDT', trade_status: 'tradable', precision: 1, amount_precision: 2, min_quote_amount: '5' },
    'getSpotOrderBook',
    depth,
    'submitSpotOrder',
    { id: '123' },
    'cancelSpotOrder',
    { id: '123' },
  ],
  [
    'gate',
    'perp',
    'gate',
    'getFuturesContract',
    {
      name: 'BTC_USDT',
      type: 'direct',
      order_price_round: '.1',
      order_size_min: 1,
      quanto_multiplier: '.01',
    },
    'getFuturesOrderBook',
    gateDepth,
    'submitFuturesOrder',
    { id: '123' },
    'cancelFuturesOrder',
    { id: '123' },
  ],
  [
    'kucoin',
    'spot',
    'kucoinSpot',
    'getSymbol',
    data({
      symbol: 'BTC-USDT',
      enableTrading: true,
      priceIncrement: '.1',
      baseIncrement: '.01',
      minFunds: '5',
    }),
    'getOrderBookLevel20',
    data(depth),
    'submitHFOrder',
    data({ orderId: '123' }),
    'cancelHFOrder',
    data({ orderId: '123' }),
  ],
  [
    'kucoin',
    'perp',
    'kucoinPerp',
    'getSymbol',
    data({
      symbol: 'XBTUSDTM',
      settleCurrency: 'USDT',
      status: 'Open',
      tickSize: '.1',
      multiplier: '.01',
      lotSize: 1,
    }),
    'getPartOrderBookLevel2Depth20',
    data(depth),
    'submitOrder',
    data({ orderId: '123' }),
    'cancelOrderById',
    data({ cancelledOrderIds: ['123'] }),
  ],
  [
    'coinbase',
    'spot',
    'coinbaseSpot',
    'getPublicProduct',
    { product_id: 'BTC-USDT', price_increment: '.1', base_increment: '.01' },
    'getPublicProductBook',
    { pricebook: cbDepth },
    'submitOrder',
    { success: true, success_response: { order_id: '123' } },
    'cancelOrders',
    { results: [{ order_id: '123', success: true }] },
  ],
  [
    'coinbase',
    'perp',
    'coinbasePerp',
    'getInstrument',
    {
      instrument_name: 'BTC_USDC-PERPETUAL',
      is_active: true,
      instrument_type: 'linear',
      tick_size: '.1',
      contract_size: '.01',
    },
    'getOrderBook',
    depth,
    'submitBuy',
    { order: { order_id: '123', order_state: 'filled' } },
    'cancelOrder',
    { order_state: 'cancelled' },
  ],
  [
    'hyperliquid',
    'spot',
    'hyperliquid',
    'getSpotMetadata',
    {
      universe: [{ name: '@2', tokens: [1, 0] }],
      tokens: [
        { name: 'BTC', index: 1, szDecimals: 2 },
        { name: 'USDT', index: 0 },
      ],
    },
    'getOrderBook',
    hlDepth,
    'submitLimitOrder',
    { status: 'ok', response: { data: { statuses: [{ filled: { oid: 123 } }] } } },
    'cancelOrders',
    { status: 'ok', response: { data: { statuses: ['success'] } } },
  ],
  [
    'hyperliquid',
    'perp',
    'hyperliquid',
    'getPerpMetadata',
    { universe: [{ name: 'BTC', szDecimals: 2 }] },
    'getOrderBook',
    hlDepth,
    'submitLimitOrder',
    { status: 'ok', response: { data: { statuses: [{ filled: { oid: 123 } }] } } },
    'cancelOrders',
    { status: 'ok', response: { data: { statuses: ['success'] } } },
  ],
  [
    'kraken',
    'spot',
    'krakenSpot',
    'getAssetPairs',
    result({ X: { wsname: 'XBT/USDT', status: 'online', tick_size: '.1', lot_decimals: 2 } }),
    'getOrderBook',
    result({ X: depth }),
    'submitOrder',
    result({ txid: ['123'] }),
    'cancelOrder',
    result({ count: 1 }),
  ],
  [
    'kraken',
    'perp',
    'krakenPerp',
    'getInstruments',
    {
      instruments: [
        {
          symbol: 'PF_XBTUSD',
          tradeable: true,
          tickSize: '.1',
          contractSize: '.01',
          contractValueTradePrecision: 0,
        },
      ],
    },
    'getOrderbook',
    { orderBook: depth },
    'submitOrder',
    { sendStatus: { status: 'filled', order_id: '123' } },
    'cancelOrder',
    { cancelStatus: { status: 'cancelled' } },
  ],
  [
    'htx',
    'spot',
    'htxSpot',
    'getMarketSymbolsSettings',
    data([{ symbol: 'btcusdt', state: 'online', pp: 1, ap: 2, minov: 5 }]),
    'getMarketDepth',
    { tick: depth },
    'submitOrder',
    data('123'),
    'cancelOrderById',
    data('123'),
  ],
  [
    'htx',
    'perp',
    'htxPerp',
    'getLinearSwapContractInfo',
    data([{ contract_code: 'BTC-USDT', contract_status: 1, price_tick: '.1', contract_size: '.01' }]),
    'getLinearSwapMarketDepth',
    { tick: depth },
    'submitLinearSwapIsolatedOrder',
    data({ order_id_str: '123' }),
    'cancelLinearSwapIsolatedOrder',
    data({ successes: '123' }),
  ],
  [
    'binance',
    'spot',
    'binanceSpot',
    'getExchangeInfo',
    { symbols: [spotBinance] },
    'getOrderBook',
    depth,
    'submitNewOrder',
    { orderId: 123 },
    'cancelOrder',
    { orderId: 123 },
  ],
  [
    'binance',
    'perp',
    'binancePerp',
    'getExchangeInfo',
    { symbols: [{ ...spotBinance, contractType: 'PERPETUAL' }] },
    'getOrderBook',
    depth,
    'submitNewOrder',
    { orderId: 123 },
    'cancelOrder',
    { orderId: 123 },
  ],
  [
    'bybit',
    'spot',
    'bybit',
    'getInstrumentsInfo',
    result({ list: [bybit] }),
    'getOrderbook',
    result({ a: depth.asks, b: depth.bids }),
    'submitOrder',
    result({ orderId: '123' }),
    'cancelOrder',
    result({ orderId: '123' }),
  ],
  [
    'bybit',
    'perp',
    'bybit',
    'getInstrumentsInfo',
    result({ list: [{ ...bybit, contractType: 'LinearPerpetual', settleCoin: 'USDT' }] }),
    'getOrderbook',
    result({ a: depth.asks, b: depth.bids }),
    'submitOrder',
    result({ orderId: '123' }),
    'cancelOrder',
    result({ orderId: '123' }),
  ],
  ...['spot', 'perp'].map((m) => [
    'okx',
    m,
    'okx',
    'getInstruments',
    [
      {
        instId: m === 'spot' ? 'BTC-USDT' : 'BTC-USDT-SWAP',
        state: 'live',
        tickSz: '.1',
        lotSz: m === 'spot' ? '.01' : '1',
        minSz: '1',
        ctType: 'linear',
        ctValCcy: 'BTC',
        settleCcy: 'USDT',
        ctVal: '.01',
      },
    ],
    'getOrderBook',
    [depth],
    'submitOrder',
    [{ sCode: '0', ordId: '123' }],
    'cancelOrder',
    [{ sCode: '0', ordId: '123' }],
  ]),
  [
    'bitget',
    'spot',
    'bitget',
    'getSpotSymbolInfo',
    data([{ symbol: 'BTCUSDT', status: 'online', quantityPrecision: '2', pricePrecision: '1' }]),
    'getSpotOrderBookDepth',
    data(depth),
    'spotSubmitOrder',
    data({ orderId: '123' }),
    'spotCancelOrder',
    data({ orderId: '123' }),
  ],
  [
    'bitget',
    'perp',
    'bitget',
    'getFuturesContractConfig',
    data([
      {
        symbol: 'BTCUSDT',
        symbolType: 'perpetual',
        symbolStatus: 'normal',
        pricePlace: '1',
        priceEndStep: '1',
        sizeMultiplier: '.01',
      },
    ]),
    'getFuturesMergeDepth',
    data(depth),
    'futuresSubmitOrder',
    data({ orderId: '123' }),
    'futuresCancelOrder',
    data({ orderId: '123' }),
  ],
];
for (const [venue, market, client, rule, r, book, b, submit, ack, cancel, cancelAck] of rows) {
  test(venue + ' ' + market + ' SDK depth, rules, IOC submission and scoped cancellation', async () => {
    for (const suffix of ['API_KEY', 'API_SECRET', 'API_PASSPHRASE', 'PRIVATE_KEY', 'ACCOUNT_ID'])
      process.env[venue.toUpperCase() + '_' + suffix] = 'fixture';
    const calls = [];
    const mock = Object.fromEntries(
      [
        [rule, r],
        [book, b],
        [submit, ack],
        [cancel, cancelAck],
      ].map(([method, value]) => [
        method,
        async (args) => {
          calls.push(args);
          return value;
        },
      ]),
    );
    const adapters = createAdapters({ clients: { [client]: mock } });
    const ctx = { symbol: market === 'perp' ? 'BTC-PERP' : 'BTC/USDT', market, side: 'buy' };
    const {
      books: [snapshot],
      skipped,
    } = await fetchSnapshots(ctx.symbol, market, [venue], adapters);
    assert.deepEqual(skipped, []);
    assert.deepEqual(snapshot.asks, [
      ['100', '4'],
      ['101', '8'],
    ]);
    assert.deepEqual(snapshot.bids, [['99', '2']]);
    const contracts = market === 'perp' && ['gate', 'kucoin', 'kraken', 'htx', 'okx'].includes(venue);
    assert.equal(snapshot.rules.multiplier, contracts ? '0.01' : '1');
    assert.equal(snapshot.rules.stepSize, contracts ? '1' : '0.01');
    const child = { exchange: venue, nativeSize: '2', limitPrice: '101' };
    const clientId = newClientId(venue, market);
    assert.equal(await adapters.submit(ctx, child, clientId), '123');
    assert.ok(JSON.stringify(calls[2]).includes(clientId));
    await adapters.cancel(ctx, child, '123');
    assert.match(JSON.stringify(calls[2]), /101/);
    assert.match(JSON.stringify(calls[3]), /123/);
  });
}
