// Spike auto-kill for the DeelMap site scrapers.
//
// If a scraper source's BILLABLE calls (vision + geocoding + places) in the
// window cross the threshold, flip its website_scrape_schedules row to
// mode='disabled'. The scrapers' in-run circuit breaker honours that within
// ~60s (halting a run already in flight) and the run-now/cron routes skip
// disabled schedules — so this stops both the current and future runs.
//
// Only the 7 known scraper sources are watched (mapped to their schedule
// site_key — note moss's usage source is `moss` but its schedule key is
// `mosshomesolutions`). Non-scraper sources (import/manual/frontend) are left
// alone: they have no schedule to disable and can be legitimately busy.

const SCRAPER_SITE_KEY = {
  offmarketdeck: 'offmarketdeck',
  sevenminutes: 'sevenminutes',
  reidailydeals: 'reidailydeals',
  bbrh: 'bbrh',
  rfphomes: 'rfphomes',
  rapidfireinvestments: 'rapidfireinvestments',
  moss: 'mosshomesolutions',
};
const BILLABLE = new Set(['vision', 'places', 'geocoding']);

// byApiSource: [{ api, source, calls }] from readUsage(). Returns an array of
// alert objects (empty = all quiet). Performs the disable write only when
// `autokill` is true.
export async function detectAndKill({ base, key, byApiSource, perHourThreshold, hours, autokill }) {
  const threshold = Math.max(1, Math.round((Number(perHourThreshold) || 400) * hours));

  const bySource = {};
  for (const r of byApiSource || []) {
    if (!BILLABLE.has(r.api)) continue;
    if (!(r.source in SCRAPER_SITE_KEY)) continue; // only watch real scraper sources
    bySource[r.source] = (bySource[r.source] || 0) + (Number(r.calls) || 0);
  }

  const alerts = [];
  for (const [source, calls] of Object.entries(bySource)) {
    if (calls < threshold) continue;
    const siteKey = SCRAPER_SITE_KEY[source];
    const alert = { source, siteKey, calls, threshold, killed: false, error: null };

    if (autokill) {
      try {
        const res = await fetch(
          `${base}/rest/v1/website_scrape_schedules?site_key=eq.${encodeURIComponent(siteKey)}`,
          {
            method: 'PATCH',
            headers: {
              apikey: key,
              Authorization: `Bearer ${key}`,
              'Content-Type': 'application/json',
              Prefer: 'return=representation',
            },
            body: JSON.stringify({
              mode: 'disabled',
              last_error: `auto-killed by usage monitor: ${calls} billable calls in ${hours}h (>= ${threshold})`,
            }),
          },
        );
        if (res.ok) {
          const rows = await res.json().catch(() => []);
          alert.killed = Array.isArray(rows) && rows.length > 0;
          if (!alert.killed) alert.error = 'no matching schedule row';
        } else {
          alert.error = `HTTP ${res.status} ${(await res.text().catch(() => '')).slice(0, 120)}`;
        }
      } catch (e) {
        alert.error = String(e?.message || e);
      }
    }
    alerts.push(alert);
  }
  return alerts.sort((a, b) => b.calls - a.calls);
}

export { SCRAPER_SITE_KEY };
