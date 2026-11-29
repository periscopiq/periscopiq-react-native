// Vendored from the PeriscopIQ monorepo (packages/shared-sdk-core/src/index.ts). MIT License, Copyright (c) 2026 PeriscopIQ.
// Keep in sync with the upstream source; do not edit locally except to fix imports.

export const MAX_EVENTS_PER_BATCH = 100;
export const MAX_BATCH_BYTES = 64 * 1024;
const EVENT_NAME = /^[a-z][a-z0-9_.]{0,63}$/;
const PARAM_KEY = /^[A-Za-z][A-Za-z0-9_.-]{0,31}$/;
const MAX_SEND_ATTEMPTS = 5;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RETRY_DELAY_MS = 30_000;

export function isValidEventName(name: string): boolean {
  return typeof name === "string" && EVENT_NAME.test(name);
}

export function isValidNumber(value: number): boolean {
  return (
    Number.isFinite(value) &&
    !(Number.isInteger(value) && Math.abs(value) >= 2 ** 24) &&
    Math.abs(value) <= 1e12
  );
}

export function isValidParams(
  params: unknown,
): params is Record<string, string | number | boolean> {
  if (params === undefined) return true;
  if (params === null || typeof params !== "object" || Array.isArray(params)) return false;
  try {
    const keys = Reflect.ownKeys(params);
    if (keys.some((key) => typeof key !== "string")) return false;
    const entries = Object.entries(params);
    return (
      entries.length === keys.length &&
      entries.length <= 10 &&
      entries.every(
        ([key, item]) =>
          PARAM_KEY.test(key) &&
          key.trim() === key &&
          (typeof item === "string"
            ? item.length <= 100
            : typeof item === "number"
              ? isValidNumber(item)
              : typeof item === "boolean"),
      )
    );
  } catch {
    return false;
  }
}

export type TransportResponse = {
  status: number;
  headers: { get(name: string): string | null };
};

export type TransportRequest = {
  url: string;
  init: {
    method: "POST";
    headers: Record<string, string>;
    body: string;
    keepalive: true;
    signal?: AbortSignal;
  };
};

export type BatchSendResult = "accepted" | "unauthorized" | "dropped" | "cancelled";

export function utf8ByteLength(value: string): number {
  let length = 0;
  for (const character of value) {
    const codePoint = character.codePointAt(0)!;
    length += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
  }
  return length;
}

export function fitBatch<T>(
  events: readonly T[],
  maxEvents: number,
  createPayload: (batchEvents: T[]) => string,
): { events: T[]; payload: string } | undefined {
  let batchEvents = events.slice(0, maxEvents);
  while (batchEvents.length > 0) {
    const payload = createPayload(batchEvents);
    if (utf8ByteLength(payload) <= MAX_BATCH_BYTES) return { events: batchEvents, payload };
    batchEvents = batchEvents.slice(0, -1);
  }
  return undefined;
}

export function retryDelay(attempt: number, random = Math.random): number {
  const maximum = Math.min(500 * 2 ** (attempt - 1), MAX_RETRY_DELAY_MS);
  const sample = random();
  return Number.isFinite(sample) ? Math.floor(Math.max(0, Math.min(sample, 1)) * maximum) : 0;
}

export function retryAfterMs(
  headers: { get(name: string): string | null },
  now = Date.now(),
): number | undefined {
  const value = headers.get("retry-after");
  if (value === null) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) {
    const milliseconds = seconds * 1000;
    return Number.isFinite(milliseconds) ? milliseconds : undefined;
  }
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

export async function sendBatch(options: {
  url: string;
  apiKey: string;
  idempotencyKey: string;
  body: string;
  transport: (request: TransportRequest) => Promise<TransportResponse>;
  wait?: (milliseconds: number) => Promise<void>;
  random?: () => number;
  shouldContinue?: () => boolean;
  signal?: AbortSignal;
}): Promise<BatchSendResult> {
  const random = options.random ?? Math.random;
  const waitForRetry = async (milliseconds: number): Promise<boolean> => {
    if (options.signal?.aborted) return false;
    let cancelWait: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const cancellation =
        options.signal === undefined
          ? undefined
          : new Promise<void>((resolve) => {
              cancelWait = resolve;
              if (options.signal!.aborted) cancelWait();
              else options.signal!.addEventListener("abort", cancelWait, { once: true });
            });
      const waiting =
        options.wait === undefined
          ? new Promise<void>((resolve) => {
              timer = setTimeout(resolve, milliseconds);
            })
          : options.wait(milliseconds);
      await Promise.race([
        waiting,
        ...(cancellation === undefined ? [] : [cancellation]),
      ]);
      return !options.signal?.aborted;
    } catch {
      return false;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (cancelWait !== undefined) {
        options.signal?.removeEventListener("abort", cancelWait);
      }
    }
  };

  for (let attempt = 1; attempt <= MAX_SEND_ATTEMPTS; attempt += 1) {
    if (options.shouldContinue?.() === false || options.signal?.aborted) return "cancelled";
    let response: TransportResponse | undefined;
    let failed = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const controller = typeof AbortController === "undefined" ? undefined : new AbortController();
    let cancelRequest: (() => void) | undefined;
    const cancellation =
      options.signal === undefined
        ? undefined
        : new Promise<never>((_resolve, reject) => {
            cancelRequest = () => {
              controller?.abort();
              reject(new Error("request cancelled"));
            };
            if (options.signal!.aborted) cancelRequest();
            else options.signal!.addEventListener("abort", cancelRequest, { once: true });
          });
    try {
      response = await Promise.race([
        Promise.resolve().then(() =>
          options.signal?.aborted
            ? Promise.reject(new Error("request cancelled"))
            : options.transport({
                url: options.url,
                init: {
                  method: "POST",
                  headers: {
                    authorization: `Bearer ${options.apiKey}`,
                    "content-type": "application/json",
                    "idempotency-key": options.idempotencyKey,
                  },
                  body: options.body,
                  keepalive: true,
                  ...(controller === undefined ? {} : { signal: controller.signal }),
                },
              }),
        ),
        new Promise<never>((_resolve, reject) => {
          timeout = setTimeout(() => {
            controller?.abort();
            reject(new Error("request timed out"));
          }, REQUEST_TIMEOUT_MS);
        }),
        ...(cancellation === undefined ? [] : [cancellation]),
      ]);
    } catch {
      failed = true;
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
      if (cancelRequest !== undefined) {
        options.signal?.removeEventListener("abort", cancelRequest);
      }
    }

    if (failed) {
      if (options.signal?.aborted) return "cancelled";
      if (attempt === MAX_SEND_ATTEMPTS) return "dropped";
      let delay: number;
      try {
        delay = retryDelay(attempt, random);
      } catch {
        return "dropped";
      }
      if (!(await waitForRetry(delay))) {
        return options.signal?.aborted ? "cancelled" : "dropped";
      }
      continue;
    }

    if (response === undefined) return "dropped";
    if (response.status === 202) return "accepted";
    if (response.status === 401) return "unauthorized";
    if (attempt === MAX_SEND_ATTEMPTS || (response.status !== 429 && response.status < 500)) {
      return "dropped";
    }
    let delay: number;
    try {
      const retryAfter = response.status === 429 ? retryAfterMs(response.headers) : undefined;
      if (retryAfter !== undefined && retryAfter > MAX_RETRY_DELAY_MS) return "dropped";
      delay = retryAfter ?? retryDelay(attempt, random);
    } catch {
      return "dropped";
    }
    if (!(await waitForRetry(delay))) return options.signal?.aborted ? "cancelled" : "dropped";
  }
  return "dropped";
}
