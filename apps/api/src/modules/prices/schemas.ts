import { z } from "zod";
import { PRICING_TYPES } from "../collection/gpu.js";

export const GpuModel = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9-]{1,32}$/);
export const PricingType = z.enum(PRICING_TYPES);
const DAY = 86_400_000;

export const LatestQuery = z.object({ gpu: GpuModel.optional(), pricingType: PricingType.optional() });
export const HistoryQuery = z
  .object({
    gpu: GpuModel,
    pricingType: PricingType.default("on_demand"),
    provider: z
      .string()
      .regex(/^[a-z0-9-]{1,32}$/)
      .optional(),
    bucket: z.enum(["hour", "day"]).default("hour"),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
  })
  .transform((q) => {
    const to = q.to ?? new Date();
    return { ...q, to, from: q.from ?? new Date(to.getTime() - 7 * DAY) };
  })
  .refine((q) => q.from < q.to && q.to.getTime() - q.from.getTime() <= 90 * DAY, "range must be positive and at most 90 days");
