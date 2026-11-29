export const PRICING_TYPES = ["on_demand", "spot"] as const;
export type PricingType = (typeof PRICING_TYPES)[number];

/** One provider listing (an offer, SKU or GPU type) before aggregation. Prices are USD per GPU-hour. */
export interface Offer {
  provider: string;
  gpuModel: string;
  pricingType: PricingType;
  location: string;
  pricePerGpuHour: number;
  /** Offers or GPUs available, when the provider reports it. */
  available: number | null;
}

/** Cheapest price and total availability per provider, model, pricing type and location for one collection run. */
export type Observation = Offer;

const RULES: [RegExp, string][] = [
  [/\bB300\b/, "B300"],
  [/\bB200\b/, "B200"],
  [/\bH200\b/, "H200"],
  [/\bH100\b/, "H100"],
  [/\bMI300X\b/, "MI300X"],
  [/\bL40S\b/, "L40S"],
  [/\bL40\b/, "L40"],
  [/\bL4\b/, "L4"],
  [/\bA40\b/, "A40"],
  [/\bA10\b/, "A10"],
  [/\bT4\b/, "T4"],
  [/\bV100\b/, "V100"],
  [/\bRTX PRO 6000\b/, "RTX-PRO-6000"],
  [/\bRTX 6000 ?ADA\b/, "RTX-6000-ADA"],
  [/\bA6000\b/, "A6000"],
  [/\b5090\b(?! TI)/, "RTX-5090"],
  [/\b4090\b(?! TI)/, "RTX-4090"],
  [/\b3090\b(?! TI)/, "RTX-3090"],
];

/**
 * Maps a provider's GPU name to a canonical model, or null for models we do not track.
 * A100s are split by memory because the 40 GB and 80 GB parts are priced very differently.
 */
export function normalizeGpu(raw: string, memoryGb?: number): string | null {
  const s = raw.toUpperCase().replace(/[-_]/g, " ").replace(/\s+/g, " ");
  if (/\bA100\b/.test(s)) {
    if (/\b80 ?GB\b/.test(s) || (memoryGb !== undefined && memoryGb >= 79)) return "A100-80GB";
    if (/\b40 ?GB\b/.test(s) || (memoryGb !== undefined && memoryGb >= 39)) return "A100-40GB";
    return null;
  }
  for (const [re, model] of RULES) if (re.test(s)) return model;
  return null;
}

/** Collapses offers to one observation per (provider, model, pricing type, location): min price, summed availability. */
export function aggregate(offers: Offer[]): Observation[] {
  const groups = new Map<string, Observation>();
  for (const o of offers) {
    if (!Number.isFinite(o.pricePerGpuHour) || o.pricePerGpuHour <= 0) continue;
    const key = [o.provider, o.gpuModel, o.pricingType, o.location].join("|");
    const g = groups.get(key);
    if (!g) groups.set(key, { ...o });
    else {
      g.pricePerGpuHour = Math.min(g.pricePerGpuHour, o.pricePerGpuHour);
      g.available = g.available === null || o.available === null ? null : g.available + o.available;
    }
  }
  return [...groups.values()];
}
