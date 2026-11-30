import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { matchAlerts } from "../../src/modules/alerts/match.js";
import { assertSafeWebhookUrl, deliverWebhook, isPrivateAddress, sign } from "../../src/modules/alerts/webhook.js";
import type { DeliverableRule } from "../../src/modules/alerts/repository.js";
import type { Observation } from "../../src/modules/collection/gpu.js";

describe("isPrivateAddress", () => {
  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "172.20.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "::1",
    "fd00::1",
    "fe80::1",
    "::ffff:127.0.0.1",
    "not-an-ip",
  ])("blocks %s", (ip) => expect(isPrivateAddress(ip)).toBe(true));
  it.each(["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"])("allows %s", (ip) => expect(isPrivateAddress(ip)).toBe(false));
});

describe("assertSafeWebhookUrl", () => {
  it.each([
    ["not a url", /valid URL/],
    ["http://example.com/hook", /https/],
    ["https://user:pw@example.com/hook", /credentials/],
    ["https://127.0.0.1/hook", /public/],
    ["https://169.254.169.254/latest/meta-data", /public/],
    ["https://[::1]/hook", /public/],
    ["https://localhost/hook", /public/],
  ])("rejects %s", async (url, msg) => {
    await expect(assertSafeWebhookUrl(url, false)).rejects.toThrow(msg);
  });
  it("accepts a public https IP and, in insecure mode, local http", async () => {
    await expect(assertSafeWebhookUrl("https://1.1.1.1/hook", false)).resolves.toBeInstanceOf(URL);
    await expect(assertSafeWebhookUrl("http://127.0.0.1:9/hook", true)).resolves.toBeInstanceOf(URL);
  });
});

describe("deliverWebhook", () => {
  let received: { headers: IncomingHttpHeaders; body: string } | undefined;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      received = { headers: req.headers, body };
      res.writeHead(204).end();
    });
  });
  let url: string;
  beforeAll(async () => {
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://localhost:${(server.address() as AddressInfo).port}/hook`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it("posts a body the receiver can verify with the shared secret", async () => {
    expect(await deliverWebhook(url, { hello: "world" }, "s3cret", { allowInsecure: true })).toBe(204);
    const ts = Number(received!.headers["x-gpt-timestamp"]);
    expect(received!.headers["x-gpt-signature"]).toBe(`sha256=${sign("s3cret", ts, received!.body)}`);
    expect(JSON.parse(received!.body)).toEqual({ hello: "world" });
  });

  it("refuses to connect to a private address outside insecure mode", async () => {
    await expect(deliverWebhook(url.replace("http:", "https:"), {}, "s", { allowInsecure: false })).rejects.toThrow(/public|private/);
  });
});

describe("matchAlerts", () => {
  const rule = (over: Partial<DeliverableRule> = {}): DeliverableRule => ({
    id: "r1",
    gpuModel: "H100",
    pricingType: null,
    maxPricePerGpuHour: 2,
    webhookUrl: "https://example.com",
    cooldownMinutes: 60,
    lastFiredAt: null,
    createdAt: "",
    signingSecret: "s",
    ...over,
  });
  const obs = (price: number, pricingType: Observation["pricingType"] = "on_demand", gpuModel = "H100"): Observation => ({
    provider: "p",
    gpuModel,
    pricingType,
    location: "x",
    pricePerGpuHour: price,
    available: null,
  });

  it("returns the cheapest qualifying observation per rule", () => {
    const [m] = matchAlerts([rule()], [obs(1.9), obs(1.5, "spot"), obs(2.5), obs(0.5, "on_demand", "A100-80GB")]);
    expect(m!.observation.pricePerGpuHour).toBe(1.5);
  });
  it("respects pricing type and threshold", () => {
    expect(matchAlerts([rule({ pricingType: "on_demand" })], [obs(1.5, "spot")])).toEqual([]);
    expect(matchAlerts([rule()], [obs(2.01)])).toEqual([]);
    expect(matchAlerts([rule()], [obs(2)])).toHaveLength(1);
  });
});
