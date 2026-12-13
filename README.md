# PayGate.to Shopify bridge

Accept **card payments** (Visa, Mastercard, Apple Pay, Google Pay) and **crypto payments** (Bitcoin, Monero (XMR), USDT, USDC and more) on your Shopify store, with **instant payouts to your own wallet**. No sign-up, no KYC, no server: the bridge is a free Cloudflare Worker that you own.

- Your customers choose **Pay by card** or **Pay with crypto** at checkout.
- They press **Pay by card now** / **Pay with crypto now** on the thank-you page, on their order page, or in their order confirmation email.
- When the payment is made, PayGate sends the payout to your wallet and the bridge marks the Shopify order as **Paid**, with a note that has the payout transaction (TXID).

**Full guide with screenshots:** https://paygate.to/instant-payment-gateway/shopify/

## What is in this repository

| Path | What it is |
| --- | --- |
| `worker.js` | The bridge. One file you paste into a Cloudflare Worker. Settings are at the top. |
| `shopify-app/` | Optional: the **Pay now** button for the thank-you and order status pages (a Shopify checkout UI extension). |
| `email/order-confirmation-snippet.liquid` | The **Pay now** link for your order confirmation email. |

## Setup in short

1. **Shopify app** (Dev Dashboard, about 5 minutes): create an app with the `read_orders` and `write_orders` scopes, release it and install it on your store. Copy its **Client ID** and **Client secret**.
2. **Cloudflare Worker**: create a Worker, paste `worker.js`, fill in `CONFIG` (store address, Client ID, your dedicated PayGate API endpoint, checkout domain, wallets), deploy. Then add the secret `SHOPIFY_CLIENT_SECRET` in *Settings › Variables and Secrets*. Open `https://<your worker>/check`: every line should be green.
3. **Shopify payment methods**: *Settings › Payments › Manual payment methods › Create custom payment method*. Name them exactly as in `CONFIG` (default: `Pay by card`, `Pay with crypto`).
4. **Pay now link in the confirmation email**: paste `email/order-confirmation-snippet.liquid` into *Settings › Notifications › Order confirmation*.
5. **Pay now button on the thank-you page (optional)**: deploy `shopify-app/` with the Shopify CLI and add the block in the checkout editor.

You need your free **dedicated API endpoint** and your own **checkout domain** (for card payments) from the [white-label API and custom domain guide](https://paygate.to/white-label-api-custom-domain-guide/). The shared `api.paygate.to` and `checkout.paygate.to` are not accepted.

## Deploy from the command line (optional)

Instead of pasting `worker.js` in the Cloudflare dashboard:

```
npx wrangler deploy
npx wrangler secret put SHOPIFY_CLIENT_SECRET
```

## Tests

```
npm install
npm test
```

The tests run `worker.js` in Miniflare (Cloudflare's local Workers runtime) against a simulated Shopify and PayGate API with signed callbacks, and check every Shopify Admin GraphQL query against Shopify's published 2026-10 schema.

## Security

- The amount, currency and status always come from Shopify. The Pay now link only carries the order id and Shopify's confirmation number.
- Every PayGate callback is verified with PayGate's RSA signature (SHA-256) over the exact URL PayGate called, plus a per-order secret. Unsigned or altered callbacks are rejected and noted on the order.
- `address_in` is passed to the payment page exactly as PayGate returned it.
- The Shopify Client secret is a Cloudflare **Secret**, never in the code. It is only used to get a 24-hour access token from Shopify.
- No database: the payment data is saved on the Shopify order (metafield `paygate.payment`).

## Payment rules (same as the PayGate WooCommerce plugins)

- **Card:** the payout is valued in USD (USDC; POL, ETH and BNB payouts at the live price). The order is marked as paid when the payout is at least `card.tolerance` of the order total (default 60%, because card providers take their own fees).
- **Crypto:** the coin actually received is valued in the order currency at the live price (a wrong coin or network sent by the customer is still forwarded and valued). The order is marked as paid when it is at least `crypto.tolerance` of the total (plus the blockchain fee if `blockchainFees` is on).
- Below the minimum, the order stays *Payment pending*, gets the tag `paygate-underpaid` and a note with the amounts and TXID.
- Paid orders get the tag `paygate-paid`.

## Pages of the bridge

| Address | What it does |
| --- | --- |
| `/check` | Setup check for the store owner (green ticks). |
| `/coins` | All coin ids you can use in `CONFIG.crypto.coins`. |
| `/pay?o=<order id>&c=<confirmation number>` | The customer's payment page (card: redirect to your checkout domain; crypto: coin choice and QR code). |
| `/status`, `/button` | Used by the payment page and the Pay now button. |
| `/callback/card`, `/callback/crypto` | PayGate payment callbacks (signed). |

## License

MIT
