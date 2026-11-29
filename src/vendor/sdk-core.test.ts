// Vendored from the PeriscopIQ monorepo (packages/shared-sdk-core/src/index.test.ts). MIT License, Copyright (c) 2026 PeriscopIQ.
// Keep in sync with the upstream source; do not edit locally except to fix imports.

import { describe, expect, it, vi } from "vitest";

import {
  fitBatch,
  isValidEventName,
  isValidNumber,
  isValidParams,
  sendBatch,
  utf8ByteLength,
} from "./sdk-core";

describe("SDK protocol core", () => {
  it("applies shared event and parameter boundaries", () => {
    expect(isValidEventName("page.checkout")).toBe(true);
    expect(isValidEventName("Page.checkout")).toBe(false);
    expect(isValidNumber(2 ** 24)).toBe(false);
    expect(isValidNumber(1.25)).toBe(true);
    expect(isValidParams({ source: "email", enabled: true, ratio: 0.5 })).toBe(true);
    expect(isValidParams({ value: 2 ** 24 })).toBe(false);
    expect(isValidParams({ [Symbol("unserialized")]: "value" })).toBe(false);
  });

  it("fits batches using UTF-8 bytes and the event cap", () => {
    expect(utf8ByteLength("é😀")).toBe(6);
    expect(fitBatch(["a", "b", "c"], 2, (items) => JSON.stringify(items))?.events).toEqual([
      "a",
      "b",
    ]);
  });

  it("retries the same request after transient responses", async () => {
    const requests: string[] = [];
    const waits: number[] = [];
    const result = await sendBatch({
      url: "https://ingest.example.test/v1/ingest",
      apiKey: "key",
      idempotencyKey: "same-key",
      body: "{}",
      transport: ({ init }) => {
        requests.push(`${init.headers["idempotency-key"]}:${init.body}`);
        return Promise.resolve({
          status: requests.length === 1 ? 503 : 202,
          headers: new Headers(),
        });
      },
      wait: (milliseconds) => {
        waits.push(milliseconds);
        return Promise.resolve();
      },
      random: () => 0,
    });

    expect(result).toBe("accepted");
    expect(requests).toEqual(["same-key:{}", "same-key:{}"]);
    expect(waits).toEqual([0]);
  });

  it("waits for Retry-After and does not retry unauthorized requests", async () => {
    const waits: number[] = [];
    const retry = vi.fn(() =>
      Promise.resolve({
        status: 429,
        headers: new Headers({ "retry-after": "2" }),
      }),
    );
    await sendBatch({
      url: "https://ingest.example.test/v1/ingest",
      apiKey: "key",
      idempotencyKey: "same-key",
      body: "{}",
      transport: retry,
      wait: (milliseconds) => {
        waits.push(milliseconds);
        return Promise.resolve();
      },
      random: () => 0,
    });
    expect(waits).toEqual([2000, 2000, 2000, 2000]);

    const unauthorized = vi.fn(() => Promise.resolve({ status: 401, headers: new Headers() }));
    await expect(
      sendBatch({
        url: "https://ingest.example.test/v1/ingest",
        apiKey: "key",
        idempotencyKey: "same-key",
        body: "{}",
        transport: unauthorized,
      }),
    ).resolves.toBe("unauthorized");
    expect(unauthorized).toHaveBeenCalledOnce();
  });

  it("aborts a transport that never settles and retries within the attempt limit", async () => {
    vi.useFakeTimers();
    const signals: Array<AbortSignal | undefined> = [];
    let attempts = 0;
    const sending = sendBatch({
      url: "https://ingest.example.test/v1/ingest",
      apiKey: "key",
      idempotencyKey: "same-key",
      body: "{}",
      transport: ({ init }) => {
        attempts += 1;
        signals.push(init.signal);
        return attempts === 1
          ? new Promise(() => {})
          : Promise.resolve({ status: 202, headers: new Headers() });
      },
      wait: () => Promise.resolve(),
      random: () => 0,
    });

    await vi.advanceTimersByTimeAsync(10_000);
    await expect(sending).resolves.toBe("accepted");
    expect(attempts).toBe(2);
    expect(signals[0]?.aborted).toBe(true);
    vi.useRealTimers();
  });

  it("cancels an in-flight batch when its caller aborts", async () => {
    const cancellation = new AbortController();
    let requestSignal: AbortSignal | undefined;
    const sending = sendBatch({
      url: "https://ingest.example.test/v1/ingest",
      apiKey: "key",
      idempotencyKey: "same-key",
      body: "{}",
      transport: ({ init }) => {
        requestSignal = init.signal;
        return new Promise(() => {});
      },
      signal: cancellation.signal,
    });

    await Promise.resolve();
    cancellation.abort();
    await expect(sending).resolves.toBe("cancelled");
    expect(requestSignal?.aborted).toBe(true);
  });

  it("drops a rate-limited batch instead of waiting beyond the retry bound", async () => {
    const transport = vi.fn(() =>
      Promise.resolve({
        status: 429,
        headers: new Headers({ "retry-after": "31" }),
      }),
    );

    await expect(
      sendBatch({
        url: "https://ingest.example.test/v1/ingest",
        apiKey: "key",
        idempotencyKey: "same-key",
        body: "{}",
        transport,
      }),
    ).resolves.toBe("dropped");
    expect(transport).toHaveBeenCalledOnce();
  });

  it("contains retry-policy failures instead of rejecting flush", async () => {
    await expect(
      sendBatch({
        url: "https://ingest.example.test/v1/ingest",
        apiKey: "key",
        idempotencyKey: "same-key",
        body: "{}",
        transport: () => Promise.resolve({ status: 503, headers: new Headers() }),
        random: () => {
          throw new Error("test failure");
        },
      }),
    ).resolves.toBe("dropped");
  });
});
