import type { Offer } from "../domain/gpu.js";

export type FetchJson = (url: string, init?: RequestInit) => Promise<unknown>;

/** A price source. Add a provider by implementing this and listing it in collectors/index.ts. */
export interface Collector {
  readonly provider: string;
  collect(fetchJson: FetchJson): Promise<Offer[]>;
}
