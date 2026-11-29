"use server";

import { z } from "zod";
import { apiBase } from "@/lib/api";

export type AlertState =
  | { status: "idle" }
  | { status: "error"; message: string }
  | { status: "created"; id: string; gpuModel: string; maxPricePerGpuHour: number; signingSecret: string };

const Form = z.object({
  apiKey: z.string().regex(/^gpt_[\w-]{20,}$/, "Enter a valid API key"),
  gpuModel: z.string().regex(/^[A-Za-z0-9-]{1,32}$/, "Enter a GPU model such as H100"),
  pricingType: z.enum(["any", "on_demand", "spot"]),
  maxPricePerGpuHour: z.coerce.number().positive("Enter a price above zero").max(1000),
  webhookUrl: z.string().url("Enter a valid https URL"),
  cooldownMinutes: z.coerce.number().int().min(5).max(10080),
});

const Created = z.object({ id: z.string(), gpuModel: z.string(), maxPricePerGpuHour: z.number(), signingSecret: z.string() });

/** Creates an alert through the API. The key travels server-side only and is never stored by the web app. */
export async function createAlert(_prev: AlertState, form: FormData): Promise<AlertState> {
  const parsed = Form.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { status: "error", message: parsed.error.issues[0]?.message ?? "Invalid input" };
  const { apiKey, pricingType, ...rule } = parsed.data;
  const res = await fetch(new URL("/v1/alerts", apiBase()), {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ ...rule, pricingType: pricingType === "any" ? null : pricingType }),
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  const body: unknown = await res.json().catch(() => ({}));
  if (res.status === 201) return { status: "created", ...Created.parse(body) };
  const message = z.object({ error: z.string() }).safeParse(body);
  return {
    status: "error",
    message: res.status === 401 ? "That API key is not valid." : message.success ? message.data.error : `Request failed (${res.status})`,
  };
}
