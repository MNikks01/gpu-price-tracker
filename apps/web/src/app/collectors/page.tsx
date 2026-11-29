import type { Metadata } from "next";
import { apiGet, CollectorsSchema } from "@/lib/api";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Collector status" };

export default async function CollectorsPage() {
  const data = await apiGet("/v1/collectors", CollectorsSchema);
  const collectors = data?.collectors ?? [];
  return (
    <div className="space-y-6">
      <h1 className="text-3xl font-semibold tracking-tight">Collector status</h1>
      <ul className="grid gap-4 sm:grid-cols-3">
        {collectors.map((c) => (
          <li key={c.provider} className="space-y-1 rounded-lg border border-zinc-200 p-4 text-sm dark:border-zinc-800">
            <div className="flex items-center justify-between">
              <span className="font-semibold">{c.provider}</span>
              <span className={c.status === "ok" ? "text-emerald-600" : c.status === "error" ? "text-rose-600" : "text-amber-600"}>
                {c.status}
              </span>
            </div>
            <p className="text-zinc-500">Last run {c.startedAt.slice(0, 16).replace("T", " ")} UTC</p>
            <p className="tabular-nums">{c.observations} observations</p>
            {c.error && <p className="break-words text-rose-600">{c.error}</p>}
          </li>
        ))}
        {collectors.length === 0 && <li className="text-zinc-500">No runs yet.</li>}
      </ul>
    </div>
  );
}
