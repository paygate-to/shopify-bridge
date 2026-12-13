# Changelog

## 1.0.1 (2026-12-13)

- Monero (XMR) added to the example coin list in the settings.
- Coins without a logo now show a letter badge, so the coin chooser never shows a broken image.
- Long wallet addresses (such as Monero) wrap on the setup check and payment pages.
- A coin list set with `CONFIG_JSON` now replaces the example list instead of adding to it.

## 1.0.0 (2026-12-13)

- First release: PayGate.to card and crypto payments for Shopify as a Cloudflare Worker.
- Card: hosted payment page on your own checkout domain, instant USDC (Polygon) payouts.
- Crypto: coin choice and QR payment page on the bridge, instant payouts to your wallets.
- Signed PayGate callbacks (RSA SHA-256), amount checks like the WooCommerce plugins, order marked as paid with a TXID note and the `paygate-paid` tag.
- Pay now button for the thank-you and order status pages (Shopify checkout UI extension, API 2026-10).
- Pay now link snippet for the Order confirmation email.
- Shopify Admin GraphQL API 2026-10, client credentials grant.
