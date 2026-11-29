import Link from "next/link";
import { apiGet, LatestSchema, type Price } from "@/lib/api";
import { summarise, usd } from "@/lib/prices";

export const dynamic = "force-dynamic";

function Cell({ price }: { price: Price | undefined }) {
  if (!price) return <span className="text-zinc-400">—</span>;
  return (
    <span className="tabular-nums">
      <span className="font-semibold">{usd(price.pricePerGpuHour)}</span>{" "}
      <span className="text-xs text-zinc-500">
        {price.provider} · {price.location}
      </span>
    </span>
  );
}

export default async function PricesPage() {
  const latest = await apiGet("/v1/prices/latest", LatestSchema);
  const rows = summarise(latest?.prices ?? []);
  const updated = latest?.prices.reduce((t, p) => (p.observedAt > t ? p.observedAt : t), "");
  return (
    <div className="space-y-8">
      <section className="space-y-2">
        <h1 className="text-3xl font-semibold tracking-tight">Cheapest GPU per hour</h1>
        <p className="text-zinc-600 dark:text-zinc-400">
          Lowest listed price per GPU-hour in USD across Vast.ai, RunPod and Azure.
          {updated ? ` Updated ${updated.slice(0, 16).replace("T", " ")} UTC.` : ""}
        </p>
      </section>
      <div className="overflow-x-auto rounded-lg border border-zinc-200 dark:border-zinc-800">
        <table className="w-full text-left text-sm">
          <thead className="bg-zinc-50 text-zinc-600 dark:bg-zinc-900 dark:text-zinc-400">
            <tr>
              <th className="px-4 py-3 font-medium">GPU</th>
              <th className="px-4 py-3 font-medium">On-demand</th>
              <th className="px-4 py-3 font-medium">Spot</th>
              <th className="px-4 py-3 text-right font-medium">Providers</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {rows.length === 0 && (
              <tr>
                <td colSpan={4} className="px-4 py-8 text-center text-zinc-500">
                  No prices collected yet. The worker collects every 15 minutes.
                </td>
              </tr>
            )}
            {rows.map((r) => (
              <tr key={r.gpuModel} className="hover:bg-zinc-50 dark:hover:bg-zinc-900">
                <td className="px-4 py-3">
                  <Link href={`/gpu/${encodeURIComponent(r.gpuModel)}`} className="font-medium underline-offset-4 hover:underline">
                    {r.gpuModel}
                  </Link>
                </td>
                <td className="px-4 py-3">
                  <Cell price={r.onDemand} />
                </td>
                <td className="px-4 py-3">
                  <Cell price={r.spot} />
                </td>
                <td className="px-4 py-3 text-right tabular-nums">{r.providers}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
