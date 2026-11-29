import type { History, Price } from "./api";

export const usd = (n: number) => `$${n < 1 ? n.toFixed(3) : n.toFixed(2)}`;

export const PROVIDER_COLORS: Record<string, string> = { vast: "#2563eb", runpod: "#9333ea", azure: "#0891b2" };
export const providerColor = (p: string) => PROVIDER_COLORS[p] ?? "#71717a";

export interface ModelSummary {
  gpuModel: string;
  onDemand?: Price;
  spot?: Price;
  providers: number;
}

/** Cheapest on-demand and spot listing per GPU model, sorted by model. */
export function summarise(prices: Price[]): ModelSummary[] {
  const byModel = new Map<string, ModelSummary & { seen: Set<string> }>();
  for (const p of prices) {
    const row = byModel.get(p.gpuModel) ?? { gpuModel: p.gpuModel, providers: 0, seen: new Set<string>() };
    row.seen.add(p.provider);
    const key = p.pricingType === "spot" ? "spot" : "onDemand";
    const current = row[key];
    if (!current || p.pricePerGpuHour < current.pricePerGpuHour) row[key] = p;
    byModel.set(p.gpuModel, row);
  }
  return [...byModel.values()]
    .map(({ seen, ...row }) => ({ ...row, providers: seen.size }))
    .sort((a, b) => a.gpuModel.localeCompare(b.gpuModel));
}

export interface ChartSeries {
  provider: string;
  path: string;
  last: { x: number; y: number; price: number };
}

export interface Chart {
  width: number;
  height: number;
  series: ChartSeries[];
  yTicks: { y: number; label: string }[];
  xTicks: { x: number; label: string }[];
}

/** Lays out one min-price line per provider in an SVG viewBox; pure so it can be unit tested. */
export function buildChart(points: History["points"], width = 720, height = 260, pad = { l: 56, r: 16, t: 12, b: 28 }): Chart | null {
  if (points.length === 0) return null;
  const times = points.map((p) => Date.parse(p.bucket));
  const prices = points.map((p) => p.minPrice);
  const [t0, t1] = [Math.min(...times), Math.max(...times)];
  const [rawLo, rawHi] = [Math.min(...prices), Math.max(...prices)];
  const span = rawHi - rawLo || rawHi * 0.1 || 1;
  const [lo, hi] = [Math.max(0, rawLo - span * 0.1), rawHi + span * 0.1];
  const x = (t: number) => pad.l + (t1 === t0 ? (width - pad.l - pad.r) / 2 : ((t - t0) / (t1 - t0)) * (width - pad.l - pad.r));
  const y = (v: number) => pad.t + (1 - (v - lo) / (hi - lo)) * (height - pad.t - pad.b);

  const byProvider = Map.groupBy(points, (p) => p.provider);
  const series = [...byProvider].map(([provider, pts]) => {
    const sorted = pts.toSorted((a, b) => Date.parse(a.bucket) - Date.parse(b.bucket));
    const coords = sorted.map((p) => ({ x: x(Date.parse(p.bucket)), y: y(p.minPrice), price: p.minPrice }));
    return { provider, path: coords.map((c, i) => `${i ? "L" : "M"}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" "), last: coords.at(-1)! };
  });
  const yTicks = [0, 0.5, 1].map((f) => ({ y: y(lo + f * (hi - lo)), label: usd(lo + f * (hi - lo)) }));
  const xTicks = (t1 === t0 ? [t0] : [t0, t1]).map((t) => ({ x: x(t), label: new Date(t).toISOString().slice(5, 16).replace("T", " ") }));
  return { width, height, series, yTicks, xTicks };
}
