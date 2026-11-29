import { afterEach, describe, expect, it } from "vitest";
import { apiGet, LatestSchema } from "@/lib/api";

const reply = (status: number, body: unknown) =>
  (() => Promise.resolve(new Response(JSON.stringify(body), { status }))) as unknown as typeof fetch;

describe("apiGet", () => {
  afterEach(() => {
    delete process.env.API_URL;
  });

  it("validates the response against the contract", async () => {
    expect(await apiGet("/v1/prices/latest", LatestSchema, reply(200, { prices: [] }))).toEqual({ prices: [] });
    await expect(apiGet("/v1/prices/latest", LatestSchema, reply(200, { prices: [{ provider: 1 }] }))).rejects.toThrow();
  });

  it("maps 404 to null and other failures to errors", async () => {
    expect(await apiGet("/x", LatestSchema, reply(404, {}))).toBeNull();
    await expect(apiGet("/x", LatestSchema, reply(503, {}))).rejects.toThrow(/API 503/);
  });

  it("rejects a malformed API_URL", async () => {
    process.env.API_URL = "not a url";
    await expect(apiGet("/x", LatestSchema, reply(200, {}))).rejects.toThrow();
  });
});
