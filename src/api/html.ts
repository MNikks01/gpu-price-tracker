import type { LatestPrice } from "../db/repository.js";

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Cheapest current on-demand and spot price per GPU model, across providers. */
export function pricesPage(prices: LatestPrice[]): string {
  const best = new Map<string, { on_demand?: LatestPrice; spot?: LatestPrice; providers: Set<string> }>();
  for (const p of prices) {
    const row = best.get(p.gpuModel) ?? { providers: new Set<string>() };
    row.providers.add(p.provider);
    const current = row[p.pricingType];
    if (!current || p.pricePerGpuHour < current.pricePerGpuHour) row[p.pricingType] = p;
    best.set(p.gpuModel, row);
  }
  const cell = (p?: LatestPrice) => (p ? `$${p.pricePerGpuHour.toFixed(2)} <small>${escape(p.provider)} · ${escape(p.location)}</small>` : "—");
  const rows = [...best].sort(([a], [b]) => a.localeCompare(b));
  const body = rows.length
    ? rows.map(([model, r]) => `<tr><td>${escape(model)}</td><td>${cell(r.on_demand)}</td><td>${cell(r.spot)}</td><td>${r.providers.size}</td></tr>`).join("")
    : `<tr><td colspan="4">No prices collected yet.</td></tr>`;
  const updated = prices.reduce((t, p) => (p.observedAt > t ? p.observedAt : t), "");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>GPU Price Tracker</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:900px;margin:2rem auto;padding:0 16px;color:#1a1a1a;background:#fff}
table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid #ddd}small{color:#666}
td{font-variant-numeric:tabular-nums}code{background:#f3f3f3;padding:1px 4px}
@media (prefers-color-scheme:dark){body{background:#111;color:#eee}th,td{border-color:#333}small{color:#999}code{background:#222}}</style></head>
<body><h1>GPU Price Tracker</h1><p>Cheapest listed price per GPU-hour (USD) across Vast.ai, RunPod and Azure.${updated ? ` Updated ${escape(updated.slice(0, 16).replace("T", " "))} UTC.` : ""}</p>
<table><thead><tr><th>GPU</th><th>On-demand</th><th>Spot</th><th>Providers</th></tr></thead><tbody>${body}</tbody></table>
<p>API: <code>/v1/prices/latest</code> · <code>/v1/prices/history?gpu=H100</code> · <code>/v1/collectors</code></p></body></html>`;
}
