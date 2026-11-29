"use client";

import { useActionState } from "react";
import { type AlertState, createAlert } from "./actions";

const input = "w-full rounded-md border border-zinc-300 bg-transparent px-3 py-2 text-sm dark:border-zinc-700";

export function AlertForm({ models }: { models: string[] }) {
  const [state, action, pending] = useActionState<AlertState, FormData>(createAlert, { status: "idle" });
  return (
    <form action={action} className="max-w-xl space-y-4">
      <label className="block space-y-1 text-sm">
        <span>API key</span>
        <input name="apiKey" type="password" required autoComplete="off" className={input} placeholder="gpt_..." />
      </label>
      <div className="grid grid-cols-2 gap-4">
        <label className="block space-y-1 text-sm">
          <span>GPU</span>
          <select name="gpuModel" required className={input} defaultValue={models[0]}>
            {models.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        </label>
        <label className="block space-y-1 text-sm">
          <span>Pricing</span>
          <select name="pricingType" className={input} defaultValue="any">
            <option value="any">Any</option>
            <option value="on_demand">On-demand</option>
            <option value="spot">Spot</option>
          </select>
        </label>
        <label className="block space-y-1 text-sm">
          <span>Max $ per GPU-hour</span>
          <input name="maxPricePerGpuHour" type="number" step="0.01" min="0.01" required className={input} />
        </label>
        <label className="block space-y-1 text-sm">
          <span>Cooldown (minutes)</span>
          <input name="cooldownMinutes" type="number" min={5} max={10080} defaultValue={360} required className={input} />
        </label>
      </div>
      <label className="block space-y-1 text-sm">
        <span>Webhook URL (https)</span>
        <input name="webhookUrl" type="url" required className={input} placeholder="https://example.com/hooks/gpu" />
      </label>
      <button
        type="submit"
        disabled={pending}
        className="rounded-md bg-zinc-900 px-4 py-2 text-sm text-white disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
      >
        {pending ? "Creating…" : "Create alert"}
      </button>
      <div aria-live="polite">
        {state.status === "error" && <p className="text-sm text-rose-600">{state.message}</p>}
        {state.status === "created" && (
          <div className="space-y-1 rounded-md border border-emerald-300 bg-emerald-50 p-3 text-sm dark:border-emerald-800 dark:bg-emerald-950">
            <p>
              Alert created for {state.gpuModel} at or below ${state.maxPricePerGpuHour.toFixed(2)}.
            </p>
            <p>
              Signing secret, shown once: <code className="break-all">{state.signingSecret}</code>
            </p>
          </div>
        )}
      </div>
    </form>
  );
}
