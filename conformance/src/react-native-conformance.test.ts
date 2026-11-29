// Vendored from the PeriscopIQ monorepo (packages/conformance/src/react-native-conformance.test.ts). MIT License, Copyright (c) 2026 PeriscopIQ.
// Keep in sync with the upstream source; do not edit locally except to fix imports.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { validateBatch } from "./vendor/schemas";
import { assertConformantRequests } from "./assertions";
import { MockIngestServer, type ScriptedResponse } from "./mock-ingest";
import scenarios from "../scenarios.json";
import { createReactNativeDriver, type ReactNativePlatform } from "./react-native-driver";
import { configure, createNavigationHandlers } from "../../src/index";

type Scenario = {
  id: string;
  input?: { events?: number; batchSize?: number };
  responses?: ScriptedResponse[];
  expectedAttempts?: number;
  expectedBatchSizes?: number[];
  expectedRetryAfterMs?: number;
  expectedPrivacyMode?: "zero_id" | "cohort";
  forbidCohortHash?: boolean;
  expectedMethod?: string;
};

const sharedScenarios = scenarios as { version: 1; scenarios: Scenario[] };
const platforms: ReactNativePlatform[] = ["ios", "android"];

function getScenario(id: string): Scenario {
  const scenario = sharedScenarios.scenarios.find((item) => item.id === id);
  if (scenario === undefined) throw new Error(`Unknown conformance scenario: ${id}`);
  return scenario;
}

function eventCount(body: string): number {
  const payload = JSON.parse(body) as { events: unknown[] };
  return payload.events.length;
}

describe.each(platforms)("React Native %s conformance", (platform) => {
  let server: MockIngestServer;
  let driver: ReturnType<typeof createReactNativeDriver>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
    server = new MockIngestServer();
    driver = createReactNativeDriver(platform);
  });

  afterEach(() => {
    driver.optOut();
    driver.close();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("uses the shared conformance scenario list", () => {
    expect(sharedScenarios.version).toBe(1);
    expect(sharedScenarios.scenarios.map(({ id }) => id)).toEqual([
      "batching",
      "retry-429",
      "retry-5xx",
      "retry-timeout",
      "retry-limit",
      "opt-out",
      "privacy-mode",
      "payload-validity",
    ]);
  });

  it("batches events according to the shared fixture and emits the native platform context", async () => {
    const scenario = getScenario("batching");
    server.script(...(scenario.responses ?? []));
    driver.initialize(server, scenario.input?.batchSize);
    for (let index = 0; index < (scenario.input?.events ?? 0); index += 1) {
      driver.record(`event_${index}`);
    }
    await driver.flush();

    assertConformantRequests(server.requests);
    expect(server.requests.map(({ body }) => eventCount(body))).toEqual(
      scenario.expectedBatchSizes,
    );
    for (const request of server.requests) {
      const payload = JSON.parse(request.body) as {
        context: { platform: string };
        events: unknown[];
      };
      expect(payload.context.platform).toBe(platform);
      expect(validateBatch(JSON.parse(request.body)).ok).toBe(true);
    }
  });

  it("coalesces concurrent flush calls without sending duplicate batches", async () => {
    driver.initialize(server);
    driver.record("concurrent_flush");
    const first = driver.flush();
    const second = driver.flush();

    await Promise.all([first, second]);

    expect(server.requests).toHaveLength(1);
    assertConformantRequests(server.requests);
  });

  it("retries 429 with Retry-After and preserves the same batch identity", async () => {
    const scenario = getScenario("retry-429");
    const expectedAttempts = scenario.expectedAttempts ?? 2;
    server.script(...(scenario.responses ?? []));
    driver.initialize(server);
    driver.record("rate_limited");
    const flushing = driver.flush();
    await vi.advanceTimersByTimeAsync((scenario.expectedRetryAfterMs ?? 0) - 1);
    expect(server.requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await flushing;

    expect(server.requests).toHaveLength(expectedAttempts);
    expect(server.requests[0]?.body).toBe(server.requests[1]?.body);
    expect(server.requests[0]?.headers.get("idempotency-key")).toBe(
      server.requests[1]?.headers.get("idempotency-key"),
    );
    assertConformantRequests(server.requests);
  });

  it.each(["retry-5xx", "retry-timeout"] as const)(
    "retries the shared %s scenario with the original idempotency key",
    async (scenarioId) => {
      const scenario = getScenario(scenarioId);
      const expectedAttempts = scenario.expectedAttempts ?? 2;
      server.script(...(scenario.responses ?? []));
      driver.initialize(server);
      driver.record("retry_me");
      const flushing = driver.flush();
      for (let tick = 0; tick < 10 && server.requests.length < 2; tick += 1) {
        await vi.advanceTimersByTimeAsync(50);
      }
      await flushing;

      expect(server.requests).toHaveLength(expectedAttempts);
      expect(server.requests[0]?.body).toBe(server.requests[1]?.body);
      expect(server.requests[0]?.headers.get("idempotency-key")).toBe(
        server.requests[1]?.headers.get("idempotency-key"),
      );
      assertConformantRequests(server.requests);
    },
  );

  it("stops retrying at the shared attempt limit", async () => {
    const scenario = getScenario("retry-limit");
    const expectedAttempts = scenario.expectedAttempts ?? 5;
    server.script(...(scenario.responses ?? []));
    driver.initialize(server);
    driver.record("retry_limit");
    const flushing = driver.flush();
    for (let tick = 0; tick < 10 && server.requests.length < expectedAttempts; tick += 1) {
      await vi.advanceTimersByTimeAsync(50);
    }
    await flushing;

    expect(server.requests).toHaveLength(expectedAttempts);
    expect(new Set(server.requests.map(({ headers }) => headers.get("idempotency-key"))).size).toBe(
      1,
    );
  });

  it("discards queued events after opt-out", async () => {
    const scenario = getScenario("opt-out");
    const expectedAttempts = scenario.expectedAttempts ?? 0;
    driver.initialize(server);
    driver.record("before_opt_out");
    driver.optOut();
    await driver.flush();
    driver.recordGeneric("after_opt_out");
    await driver.flush();
    expect(server.requests).toHaveLength(expectedAttempts);
  });

  it("stays Zero-ID and rejects a runtime privacy-mode override", async () => {
    const scenario = getScenario("privacy-mode");
    driver.initialize(server);
    driver.record("zero_id_only");
    await driver.flush();

    const payload = JSON.parse(server.requests[0]!.body) as Record<string, unknown>;
    expect(payload.privacyMode).toBe(scenario.expectedPrivacyMode);
    expect(
      (payload.events as Record<string, unknown>[]).every(
        (item) => scenario.forbidCohortHash !== true || !("cohortHash" in item),
      ),
    ).toBe(true);
    expect(() =>
      configure({
        appId: "app_test000000000000000000000000",
        ingestKey: "pq_ing_production_123456789012345678901234",
        appVersion: "1.2.3",
        platform,
        osMajor: 17,
        deviceClass: "phone",
        locale: "en-US",
        privacyMode: "cohort",
      } as never),
    ).toThrow("unknown configure option");
    assertConformantRequests(server.requests);
  });

  it("sends authenticated POST requests with valid batch.v1 payloads", async () => {
    const scenario = getScenario("payload-validity");
    server.script(...(scenario.responses ?? []));
    driver.initialize(server);
    driver.recordGeneric("valid_payload");
    await driver.flush();

    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]?.method).toBe(scenario.expectedMethod);
    assertConformantRequests(server.requests);
  });

  it("tracks normalized navigation route changes without reading route parameters", async () => {
    const client = configure({
      appId: "app_test000000000000000000000000",
      ingestKey: "pq_ing_production_123456789012345678901234",
      appVersion: "1.2.3",
      platform,
      osMajor: 17,
      deviceClass: "phone",
      locale: "en-US",
      batchSize: 100,
      automaticEvents: { launch: false, foreground: false },
      transport: ({ url, init }) => server.fetch(url, init),
    });
    let routeName = "Home";
    const handlers = createNavigationHandlers(
      client,
      () => ({ name: routeName }),
      (name) => ({ Home: "page.home", Checkout: "page.checkout" })[name],
    );
    handlers.onReady();
    handlers.onStateChange();
    routeName = "Checkout";
    handlers.onStateChange();
    await client.flush();
    client.close();

    const payload = JSON.parse(server.requests[0]!.body) as {
      events: Array<{ name: string }>;
    };
    expect(payload.events.map(({ name }) => name)).toEqual(["page.home", "page.checkout"]);
  });

  it("closes an in-memory session and flushes on app background", async () => {
    const client = configure({
      appId: "app_test000000000000000000000000",
      ingestKey: "pq_ing_production_123456789012345678901234",
      appVersion: "1.2.3",
      platform,
      osMajor: 17,
      deviceClass: "phone",
      locale: "en-US",
      batchSize: 100,
      automaticEvents: { launch: false, foreground: false },
      transport: ({ url, init }) => server.fetch(url, init),
    });
    let listener: ((state: string) => void) | undefined;
    const stop = client.observeAppState({
      currentState: "active",
      addEventListener: (_event, callback) => {
        listener = callback;
        return { remove: () => (listener = undefined) };
      },
    });
    client.view("page.home");
    listener?.("background");
    await vi.advanceTimersByTimeAsync(0);
    stop();
    client.close();

    const body = server.requests[0]?.body ?? "";
    expect(body).toContain('"type":"session"');
    expect(body).not.toContain("sessionId");
    expect(body).not.toContain("cohortHash");
    assertConformantRequests(server.requests);
  });

  it("waits for background rather than ending a session on inactive", async () => {
    const client = configure({
      appId: "app_test000000000000000000000000",
      ingestKey: "pq_ing_production_123456789012345678901234",
      appVersion: "1.2.3",
      platform,
      osMajor: 17,
      deviceClass: "phone",
      locale: "en-US",
      batchSize: 100,
      automaticEvents: { launch: false, foreground: false },
      transport: ({ url, init }) => server.fetch(url, init),
    });
    let listener: ((state: string) => void) | undefined;
    const stop = client.observeAppState({
      currentState: "active",
      addEventListener: (_event, callback) => {
        listener = callback;
        return { remove: () => (listener = undefined) };
      },
    });
    client.view("page.home");
    listener?.("inactive");
    await vi.advanceTimersByTimeAsync(0);
    expect(server.requests).toHaveLength(0);

    listener?.("background");
    await vi.advanceTimersByTimeAsync(0);
    stop();
    client.close();

    expect(server.requests).toHaveLength(1);
    const events = (JSON.parse(server.requests[0]!.body) as { events: unknown[] }).events;
    expect(events).toHaveLength(2);
    expect(events.some((event) => (event as { type: string }).type === "session")).toBe(true);
    assertConformantRequests(server.requests);
  });

  it("uses a cryptographic UUID for batch idempotency", async () => {
    const randomUUID = vi.fn(() => "123e4567-e89b-42d3-a456-426614174000");
    vi.stubGlobal("crypto", { randomUUID });
    const client = configure({
      appId: "app_test000000000000000000000000",
      ingestKey: "pq_ing_production_123456789012345678901234",
      appVersion: "1.2.3",
      platform,
      osMajor: 17,
      deviceClass: "phone",
      locale: "en-US",
      transport: ({ url, init }) => server.fetch(url, init),
    });
    client.event("secure_idempotency");
    await client.flush();
    client.close();

    expect(randomUUID).toHaveBeenCalledOnce();
    expect(server.requests[0]?.headers.get("idempotency-key")).toBe(
      "123e4567-e89b-42d3-a456-426614174000",
    );
    assertConformantRequests(server.requests);
  });

  it("uses cryptographic random bytes when randomUUID is unavailable", async () => {
    const getRandomValues = vi.fn((bytes: Uint8Array) => {
      bytes.fill(0);
      return bytes;
    });
    vi.stubGlobal("crypto", { getRandomValues });
    const client = configure({
      appId: "app_test000000000000000000000000",
      ingestKey: "pq_ing_production_123456789012345678901234",
      appVersion: "1.2.3",
      platform,
      osMajor: 17,
      deviceClass: "phone",
      locale: "en-US",
      transport: ({ url, init }) => server.fetch(url, init),
    });
    client.event("secure_fallback_idempotency");
    await client.flush();
    client.close();

    expect(getRandomValues).toHaveBeenCalledOnce();
    expect(server.requests[0]?.headers.get("idempotency-key")).toBe(
      "00000000-0000-4000-8000-000000000000",
    );
    assertConformantRequests(server.requests);
  });

  it.each([
    ["crypto is missing", undefined],
    [
      "crypto throws",
      {
        randomUUID: () => {
          throw new Error("boom");
        },
      },
    ],
  ])("still delivers events with a UUID v4 key when %s", async (_name, cryptoStub) => {
    vi.stubGlobal("crypto", cryptoStub);
    const client = configure({
      appId: "app_test000000000000000000000000",
      ingestKey: "pq_ing_production_123456789012345678901234",
      appVersion: "1.2.3",
      platform,
      osMajor: 17,
      deviceClass: "phone",
      locale: "en-US",
      transport: ({ url, init }) => server.fetch(url, init),
    });
    client.event("no_crypto_idempotency");
    await client.flush();
    client.close();

    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]?.headers.get("idempotency-key")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    assertConformantRequests(server.requests);
  });

  it("normalizes the device locale into the conformance payload", async () => {
    vi.stubGlobal("Intl", {
      DateTimeFormat: () => ({ resolvedOptions: () => ({ locale: "zh-Hans-CN" }) }),
    });
    const client = configure({
      appId: "app_test000000000000000000000000",
      ingestKey: "pq_ing_production_123456789012345678901234",
      appVersion: "1.2.3",
      platform,
      osMajor: 17,
      deviceClass: "phone",
      automaticEvents: { launch: false, foreground: false },
      transport: ({ url, init }) => server.fetch(url, init),
    });
    client.view("page.locale");
    await client.flush();
    client.close();

    const payload = JSON.parse(server.requests[0]!.body) as {
      context: { locale: string };
    };
    expect(payload.context.locale).toBe("zh-CN");
    assertConformantRequests(server.requests);
  });

  it("omits locale when the device locale has no region", async () => {
    vi.stubGlobal("Intl", {
      DateTimeFormat: () => ({ resolvedOptions: () => ({ locale: "en" }) }),
    });
    const client = configure({
      appId: "app_test000000000000000000000000",
      ingestKey: "pq_ing_production_123456789012345678901234",
      appVersion: "1.2.3",
      platform,
      osMajor: 17,
      deviceClass: "phone",
      automaticEvents: { launch: false, foreground: false },
      transport: ({ url, init }) => server.fetch(url, init),
    });
    client.view("page.locale");
    await client.flush();
    client.close();

    const payload = JSON.parse(server.requests[0]!.body) as {
      context: Record<string, unknown>;
    };
    expect(payload.context).not.toHaveProperty("locale");
    assertConformantRequests(server.requests);
  });

  it("stops collecting and clears pending events on close", async () => {
    const client = configure({
      appId: "app_test000000000000000000000000",
      ingestKey: "pq_ing_production_123456789012345678901234",
      appVersion: "1.2.3",
      platform,
      osMajor: 17,
      deviceClass: "phone",
      locale: "en-US",
      batchSize: 100,
      automaticEvents: { launch: false, foreground: false },
      transport: ({ url, init }) => server.fetch(url, init),
    });
    client.view("page.before_close");
    client.close();
    client.event("page.after_close");
    await client.flush();

    expect(server.requests).toHaveLength(0);
  });

  it("does not read or write persistent browser storage in Zero-ID mode", async () => {
    const reads = vi.fn();
    const writes = vi.fn();
    const storage = new Proxy(
      {},
      {
        get: (_target, key) => {
          reads();
          return key === "setItem" ? writes : reads;
        },
        set: () => {
          writes();
          return true;
        },
      },
    );
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("sessionStorage", storage);
    vi.stubGlobal("indexedDB", storage);
    driver.initialize(server);
    driver.record("memory_only");
    await driver.flush();

    expect(reads).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();
    expect(validateBatch(JSON.parse(server.requests[0]!.body)).ok).toBe(true);
  });
});
