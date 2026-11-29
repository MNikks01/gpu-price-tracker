import { azureCollector } from "./azure.js";
import { runpodCollector } from "./runpod.js";
import type { Collector } from "./types.js";
import { vastCollector } from "./vast.js";

export const COLLECTORS: readonly Collector[] = [vastCollector, runpodCollector, azureCollector];
export type { Collector, FetchJson } from "./types.js";
