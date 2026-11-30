import { z } from "zod";
import { GpuModel, PricingType } from "../prices/schemas.js";

export const NewRule = z.object({
  gpuModel: GpuModel,
  pricingType: PricingType.nullable().default(null),
  maxPricePerGpuHour: z.number().positive().max(1000),
  webhookUrl: z.string().max(2048),
  cooldownMinutes: z.number().int().min(5).max(10080).default(360),
});
export const IdParams = z.object({ id: z.uuid() });
export const PageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
});
