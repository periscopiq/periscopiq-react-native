// Vendored from the PeriscopIQ monorepo (packages/conformance/src/mock-ingest.ts). MIT License, Copyright (c) 2026 PeriscopIQ.
// Keep in sync with the upstream source; do not edit locally except to fix imports.

export type ScriptedResponse =
  | { status: number; headers?: Record<string, string>; timeout?: never }
  | { timeout: true; timeoutMs?: number; status?: never; headers?: never };

export type RecordedRequest = {
  url: string;
  method: string;
  headers: Headers;
  body: string;
};

export class MockIngestServer {
  readonly requests: RecordedRequest[] = [];
  private readonly responses: ScriptedResponse[] = [];

  script(...responses: ScriptedResponse[]): void {
    this.responses.push(...responses);
  }

  readonly fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const body = typeof init?.body === "string" ? init.body : "";
    this.requests.push({
      url: input instanceof Request ? input.url : input.toString(),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body,
    });

    const scripted = this.responses.shift() ?? { status: 202 };
    if ("timeout" in scripted && scripted.timeout) {
      return new Promise<Response>((_resolve, reject) => {
        setTimeout(
          () => reject(new TypeError("Mock ingest request timed out")),
          scripted.timeoutMs ?? 50,
        );
      });
    }
    return Promise.resolve(
      new Response(null, {
        status: scripted.status,
        ...(scripted.headers === undefined ? {} : { headers: scripted.headers }),
      }),
    );
  };
}
