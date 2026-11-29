import type { Metadata } from "next";
import { apiGet, LatestSchema } from "@/lib/api";
import { AlertForm } from "./AlertForm";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Price alerts" };

export default async function AlertsPage() {
  const latest = await apiGet("/v1/prices/latest", LatestSchema);
  const models = [...new Set((latest?.prices ?? []).map((p) => p.gpuModel))].sort();
  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <h1 className="text-3xl font-semibold tracking-tight">Price alerts</h1>
        <p className="max-w-2xl text-zinc-600 dark:text-zinc-400">
          Get a signed webhook when a GPU is listed at or below your price. Verify <code>x-gpt-signature</code> with the signing secret
          shown after you create the alert.
        </p>
      </section>
      {models.length > 0 ? <AlertForm models={models} /> : <p className="text-zinc-500">Alerts open once prices have been collected.</p>}
    </div>
  );
}
