import { Router } from "express";
import type { PriceRepository } from "./repository.js";
import { HistoryQuery, LatestQuery } from "./schemas.js";

/** Public read endpoints over collected prices. */
export function priceRoutes(prices: PriceRepository): Router {
  const router = Router();

  router.get("/v1/prices/latest", async (req, res) => {
    const q = LatestQuery.parse(req.query);
    res.json({ prices: await prices.latest({ gpuModel: q.gpu, pricingType: q.pricingType }) });
  });

  router.get("/v1/prices/history", async (req, res) => {
    const q = HistoryQuery.parse(req.query);
    const points = await prices.history({
      gpuModel: q.gpu,
      pricingType: q.pricingType,
      provider: q.provider,
      bucket: q.bucket === "hour" ? "1 hour" : "1 day",
      from: q.from,
      to: q.to,
    });
    res.json({ gpuModel: q.gpu, pricingType: q.pricingType, bucket: q.bucket, from: q.from.toISOString(), to: q.to.toISOString(), points });
  });

  router.get("/v1/collectors", async (_req, res) => void res.json({ collectors: await prices.runStatus() }));

  return router;
}
