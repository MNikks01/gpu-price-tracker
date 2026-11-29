import type { FetchJson } from "./types.js";

export function createFetchJson(timeoutMs = 30_000): FetchJson {
  return async (url, init) => {
    const res = await fetch(url, {
      ...init,
      headers: { "user-agent": "gpu-price-tracker/0.1", accept: "application/json", ...init?.headers },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`GET ${new URL(url).host} -> HTTP ${res.status}`);
    return (await res.json()) as unknown;
  };
}
