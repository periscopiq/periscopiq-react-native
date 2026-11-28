// Vendored from the PeriscopIQ monorepo (packages/conformance/src/driver.ts). MIT License, Copyright (c) 2026 PeriscopIQ.
// Keep in sync with the upstream source; do not edit locally except to fix imports.

import type { MockIngestServer } from "./mock-ingest";

export type ConformanceDriver = {
  initialize(server: MockIngestServer, batchSize?: number): void;
  record(name: string): void;
  recordGeneric(name: string): void;
  flush(): Promise<void>;
  optOut(): void;
  optIn(): void;
};
