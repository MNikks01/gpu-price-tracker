import { Router, type RequestHandler } from "express";
import { IdParams, NewRule, PageQuery } from "./schemas.js";
import type { AlertService } from "./service.js";

/** Alert management, scoped to the caller's API key. */
export function alertRoutes(deps: { service: AlertService; authenticate: RequestHandler; idempotency: RequestHandler }): Router {
  const { service } = deps;
  const router = Router();

  router.post("/v1/alerts", deps.authenticate, deps.idempotency, async (req, res) => {
    const rule = NewRule.parse(req.body);
    const result = await service.create(res.locals.apiKeyId!, rule);
    if (!result.ok) return void res.status(result.status).json({ error: result.error });
    // The signing secret is returned once; receivers verify x-gpt-signature with it.
    res.status(201).json({ id: result.id, ...rule, signingSecret: result.signingSecret });
  });

  router.get("/v1/alerts", deps.authenticate, async (req, res) => {
    const page = PageQuery.parse(req.query);
    res.json({ ...page, alerts: await service.list(res.locals.apiKeyId!, page) });
  });

  router.delete("/v1/alerts/:id", deps.authenticate, async (req, res) => {
    const params = IdParams.safeParse(req.params);
    const deleted = params.success && (await service.delete(res.locals.apiKeyId!, params.data.id));
    if (!deleted) return void res.status(404).json({ error: "Not found" });
    res.status(204).end();
  });

  return router;
}
