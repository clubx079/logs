# API Usage Monitor — DeelMap + Casa Libre

Hourly (configurable) report of how many **Cloud Vision / Places / Geocoding**
calls were made, **by API and by source** (which scraper / cron / import / manual
path), across both apps — emailed to you.

## How it works

1. **Every call is logged inside the apps.** Each Vision/Places/Geocoding call
   site in `cloudfare` (DeelMap) and `casa-libre-adminPortal` (Casa Libre) writes
   one row to an `api_usage_log` table: `{ api, source, code_path, calls }`.
   Logging is fire-and-forget — it never slows or breaks a scrape, and it no-ops
   until the table exists.
2. **This service reads both `api_usage_log` tables** for the last N hours,
   aggregates by `api × source`, and emails the breakdown.

It does **not** read anything from Google (an API key can't report its own
usage) — it reports exactly what our own code did, which is the cost driver.

## One-time setup

**1. Create the table in BOTH databases** (AiroBase SQL editor). Run each repo's
migration once:
- DeelMap:    `cloudfare/migrations/create_api_usage_log.sql`
- Casa Libre: `casa-libre-adminPortal/migrations/create_api_usage_log.sql`

Until the table exists the monitor just prints "not deployed" for that app — safe.

**2. Deploy the app code** that contains the logging (the edits in `cloudfare`
and `casa-libre-adminPortal`). New rows start appearing as calls are made.

**3. Configure this service** — copy `.env.example` → `.env` and fill it in
(a ready `.env` with live values is already here).

## Configuration (`.env`)

| Var | Meaning |
|-----|---------|
| `API_USAGE_WINDOW_HOURS` | **N** — run every N hours AND report the previous N hours. `1`=hourly/last-1h, `5`=every-5h/last-5h. |
| `API_USAGE_NOTIFY_EMAIL` | Recipient. **If empty, no email is sent** (console only). |
| `API_USAGE_EMAIL_FROM` | Sender — a Resend-verified domain (`deelmap.com`). |
| `RESEND_API_KEY` | Resend key (email transport). |
| `DEELMAP_AIROBASE_URL` / `DEELMAP_AIROBASE_KEY` | DeelMap DB (service key). |
| `CASALIBRE_AIROBASE_URL` / `CASALIBRE_AIROBASE_KEY` | Casa Libre Paraguay DB (service key). |
| `CASALIBRE_BO_AIROBASE_URL` / `_KEY`, `CASALIBRE_UY_…`, `CASALIBRE_VE_…`, `CASALIBRE_SV_…` | The other Casa Libre country DBs (optional; each one set is watched and its spiking scraper switched off in that same DB). |
| `API_USAGE_SPIKE_CALLS_PER_HOUR` | Cost-spike threshold **per hour** (scaled by the window). Default `400`. A DeelMap scraper source above this is flagged. |
| `CASALIBRE_SPIKE_CALLS_PER_HOUR` | Casa Libre's own threshold per hour. Default `3000`. |
| `API_USAGE_AUTOKILL` | `true` (default) = auto-disable a spiking scraper's schedule. Set `false` to alert only (no kill). A `--dry-run` never writes regardless. |

## Cost-spike auto-kill (circuit breaker)

Each run, per **scraper** source in **both** apps, the monitor sums billable
calls (vision + geocoding + places). If a source crosses
`API_USAGE_SPIKE_CALLS_PER_HOUR × window`, it raises a **red "COST SPIKE"** email
and auto-disables the source — the kill mechanism differs per app:

- **DeelMap website scrapers** (offmarketdeck, sevenminutes, reidailydeals, bbrh,
  rfphomes, rapidfireinvestments, moss) → sets `website_scrape_schedules.mode = 'disabled'`.
  The scrapers' in-run circuit breaker honours this (re-checked ~every 60s), so a
  run already in flight halts too. (moss's usage source `moss` maps to schedule
  key `mosshomesolutions`.)
- **DeelMap `reiamerica`** → **alert only**: it has no `website_scrape_schedules`
  row, but it is already dedup-guarded and capped by the in-run circuit breaker,
  so the spike is surfaced without an auto-disable.
- **Casa Libre** (remax, habitamia, aurora, century21, inmob123, onbienesraices,
  raices, tulugar, …) → sets `scrape_sources.cron_enabled = false` (its `/api/cron`
  skips sources unless `cron_enabled=true AND is_active=true`).

Non-scraper sources (import/manual/frontend) are never auto-killed.

**Re-enable** — DeelMap: set `website_scrape_schedules.mode` back to `live`;
Casa Libre: set `scrape_sources.cron_enabled = true` — only after confirming the
cache is healthy.

## Run

```bash
npm install                 # installs resend (email). fetch is built into Node 18+.
node index.js               # loop forever, fire every N hours
node index.js --once        # single run then exit  (use with an external cron)
node index.js --once --dry-run   # build + print report, never send  (no deps needed)
```

## Hosting

### VPS (systemd — recommended for the always-on loop)
`/etc/systemd/system/api-usage-monitor.service`:
```ini
[Unit]
Description=API Usage Monitor
After=network.target
[Service]
WorkingDirectory=/opt/api-keys-costs-logs
ExecStart=/usr/bin/node index.js
Restart=always
EnvironmentFile=/opt/api-keys-costs-logs/.env
[Install]
WantedBy=multi-user.target
```
```bash
npm install --omit=dev
sudo systemctl enable --now api-usage-monitor
journalctl -u api-usage-monitor -f
```

### VPS (cron — one-shot every N hours instead of the loop)
```
0 */5 * * *  cd /opt/api-keys-costs-logs && /usr/bin/node index.js --once >> monitor.log 2>&1
```
(Match the cron interval to `API_USAGE_WINDOW_HOURS`.)

### AiroBase-hosted job
Run the same way — either the long-lived `node index.js` (loop) as a service, or
a scheduled `node index.js --once` every N hours. Point the env at both DBs.

## Notes
- Costs shown are **rough** (Vision blended $1.80/1k feature-call, Places $32/1k,
  Geocoding $5/1k) — for at-a-glance context, not billing-exact.
- After you disabled the scraper crons, this should report **~0** every hour; a
  spike means a trigger is still live (e.g. the email/SMS import webhook).
