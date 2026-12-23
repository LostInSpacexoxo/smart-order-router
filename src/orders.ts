import { check, exact, pair, type Child, type Market, type Side } from './model.js';
import type { Sdk } from './clients.js';

export interface OrderContext { symbol: string; market: Market; side: Side }
export function receipt(value: unknown): string {
  check((typeof value==='number' && Number.isSafeInteger(value) && value>0) ||
    (typeof value==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(value)), 'Invalid exchange receipt');
  return String(value);
}
export async function submit(get: Sdk, ctx: OrderContext, child: Child, uuid: string, accountId?: string) {
  const {exchange:venue,nativeSize:size,limitPrice:price} = child;
  const {instrument:s} = pair(ctx.symbol,ctx.market,venue);
  const spot = ctx.market==='spot', side = ctx.side, buy = side==='buy';
  const compact = uuid.replaceAll('-','');
  switch (venue) {
    case 'gate': {
      const c = get('gate'), text = 't-'+compact.slice(0,28);
      return receipt(spot ? (await c.submitSpotOrder({currency_pair:s,account:'spot',type:'limit',side,amount:size,price,time_in_force:'ioc',text})).id :
        (await c.submitFuturesOrder({settle:'usdt',contract:s,size:exact(size)*(buy?1:-1),price,tif:'ioc',text})).id);
    }
    case 'kucoin': {
      const args = {symbol:s,clientOid:uuid,type:'limit',side,price,timeInForce:'IOC'} as const;
      return receipt(spot ? (await get('kucoinSpot').submitHFOrder({...args,size})).data.orderId :
        (await get('kucoinPerp').submitOrder({...args,size:exact(size)})).data.orderId);
    }
    case 'coinbase': {
      if (spot) {
        const r = await get('coinbaseSpot').submitOrder({product_id:s,client_order_id:uuid,side:buy?'BUY':'SELL',
          order_configuration:{sor_limit_ioc:{base_size:size,limit_price:price}}});
        check(r.success,'Exchange rejected order');
        return receipt(r.success_response?.order_id);
      }
      const {order} = await get('coinbasePerp')[buy?'submitBuy':'submitSell']({instrument_name:s,amount:exact(size),price:exact(price),type:'limit',time_in_force:'immediate_or_cancel',label:uuid});
      check(order.order_state!=='rejected','Exchange rejected order');
      return receipt(order.order_id);
    }
    case 'hyperliquid': {
      const r = await get('hyperliquid').submitLimitOrder({symbol:s,side,size,price,timeInForce:'IOC',clientOrderId:'0x'+compact});
      check(r.status==='ok','Exchange rejected order');
      const status = r.response.data.statuses[0];
      check(status && !('error' in status),'Exchange rejected order');
      return receipt('filled' in status ? status.filled.oid : status.resting.oid);
    }
    case 'kraken': {
      if (spot) return receipt((await get('krakenSpot').submitOrder({pair:s,type:side,ordertype:'limit',timeinforce:'IOC',volume:size,price,cl_ord_id:uuid})).result.txid[0]);
      const {sendStatus:r} = await get('krakenPerp').submitOrder({symbol:s,orderType:'ioc',side,size:exact(size),limitPrice:exact(price),cliOrdId:uuid});
      check(['placed','partiallyFilled','filled'].includes(r.status),'Exchange rejected order');
      return receipt(r.order_id);
    }
    case 'htx': {
      if (spot) return receipt((await get('htxSpot').submitOrder({'account-id':accountId!,symbol:s,type:buy?'buy-ioc':'sell-ioc',amount:size,price,'client-order-id':uuid})).data);
      const volume = exact(size);
      check(Number.isSafeInteger(volume),'HTX requires whole contracts');
      return receipt((await get('htxPerp').submitLinearSwapIsolatedOrder({contract_code:s,volume,price,direction:side,
        offset:'both',lever_rate:1,order_price_type:'ioc',client_order_id:parseInt(compact.slice(0,12),16)+1})).data.order_id_str);
    }
    case 'binance': {
      const args = {symbol:s,side:buy?'BUY':'SELL',type:'LIMIT',timeInForce:'IOC',newClientOrderId:compact} as const;
      return receipt(spot ? (await get('binanceSpot').submitNewOrder({...args,quantity:size,price})).orderId :
        (await get('binancePerp').submitNewOrder({...args,quantity:exact(size),price:exact(price)})).orderId);
    }
    case 'bybit': return receipt((await get('bybit').submitOrder({category:spot?'spot':'linear',symbol:s,
      side:buy?'Buy':'Sell',orderType:'Limit',timeInForce:'IOC',price,qty:size,orderLinkId:compact})).result.orderId);
    case 'okx': {
      const [r] = await get('okx').submitOrder({instId:s,tdMode:spot?'cash':'cross',side,ordType:'ioc',sz:size,px:price,clOrdId:compact});
      check(r?.sCode==='0','Exchange rejected order');
      return receipt(r.ordId);
    }
    case 'bitget': {
      const args = {symbol:s,side,orderType:'limit',force:'ioc',price,size,clientOid:compact} as const;
      return receipt(spot ? (await get('bitget').spotSubmitOrder(args)).data.orderId :
        (await get('bitget').futuresSubmitOrder({...args,productType:'USDT-FUTURES',marginCoin:'USDT',marginMode:'crossed'})).data.orderId);
    }
  }
}

export async function cancel(get: Sdk, ctx: OrderContext, child: Child, id: string) {
  const venue = child.exchange, spot = ctx.market==='spot';
  const {instrument:s} = pair(ctx.symbol,ctx.market,venue);
  let confirmed: boolean;
  switch (venue) {
    case 'gate':
      confirmed = receipt(spot ? (await get('gate').cancelSpotOrder({currency_pair:s,order_id:id})).id :
        (await get('gate').cancelFuturesOrder({settle:'usdt',order_id:id})).id)===id;
      break;
    case 'kucoin':
      confirmed = spot ? (await get('kucoinSpot').cancelHFOrder({symbol:s,orderId:id})).data.orderId===id :
        (await get('kucoinPerp').cancelOrderById({orderId:id})).data.cancelledOrderIds.includes(id);
      break;
    case 'coinbase':
      confirmed = spot ? (await get('coinbaseSpot').cancelOrders({order_ids:[id]})).results.some(r=>r.order_id===id && r.success) :
        (await get('coinbasePerp').cancelOrder({order_id:id})).order_state==='cancelled';
      break;
    case 'hyperliquid': {
      const r = await get('hyperliquid').cancelOrders({cancels:[{a:s,o:exact(id)}]});
      confirmed = r.status==='ok' && r.response.data.statuses[0]==='success';
      break;
    }
    case 'kraken':
      confirmed = spot ? (await get('krakenSpot').cancelOrder({txid:id})).result.count===1 :
        (await get('krakenPerp').cancelOrder({order_id:id})).cancelStatus.status==='cancelled';
      break;
    case 'htx':
      confirmed = spot ? receipt((await get('htxSpot').cancelOrderById({orderId:id})).data)===id :
        (await get('htxPerp').cancelLinearSwapIsolatedOrder({contract_code:s,order_id:id})).data.successes===id;
      break;
    case 'binance':
      confirmed = receipt((await get(spot?'binanceSpot':'binancePerp').cancelOrder({symbol:s,orderId:id})).orderId)===id;
      break;
    case 'bybit':
      confirmed = (await get('bybit').cancelOrder({category:spot?'spot':'linear',symbol:s,orderId:id})).result.orderId===id;
      break;
    case 'okx': {
      const [r] = await get('okx').cancelOrder({instId:s,ordId:id});
      confirmed = r?.sCode==='0' && r.ordId===id;
      break;
    }
    case 'bitget':
      confirmed = (spot ? (await get('bitget').spotCancelOrder({symbol:s,orderId:id})).data :
        (await get('bitget').futuresCancelOrder({symbol:s,orderId:id,productType:'USDT-FUTURES',marginCoin:'USDT'})).data).orderId===id;
      break;
  }
  check(confirmed,'Cancellation unconfirmed');
}
