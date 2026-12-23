import { RestClient as Gate } from 'gateio-api';
import { SpotClient as KuSpot, FuturesClient as KuPerp } from 'kucoin-api';
import {
  CBAdvancedTradeClient as Coinbase,
  CBAdvancedTradeGlobalClient as CoinbaseGlobal,
} from 'coinbase-api';
import { SpotClient as KrakenSpot, DerivativesClient as KrakenPerp } from '@siebly/kraken-api';
import { SpotClient as HtxSpot, FuturesClient as HtxPerp } from '@siebly/htx-api';
import { RestClient as Hyperliquid } from '@siebly/hyperliquid-api';
import { MainClient as BinanceSpot, USDMClient as BinancePerp } from 'binance';
import { RestClientV5 as Bybit } from 'bybit-api';
import { RestClient as Okx } from 'okx-api';
import { RestClientV2 as Bitget } from 'bitget-api';
import { check, type Exchange, type Market } from './model.js';

const tracing = () =>
  [
    'GATETRACE',
    'KUCOINTRACE',
    'CBTRACE',
    'HTXTRACE',
    'KRAKENTRACE',
    'BITGETTRACE',
    'BYBITTRACE',
    'NODE_DEBUG',
    'DEBUG',
  ].some((k) => process.env[k]);
const initiallyTracing = tracing();
export function credentials(venue: Exchange, market: Market): Keys {
  check(!initiallyTracing && !tracing(), 'Disable SDK and HTTP tracing before live use');
  const required = (name: string) => {
    const value = process.env[name];
    check(value?.trim(), 'Missing environment variable ' + name);
    return value;
  };
  if (venue === 'hyperliquid') return { privateKey: required('HYPERLIQUID_PRIVATE_KEY') };
  const prefix = venue.toUpperCase();
  return {
    apiKey: required(prefix + '_API_KEY'),
    apiSecret: required(prefix + '_API_SECRET'),
    ...(['kucoin', 'okx', 'bitget'].includes(venue) && {
      apiPassphrase: required(prefix + '_API_PASSPHRASE'),
    }),
    ...(venue === 'htx' && market === 'spot' && { accountId: required('HTX_ACCOUNT_ID') }),
  };
}
interface Keys {
  apiKey?: string;
  apiSecret?: string;
  apiPassphrase?: string;
  accountId?: string;
  privateKey?: string;
}
const network = { timeout: 10000 };
const factories = {
  gate: (k: Keys) => new Gate(k, network),
  kucoinSpot: (k: Keys) => new KuSpot(k, network),
  kucoinPerp: (k: Keys) => new KuPerp(k, network),
  coinbaseSpot: (k: Keys) => new Coinbase(k, network),
  coinbasePerp: (k: Keys) => new CoinbaseGlobal(k, network),
  krakenSpot: (k: Keys) => new KrakenSpot(k, network),
  krakenPerp: (k: Keys) => new KrakenPerp(k, network),
  htxSpot: (k: Keys) => new HtxSpot(k, network),
  htxPerp: (k: Keys) => new HtxPerp(k, network),
  hyperliquid: (k: Keys) => new Hyperliquid(k, network),
  binanceSpot: (k: Keys) =>
    new BinanceSpot({ api_key: k.apiKey, api_secret: k.apiSecret, parseExceptions: false }, network),
  binancePerp: (k: Keys) =>
    new BinancePerp({ api_key: k.apiKey, api_secret: k.apiSecret, parseExceptions: false }, network),
  bybit: (k: Keys) => new Bybit({ key: k.apiKey, secret: k.apiSecret, throwExceptions: true }, network),
  okx: (k: Keys) => new Okx({ apiKey: k.apiKey, apiSecret: k.apiSecret, apiPass: k.apiPassphrase }, network),
  bitget: (k: Keys) =>
    new Bitget({ apiKey: k.apiKey, apiSecret: k.apiSecret, apiPass: k.apiPassphrase }, network),
};
type Clients = { [K in keyof typeof factories]: ReturnType<(typeof factories)[K]> };
export type ClientOverrides = { [K in keyof Clients]?: Partial<Clients[K]> };
export function sdk(clients: ClientOverrides, keys: Keys = {}) {
  const cache: ClientOverrides = { ...clients };
  return <K extends keyof Clients>(name: K): Clients[K] => {
    // An override stands in for the entire SDK. Missing mock methods fail closed.
    return (cache[name] ??= factories[name](keys) as Clients[K]) as Clients[K];
  };
}
export type Sdk = ReturnType<typeof sdk>;
