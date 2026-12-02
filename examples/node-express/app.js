const express = require('express');
const { trace, SpanKind } = require('@opentelemetry/api');

const tracer = trace.getTracer('shop');
const BUG = process.env.BUG === '1';
const sleep = (min, max = min) => new Promise((r) => setTimeout(r, min + Math.random() * (max - min)));

// Simulated downstream call, recorded as a manual client span.
async function call(name, attrs, min, max) {
  await tracer.startActiveSpan(name, { kind: SpanKind.CLIENT, attributes: attrs }, async (span) => {
    try { await sleep(min, max); } finally { span.end(); }
  });
}
const selectCarts = () =>
  call('SELECT carts', { 'db.system.name': 'postgresql', 'db.operation.name': 'SELECT', 'db.query.text': 'SELECT * FROM carts WHERE id = $1' }, 30, 50);

const app = express();

app.get('/cart', async (req, res) => {
  await selectCarts();
  res.json({ items: 2 });
});

app.post('/checkout', async (req, res) => {
  // Feature flag evaluation, as an event on the active server span.
  trace.getActiveSpan()?.addEvent('feature_flag.evaluation', {
    'feature_flag.key': 'new_cart_cache',
    'feature_flag.result.variant': BUG ? 'on' : 'off',
  });
  if (BUG) {
    // The "new cart cache" times out, then the code falls back to an N+1.
    await call('redis GET cart', { 'db.system.name': 'redis', 'db.operation.name': 'GET' }, 250, 400);
    for (let i = 0; i < 5; i++) await selectCarts();
  } else {
    await selectCarts();
  }
  await call('POST payments', { 'peer.service': 'payments' }, 40);
  res.json({ ok: true });
});

const port = Number(process.env.PORT || 3100);
app.listen(port, () => console.log(`shop ${process.env.SERVICE_VERSION || '0.0.0'}${BUG ? ' (BUG=1)' : ''} listening on :${port}`));
