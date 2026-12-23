// Preloaded into CLI subprocesses. Supply public SDK responses only.
import { RestClient } from 'gateio-api';
RestClient.prototype.getSpotCurrencyPair = async () => ({
  id: 'BTC_USDT',
  trade_status: 'tradable',
  precision: 2,
  amount_precision: 3,
  min_quote_amount: '1',
});
RestClient.prototype.getSpotOrderBook = async () => ({
  bids: [['99', '2']],
  asks: [
    ['100', '0.25'],
    ['100.2', '2'],
  ],
});
