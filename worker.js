/**
 * PayGate.to Shopify bridge — Cloudflare Worker
 * https://github.com/paygate-to/shopify-bridge
 *
 * Lets a Shopify store take card payments (hosted PayGate checkout on your own
 * checkout domain) and crypto payments (QR code and pay-in address on this
 * Worker's page) with instant payouts to your own wallet.
 *
 * How it works:
 *   1. The customer chooses one of your manual payment methods ("Pay by card",
 *      "Pay with crypto") and places the order. The order is "Payment pending".
 *   2. The "Pay now" link on the thank-you page / order status page / order
 *      confirmation email opens  https://<this worker>/pay?o=<order id>&c=<confirmation number>
 *   3. The Worker loads the order from Shopify (amount, currency and status come
 *      from Shopify, never from the link) and creates the PayGate payment.
 *   4. PayGate calls back https://<this worker>/callback/... when the payment is
 *      made. The Worker verifies PayGate's RSA signature, checks the amount, marks
 *      the order as paid and adds a note with the payout transaction (TXID).
 *
 * Setup: fill in CONFIG below, then add ONE secret in Cloudflare
 *   Settings › Variables and Secrets › Add › Type: Secret
 *   Name: SHOPIFY_CLIENT_SECRET   Value: the Client secret of your Shopify app
 * Never put the Client secret in this file.
 *
 * Full guide: https://paygate.to/instant-payment-gateway/shopify/
 */

const CONFIG = {
  // Your store's myshopify.com address (Shopify admin › Settings › Domains).
  shop: 'yourstore.myshopify.com',

  // Client ID of the app you created in the Shopify Dev Dashboard (Settings of the app).
  clientId: 'PASTE_CLIENT_ID',

  // Your free dedicated PayGate API endpoint (api-....paygate.to), or your own
  // white-label API domain. The shared api.paygate.to is not accepted.
  apiDomain: 'api-yourshop-1a2b3c4d5e6f7a8b9c0d1e2f.paygate.to',

  card: {
    enabled: true,
    // Must match the name of the manual payment method in Shopify exactly.
    paymentMethodName: 'Pay by card',
    // Your own checkout domain (checkout.yourdomain.com). Required for card payments.
    checkoutDomain: 'checkout.yourdomain.com',
    // Your USDC (Polygon) wallet: card payouts arrive here.
    wallet: '0xYOUR_USDC_POLYGON_WALLET',
    // Lowest share of the order total that still counts as paid (0.60 = 60%),
    // because card providers take their own fees. Same as the WooCommerce plugin.
    tolerance: 0.60,
    // Optional look of the hosted payment page.
    logo: '', background: '', theme: '', button: '',
  },

  crypto: {
    enabled: true,
    paymentMethodName: 'Pay with crypto',
    // Coins you accept and the wallet each payout goes to.
    // Coin ids: btc, xmr (Monero), ltc, doge, eth, trx, xrp, erc20_usdt, erc20_usdc, polygon_usdc,
    // bep20_usdt, trc20_usdt, sol_usdc, base_usdc ... (full list: https://<this worker>/coins)
    coins: {
      btc: 'bc1qYOUR_BITCOIN_WALLET',
      xmr: '4YOUR_MONERO_WALLET',
      polygon_usdc: '0xYOUR_EVM_WALLET',
    },
    tolerance: 0.60,
    // Add the estimated blockchain fee to the amount the customer sends.
    blockchainFees: false,
  },
};

/* ------------------------------------------------------------------------ */
/* Nothing below needs editing.                                              */
/* ------------------------------------------------------------------------ */

const BRIDGE_VERSION = '1.0.1';
const SHOPIFY_API_VERSION = '2026-10';
const METAFIELD_NS = 'paygate';
const METAFIELD_KEY = 'payment';

// PayGate callback signing keys, by X-PayGate-Key-Id. Same key the PayGate plugins ship.
const PAYGATE_KEYS = {
  v1: '-----BEGIN PUBLIC KEY-----MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAsSTZxO5ze2B2QdkfYUuI1KgBKcwuKfYq35ktaJFH0m3EfUQhn+6qgTsYHedF/49uFm6UP20tm3/mhwVfcTIavdfZhBtcQhyRAa4RDvHlrobZ0y/no99uPqOMLwOCgSRE6LPOpz2hOBM0/p1MX9UVNiR7XuWDP+JPWEaI0agBK0hEzaEC1foyHv+QgjrM4Mt/1oXl0PDFbP5hVIg6rc7jq8c4+cyC/iEPWraWnFipBDHA01svSkUoAB8WxlFDwaJ2dh5k1hRlYH2fbZOaGqIhg1Vxb9qrSEEAZh/PxAtK7NkksvxyPa5eRQpCAyO7LJ2xKOuZ8iFJnI4+iJ76IHRRTwIDAQAB-----END PUBLIC KEY-----',
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const cfg = withEnv(env);
    try {
      if (request.method !== 'GET' && request.method !== 'HEAD') return text('Method not allowed', 405);
      switch (url.pathname) {
        case '/': return home(cfg, env);
        case '/check': return await check(cfg, env);
        case '/coins': return await coinsPage(cfg);
        case '/pay': return await pay(url, cfg, env);
        case '/status': return await status(url, cfg, env);
        case '/button': return await button(url, cfg, env);
        case '/callback/card': return await callback(request, url, cfg, env, 'card');
        case '/callback/crypto': return await callback(request, url, cfg, env, 'crypto');
        case '/favicon.ico': return new Response(null, { status: 204 });
        default: return page('Not found', '<p>This page does not exist.</p>', 404);
      }
    } catch (e) {
      console.log('bridge error', url.pathname, e && e.stack || e);
      if (url.pathname.startsWith('/callback/')) return json({ error: 'temporary_error' }, 503); // PayGate retries
      return page('Something went wrong', `<p>We could not load your payment right now. Please try again in a minute.</p><p class="muted">${esc(String(e && e.message || e))}</p>`, 500);
    }
  },
};

// Lets tests (and advanced users) override CONFIG values with environment variables.
function withEnv(env) {
  const c = JSON.parse(JSON.stringify(CONFIG));
  if (env.CONFIG_JSON) {
    const o = JSON.parse(env.CONFIG_JSON);
    deepMerge(c, o);
    if (o.crypto && o.crypto.coins) c.crypto.coins = o.crypto.coins; // a coin list replaces the template's list
  }
  return c;
}
function deepMerge(a, b) { for (const k of Object.keys(b)) { if (b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && a[k] && typeof a[k] === 'object') deepMerge(a[k], b[k]); else a[k] = b[k]; } return a; }

/* ----------------------------- Shopify ---------------------------------- */

let tokenCache = null; // { shop, token, exp }

async function shopifyToken(cfg, env) {
  if (!env.SHOPIFY_CLIENT_SECRET) throw new Error('The SHOPIFY_CLIENT_SECRET secret is not set on this Worker.');
  if (tokenCache && tokenCache.shop === cfg.shop && tokenCache.exp > Date.now() + 60000) return tokenCache.token;
  const r = await fetch(shopBase(cfg, env) + '/admin/oauth/access_token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: cfg.clientId, client_secret: env.SHOPIFY_CLIENT_SECRET }),
  });
  const t = await r.text();
  let d; try { d = JSON.parse(t); } catch { d = null; }
  if (!r.ok || !d || !d.access_token) throw new Error(`Shopify did not give an access token (HTTP ${r.status}). Check the shop address, Client ID, Client secret and that the app is installed on the store.`);
  tokenCache = { shop: cfg.shop, token: d.access_token, exp: Date.now() + (Number(d.expires_in) || 86399) * 1000, scope: d.scope || '' };
  return d.access_token;
}

function shopBase(cfg, env) { return env.SHOPIFY_BASE_URL || ('https://' + cfg.shop); } // SHOPIFY_BASE_URL: tests only

async function gql(cfg, env, query, variables) {
  const token = await shopifyToken(cfg, env);
  const r = await fetch(`${shopBase(cfg, env)}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
    body: JSON.stringify({ query, variables }),
  });
  if (r.status === 401) tokenCache = null;
  const d = await r.json().catch(() => null);
  if (!r.ok || !d) throw new Error(`Shopify API error (HTTP ${r.status})`);
  if (d.errors) throw new Error('Shopify API error: ' + JSON.stringify(d.errors).slice(0, 300));
  return d.data;
}

const ORDER_FIELDS = `id legacyResourceId name confirmationNumber email displayFinancialStatus cancelledAt
  currencyCode presentmentCurrencyCode paymentGatewayNames statusPageUrl note tags
  totalOutstandingSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
  metafield(namespace: "${METAFIELD_NS}", key: "${METAFIELD_KEY}") { value }`;

async function getOrder(cfg, env, id) {
  const d = await gql(cfg, env, `query($id: ID!) { order(id: $id) { ${ORDER_FIELDS} } }`, { id: 'gid://shopify/Order/' + id });
  const o = d.order;
  if (!o) return null;
  o.pg = o.metafield && o.metafield.value ? JSON.parse(o.metafield.value) : {};
  return o;
}

async function saveOrderData(cfg, env, order, data) {
  const d = await gql(cfg, env, `mutation($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { userErrors { field message } } }`,
    { m: [{ ownerId: order.id, namespace: METAFIELD_NS, key: METAFIELD_KEY, type: 'json', value: JSON.stringify(data) }] });
  const errs = d.metafieldsSet.userErrors; if (errs && errs.length) throw new Error('Could not save payment data on the order: ' + errs[0].message);
  order.pg = data;
}

async function addNote(cfg, env, order, line) {
  const stamp = new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  const note = (order.note ? order.note + '\n' : '') + `[${stamp}] ${line}`;
  const d = await gql(cfg, env, `mutation($i: OrderInput!) { orderUpdate(input: $i) { userErrors { field message } } }`, { i: { id: order.id, note } });
  order.note = note;
  const errs = d.orderUpdate.userErrors; if (errs && errs.length) console.log('note error', errs[0].message);
}

async function addTags(cfg, env, order, tags) {
  await gql(cfg, env, `mutation($id: ID!, $t: [String!]!) { tagsAdd(id: $id, tags: $t) { userErrors { message } } }`, { id: order.id, t: tags });
}

async function markPaid(cfg, env, order) {
  const d = await gql(cfg, env, `mutation($i: OrderMarkAsPaidInput!) { orderMarkAsPaid(input: $i) { order { displayFinancialStatus } userErrors { field message } } }`, { i: { id: order.id } });
  const errs = d.orderMarkAsPaid.userErrors; if (errs && errs.length) throw new Error('Shopify refused to mark the order as paid: ' + errs[0].message);
  return d.orderMarkAsPaid.order.displayFinancialStatus;
}

function methodOf(cfg, order) {
  const names = (order.paymentGatewayNames || []).map(n => String(n).trim().toLowerCase());
  if (cfg.card.enabled && names.includes(cfg.card.paymentMethodName.trim().toLowerCase())) return 'card';
  if (cfg.crypto.enabled && names.includes(cfg.crypto.paymentMethodName.trim().toLowerCase())) return 'crypto';
  return '';
}

const isPaid = o => ['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(o.displayFinancialStatus);
const payable = o => !o.cancelledAt && ['PENDING', 'PARTIALLY_PAID', 'AUTHORIZED'].includes(o.displayFinancialStatus);

// Loads the order behind a Pay now link and checks the confirmation number in it.
async function orderFromLink(url, cfg, env) {
  const id = (url.searchParams.get('o') || '').replace(/\D/g, '');
  const c = (url.searchParams.get('c') || '').trim().toUpperCase();
  if (!id || !c) return { err: 'This payment link is incomplete. Please use the link from your order confirmation email or order page.' };
  const order = await getOrder(cfg, env, id);
  if (!order || String(order.confirmationNumber || '').toUpperCase() !== c) return { err: 'We could not find this order. Please use the link from your order confirmation email or order page.' };
  return { order, id };
}

/* ----------------------------- PayGate ---------------------------------- */

function api(cfg, path, args) {
  let u = 'https://' + cfg.apiDomain + '/' + path.replace(/^\//, '');
  if (args) u += '?' + Object.entries(args).map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(String(v))).join('&');
  return u;
}

async function apiJson(cfg, path, args) {
  const r = await fetch(api(cfg, path, args), { headers: { Accept: 'application/json', 'User-Agent': 'PayGate-Shopify-Bridge/' + BRIDGE_VERSION } });
  const t = await r.text();
  try { return JSON.parse(t); } catch { throw new Error(`PayGate API did not answer (${path}, HTTP ${r.status})`); }
}

let coinMapCache = null;
async function coinMap(cfg) {
  if (coinMapCache && coinMapCache.t > Date.now() - 3600e3) return coinMapCache.map;
  const d = await apiJson(cfg, 'crypto/info.php');
  const map = {};
  for (const [top, e] of Object.entries(d || {})) {
    if (!e || typeof e !== 'object') continue;
    if (e.ticker) { map[e.ticker] = { id: e.ticker, label: e.coin || e.ticker.toUpperCase(), logo: e.logo || '', path: e.ticker }; continue; }
    for (const c of Object.values(e)) {
      if (!c || typeof c !== 'object' || !c.ticker) continue;
      const id = top + '_' + c.ticker;
      map[id] = { id, label: (c.coin || c.ticker.toUpperCase()) + ' (' + top.toUpperCase() + ')', logo: c.logo || '', path: top + '/' + c.ticker };
    }
  }
  coinMapCache = { t: Date.now(), map };
  return map;
}

function randomHex(n) { const b = new Uint8Array(n); crypto.getRandomValues(b); return [...b].map(x => x.toString(16).padStart(2, '0')).join(''); }
const num = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : NaN; };

/* ------------------------------ Routes ---------------------------------- */

function home(cfg, env) {
  return page('PayGate payments', `<p>This is the PayGate payment bridge for <b>${esc(cfg.shop)}</b>.</p>
    <p>Customers reach their payment page from the <b>Pay now</b> button on the order page or in the order confirmation email.</p>
    <p class="muted">Store owner: open <a href="/check">/check</a> to test the setup.</p>`);
}

async function check(cfg, env) {
  const rows = [];
  const add = (ok, label, detail) => rows.push(`<tr><td>${ok ? '✅' : '❌'}</td><td><b>${esc(label)}</b><br><span class="muted">${esc(detail || '')}</span></td></tr>`);
  add(/^[a-z0-9-]+\.myshopify\.com$/.test(cfg.shop), 'Shop address', cfg.shop);
  add(!!cfg.clientId && !/PASTE/.test(cfg.clientId), 'Client ID', cfg.clientId && !/PASTE/.test(cfg.clientId) ? 'set' : 'missing in CONFIG');
  add(!!env.SHOPIFY_CLIENT_SECRET, 'Client secret', env.SHOPIFY_CLIENT_SECRET ? 'set as a Secret' : 'add SHOPIFY_CLIENT_SECRET as a Secret in Settings › Variables and Secrets');
  let shopOk = false;
  try {
    const d = await gql(cfg, env, '{ shop { name currencyCode } }');
    const sc = (tokenCache && tokenCache.scope) || '';
    const scopesOk = /\bwrite_orders\b/.test(sc);
    shopOk = true;
    add(true, 'Connected to Shopify', `${d.shop.name} (${d.shop.currencyCode})`);
    add(scopesOk, 'App permissions', scopesOk ? 'read_orders, write_orders' : 'the app needs the read_orders and write_orders scopes; add them, release a new version and approve the update');
  } catch (e) { add(false, 'Connected to Shopify', e.message); }
  const shared = /^(api|checkout)\.paygate\.(to|sbs)$/i.test(cfg.apiDomain) || /paygate\.sbs$/i.test(cfg.apiDomain);
  try {
    if (shared || !cfg.apiDomain) throw new Error('set your own dedicated API endpoint in CONFIG.apiDomain');
    const m = await coinMap(cfg);
    add(Object.keys(m).length > 0, 'PayGate API endpoint', cfg.apiDomain);
  } catch (e) { add(false, 'PayGate API endpoint', e.message); }
  if (cfg.card.enabled) {
    add(/^0x[0-9a-fA-F]{40}$/.test(cfg.card.wallet), 'Card payout wallet (USDC Polygon)', cfg.card.wallet);
    const cd = cfg.card.checkoutDomain || '';
    add(!!cd && !/paygate\.(to|sbs)$/i.test(cd) && !/yourdomain/.test(cd) && cd !== cfg.apiDomain, 'Checkout domain', cd || 'missing');
    add(true, 'Card payment method name', `"${cfg.card.paymentMethodName}" (must match the manual payment method in Shopify)`);
  }
  if (cfg.crypto.enabled) {
    let m = {}; try { m = await coinMap(cfg); } catch {}
    for (const [id, w] of Object.entries(cfg.crypto.coins || {})) add(!!m[id] && !!w && !/YOUR/.test(w), 'Coin ' + id, m[id] ? `${m[id].label} → ${w}` : 'unknown coin id, see /coins');
    add(true, 'Crypto payment method name', `"${cfg.crypto.paymentMethodName}" (must match the manual payment method in Shopify)`);
  }
  return page('Bridge setup check', `<table class="check">${rows.join('')}</table><p class="muted">Bridge ${BRIDGE_VERSION}${shopOk ? '' : ' · fix the red items, save and deploy, then reload this page.'}</p>`);
}

async function coinsPage(cfg) {
  const m = await coinMap(cfg);
  const rows = Object.values(m).map(c => `<tr><td><code>${esc(c.id)}</code></td><td>${esc(c.label)}</td></tr>`).join('');
  return page('Coin ids', `<p>Use these ids in <code>CONFIG.crypto.coins</code>.</p><table class="check">${rows}</table>`);
}

async function pay(url, cfg, env) {
  const { order, id, err } = await orderFromLink(url, cfg, env);
  if (err) return page('Payment link', `<p>${esc(err)}</p>`, 404);
  const method = methodOf(cfg, order);
  if (isPaid(order)) return paidPage(order);
  if (!method) return page('Payment', `<p>Order <b>${esc(order.name)}</b> was not placed with an online payment method of this store.</p>`, 400);
  if (!payable(order)) return page('Payment', `<p>Order <b>${esc(order.name)}</b> can no longer be paid${order.cancelledAt ? ' because it was cancelled' : ''}.</p>`, 400);
  if (method === 'card') return payCard(url, order, id, cfg, env);
  return payCrypto(url, order, id, cfg, env);
}

async function payCard(url, order, id, cfg, env) {
  const c = cfg.card;
  if (!c.checkoutDomain || !c.wallet) throw new Error('Card payments are not set up yet (checkout domain or wallet missing).');
  const total = order.totalOutstandingSet.presentmentMoney.amount;
  const currency = order.totalOutstandingSet.presentmentMoney.currencyCode;
  const email = order.email || '';
  const pg = order.pg.card || {};
  // One payment address per order (and amount). PayGate returns the same address for the same callback.
  if (!(pg.address_in && pg.total === total && pg.currency === currency && pg.wallet === c.wallet)) {
    let expectedUsd;
    if (currency === 'USD') expectedUsd = num(total);
    else {
      const conv = await apiJson(cfg, 'control/convert.php', { value: total, from: currency.toLowerCase() });
      expectedUsd = num(conv && conv.value_coin);
      if (!Number.isFinite(expectedUsd)) return page('Payment', '<p>This store currency is not supported for card payments.</p>', 400);
    }
    const nonce = pg.nonce || randomHex(16);
    const cbUrl = `${url.origin}/callback/card?o=${id}&nonce=${nonce}`;
    const w = await apiJson(cfg, 'control/wallet.php', { address: c.wallet, callback: cbUrl });
    if (!w || !w.address_in) return page('Payment', '<p>The payment could not be created (payout wallet error). Please contact the store.</p>', 502);
    Object.assign(pg, { address_in: w.address_in, polygon_address_in: w.polygon_address_in || '', callback: cbUrl, nonce, total, currency, expected_usd: expectedUsd, tolerance: c.tolerance, wallet: c.wallet, created: new Date().toISOString() });
    await saveOrderData(cfg, env, order, Object.assign({}, order.pg, { card: pg, method: 'card' }));
  }
  // address_in is passed exactly as PayGate returned it.
  let to = `https://${c.checkoutDomain}/pay.php?address=${pg.address_in}&amount=${num(total)}&email=${encodeURIComponent(email)}&currency=${currency}&domain=${encodeURIComponent(c.checkoutDomain)}`;
  for (const k of ['logo', 'background', 'theme', 'button']) if (c[k]) to += `&${k}=${encodeURIComponent(c[k])}`;
  return Response.redirect(to, 302);
}

async function payCrypto(url, order, id, cfg, env) {
  const cc = cfg.crypto;
  const map = await coinMap(cfg);
  const enabled = Object.keys(cc.coins || {}).filter(k => map[k] && cc.coins[k]);
  if (!enabled.length) throw new Error('No coins are set up yet.');
  const total = order.totalOutstandingSet.presentmentMoney.amount;
  const currency = order.totalOutstandingSet.presentmentMoney.currencyCode;
  const pg = order.pg.crypto || {};
  let coin = (url.searchParams.get('coin') || '').toLowerCase();
  const chooseAgain = url.searchParams.has('coin') && !coin; // "Pay with another coin"
  if (!coin && !chooseAgain && pg.coin && pg.total === total) coin = pg.coin;
  if (!coin && enabled.length === 1) coin = enabled[0];
  const linkBase = `/pay?o=${encodeURIComponent(id)}&c=${encodeURIComponent(url.searchParams.get('c'))}`;
  if (!coin || !enabled.includes(coin)) {
    const list = enabled.map(k => `<a class="coin" href="${linkBase}&coin=${encodeURIComponent(k)}">${coinIcon(map[k])}<span>${esc(map[k].label)}</span></a>`).join('');
    return page('Choose how to pay', `<p class="lead">Order <b>${esc(order.name)}</b> · ${esc(money(total, currency))}</p><p>Select the coin you want to pay with:</p><div class="coins">${list}</div>`);
  }
  const coinInfo = map[coin];
  if (!(pg.address_in && pg.coin === coin && pg.total === total && pg.currency === currency && pg.wallet === cc.coins[coin])) {
    const conv = await apiJson(cfg, `crypto/${coinInfo.path}/convert.php`, { value: total, from: currency.toLowerCase() });
    let amount = num(conv && conv.value_coin);
    if (!Number.isFinite(amount)) return page('Payment', '<p>This store currency is not supported for crypto payments.</p>', 400);
    if (cc.blockchainFees) {
      const fees = await apiJson(cfg, `crypto/${coinInfo.path}/fees.php`);
      const feeUsd = num(fees && fees.estimated_cost_currency && fees.estimated_cost_currency.USD);
      if (!Number.isFinite(feeUsd)) throw new Error('Could not get the estimated blockchain fee.');
      const feeConv = await apiJson(cfg, `crypto/${coinInfo.path}/convert.php`, { value: feeUsd, from: 'usd' });
      const feeCoin = num(feeConv && feeConv.value_coin);
      if (!Number.isFinite(feeCoin)) throw new Error('Could not convert the blockchain fee.');
      amount += feeCoin;
    }
    const info = await apiJson(cfg, `crypto/${coinInfo.path}/info.php`);
    const min = num(info && info.minimum);
    if (!Number.isFinite(min)) throw new Error('Could not get the minimum amount for this coin.');
    if (amount < min) return page('Payment', `<p>The order amount is below the minimum for ${esc(coinInfo.label)}. Please <a href="${linkBase}&coin=">choose another coin</a>.</p>`, 400);
    const nonce = pg.nonce || randomHex(16);
    const cbUrl = `${url.origin}/callback/crypto?o=${id}&nonce=${nonce}`;
    const w = await apiJson(cfg, `crypto/${coinInfo.path}/wallet.php`, { address: cc.coins[coin], callback: cbUrl });
    if (!w || !w.address_in) return page('Payment', '<p>The payment could not be created (payout wallet error). Please contact the store.</p>', 502);
    const qr = await apiJson(cfg, `crypto/${coinInfo.path}/qrcode.php`, { address: w.address_in });
    Object.assign(pg, { coin, coin_label: coinInfo.label, address_in: w.address_in, callback: cbUrl, nonce, total, currency, amount_coin: +amount.toFixed(8), tolerance: cc.tolerance, fees: !!cc.blockchainFees, wallet: cc.coins[coin], qr: (qr && qr.qr_code) || '', created: new Date().toISOString() });
    await saveOrderData(cfg, env, order, Object.assign({}, order.pg, { crypto: pg, method: 'crypto' }));
  }
  const statusUrl = `/status?o=${encodeURIComponent(id)}&c=${encodeURIComponent(url.searchParams.get('c'))}`;
  const other = enabled.length > 1 ? `<p class="muted" id="other"><a href="${linkBase}&coin=">Pay with another coin</a></p>` : '';
  return page('Complete your payment', `
    <p class="lead">Order <b>${esc(order.name)}</b> · ${esc(money(total, currency))}</p>
    ${pg.qr ? `<img class="qr" src="data:image/png;base64,${esc(pg.qr)}" alt="QR code">` : ''}
    <p>Send exactly</p>
    <p class="amount"><b>${esc(String(pg.amount_coin))}</b> ${esc(pg.coin_label)} <button class="copy" data-copy="${esc(String(pg.amount_coin))}">Copy</button></p>
    <p>to this address:</p>
    <p class="addr"><code>${esc(pg.address_in)}</code> <button class="copy" data-copy="${esc(pg.address_in)}">Copy</button></p>
    <div id="st" class="wait"><span class="spin"></span> Waiting for payment</div>
    ${other}
    <script>
    document.querySelectorAll('.copy').forEach(b=>b.onclick=()=>{navigator.clipboard.writeText(b.dataset.copy);b.textContent='Copied';setTimeout(()=>b.textContent='Copy',1500)});
    async function poll(){try{const r=await fetch(${JSON.stringify(statusUrl)},{cache:'no-store'});const d=await r.json();
      if(d.paid){const s=document.getElementById('st');s.className='ok';s.innerHTML='Payment received. Thank you!'+(d.status_url?' <a href="'+d.status_url+'">View your order</a>':'');const o=document.getElementById('other');if(o)o.remove();return}
      if(d.underpaid){const s=document.getElementById('st');s.className='bad';s.textContent='We received less than the order amount. Please contact the store.';return}}catch(e){}
      setTimeout(poll,10000)}
    setTimeout(poll,5000);
    </script>`);
}

async function status(url, cfg, env) {
  const { order, err } = await orderFromLink(url, cfg, env);
  if (err) return json({ error: 'not_found' }, 404);
  const paid = isPaid(order);
  return json({ paid, underpaid: !paid && (order.tags || []).includes('paygate-underpaid'), status_url: paid ? order.statusPageUrl : undefined }, 200, { 'Cache-Control': 'no-store' });
}

// Used by the "Pay now" button on the Shopify thank-you and order status pages.
async function button(url, cfg, env) {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };
  const { order, id, err } = await orderFromLink(url, cfg, env);
  if (err) return json({ show: false }, 200, cors);
  const method = methodOf(cfg, order);
  if (!method || isPaid(order) || !payable(order)) return json({ show: false, paid: isPaid(order) }, 200, cors);
  const card = method === 'card';
  return json({
    show: true,
    method,
    heading: 'Complete your payment',
    message: card ? 'Your order is reserved. Pay by card to complete it.' : 'Your order is reserved. Pay with crypto to complete it.',
    label: card ? 'Pay by card now' : 'Pay with crypto now',
    url: `${url.origin}/pay?o=${id}&c=${encodeURIComponent(order.confirmationNumber)}`,
  }, 200, cors);
}

/* ----------------------------- Callback --------------------------------- */

async function callback(request, url, cfg, env, kind) {
  const id = (url.searchParams.get('o') || '').replace(/\D/g, '');
  const nonce = url.searchParams.get('nonce') || '';
  if (!id || !nonce) return json({ error: 'missing_parameters' }, 400);
  const order = await getOrder(cfg, env, id);
  if (!order) return json({ error: 'invalid_order' }, 404);
  const pg = order.pg[kind] || {};
  if (!pg.nonce || pg.nonce !== nonce) return json({ error: 'invalid_nonce' }, 403);

  // PayGate signs the exact URL it requested: the callback URL we registered plus the raw query.
  const sig = await verifySignature(request, pg.callback, env);
  if (!sig.verified) {
    await addNote(cfg, env, order, `PayGate: rejected a payment callback whose signature did not verify (${sig.reason}). The order was not changed.`);
    return json({ error: 'invalid_signature', reason: sig.reason }, 403);
  }
  if (isPaid(order)) return json({ message: 'Order already paid.' });
  if (!payable(order)) return json({ error: 'order_not_eligible' }, 400);

  const p = url.searchParams;
  const valueCoin = num(p.get('value_coin'));
  const coinName = (p.get('coin') || '').toLowerCase();
  const txidIn = p.get('txid_in') || '';
  const txidOut = p.get('txid_out') || '';
  if (!Number.isFinite(valueCoin)) return json({ error: 'missing_value' }, 400);

  if (kind === 'card') {
    // USDC arrives as USD. POL / ETH / BNB payouts are valued with the live coin price.
    let paidUsd = valueCoin;
    if (['polygon_pol', 'eth', 'bep20_bnb'].includes(coinName)) {
      const info = await apiJson(cfg, `crypto/${coinName.replace('_', '/')}/info.php`);
      const price = num(info && info.prices && info.prices.USD);
      if (!Number.isFinite(price)) return json({ error: 'price_unavailable' }, 503); // never value coin units as USD
      paidUsd = valueCoin * price;
    }
    const min = num(pg.expected_usd) * num(pg.tolerance || cfg.card.tolerance);
    if (paidUsd < min) {
      await addNote(cfg, env, order, `PayGate: card payment received but below the accepted minimum (received ${paidUsd.toFixed(2)} USD, minimum ${min.toFixed(2)} USD). The order was NOT marked as paid. Payout TXID: ${txidOut}`);
      await addTags(cfg, env, order, ['paygate-underpaid']);
      return json({ message: 'Payment below the accepted minimum; order not marked as paid.' });
    }
    await markPaid(cfg, env, order);
    await addNote(cfg, env, order, `PayGate: card payment completed. Payout ${valueCoin} ${coinName.toUpperCase() || 'USDC'} sent to your wallet. Payout TXID: ${txidOut}`);
    await addTags(cfg, env, order, ['paygate-paid']);
    return json({ message: 'Order marked as paid.' });
  }

  // Crypto: value the coin actually received in the order currency (PayGate also
  // forwards a wrong coin / wrong network, so the received coin is what counts).
  if (pg.coin && coinName && coinName !== pg.coin) await addNote(cfg, env, order, `PayGate: customer paid ${valueCoin} ${coinName.toUpperCase()} instead of ${pg.coin.toUpperCase()}; checking the value received. TXID: ${txidIn}`);
  const path = (coinName || pg.coin).replace('_', '/');
  const info = await apiJson(cfg, `crypto/${path}/info.php`);
  const cur = pg.currency;
  const price = num(info && info.prices && info.prices[cur]);
  if (!Number.isFinite(price)) return json({ error: 'price_unavailable' }, 503);
  const receivedFiat = valueCoin * price;
  let minFiat = num(pg.total) * num(pg.tolerance || cfg.crypto.tolerance);
  if (pg.fees) {
    const fees = await apiJson(cfg, `crypto/${path}/fees.php`);
    const f = num(fees && fees.estimated_cost_currency && fees.estimated_cost_currency[cur]);
    if (!Number.isFinite(f)) return json({ error: 'fee_unavailable' }, 503);
    minFiat += f;
  }
  if (receivedFiat < minFiat) {
    await addNote(cfg, env, order, `PayGate: received ${valueCoin} ${coinName.toUpperCase()} (~${receivedFiat.toFixed(2)} ${cur}), required minimum ${minFiat.toFixed(2)} ${cur}. The order was NOT marked as paid. TXID: ${txidIn}`);
    await addTags(cfg, env, order, ['paygate-underpaid']);
    return json({ message: 'Payment below the accepted minimum; order not marked as paid.' });
  }
  await markPaid(cfg, env, order);
  await addNote(cfg, env, order, `PayGate: customer sent ${valueCoin} ${coinName.toUpperCase()} (~${receivedFiat.toFixed(2)} ${cur}). TXID: ${txidIn}${txidOut ? ` · Payout TXID: ${txidOut}` : ''}`);
  await addTags(cfg, env, order, ['paygate-paid']);
  return json({ message: 'Payment confirmed and order marked as paid.' });
}

async function verifySignature(request, registeredCallback, env) {
  const b64 = (request.headers.get('X-PayGate-Signature') || '').trim();
  if (!b64) return { verified: false, reason: 'signature_absent' };
  const keyId = (request.headers.get('X-PayGate-Key-Id') || 'v1').trim();
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(keyId)) return { verified: false, reason: 'unknown_key_id' };
  const extra = env.PAYGATE_EXTRA_KEYS ? JSON.parse(env.PAYGATE_EXTRA_KEYS) : {}; // tests only
  const pem = PAYGATE_KEYS[keyId] || extra[keyId];
  if (!pem) return { verified: false, reason: 'unknown_key_id' };
  if (!registeredCallback) return { verified: false, reason: 'no_registered_callback' };
  let sigBytes;
  try { sigBytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0)); } catch { return { verified: false, reason: 'signature_not_base64' }; }
  const base = registeredCallback.split('#')[0].split('?')[0];
  const raw = request.url.includes('?') ? request.url.slice(request.url.indexOf('?') + 1).split('#')[0] : '';
  const signed = raw ? base + '?' + raw : base;
  const der = Uint8Array.from(atob(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('spki', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  // The runtime serialises a raw ' in the query as %27; also try the form PayGate sent.
  const candidates = signed.includes('%27') ? [signed, signed.replace(/%27/g, "'")] : [signed];
  for (const s of candidates) {
    if (await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sigBytes, new TextEncoder().encode(s))) return { verified: true };
  }
  return { verified: false, reason: 'signature_mismatch' };
}

/* ------------------------------ Pages ----------------------------------- */

// Coin logo, or a letter badge when there is no logo or it fails to load.
function coinIcon(c) {
  const letter = esc((c.label || c.id).trim().charAt(0).toUpperCase());
  if (!c.logo || !/^https:\/\//.test(c.logo)) return `<span class="badge">${letter}</span>`;
  return `<img src="${esc(c.logo)}" alt="" width="28" height="28" referrerpolicy="no-referrer" onerror="this.hidden=true;this.nextElementSibling.hidden=false"><span class="badge" hidden>${letter}</span>`;
}

function paidPage(order) {
  return page('Payment received', `<p class="ok">Order <b>${esc(order.name)}</b> is paid. Thank you!</p>${order.statusPageUrl ? `<p><a class="btn" href="${esc(order.statusPageUrl)}">View your order</a></p>` : ''}`);
}

function money(amount, cur) {
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur }).format(num(amount)); } catch { return amount + ' ' + cur; }
}

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const text = (t, s = 200) => new Response(t, { status: s, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
const json = (d, s = 200, h = {}) => new Response(JSON.stringify(d), { status: s, headers: Object.assign({ 'Content-Type': 'application/json' }, h) });

function page(title, body, statusCode = 200) {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(title)}</title><style>
:root{--fg:#1a1a1a;--muted:#6b6b6b;--line:#e3e3e3;--bg:#f6f6f7;--card:#fff;--accent:#1a1a1a;--ok:#0a7d3e;--bad:#b42318}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
main{max-width:520px;margin:40px auto;padding:0 16px}.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:28px 24px;text-align:center}
h1{font-size:22px;margin:0 0 12px}.lead{font-size:17px}.muted{color:var(--muted);font-size:14px}a{color:inherit}
.qr{width:220px;height:220px;image-rendering:pixelated;margin:8px auto;display:block}.amount{font-size:20px}.addr code{word-break:break-all;overflow-wrap:anywhere;font-size:15px}
.copy{border:1px solid var(--line);background:#fff;border-radius:6px;padding:2px 8px;font-size:13px;cursor:pointer;vertical-align:middle}
.coins{display:grid;gap:10px;margin-top:12px}.coin{display:flex;align-items:center;gap:12px;padding:12px 14px;border:1px solid var(--line);border-radius:10px;text-decoration:none;text-align:left;background:#fff}
.coin:hover{border-color:var(--fg)}.coin img{width:28px;height:28px;flex:none}.badge{width:28px;height:28px;border-radius:50%;background:#e9eaec;color:#45484d;font-weight:700;font-size:14px;display:inline-flex;align-items:center;justify-content:center;flex:none}.badge[hidden],img[hidden]{display:none}
.wait,.ok,.bad{margin:18px 0 6px;padding:12px;border-radius:8px}.wait{background:#f1f1f1}.ok{background:#e7f6ec;color:var(--ok)}.bad{background:#fdecea;color:var(--bad)}
.spin{display:inline-block;width:12px;height:12px;border:2px solid #999;border-top-color:transparent;border-radius:50%;animation:s 1s linear infinite;vertical-align:-1px;margin-right:6px}@keyframes s{to{transform:rotate(360deg)}}
.btn{display:inline-block;background:var(--accent);color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none}
table.check{width:100%;border-collapse:collapse;text-align:left;table-layout:fixed}table.check td:first-child{width:32px}table.check td{overflow-wrap:anywhere}table.check td{padding:8px 6px;border-top:1px solid var(--line);vertical-align:top}
</style></head><body><main><div class="card"><h1>${esc(title)}</h1>${body}</div><p class="muted" style="text-align:center">Secure payment</p></main></body></html>`,
    { status: statusCode, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } });
}
