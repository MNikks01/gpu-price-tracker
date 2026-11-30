import { createHmac } from "node:crypto";
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { promises as dns } from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";

const blocked = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  blocked.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
  ["64:ff9b::", 96],
] as const)
  blocked.addSubnet(net, prefix, "ipv6");

/** True for loopback, private, link-local, CGNAT, multicast and reserved addresses, including IPv4-mapped IPv6. */
export function isPrivateAddress(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return blocked.check(mapped[1]!, "ipv4");
  const family = isIP(ip);
  if (family === 0) return true;
  return blocked.check(ip, family === 4 ? "ipv4" : "ipv6");
}

export class UnsafeWebhookError extends Error {}

/** Rejects URLs a webhook must never target. With allowInsecure (dev/test), http and private hosts are allowed. */
export async function assertSafeWebhookUrl(raw: string, allowInsecure: boolean): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeWebhookError("webhookUrl is not a valid URL");
  }
  if (url.username || url.password) throw new UnsafeWebhookError("webhookUrl must not contain credentials");
  if (url.protocol !== "https:" && !(allowInsecure && url.protocol === "http:")) throw new UnsafeWebhookError("webhookUrl must use https");
  if (allowInsecure) return url;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [host] : (await dns.lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
  if (addresses.length === 0) throw new UnsafeWebhookError("webhookUrl host does not resolve");
  if (addresses.some(isPrivateAddress)) throw new UnsafeWebhookError("webhookUrl must resolve to a public address");
  return url;
}

export const sign = (secret: string, timestamp: number, body: string) =>
  createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");

export interface DeliveryOptions {
  allowInsecure: boolean;
  timeoutMs?: number;
}

/**
 * POSTs a signed JSON payload. The IP check runs inside DNS lookup at connect time, so a host
 * that re-resolves to a private address (DNS rebinding) is still refused. Redirects are not followed.
 */
export async function deliverWebhook(rawUrl: string, payload: unknown, secret: string, opts: DeliveryOptions): Promise<number> {
  const url = await assertSafeWebhookUrl(rawUrl, opts.allowInsecure);
  const body = JSON.stringify(payload);
  const timestamp = Math.floor(Date.now() / 1000);
  const lookup: typeof dnsLookup = ((
    hostname: string,
    options: object,
    cb: (err: Error | null, address: string | LookupAddress[], family?: number) => void,
  ) =>
    dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return cb(err, []);
      const list = addresses;
      if (!opts.allowInsecure && list.some((a) => isPrivateAddress(a.address)))
        return cb(new UnsafeWebhookError("resolved to a private address"), []);
      if ((options as { all?: boolean }).all) return cb(null, list);
      cb(null, list[0]!.address, list[0]!.family);
    })) as typeof dnsLookup;

  const client = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = client.request(
      url,
      {
        method: "POST",
        lookup,
        timeout: opts.timeoutMs ?? 5000,
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body),
          "user-agent": "gpu-price-tracker-webhooks/0.1",
          "x-gpt-timestamp": String(timestamp),
          "x-gpt-signature": `sha256=${sign(secret, timestamp, body)}`,
        },
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode ?? 0));
      },
    );
    req.on("timeout", () => req.destroy(new Error("webhook timed out")));
    req.on("error", reject);
    req.end(body);
  });
}
