import { afterEach, describe, expect, it, vi } from "vitest";

import { configure } from "./index";

const baseOptions = {
  appId: "app_test000000000000000000000000",
  ingestKey: "pq_ing_production_123456789012345678901234",
  appVersion: "1.2.3",
  platform: "ios" as const,
  osMajor: 17,
  deviceClass: "phone" as const,
  automaticEvents: { launch: false, foreground: false },
};

async function capturedLocale(locale?: string): Promise<string | undefined> {
  let payload: string | undefined;
  const analytics = configure({
    ...baseOptions,
    ...(locale === undefined ? {} : { locale }),
    transport: ({ init }) => {
      payload = init.body;
      return Promise.resolve({ status: 202, headers: new Headers() });
    },
  });
  analytics.view("page.locale");
  await analytics.flush();
  analytics.close();

  if (payload === undefined) throw new Error("Expected an ingest request");
  return (JSON.parse(payload) as { context: { locale?: string } }).context.locale;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("device locale", () => {
  it("uses Intl locale and drops script subtags while retaining region", async () => {
    vi.stubGlobal("Intl", {
      DateTimeFormat: () => ({ resolvedOptions: () => ({ locale: "zh-Hans-CN" }) }),
    });
    await expect(capturedLocale()).resolves.toBe("zh-CN");
  });

  it("omits a locale without an alpha-2 region", async () => {
    vi.stubGlobal("Intl", {
      DateTimeFormat: () => ({ resolvedOptions: () => ({ locale: "en" }) }),
    });

    await expect(capturedLocale()).resolves.toBeUndefined();
  });

  it("normalizes the region after script and extension subtags", async () => {
    await expect(capturedLocale("zh-Hant-TW-u-ca-gregory")).resolves.toBe("zh-TW");
  });

  it("canonicalizes deprecated region aliases to ISO regions", async () => {
    await expect(capturedLocale("en-UK")).resolves.toBe("en-GB");
  });

  it("normalizes explicit locale and gives it precedence", async () => {
    vi.stubGlobal("Intl", {
      DateTimeFormat: () => ({ resolvedOptions: () => ({ locale: "de-DE" }) }),
    });

    await expect(capturedLocale("en_US")).resolves.toBe("en-US");
  });

  it("uses an available React Native locale when Intl provides no region", async () => {
    vi.stubGlobal("Intl", {
      DateTimeFormat: () => ({ resolvedOptions: () => ({ locale: "en" }) }),
    });
    vi.stubGlobal(
      "require",
      vi.fn(() => ({ I18nManager: { localeIdentifier: "en_US" } })),
    );

    await expect(capturedLocale()).resolves.toBe("en-US");
  });

  it("omits an invalid explicit locale", async () => {
    await expect(capturedLocale("invalid_locale")).resolves.toBeUndefined();
  });
});

describe("API validation", () => {
  it.each([
    "http://ingest.example.test/v1/ingest",
    "https://user:password@ingest.example.test/v1/ingest",
    "https://ingest.example.test/v1/ingest?token=secret",
    "https://ingest.example.test/v1/ingest#fragment",
  ])("rejects an unsafe endpoint: %s", (endpoint) => {
    expect(() => configure({ ...baseOptions, endpoint })).toThrow("invalid endpoint");
  });

  it("drops info values that are not strings or booleans", async () => {
    let payload: string | undefined;
    const analytics = configure({
      ...baseOptions,
      locale: "en-US",
      transport: ({ init }) => {
        payload = init.body;
        return Promise.resolve({ status: 202, headers: new Headers() });
      },
    });

    analytics.info("app.configured", 42 as never);
    await analytics.flush();
    analytics.close();

    expect(payload).toBeUndefined();
  });

  it("reports invalid variant inputs without throwing", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const analytics = configure({ ...baseOptions, debug: true });

    expect(analytics.variant("experiment", null as never)).toBeUndefined();
    expect(warning).toHaveBeenCalledWith("[PeriscopIQ] invalid experiment");
    analytics.close();
  });

  it("handles a failing variant random source without throwing", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const analytics = configure({
      ...baseOptions,
      debug: true,
      random: () => {
        throw new Error("test failure");
      },
    });

    expect(
      analytics.variant("experiment", [
        { name: "variant_a", weight: 1 },
        { name: "variant_b", weight: 1 },
      ]),
    ).toBeUndefined();
    expect(warning).toHaveBeenCalledWith("[PeriscopIQ] variant assignment failed");
    analytics.close();
  });

  it("aborts an in-flight batch on opt-out without retrying it", async () => {
    let requestSignal: AbortSignal | undefined;
    const analytics = configure({
      ...baseOptions,
      locale: "en-US",
      transport: ({ init }) => {
        requestSignal = init.signal;
        return new Promise<{ status: number; headers: Headers }>(() => {});
      },
    });

    analytics.view("page.privacy");
    const flushing = analytics.flush();
    await Promise.resolve();
    analytics.optOut();
    await expect(flushing).resolves.toBeUndefined();
    expect(requestSignal?.aborted).toBe(true);
    analytics.close();
  });

  it("removes AppState listeners on close", () => {
    const remove = vi.fn();
    const addEventListener = vi.fn(() => ({ remove }));
    const analytics = configure(baseOptions);
    const stopObserving = analytics.observeAppState({
      addEventListener,
    });

    analytics.close();
    stopObserving();

    expect(remove).toHaveBeenCalledOnce();
    const addAfterClose = vi.fn(() => ({ remove: vi.fn() }));
    analytics.observeAppState({ addEventListener: addAfterClose });
    expect(addAfterClose).not.toHaveBeenCalled();
  });
});
