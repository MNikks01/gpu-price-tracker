import { z } from "zod";

const ApiUrl = z.string().url().default("http://localhost:3000");
export const PricingType = z.enum(["on_demand", "spot"]);
export const GpuModel = z
  .string()
  .regex(/^[A-Za-z0-9-]{1,32}$/)
  .transform((s) => s.toUpperCase());

const Price = z.object({
  provider: z.string(),
  gpuModel: z.string(),
  pricingType: PricingType,
  pricePerGpuHour: z.number(),
  location: z.string(),
  available: z.number().nullable(),
  observedAt: z.string(),
});

export const LatestSchema = z.object({ prices: z.array(Price) });
export const HistorySchema = z.object({
  gpuModel: z.string(),
  pricingType: PricingType,
  bucket: z.enum(["hour", "day"]),
  from: z.string(),
  to: z.string(),
  points: z.array(z.object({ bucket: z.string(), provider: z.string(), minPrice: z.number(), avgPrice: z.number() })),
});
export const CollectorsSchema = z.object({
  collectors: z.array(
    z.object({
      provider: z.string(),
      status: z.string(),
      startedAt: z.string(),
      finishedAt: z.string().nullable(),
      observations: z.number(),
      error: z.string().nullable(),
    }),
  ),
});

export type Price = z.infer<typeof Price>;
export type History = z.infer<typeof HistorySchema>;

export const apiBase = () => ApiUrl.parse(process.env.API_URL);

/** Server-side GET validated against the contract above, so API drift fails here, not as a broken page. Null on 404. */
export async function apiGet<T>(path: string, schema: z.ZodType<T>, fetchImpl: typeof fetch = fetch): Promise<T | null> {
  const res = await fetchImpl(new URL(path, apiBase()), { cache: "no-store", signal: AbortSignal.timeout(5_000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`API ${res.status} for ${path}`);
  return schema.parse(await res.json());
}
