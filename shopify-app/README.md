# Pay now button (optional)

Shows **Pay by card now** or **Pay with crypto now** on the Shopify thank-you page and order status page, only while the order still needs paying.

1. Dev Dashboard › your app › **Settings** › **Access requests** › **Enable network access**.
2. In this folder:

   ```
   npm install
   npx shopify app config link --client-id YOUR_CLIENT_ID
   npx shopify app deploy
   ```

3. Shopify admin › **Settings › Checkout** › **Edit**. On the **Thank you** page add the app block **Pay now button (thank-you page)** and enter your bridge address. Do the same on the **Order status** page. Save.

Built for Shopify checkout UI extensions API `2026-10` (Preact + Polaris web components).
