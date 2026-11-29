// Vendored from the PeriscopIQ monorepo (packages/conformance/src/assertions.ts). MIT License, Copyright (c) 2026 PeriscopIQ.
// Keep in sync with the upstream source; do not edit locally except to fix imports.

import { validateBatch } from "./vendor/schemas";

import type { RecordedRequest } from "./mock-ingest";

export function assertConformantRequests(requests: readonly RecordedRequest[]): void {
  for (const request of requests) {
    if (request.method !== "POST" || request.headers.get("content-type") !== "application/json") {
      throw new Error("SDK request must be a JSON POST");
    }
    const authorization = request.headers.get("authorization");
    const idempotencyKey = request.headers.get("idempotency-key");
    if (
      authorization === null ||
      !authorization.startsWith("Bearer ") ||
      idempotencyKey === null ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idempotencyKey)
    ) {
      throw new Error("SDK request is missing authentication or idempotency metadata");
    }
    if (new URL(request.url).search !== "") {
      throw new Error("SDK request must not put credentials in the URL");
    }
    let payload: unknown;
    try {
      payload = JSON.parse(request.body);
    } catch {
      throw new Error("SDK request body is not JSON");
    }
    const validation = validateBatch(payload);
    if (!validation.ok) throw new Error("SDK request does not match batch.v1");
    if (validation.batch.privacyMode !== "zero_id") {
      throw new Error("Zero-ID SDK must not switch privacy modes");
    }
    if (validation.batch.events.some((event) => "cohortHash" in event)) {
      throw new Error("Zero-ID SDK request contains a cohort identifier");
    }
  }
}
