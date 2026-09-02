// Reads the unified `api_usage_log` table from one AiroBase (PostgREST) for a
// rolling window of the last N hours, aggregated by api × source.
// Uses global fetch — no dependency. Returns { missing } true if the table
// isn't there yet (migration not applied).

export async function readUsage({ base, key, hours }) {
  const sinceISO = new Date(Date.now() - hours * 3600 * 1000).toISOString();
  const url =
    `${base}/rest/v1/api_usage_log` +
    `?select=api,source,calls,code_path,created_at` +
    `&created_at=gte.${encodeURIComponent(sinceISO)}` +
    `&order=created_at.desc&limit=200000`;

  const res = await fetch(url, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
  if (!res.ok) {
    if (res.status === 404) return { missing: true, rows: [], byApiSource: [], totalsByApi: {}, total: 0 };
    const body = await res.text().catch(() => '');
    throw new Error(`api_usage_log → HTTP ${res.status} ${body.slice(0, 160)}`);
  }

  const rows = await res.json();
  const map = new Map();
  const totalsByApi = {};
  let total = 0;
  for (const r of rows) {
    const c = Number(r.calls) || 0;
    total += c;
    totalsByApi[r.api] = (totalsByApi[r.api] || 0) + c;
    const k = `${r.api}|${r.source}`;
    const e = map.get(k) || { api: r.api, source: r.source, calls: 0, batches: 0 };
    e.calls += c;
    e.batches += 1;
    map.set(k, e);
  }
  const byApiSource = [...map.values()].sort((a, b) => b.calls - a.calls);
  return { missing: false, rows, byApiSource, totalsByApi, total, capped: rows.length >= 200000 };
}
