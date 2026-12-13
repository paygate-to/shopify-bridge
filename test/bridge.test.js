// Offline tests for worker.js in Miniflare (Cloudflare's local Workers runtime).
// Shopify and the PayGate API are simulated with outboundService; callbacks are
// signed with a throwaway RSA key made for this run only.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { Miniflare } from 'miniflare';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = publicKey.export({ type: 'spki', format: 'pem' });
const SHOP = 'yourstore.myshopify.com', API = 'api-test-0000.paygate.to', CO = 'checkout.example8585859.com';
const WALLET = '0x1234567890abcdef1234567890ABCDEF12345678', BTC = 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh';

// ---- fake Shopify ----
const orders = {};
const order = (id, gw, amount, cur = 'USD') => (orders[id] = { id: 'gid://shopify/Order/' + id, legacyResourceId: String(id), name: '#' + id, confirmationNumber: 'CONF' + id, email: 'buyer@example8585859.com', displayFinancialStatus: 'PENDING', cancelledAt: null, currencyCode: cur, presentmentCurrencyCode: cur, paymentGatewayNames: [gw], statusPageUrl: 'https://' + SHOP + '/orders/' + id, note: null, tags: [], paid: 0, totalOutstandingSet: { shopMoney: { amount, currencyCode: cur }, presentmentMoney: { amount, currencyCode: cur } } });
function shopify(body) {
  const { query, variables: v } = body; const by = gid => orders[gid.split('/').pop()];
  if (/shop \{/.test(query)) return { shop: { name: 'Demo Store', currencyCode: 'USD' } };
  if (/order\(id/.test(query)) { const o = by(v.id); return { order: o ? { ...o, metafield: o.mf ? { value: o.mf } : null } : null }; }
  if (/metafieldsSet/.test(query)) { by(v.m[0].ownerId).mf = v.m[0].value; return { metafieldsSet: { userErrors: [] } }; }
  if (/orderUpdate/.test(query)) { by(v.i.id).note = v.i.note; return { orderUpdate: { userErrors: [] } }; }
  if (/tagsAdd/.test(query)) { const o = by(v.id); o.tags = [...new Set([...o.tags, ...v.t])]; return { tagsAdd: { userErrors: [] } }; }
  if (/orderMarkAsPaid/.test(query)) { const o = by(v.i.id); o.displayFinancialStatus = 'PAID'; o.paid++; return { orderMarkAsPaid: { order: { displayFinancialStatus: 'PAID' }, userErrors: [] } }; }
  throw new Error('unexpected query ' + query);
}
// ---- fake PayGate API ----
const apiCalls = [];
function paygate(u) {
  apiCalls.push(u.pathname + u.search);
  const p = u.pathname;
  if (p === '/crypto/info.php') return { btc: { coin: 'Bitcoin', ticker: 'btc', logo: '' }, polygon: { usdc: { coin: 'USD Coin', ticker: 'usdc', logo: '' } } };
  if (p === '/control/convert.php') return { value_coin: '52.50' };
  if (p === '/control/wallet.php') return { address_in: 'Ab%2BCd%3D%3DencryptedAddress', polygon_address_in: '0xabc', callback_url: u.searchParams.get('callback') };
  if (/^\/crypto\/.+\/convert\.php$/.test(p)) return { value_coin: '0.00049' };
  if (/^\/crypto\/.+\/info\.php$/.test(p)) return { minimum: 0.00001, prices: { USD: 100000, EUR: 92000 } };
  if (/^\/crypto\/.+\/wallet\.php$/.test(p)) return { address_in: 'bc1qpayinaddress', callback_url: u.searchParams.get('callback') };
  if (/^\/crypto\/.+\/qrcode\.php$/.test(p)) return { qr_code: 'iVBORw0KGgo=' };
  return null;
}

let mf;
before(async () => {
  mf = new Miniflare({
    modules: true, scriptPath: new URL('../worker.js', import.meta.url).pathname, compatibilityDate: '2026-08-01',
    bindings: { SHOPIFY_CLIENT_SECRET: 'secret', PAYGATE_EXTRA_KEYS: JSON.stringify({ t1: PEM }),
      CONFIG_JSON: JSON.stringify({ shop: SHOP, clientId: 'cid', apiDomain: API, card: { checkoutDomain: CO, wallet: WALLET }, crypto: { coins: { btc: BTC, polygon_usdc: WALLET } } }) },
    outboundService: async (req) => {
      const u = new URL(req.url);
      if (u.host === SHOP && u.pathname === '/admin/oauth/access_token') {
        const f = new URLSearchParams(await req.text());
        if (f.get('grant_type') !== 'client_credentials' || f.get('client_secret') !== 'secret') return new Response('{}', { status: 400 });
        return Response.json({ access_token: 'tok', scope: 'read_orders,write_orders', expires_in: 86399 });
      }
      if (u.host === SHOP && /\/admin\/api\/2026-10\/graphql\.json$/.test(u.pathname)) {
        if (req.headers.get('X-Shopify-Access-Token') !== 'tok') return new Response('', { status: 401 });
        return Response.json({ data: shopify(await req.json()) });
      }
      if (u.host === API) return Response.json(paygate(u));
      return new Response('blocked ' + u.host, { status: 599 });
    },
  });
  order(1, 'Pay by card', '49.00'); order(2, 'Pay with crypto', '49.00'); order(3, 'Pay by card', '49.00'); order(4, 'Cash on Delivery (COD)', '10.00'); order(5, 'Pay by card', '45.00', 'EUR'); order(6, 'Pay with crypto', '49.00');
});
after(() => mf && mf.dispose());

const get = (path, headers = {}) => mf.dispatchFetch('https://pay.example8585859.com' + path, { headers, redirect: 'manual' });
const data = id => JSON.parse(orders[id].mf || '{}');
async function callback(registered, query, opts = {}) {
  const url = registered + '&' + query;
  const h = {};
  if (opts.sign !== false) { h['X-PayGate-Signature'] = sign('sha256', Buffer.from(opts.tamper ? url + 'x' : url), privateKey).toString('base64'); h['X-PayGate-Key-Id'] = 't1'; }
  return mf.dispatchFetch(url, { headers: h });
}

test('pay link needs the right confirmation number', async () => {
  assert.equal((await get('/pay?o=1&c=WRONG')).status, 404);
  assert.equal((await get('/pay?o=1')).status, 404);
});

test('other payment methods are refused', async () => {
  assert.equal((await get('/pay?o=4&c=CONF4')).status, 400);
  assert.equal((await (await get('/button?o=4&c=CONF4')).json()).show, false);
});

test('card: redirects to own checkout domain with address_in unchanged', async () => {
  const r = await get('/pay?o=1&c=conf1');
  assert.equal(r.status, 302);
  const loc = r.headers.get('location');
  assert.equal(loc, `https://${CO}/pay.php?address=Ab%2BCd%3D%3DencryptedAddress&amount=49&email=buyer%40example8585859.com&currency=USD&domain=${CO}`);
  const d = data(1).card;
  assert.match(d.callback, /^https:\/\/pay\.example8585859\.com\/callback\/card\?o=1&nonce=[0-9a-f]{32}$/);
  assert.ok(apiCalls.some(c => c.startsWith('/control/wallet.php?address=' + WALLET + '&callback=')));
  assert.equal((await get('/pay?o=1&c=CONF1')).headers.get('location'), loc, 'second click reuses the address');
});

test('button shows the right label and hides when paid', async () => {
  const b = await (await get('/button?o=1&c=CONF1')).json();
  assert.equal(b.show, true); assert.equal(b.label, 'Pay by card now');
  assert.equal((await (await get('/button?o=2&c=CONF2')).json()).label, 'Pay with crypto now');
});

test('card: unsigned, tampered and wrong-nonce callbacks are rejected', async () => {
  const cb = data(1).card.callback;
  assert.equal((await callback(cb, 'value_coin=49&coin=polygon_usdc&txid_out=0x1', { sign: false })).status, 403);
  assert.equal((await callback(cb, 'value_coin=49&coin=polygon_usdc&txid_out=0x1', { tamper: true })).status, 403);
  assert.equal((await callback(cb.replace(/nonce=\w+/, 'nonce=' + '0'.repeat(32)), 'value_coin=49&coin=polygon_usdc&txid_out=0x1')).status, 403);
  assert.equal(orders[1].displayFinancialStatus, 'PENDING');
});

test('card: signed callback marks the order paid once, with TXID note', async () => {
  const cb = data(1).card.callback;
  const r = await callback(cb, 'value_coin=48.10&coin=polygon_usdc&txid_in=0xin&txid_out=0xpayout123&address_in=x&value_forwarded_coin=48.10');
  assert.equal(r.status, 200);
  assert.equal(orders[1].displayFinancialStatus, 'PAID');
  assert.match(orders[1].note, /Payout TXID: 0xpayout123/);
  assert.ok(orders[1].tags.includes('paygate-paid'));
  await callback(cb, 'value_coin=48.10&coin=polygon_usdc&txid_out=0xpayout123');
  assert.equal(orders[1].paid, 1, 'not marked paid twice');
  assert.equal((await (await get('/button?o=1&c=CONF1')).json()).show, false);
});

test('card: payout below 60% is not marked paid', async () => {
  await get('/pay?o=3&c=CONF3');
  await callback(data(3).card.callback, 'value_coin=20&coin=polygon_usdc&txid_out=0xlow');
  assert.equal(orders[3].displayFinancialStatus, 'PENDING');
  assert.ok(orders[3].tags.includes('paygate-underpaid'));
});

test('card: EUR order converts to USD for the minimum check', async () => {
  const r = await get('/pay?o=5&c=CONF5');
  assert.match(r.headers.get('location'), /&amount=45&.*&currency=EUR&/);
  assert.equal(data(5).card.expected_usd, 52.5);
});

test('crypto: coin choice, QR page, paid callback and status', async () => {
  let r = await get('/pay?o=2&c=CONF2');
  const chooser = await r.text();
  assert.equal((chooser.match(/class="coin"/g) || []).length, 2);
  // no logo in the coin list -> a letter badge, never a broken image
  assert.ok(chooser.includes('<span class="badge">B</span>') && !/<img src=""/.test(chooser));
  r = await get('/pay?o=2&c=CONF2&coin=btc');
  const html = await r.text();
  assert.ok(html.includes('bc1qpayinaddress') && html.includes('0.00049'));
  assert.equal((await (await get('/status?o=2&c=CONF2')).json()).paid, false);
  r = await callback(data(2).crypto.callback, 'value_coin=0.00049&coin=btc&txid_in=abc123&txid_out=def456&address_in=x');
  assert.equal(r.status, 200);
  assert.equal(orders[2].displayFinancialStatus, 'PAID');
  assert.match(orders[2].note, /customer sent 0.00049 BTC .* TXID: abc123 · Payout TXID: def456/);
  const st = await (await get('/status?o=2&c=CONF2')).json();
  assert.equal(st.paid, true); assert.ok(st.status_url);
});

test('crypto: underpayment keeps the order pending', async () => {
  await get('/pay?o=6&c=CONF6&coin=polygon_usdc');
  await callback(data(6).crypto.callback, 'value_coin=0.0001&coin=btc&txid_in=low');
  assert.equal(orders[6].displayFinancialStatus, 'PENDING');
  assert.equal((await (await get('/status?o=6&c=CONF6')).json()).underpaid, true);
});

test('setup check is all green', async () => {
  const t = await (await get('/check')).text();
  assert.ok(!t.includes('❌'), t.replace(/<[^>]+>/g, ' ').slice(0, 500));
});
