// Builds the text + HTML usage report from one or more apps' aggregated usage.
// apps = [{ name, data }] where data is the object returned by readUsage().

const API_ORDER = ['vision', 'places', 'geocoding'];
const fmt = (n) => Number(n || 0).toLocaleString('en-US');

// Rough cost estimate (USD) per billable call, for context only.
//   Vision "calls" are already feature-calls: Label/Text/Logo/ImgProps ≈ $1.50/1k,
//   Object ≈ $2.25/1k. We can't tell features apart post-aggregation, so use a
//   blended $1.80/1k. Places Text Search ≈ $32/1k. Geocoding ≈ $5/1k.
const RATE = { vision: 1.8 / 1000, places: 32 / 1000, geocoding: 5 / 1000 };
const costOf = (api, calls) => (RATE[api] || 0) * (calls || 0);

export function buildReport({ apps, hours, generatedAt, alerts = [] }) {
  let grandTotal = 0;
  const grandByApi = {};
  for (const a of apps) {
    grandTotal += a.data.total || 0;
    for (const [api, c] of Object.entries(a.data.totalsByApi || {})) grandByApi[api] = (grandByApi[api] || 0) + c;
  }
  const grandCost = API_ORDER.reduce((s, api) => s + costOf(api, grandByApi[api] || 0), 0);

  // ---- alert banner (cost-spike auto-kill) ----
  const alertText = [];
  if (alerts.length) {
    alertText.push('!!! COST SPIKE DETECTED !!!');
    for (const a of alerts) {
      const state = a.killed
        ? 'KILLED (auto-disabled)'
        : a.killable === false
          ? 'ALERT ONLY (guarded by dedup + circuit breaker)'
          : `NOT killed — ${a.error || 'unknown'}`;
      alertText.push(`  • [${a.app || '?'}] ${a.source}: ${fmt(a.calls)} billable calls in ${hours}h (>= ${fmt(a.threshold)}) → ${state}`);
    }
    alertText.push('  Re-enable: DeelMap → website_scrape_schedules.mode="live"; Casa Libre → scrape_sources.cron_enabled=true — only AFTER confirming the cache is healthy.');
    alertText.push('');
  }

  // ---- text ----
  const L = [];
  if (alertText.length) L.push(...alertText);
  L.push(`API USAGE — last ${hours}h  (Vision · Places · Geocoding)`);
  L.push(`Window: ${new Date(Date.now() - hours * 3600 * 1000).toISOString()}  →  ${generatedAt}`);
  L.push(`TOTAL: ${fmt(grandTotal)} calls  (~$${grandCost.toFixed(2)})`);
  L.push(`  by API: ${API_ORDER.map((a) => `${a}=${fmt(grandByApi[a] || 0)}`).join('  ')}`);
  L.push('');
  for (const a of apps) {
    const d = a.data;
    if (d.error) { L.push(`— ${a.name}: READ ERROR — ${d.error}`); L.push(''); continue; }
    if (d.missing) { L.push(`— ${a.name}: api_usage_log not deployed yet (apply the migration)`); L.push(''); continue; }
    L.push(`— ${a.name}: ${fmt(d.total)} calls`);
    if (!d.byApiSource.length) { L.push('    (no calls in window)'); L.push(''); continue; }
    for (const r of d.byApiSource) L.push(`    ${r.api.padEnd(9)} ${String(fmt(r.calls)).padStart(9)}  ${r.source}`);
    L.push('');
  }
  const text = L.join('\n');

  // ---- html ----
  const rowsHtml = apps.map((a) => {
    const d = a.data;
    if (d.error) return `<tr><td colspan="3" style="padding:8px;color:#b0242a">${a.name}: <b>read error</b> — ${d.error}</td></tr>`;
    if (d.missing) return `<tr><td colspan="3" style="padding:8px;color:#9a6a00">${a.name}: <b>api_usage_log not deployed</b> — apply the migration</td></tr>`;
    if (!d.byApiSource.length) return `<tr><td colspan="3" style="padding:8px;color:#6b7482">${a.name}: no calls in window</td></tr>`;
    const head = `<tr><td colspan="3" style="padding:8px 8px 4px;font-weight:700;background:#f2f6fb;color:#1f4e79">${a.name} — ${fmt(d.total)} calls</td></tr>`;
    const body = d.byApiSource.map((r) => `
      <tr>
        <td style="padding:4px 8px;border-bottom:1px solid #eef1f6"><span style="display:inline-block;font-size:11px;font-weight:700;color:#1f4e79">${r.api}</span></td>
        <td style="padding:4px 8px;border-bottom:1px solid #eef1f6">${r.source}</td>
        <td style="padding:4px 8px;border-bottom:1px solid #eef1f6;text-align:right;font-variant-numeric:tabular-nums">${fmt(r.calls)}</td>
      </tr>`).join('');
    return head + body;
  }).join('');

  const alertHtml = alerts.length ? `
    <div style="border:2px solid #b0242a;background:#fdecec;border-radius:8px;padding:12px 14px;margin:0 0 14px">
      <div style="font-size:15px;font-weight:800;color:#b0242a;margin-bottom:6px">⚠️ COST SPIKE DETECTED</div>
      ${alerts.map((a) => {
        const state = a.killed
          ? '<span style="color:#b0242a;font-weight:700">KILLED — auto-disabled</span>'
          : a.killable === false ? '<span style="color:#9a6a00;font-weight:700">ALERT ONLY — guarded by dedup + circuit breaker</span>'
          : `<span style="color:#9a6a00;font-weight:700">NOT killed — ${a.error || 'unknown'}</span>`;
        return `<div style="font-size:13px;color:#3c4453;margin:2px 0"><b>[${a.app || '?'}] ${a.source}</b>: ${fmt(a.calls)} billable calls in ${hours}h (≥ ${fmt(a.threshold)}) → ${state}</div>`;
      }).join('')}
      <div style="font-size:11px;color:#6b7482;margin-top:8px">Re-enable — DeelMap: <code>website_scrape_schedules.mode="live"</code>; Casa Libre: <code>scrape_sources.cron_enabled=true</code> — only after confirming the cache is healthy.</div>
    </div>` : '';

  const html = `
  <div style="font-family:Segoe UI,Arial,sans-serif;color:#161a22;max-width:640px">
    ${alertHtml}
    <h2 style="color:#1f4e79;margin:0 0 2px">API usage — last ${hours}h</h2>
    <div style="color:#6b7482;font-size:12px;margin-bottom:10px">Vision · Places · Geocoding &nbsp;·&nbsp; ${new Date(Date.now() - hours * 3600 * 1000).toISOString().replace('T', ' ').slice(0, 16)} → ${generatedAt.replace('T', ' ').slice(0, 16)} UTC</div>
    <div style="font-size:20px;font-weight:800;color:#1f4e79">${fmt(grandTotal)} calls <span style="font-size:13px;font-weight:600;color:#3c4453">(~$${grandCost.toFixed(2)})</span></div>
    <div style="font-size:12px;color:#3c4453;margin:4px 0 12px">${API_ORDER.map((a) => `${a}: <b>${fmt(grandByApi[a] || 0)}</b>`).join(' &nbsp;·&nbsp; ')}</div>
    <table style="width:100%;border-collapse:collapse;font-size:13px">
      <tr><th style="text-align:left;padding:6px 8px;background:#1f4e79;color:#fff;font-size:11px">API</th><th style="text-align:left;padding:6px 8px;background:#1f4e79;color:#fff;font-size:11px">Source</th><th style="text-align:right;padding:6px 8px;background:#1f4e79;color:#fff;font-size:11px">Calls</th></tr>
      ${rowsHtml}
    </table>
    <div style="font-size:10px;color:#98a0ad;margin-top:10px">Costs are rough (Vision blended $1.80/1k feature-call · Places $32/1k · Geocoding $5/1k). Source = the scraper/cron/import/manual path that made the call.</div>
  </div>`;

  const killed = alerts.filter((a) => a.killed).length;
  const subject = alerts.length
    ? `⚠️ COST SPIKE${killed ? ` — ${killed} scraper${killed > 1 ? 's' : ''} auto-killed` : ''} · ${fmt(grandTotal)} calls (~$${grandCost.toFixed(2)})`
    : `API usage · last ${hours}h · ${fmt(grandTotal)} calls (~$${grandCost.toFixed(2)})`;
  return { text, html, subject, grandTotal, grandByApi, grandCost };
}
