import '@shopify/ui-extensions/preact';
import {render} from 'preact';
import {useEffect, useState} from 'preact/hooks';

// "Pay by card now" / "Pay with crypto now" on the order status page (customer accounts).
// Asks your PayGate bridge whether this order still needs paying, and how.
export default async () => {
  render(<PayNow />, document.body);
};

function PayNow() {
  const [info, setInfo] = useState(null);
  const bridge = String(shopify.settings.value.bridge_url || '').trim().replace(/\/+$/, '');
  const order = shopify.order.value;
  const id = String((order && order.id) || '').split('/').pop();
  const number = (order && order.confirmationNumber) || '';

  useEffect(() => {
    if (!/^https:\/\//.test(bridge) || !id || !number) return;
    fetch(`${bridge}/button?o=${encodeURIComponent(id)}&c=${encodeURIComponent(number)}`)
      .then((r) => r.json())
      .then(setInfo)
      .catch(() => setInfo(null));
  }, [bridge, id, number]);

  if (!info || !info.show) return null;
  return (
    <s-banner heading={info.heading} tone="warning">
      <s-stack gap="base">
        <s-text>{info.message}</s-text>
        <s-button href={info.url} target="_blank" variant="primary">{info.label}</s-button>
      </s-stack>
    </s-banner>
  );
}
