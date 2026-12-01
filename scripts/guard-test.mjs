// Deterministic test for the app-aware spike auto-kill guard (fake fetch, no network).
import { detectAndKill } from '../lib/guard.js';

let pass = 0, fail = 0;
const ok = (n, c) => { c ? pass++ : fail++; console.log(`  ${c ? '✅' : '❌'} ${n}`); };

let patched = [];
function fakeFetch(returnRows = [{ id: 1 }]) {
  return async (url, opts) => {
    patched.push({ url, method: opts?.method, body: opts?.body });
    return { ok: true, json: async () => returnRows, text: async () => '' };
  };
}
const base = 'https://db.example', key = 'sb_secret_x';

// 1: DeelMap website scraper over threshold → killed via website_scrape_schedules
patched = []; globalThis.fetch = fakeFetch([{ id: 1 }]);
{
  const a = await detectAndKill({ app: 'DeelMap', base, key, hours: 1, perHourThreshold: 400, autokill: true,
    byApiSource: [{ api: 'vision', source: 'offmarketdeck', calls: 5000 }, { api: 'vision', source: 'bbrh', calls: 10 }] });
  ok('DeelMap offmarketdeck flagged (bbrh under threshold ignored)', a.length === 1 && a[0].source === 'offmarketdeck');
  ok('offmarketdeck killed via schedule', a[0]?.killed === true && a[0]?.mode === 'schedule');
  ok('PATCH → website_scrape_schedules site_key=offmarketdeck mode=disabled',
    patched.some((p) => p.method === 'PATCH' && p.url.includes('website_scrape_schedules') && p.url.includes('site_key=eq.offmarketdeck') && (p.body || '').includes('"mode":"disabled"')));
}

// 2: moss usage source → schedule site_key 'mosshomesolutions'
patched = []; globalThis.fetch = fakeFetch([{ id: 2 }]);
{
  await detectAndKill({ app: 'DeelMap', base, key, hours: 1, perHourThreshold: 400, autokill: true,
    byApiSource: [{ api: 'vision', source: 'moss', calls: 999 }] });
  ok('moss → site_key=mosshomesolutions', patched.some((p) => p.url.includes('site_key=eq.mosshomesolutions')));
}

// 3: reiamerica → now killed via website_scrape_schedules control row (site_key=reiamerica)
patched = []; globalThis.fetch = fakeFetch([{ id: 3 }]);
{
  const a = await detectAndKill({ app: 'DeelMap', base, key, hours: 1, perHourThreshold: 400, autokill: true,
    byApiSource: [{ api: 'vision', source: 'reiamerica', calls: 9999 }] });
  ok('reiamerica killed via schedule', a[0]?.killed === true && a[0]?.mode === 'schedule');
  ok('PATCH → site_key=eq.reiamerica mode=disabled',
    patched.some((p) => p.method === 'PATCH' && p.url.includes('website_scrape_schedules') && p.url.includes('site_key=eq.reiamerica') && (p.body || '').includes('"mode":"disabled"')));
}

// 4: DeelMap non-scraper source (import) ignored entirely
patched = []; globalThis.fetch = fakeFetch();
{
  const a = await detectAndKill({ app: 'DeelMap', base, key, hours: 1, perHourThreshold: 400, autokill: true,
    byApiSource: [{ api: 'vision', source: 'import', calls: 99999 }] });
  ok('DeelMap non-scraper source ignored', a.length === 0 && patched.length === 0);
}

// 5: Casa Libre source over threshold → PAUSED until the next daily run (config.cost_guard.until), never switched off
patched = []; globalThis.fetch = fakeFetch([{ id: 5 }]);
{
  const a = await detectAndKill({ app: 'Casa Libre', base, key, hours: 1, perHourThreshold: 400, autokill: true,
    byApiSource: [{ api: 'vision', source: 'remax', calls: 5000 }] });
  ok('Casa Libre remax killed via source flag', a[0]?.killed === true && a[0]?.mode === 'source-flag');
  ok('PATCH → scrape_sources key=remax config.cost_guard.until (paused, not switched off)',
    patched.some((p) => p.method === 'PATCH' && p.url.includes('scrape_sources') && p.url.includes('key=eq.remax') && (p.body || '').includes('"cost_guard"') && (p.body || '').includes('"until"') && !(p.body || '').includes('cron_enabled')));
}

// 6: dry-run (autokill=false) → alert but NO write, either app
patched = []; globalThis.fetch = fakeFetch();
{
  const a1 = await detectAndKill({ app: 'DeelMap', base, key, hours: 1, perHourThreshold: 400, autokill: false, byApiSource: [{ api: 'vision', source: 'sevenminutes', calls: 5000 }] });
  const a2 = await detectAndKill({ app: 'Casa Libre', base, key, hours: 1, perHourThreshold: 400, autokill: false, byApiSource: [{ api: 'vision', source: 'habitamia', calls: 5000 }] });
  ok('dry-run flags both apps but writes nothing', a1.length === 1 && a2.length === 1 && patched.length === 0 && a1[0].killed === false && a2[0].killed === false);
}

// 7: threshold scales with window (400/h × 4h = 1600) → 1500 does NOT trip
patched = []; globalThis.fetch = fakeFetch();
{
  const a = await detectAndKill({ app: 'Casa Libre', base, key, hours: 4, perHourThreshold: 400, autokill: true, byApiSource: [{ api: 'vision', source: 'tulugar', calls: 1500 }] });
  ok('1500 in 4h < 1600 threshold → no alert', a.length === 0);
}

console.log(`\n${fail === 0 ? '✅ ALL PASS' : '❌ FAIL'} — ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
