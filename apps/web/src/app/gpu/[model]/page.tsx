import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { apiGet, GpuModel, HistorySchema, LatestSchema, PricingType } from "@/lib/api";
import { buildChart, providerColor, usd } from "@/lib/prices";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ model: string }>; searchParams: Promise<{ type?: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const parsed = GpuModel.safeParse(decodeURIComponent((await params).model));
  return { title: parsed.success ? `${parsed.data} prices` : "GPU not found" };
}

export default async function GpuPage({ params, searchParams }: Props) {
  const model = GpuModel.safeParse(decodeURIComponent((await params).model));
  if (!model.success) notFound();
  const type = PricingType.catch("on_demand").parse((await searchParams).type);
  const gpu = model.data;

  const [latest, history] = await Promise.all([
    apiGet(`/v1/prices/latest?gpu=${encodeURIComponent(gpu)}`, LatestSchema),
    apiGet(`/v1/prices/history?gpu=${encodeURIComponent(gpu)}&pricingType=${type}&bucket=hour`, HistorySchema),
  ]);
  const prices = latest?.prices ?? [];
  if (prices.length === 0 && (history?.points.length ?? 0) === 0) notFound();
  const chart = buildChart(history?.points ?? []);

  return (
    <div className="space-y-10">
      <div className="space-y-1">
        <Link href="/" className="text-sm text-zinc-500 hover:underline">
          ← All GPUs
        </Link>
        <h1 className="text-3xl font-semibold tracking-tight">{gpu}</h1>
      </div>

      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">Cheapest price, last 7 days</h2>
          <div className="flex gap-1 text-sm">
            {PricingType.options.map((t) => (
              <Link
                key={t}
                href={`?type=${t}`}
                className={`rounded-md px-3 py-1 ${t === type ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900" : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-900"}`}
              >
                {t === "spot" ? "Spot" : "On-demand"}
              </Link>
            ))}
          </div>
        </div>
        {chart ? (
          <figure className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
            <svg
              viewBox={`0 0 ${chart.width} ${chart.height}`}
              className="w-full"
              role="img"
              aria-label={`${gpu} ${type} price history by provider`}
            >
              {chart.yTicks.map((t) => (
                <g key={t.label}>
                  <line x1={56} x2={chart.width - 16} y1={t.y} y2={t.y} className="stroke-zinc-200 dark:stroke-zinc-800" />
                  <text x={50} y={t.y + 4} textAnchor="end" className="fill-zinc-500 text-[11px]">
                    {t.label}
                  </text>
                </g>
              ))}
              {chart.xTicks.map((t, i) => (
                <text
                  key={t.label}
                  x={t.x}
                  y={chart.height - 8}
                  textAnchor={chart.xTicks.length === 1 ? "middle" : i === 0 ? "start" : "end"}
                  className="fill-zinc-500 text-[11px]"
                >
                  {t.label}
                </text>
              ))}
              {chart.series.map((s) => (
                <g key={s.provider}>
                  <path d={s.path} fill="none" stroke={providerColor(s.provider)} strokeWidth={2} />
                  <circle cx={s.last.x} cy={s.last.y} r={3} fill={providerColor(s.provider)} />
                </g>
              ))}
            </svg>
            <figcaption className="mt-3 flex flex-wrap gap-4 text-xs text-zinc-600 dark:text-zinc-400">
              {chart.series.map((s) => (
                <span key={s.provider} className="flex items-center gap-1.5">
                  <span className="inline-block h-2 w-2 rounded-full" style={{ background: providerColor(s.provider) }} />
                  {s.provider} · now {usd(s.last.price)}
                </span>
              ))}
            </figcaption>
          </figure>
        ) : (
          <p className="text-sm text-zinc-500">No {type === "spot" ? "spot" : "on-demand"} history for this GPU yet.</p>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Current prices by provider</h2>
        <div className="overflow-x-auto rounded-lg border border-zinc-200 dark:border-zinc-800">
          <table className="w-full text-left text-sm">
            <thead className="bg-zinc-50 text-zinc-600 dark:bg-zinc-900 dark:text-zinc-400">
              <tr>
                <th className="px-4 py-3 font-medium">Provider</th>
                <th className="px-4 py-3 font-medium">Type</th>
                <th className="px-4 py-3 text-right font-medium">Per GPU-hour</th>
                <th className="px-4 py-3 font-medium">Cheapest location</th>
                <th className="px-4 py-3 text-right font-medium">Available</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200 tabular-nums dark:divide-zinc-800">
              {prices.map((p) => (
                <tr key={`${p.provider}-${p.pricingType}`}>
                  <td className="px-4 py-3">{p.provider}</td>
                  <td className="px-4 py-3">{p.pricingType === "spot" ? "Spot" : "On-demand"}</td>
                  <td className="px-4 py-3 text-right font-semibold">{usd(p.pricePerGpuHour)}</td>
                  <td className="px-4 py-3">{p.location}</td>
                  <td className="px-4 py-3 text-right">{p.available ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
