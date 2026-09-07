// Cost-spike auto-kill, across BOTH apps.
//
// If a watched scraper source's BILLABLE calls (vision + geocoding + places) in
// the window cross the threshold, disable it (mechanism depends on the app) and
// raise a red alert. Only actual scraper sources are watched; non-scraper paths
// (import / manual / frontend) are ignored.
//
// Kill mechanisms:
//  • DeelMap website scrapers → set website_scrape_schedules.mode='disabled'
//    (the scrapers' run-now route + in-run circuit breaker honour it).
//  • DeelMap reiamerica → ALERT ONLY: it has no website_scrape_schedules row, but
//    it is already dedup-guarded and capped by the in-run circuit breaker, so we
//    surface the spike without an auto-disable.
//  • Casa Libre → set scrape_sources.cron_enabled=false (its /api/cron skips
//    sources unless cron_enabled=true AND is_active=true).

const DEELMAP_SITE_KEY = {
  offmarketdeck: 'offmarketdeck',
  sevenminutes: 'sevenminutes',
  reidailydeals: 'reidailydeals',
  bbrh: 'bbrh',
  rfphomes: 'rfphomes',
  rapidfireinvestments: 'rapidfireinvestments',
  moss: 'mosshomesolutions', // usage source 'moss' → schedule site_key 'mosshomesolutions'
  reiamerica: 'reiamerica',  // control row in website_scrape_schedules; its cron + breaker honour mode='disabled'
};
const DEELMAP_ALERT_ONLY = new Set(); // (none — reiamerica now has a real kill switch)
const BILLABLE = new Set(['vision', 'places', 'geocoding']);

async function disableSchedule(base, key, siteKey, reason) {
  const res = await fetch(`${base}/rest/v1/website_scrape_schedules?site_key=eq.${encodeURIComponent(siteKey)}`, {
    method: 'PATCH',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: JSON.stringify({ mode: 'disabled', last_error: reason }),
  });
  if (!res.ok) return { killed: false, error: `HTTP ${res.status} ${(await res.text().catch(() => '')).slice(0, 120)}` };
  const rows = await res.json().catch(() => []);
  return { killed: Array.isArray(rows) && rows.length > 0, error: Array.isArray(rows) && rows.length ? null : 'no matching schedule row' };
}

async function disableSource(base, key, sourceKey) {
  const res = await fetch(`${base}/rest/v1/scrape_sources?key=eq.${encodeURIComponent(sourceKey)}`, {
    method: 'PATCH',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: JSON.stringify({ cron_enabled: false }),
  });
  if (!res.ok) return { killed: false, error: `HTTP ${res.status} ${(await res.text().catch(() => '')).slice(0, 120)}` };
  const rows = await res.json().catch(() => []);
  return { killed: Array.isArray(rows) && rows.length > 0, error: Array.isArray(rows) && rows.length ? null : 'no matching scrape_sources row' };
}

// app: 'DeelMap' | 'Casa Libre'. byApiSource: [{api, source, calls}] from readUsage().
export async function detectAndKill({ app, base, key, byApiSource, perHourThreshold, hours, autokill }) {
  const threshold = Math.max(1, Math.round((Number(perHourThreshold) || 400) * hours));

  const bySource = {};
  for (const r of byApiSource || []) {
    if (!BILLABLE.has(r.api)) continue;
    bySource[r.source] = (bySource[r.source] || 0) + (Number(r.calls) || 0);
  }

  const alerts = [];
  for (const [source, calls] of Object.entries(bySource)) {
    if (calls < threshold) continue;

    // Decide whether this source is watched, and how to kill it.
    let mode; // 'schedule' | 'alert-only' | 'source-flag'
    let siteKey = null;
    if (app === 'DeelMap') {
      if (DEELMAP_SITE_KEY[source]) { mode = 'schedule'; siteKey = DEELMAP_SITE_KEY[source]; }
      else if (DEELMAP_ALERT_ONLY.has(source)) { mode = 'alert-only'; }
      else continue; // import/manual/frontend — not a scraper, ignore
    } else if (app === 'Casa Libre') {
      mode = 'source-flag';
    } else {
      continue;
    }

    const reason = `auto-killed by usage monitor: ${calls} billable calls in ${hours}h (>= ${threshold})`;
    const alert = { app, source, calls, threshold, mode, killable: mode !== 'alert-only', killed: false, error: null };

    if (autokill && mode === 'schedule') {
      Object.assign(alert, await disableSchedule(base, key, siteKey, reason));
    } else if (autokill && mode === 'source-flag') {
      Object.assign(alert, await disableSource(base, key, source));
    } else if (mode === 'alert-only') {
      alert.error = 'no schedule to disable (guarded by dedup + circuit breaker)';
    }
    alerts.push(alert);
  }
  return alerts.sort((a, b) => b.calls - a.calls);
}

export { DEELMAP_SITE_KEY, DEELMAP_ALERT_ONLY };
