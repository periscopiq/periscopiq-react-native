// Vendored from the PeriscopIQ monorepo (packages/conformance/src/react-native-driver.ts). MIT License, Copyright (c) 2026 PeriscopIQ.
// Keep in sync with the upstream source; do not edit locally except to fix imports.

import { configure, type ReactNativeAnalytics } from "../../src/index";

import type { ConformanceDriver } from "./driver";
import type { MockIngestServer } from "./mock-ingest";

export type ReactNativePlatform = "ios" | "android";

const options = {
  appId: "app_test000000000000000000000000",
  ingestKey: "pq_ing_production_123456789012345678901234",
  appVersion: "1.2.3",
  endpoint: "https://ingest.example.test/v1/ingest",
  locale: "en-US",
  osMajor: 17,
  deviceClass: "phone" as const,
  automaticEvents: { launch: false, foreground: false },
  random: () => 0,
};

export function createReactNativeDriver(
  platform: ReactNativePlatform,
): ConformanceDriver & { close(): void } {
  let client: ReactNativeAnalytics | undefined;
  return {
    initialize(server: MockIngestServer, batchSize = 25): void {
      client = configure({
        ...options,
        platform,
        batchSize,
        transport: ({ url, init }) => server.fetch(url, init),
      });
    },
    record(name: string): void {
      client?.view(name);
    },
    recordGeneric(name: string): void {
      client?.event(name);
    },
    flush: async (): Promise<void> => client?.flush(),
    optOut: (): void => client?.optOut(),
    optIn: (): void => client?.optIn(),
    close(): void {
      client?.close();
      client = undefined;
    },
  };
}
