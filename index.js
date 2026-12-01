// Hourly (configurable) Google API usage monitor for DeelMap + Casa Libre.
//
// Reads the `api_usage_log` table from BOTH AiroBase projects for the last N
// hours, aggregates calls by api × source, prints the report, and — if a
// recipient email is configured — emails it via Resend.
//
//   API_USAGE_WINDOW_HOURS = N   → run every N hours, report the previous N hours
//   API_USAGE_NOTIFY_EMAIL       → recipient; if empty, NOTHING is emailed (console only)
//
// Run:  node index.js            (loop forever, fire every N hours)
//       node index.js --once     (one run then exit — for an external cron)
//       node index.js --once --dry-run   (build + print, never send)

import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { readUsage } from './lib/usageDb.js';
import { buildReport } from './lib/report.js';
import { detectAndKill } from './lib/guard.js';

// --- minimal .env loader (no dependency) ---
function loadDotEnv() {
  try {
    const txt = readFileSync(new URL('./.env', import.meta.url), 'utf8');
    for (const line of txt.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
      if (!m) continue;
      const k = m[1];
      let v = m[2].replace(/^["']|["']$/g, '');
      if (process.env[k] === undefined) process.env[k] = v;
    }
  } catch { /* no .env file — rely on real env vars */ }
}
loadDotEnv();

const env = process.env;
const argv = process.argv.slice(2);
const ONCE = argv.includes('--once');
const DRY = argv.includes('--dry-run');

const HOURS = Math.min(Math.max(parseFloat(env.API_USAGE_WINDOW_HOURS || '1') || 1, 0.1), 168);
const TO = (env.API_USAGE_NOTIFY_EMAIL || '').trim();
const FROM = env.API_USAGE_EMAIL_FROM || 'API Usage Monitor <notifications@deelmap.com>';

// Cost-spike auto-kill: if a DeelMap scraper source exceeds this many billable
// calls per hour (scaled by the window), disable its schedule. Default ON; a
// --dry-run never writes. Tune the threshold or set API_USAGE_AUTOKILL=false.
const SPIKE_PER_HOUR = Math.max(1, parseFloat(env.API_USAGE_SPIKE_CALLS_PER_HOUR || '400') || 400);   // DeelMap (unchanged)
// Casa Libre has its own limit (2026-12-01: 3000/hour, matching the admin's in-run cost limit).
const CL_SPIKE_PER_HOUR = Math.max(1, parseFloat(env.CASALIBRE_SPIKE_CALLS_PER_HOUR || '3000') || 3000);
const AUTOKILL = env.API_USAGE_AUTOKILL !== 'false';

// Casa Libre has one DB per country (2026-12-01): each country's scrapers log their usage in
// their own DB, and a spike is switched off in that same DB. CASALIBRE_AIROBASE_URL/KEY = Paraguay
// (as before); CASALIBRE_<BO|UY|VE|SV>_AIROBASE_URL/KEY add the other countries when set.
const CL_COUNTRIES = ['BO', 'UY', 'VE', 'SV'];
const APPS = [
  { name: 'DeelMap', app: 'DeelMap', base: env.DEELMAP_AIROBASE_URL, key: env.DEELMAP_AIROBASE_KEY },
  { name: 'Casa Libre', app: 'Casa Libre', base: env.CASALIBRE_AIROBASE_URL, key: env.CASALIBRE_AIROBASE_KEY },
  ...CL_COUNTRIES.map((cc) => ({ name: `Casa Libre ${cc}`, app: 'Casa Libre', base: env[`CASALIBRE_${cc}_AIROBASE_URL`], key: env[`CASALIBRE_${cc}_AIROBASE_KEY`] })),
].filter((a) => a.base && a.key);

let lastRun = null; // last report summary, surfaced on the health endpoint

async function runOnce() {
  if (!APPS.length) { console.error('[monitor] No DBs configured. Set DEELMAP_AIROBASE_URL/KEY and/or CASALIBRE_AIROBASE_URL/KEY.'); return; }

  const apps = [];
  for (const a of APPS) {
    try {
      apps.push({ name: a.name, data: await readUsage({ base: a.base, key: a.key, hours: HOURS }) });
    } catch (e) {
      console.error(`[monitor] ${a.name} read failed:`, e.message);
      apps.push({ name: a.name, data: { error: String(e.message), total: 0, byApiSource: [], totalsByApi: {} } });
    }
  }

  // Cost-spike detection + auto-kill across BOTH apps (DeelMap + Casa Libre).
  // A --dry-run detects and reports but never disables anything.
  let alerts = [];
  for (const a of APPS) {
    const d = apps.find((x) => x.name === a.name)?.data;
    if (!d || d.error || !Array.isArray(d.byApiSource)) continue;
    try {
      const found = await detectAndKill({
        app: a.app || a.name,
        base: a.base,
        key: a.key,
        byApiSource: d.byApiSource,
        perHourThreshold: (a.app || a.name) === 'Casa Libre' ? CL_SPIKE_PER_HOUR : SPIKE_PER_HOUR,
        hours: HOURS,
        autokill: AUTOKILL && !DRY,
      });
      alerts.push(...found.map((f) => ({ ...f, app: a.name })));
    } catch (e) {
      console.error(`[monitor] spike guard failed for ${a.name} (non-blocking):`, e.message);
    }
  }
  if (alerts.length) console.error(`[monitor] COST SPIKE — ${alerts.map((a) => `${a.app}:${a.source}=${a.calls}${a.killed ? '(killed)' : a.killable ? '' : '(alert)'}`).join(', ')}`);

  const report = buildReport({ apps, hours: HOURS, generatedAt: new Date().toISOString(), alerts });
  lastRun = { at: new Date().toISOString(), windowHours: HOURS, totalCalls: report.grandTotal, subject: report.subject, alerts };
  console.log('\n' + report.text);

  if (!TO) { console.log('[monitor] API_USAGE_NOTIFY_EMAIL not set → email skipped (console only).'); return; }
  if (DRY) { console.log(`[monitor] --dry-run → would email ${TO}: "${report.subject}"`); return; }
  if (!env.RESEND_API_KEY) { console.error('[monitor] RESEND_API_KEY missing → cannot send email.'); return; }

  try {
    const { sendEmail } = await import('./lib/email.js');
    await sendEmail({ apiKey: env.RESEND_API_KEY, from: FROM, to: TO, subject: report.subject, html: report.html, text: report.text });
    console.log(`[monitor] emailed ${TO}: "${report.subject}"`);
  } catch (e) {
    console.error('[monitor] email send failed:', e.message);
  }
}

if (ONCE) {
  runOnce().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
} else {
  // Health server — hosting platforms (AiroBase/Railway) wait for a bound port
  // before marking the app "ready". This worker has no web UI, so we expose a
  // minimal status endpoint; the hourly loop runs independently alongside it.
  const PORT = Number(process.env.PORT) || 3000;
  createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      ok: true,
      service: 'api-usage-monitor',
      windowHours: HOURS,
      email: TO || null,
      apps: APPS.map((a) => a.name),
      lastRun,
    }));
  }).listen(PORT, () => console.log(`[monitor] health server listening on :${PORT}`));

  console.log(`[monitor] starting — window=${HOURS}h, email=${TO || '(disabled)'}, apps=${APPS.map((a) => a.name).join('+') || 'none'}`);
  runOnce();
  setInterval(runOnce, HOURS * 3600 * 1000);
}
