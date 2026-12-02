const target = process.env.TARGET || 'http://localhost:3100';
const rps = Number(process.env.LOAD_RPS || 20);
const seconds = Number(process.env.LOAD_SECONDS || 60);
let sent = 0, errors = 0, inflight = 0;

function fire() {
  sent++; inflight++;
  // Mostly checkouts, some cart reads.
  const req = Math.random() < 0.5
    ? fetch(`${target}/checkout`, { method: 'POST' })
    : fetch(`${target}/cart`);
  req.then((r) => { if (!r.ok) errors++; }).catch(() => errors++).finally(() => inflight--);
}

const timer = setInterval(fire, 1000 / rps);
setTimeout(() => {
  clearInterval(timer);
  const wait = setInterval(() => {
    if (inflight > 0) return;
    clearInterval(wait);
    console.log(`load: sent ${sent} requests in ${seconds}s (${rps}/s) to ${target}, ${errors} errors`);
  }, 50);
}, seconds * 1000);
