import {
  D,
  check,
  dec,
  pair,
  type Numeric,
  type Book,
  type Level,
  type Rules,
  type Exchange,
  type Market,
} from './model.js';
import type { Sdk } from './clients.js';

function listed<T>(row: T | undefined): T {
  check(row != null, 'Instrument is unlisted or inactive');
  return row;
}
function increment(places: unknown) {
  check(
    places != null && /^\d{1,2}$/.test(String(places)) && Number(places) <= 32,
    'Invalid instrument precision',
  );
  return new D(10).pow(-Number(places)).toFixed();
}
function rules(tick: unknown, step: unknown, min?: Numeric, floor?: Numeric, multiplier: unknown = 1): Rules {
  return {
    tickSize: dec(tick, 'tick size').toFixed(),
    stepSize: dec(step, 'size step').toFixed(),
    multiplier: dec(multiplier, 'contract multiplier').toFixed(),
    minSize: dec(min ?? 0, 'minimum size', true).toFixed(),
    minNotional: dec(floor ?? 0, 'minimum notional', true).toFixed(),
  };
}
export async function instrumentRules(
  get: Sdk,
  venue: Exchange,
  canonical: string,
  market: Market,
): Promise<Rules> {
  const { instrument: s, base, quote } = pair(canonical, market, venue);
  const spot = market === 'spot';
  switch (venue) {
    case 'gate': {
      if (spot) {
        const r = await get('gate').getSpotCurrencyPair({ currency_pair: s });
        check(r.id === s && r.trade_status === 'tradable', 'Pair unavailable for trading');
        return rules(
          increment(r.precision),
          increment(r.amount_precision),
          r.min_base_amount,
          r.min_quote_amount,
        );
      }
      const r = await get('gate').getFuturesContract({ contract: s, settle: 'usdt' });
      check(r.name === s && r.type === 'direct' && !r.in_delisting, 'Expected active linear contract');
      return rules(
        r.order_price_round,
        r.enable_decimal ? r.order_size_min : 1,
        listed(r.order_size_min),
        0,
        r.quanto_multiplier,
      );
    }
    case 'kucoin': {
      if (spot) {
        const { data: r } = await get('kucoinSpot').getSymbol({ symbol: s });
        check(r.symbol === s && r.enableTrading, 'Pair unavailable for trading');
        return rules(r.priceIncrement, r.baseIncrement, r.baseMinSize, r.minFunds);
      }
      const { data: r } = await get('kucoinPerp').getSymbol({ symbol: s });
      check(
        r.symbol === s && !r.isInverse && r.settleCurrency === quote && r.status === 'Open',
        'Expected active linear contract',
      );
      return rules(r.tickSize, r.lotSize, r.lotSize, 0, r.multiplier);
    }
    case 'coinbase': {
      if (spot) {
        const r = await get('coinbaseSpot').getPublicProduct({ product_id: s });
        check(
          r.product_id === s && !r.trading_disabled && !r.cancel_only && !r.auction_mode && !r.post_only,
          'Pair unavailable for trading',
        );
        return rules(
          r.price_increment || r.quote_increment,
          r.base_increment,
          r.base_min_size,
          r.quote_min_size,
        );
      }
      const r = await get('coinbasePerp').getInstrument({ instrument_name: s });
      check(
        r.instrument_name === s && r.is_active && (r.instrument_type ?? r.future_type) === 'linear',
        'Expected active linear contract',
      );
      const tiers = r.tick_size_steps ?? [];
      const steps = Array.isArray(tiers) ? tiers : [tiers];
      return {
        ...rules(r.tick_size, r.contract_size, r.min_trade_amount),
        priceTiers: steps.map((tier) => ({
          from: dec(tier.above_price, 'tick threshold', true).toFixed(),
          tickSize: dec(tier.tick_size, 'tier tick size').toFixed(),
        })),
      };
    }
    case 'hyperliquid': {
      const c = get('hyperliquid');
      let places: number;
      if (spot) {
        const { universe, tokens } = await c.getSpotMetadata();
        const matches = universe.filter(
          (p) =>
            p.tokens.length === 2 &&
            p.tokens.every(
              (id, i) => tokens.find((t) => t.index === id)?.name.toUpperCase() === [base, quote][i],
            ),
        );
        check(matches.length === 1, 'Unknown or ambiguous spot pair');
        places = listed(tokens.find((t) => t.index === matches[0].tokens[0])).szDecimals;
      } else {
        const { universe } = await c.getPerpMetadata();
        places = listed(universe.find((x) => x.name === s && !x.isDelisted)).szDecimals;
      }
      return rules(increment((spot ? 8 : 6) - places), increment(places), 0, 10);
    }
    case 'kraken': {
      if (spot) {
        const { result } = await get('krakenSpot').getAssetPairs({ pair: s });
        const r = listed(Object.values(result).find((x) => x.wsname?.replace(/^XBT\//, 'BTC/') === s));
        check(r.status === 'online', 'Pair unavailable for trading');
        return rules(
          r.tick_size ?? increment(r.pair_decimals),
          increment(r.lot_decimals),
          r.ordermin,
          r.costmin,
        );
      }
      const { instruments } = await get('krakenPerp').getInstruments();
      const r = listed(instruments.find((x) => x.symbol.toUpperCase() === s && x.tradeable));
      return rules(r.tickSize, increment(r.contractValueTradePrecision), 0, 0, r.contractSize);
    }
    case 'htx': {
      if (spot) {
        const { data } = await get('htxSpot').getMarketSymbolsSettings({ symbols: s });
        const r = listed(data.find((x) => x.symbol === s && x.state === 'online'));
        return rules(increment(r.pp), increment(r.ap), 0, r.minov);
      }
      const { data } = await get('htxPerp').getLinearSwapContractInfo({ contract_code: s });
      const r = listed(data.find((x) => x.contract_code === s && x.contract_status === 1));
      return rules(r.price_tick, 1, 1, 0, r.contract_size);
    }
    case 'binance': {
      const info = spot
        ? await get('binanceSpot').getExchangeInfo({ symbol: s })
        : await get('binancePerp').getExchangeInfo();
      const r = listed(
        info.symbols.find(
          (x) => x.symbol === s && x.status === 'TRADING' && x.baseAsset === base && x.quoteAsset === quote,
        ),
      );
      check(spot || ('contractType' in r && r.contractType === 'PERPETUAL'), 'Expected perpetual contract');
      const price = listed(r.filters.find((f) => f.filterType === 'PRICE_FILTER'));
      const lot = listed(r.filters.find((f) => f.filterType === 'LOT_SIZE'));
      const floor = r.filters.find((f) => f.filterType === 'NOTIONAL' || f.filterType === 'MIN_NOTIONAL');
      return rules(
        price.tickSize,
        lot.stepSize,
        lot.minQty,
        floor && ('notional' in floor ? floor.notional : floor.minNotional),
      );
    }
    case 'bybit': {
      const c = get('bybit');
      if (spot) {
        const { result } = await c.getInstrumentsInfo({ category: 'spot', symbol: s });
        const r = listed(result.list.find((x) => x.symbol === s && x.status === 'Trading'));
        return rules(
          r.priceFilter.tickSize,
          r.lotSizeFilter.basePrecision,
          r.lotSizeFilter.basePrecision,
          r.lotSizeFilter.minOrderAmt,
        );
      }
      const { result } = await c.getInstrumentsInfo({ category: 'linear', symbol: s });
      const r = listed(
        result.list.find(
          (x) =>
            x.symbol === s &&
            x.status === 'Trading' &&
            x.contractType === 'LinearPerpetual' &&
            x.settleCoin === quote,
        ),
      );
      return rules(
        r.priceFilter.tickSize,
        r.lotSizeFilter.qtyStep,
        r.lotSizeFilter.minOrderQty,
        r.lotSizeFilter.minNotionalValue,
      );
    }
    case 'okx': {
      const rows = await get('okx').getInstruments({ instId: s, instType: spot ? 'SPOT' : 'SWAP' });
      const r = listed(rows.find((x) => x.instId === s && x.state === 'live'));
      check(
        spot || (r.ctType === 'linear' && r.ctValCcy === base && r.settleCcy === quote),
        'Expected base-denominated linear swap',
      );
      return rules(r.tickSz, r.lotSz, r.minSz, 0, spot ? 1 : r.ctVal);
    }
    case 'bitget': {
      if (spot) {
        const { data } = await get('bitget').getSpotSymbolInfo({ symbol: s });
        const r = listed(data.find((x) => x.symbol === s && x.status === 'online'));
        return rules(increment(r.pricePrecision), increment(r.quantityPrecision), 0, r.minTradeUSDT);
      }
      const { data } = await get('bitget').getFuturesContractConfig({
        symbol: s,
        productType: 'USDT-FUTURES',
      });
      const r = listed(
        data.find((x) => x.symbol === s && x.symbolType === 'perpetual' && x.symbolStatus === 'normal'),
      );
      return rules(
        new D(increment(r.pricePlace)).mul(r.priceEndStep).toFixed(),
        r.sizeMultiplier,
        r.minTradeNum,
        r.minTradeUSDT,
      );
    }
  }
}

function normalize(book: {
  bids: readonly (readonly unknown[])[];
  asks: readonly (readonly unknown[])[];
}): Book {
  function levels(rows: readonly (readonly unknown[])[], direction: number): Level[] {
    return rows
      .map(([p, q]): Level => [dec(p, 'book price').toFixed(), dec(q, 'book quantity').toFixed()])
      .sort(([a], [b]) => new D(a).cmp(b) * direction);
  }
  return { bids: levels(book.bids, -1), asks: levels(book.asks, 1) };
}
export async function orderBook(get: Sdk, venue: Exchange, canonical: string, market: Market): Promise<Book> {
  const { instrument: s } = pair(canonical, market, venue);
  const spot = market === 'spot';
  switch (venue) {
    case 'gate': {
      if (spot) return normalize(await get('gate').getSpotOrderBook({ currency_pair: s, limit: 50 }));
      const b = await get('gate').getFuturesOrderBook({ settle: 'usdt', contract: s, limit: 50 });
      return normalize({ bids: b.bids.map((x) => [x.p, x.s]), asks: b.asks.map((x) => [x.p, x.s]) });
    }
    case 'kucoin':
      return normalize(
        spot
          ? (await get('kucoinSpot').getOrderBookLevel20({ symbol: s })).data
          : (await get('kucoinPerp').getPartOrderBookLevel2Depth20({ symbol: s })).data,
      );
    case 'coinbase': {
      if (!spot) return normalize(await get('coinbasePerp').getOrderBook({ instrument_name: s, depth: 20 }));
      const { pricebook: b } = await get('coinbaseSpot').getPublicProductBook({ product_id: s, limit: 50 });
      return normalize({
        asks: b.asks.map((x) => [x.price, x.size]),
        bids: b.bids.map((x) => [x.price, x.size]),
      });
    }
    case 'hyperliquid': {
      const {
        levels: [b, a],
      } = await get('hyperliquid').getOrderBook({ coin: s });
      return normalize({ bids: b.map((x) => [x.px, x.sz]), asks: a.map((x) => [x.px, x.sz]) });
    }
    case 'kraken': {
      if (!spot) return normalize((await get('krakenPerp').getOrderbook({ symbol: s })).orderBook);
      const { result } = await get('krakenSpot').getOrderBook({ pair: s, count: 50 });
      check(Object.keys(result).length === 1, 'Ambiguous depth response');
      return normalize(Object.values(result)[0]);
    }
    case 'htx':
      return normalize(
        spot
          ? (await get('htxSpot').getMarketDepth({ symbol: s, type: 'step0' })).tick
          : (await get('htxPerp').getLinearSwapMarketDepth({ contract_code: s, type: 'step0' })).tick,
      );
    case 'binance':
      return normalize(
        await get(spot ? 'binanceSpot' : 'binancePerp').getOrderBook({ symbol: s, limit: 50 }),
      );
    case 'bybit': {
      const { result } = await get('bybit').getOrderbook({
        category: spot ? 'spot' : 'linear',
        symbol: s,
        limit: 50,
      });
      return normalize({ asks: result.a, bids: result.b });
    }
    case 'okx':
      return normalize(listed((await get('okx').getOrderBook({ instId: s, sz: '50' }))[0]));
    case 'bitget':
      return normalize(
        spot
          ? (await get('bitget').getSpotOrderBookDepth({ symbol: s, type: 'step0', limit: '50' })).data
          : (
              await get('bitget').getFuturesMergeDepth({
                symbol: s,
                productType: 'USDT-FUTURES',
                precision: 'scale0',
                limit: '50',
              })
            ).data,
      );
  }
}
