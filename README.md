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
| `CASALIBRE_AIROBASE_URL` / `CASALIBRE_AIROBASE_KEY` | Casa Libre DB (service key). |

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
