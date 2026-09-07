// Deterministic test for the spike auto-kill guard (fake fetch, no network).
import { detectAndKill } from '../lib/guard.js';

let pass = 0, fail = 0;
const ok = (n, c) => { c ? pass++ : fail++; console.log(`  ${c ? '✅' : '❌'} ${n}`); };

// Capture PATCH calls
let patched = [];
function fakeFetch(returnRows = [{ id: 1 }]) {
  return async (url, opts) => {
    patched.push({ url, method: opts?.method, body: opts?.body });
    return { ok: true, json: async () => returnRows, text: async () => '' };
  };
}

const base = 'https://db.example', key = 'sb_secret_x';

// 1: source over threshold (perHour 400 × 1h = 400) → alert + killed, correct site_key
patched = []; globalThis.fetch = fakeFetch([{ id: 1 }]);
{
  const alerts = await detectAndKill({
    base, key, hours: 1, perHourThreshold: 400, autokill: true,
    byApiSource: [
      { api: 'vision', source: 'offmarketdeck', calls: 5000 },
      { api: 'geocoding', source: 'offmarketdeck', calls: 800 },
      { api: 'vision', source: 'bbrh', calls: 10 }, // under threshold
    ],
  });
  ok('offmarketdeck flagged, bbrh not', alerts.length === 1 && alerts[0].source === 'offmarketdeck');
  ok('offmarketdeck killed', alerts[0]?.killed === true);
  ok('PATCH targeted site_key=offmarketdeck', patched.some((p) => p.url.includes('site_key=eq.offmarketdeck') && p.method === 'PATCH'));
  ok('PATCH set mode=disabled', patched.some((p) => (p.body || '').includes('"mode":"disabled"')));
}

// 2: moss usage source maps to schedule site_key 'mosshomesolutions'
patched = []; globalThis.fetch = fakeFetch([{ id: 2 }]);
{
  const alerts = await detectAndKill({
    base, key, hours: 1, perHourThreshold: 400, autokill: true,
    byApiSource: [{ api: 'vision', source: 'moss', calls: 999 }],
  });
  ok('moss → site_key mosshomesolutions', patched.some((p) => p.url.includes('site_key=eq.mosshomesolutions')));
  ok('moss alert reports siteKey', alerts[0]?.siteKey === 'mosshomesolutions');
}

// 3: non-scraper source (import) ignored entirely
patched = []; globalThis.fetch = fakeFetch();
{
  const alerts = await detectAndKill({
    base, key, hours: 1, perHourThreshold: 400, autokill: true,
    byApiSource: [{ api: 'vision', source: 'import', calls: 99999 }],
  });
  ok('non-scraper source ignored (no alert)', alerts.length === 0);
  ok('non-scraper source → no PATCH', patched.length === 0);
}

// 4: autokill=false (dry-run) → alert but NO write
patched = []; globalThis.fetch = fakeFetch();
{
  const alerts = await detectAndKill({
    base, key, hours: 1, perHourThreshold: 400, autokill: false,
    byApiSource: [{ api: 'vision', source: 'sevenminutes', calls: 5000 }],
  });
  ok('dry-run still flags the spike', alerts.length === 1 && alerts[0].source === 'sevenminutes');
  ok('dry-run performs NO write', patched.length === 0 && alerts[0].killed === false);
}

// 5: threshold scales with window (400/h × 4h = 1600) → 1500 does NOT trip
patched = []; globalThis.fetch = fakeFetch();
{
  const alerts = await detectAndKill({
    base, key, hours: 4, perHourThreshold: 400, autokill: true,
    byApiSource: [{ api: 'vision', source: 'rfphomes', calls: 1500 }],
  });
  ok('1500 in 4h < 1600 threshold → no alert', alerts.length === 0);
}

console.log(`\n${fail === 0 ? '✅ ALL PASS' : '❌ FAIL'} — ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
