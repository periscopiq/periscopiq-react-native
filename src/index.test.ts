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

async function capturedLocale(locale?: string): Promise<string> {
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
  return (JSON.parse(payload) as { context: { locale: string } }).context.locale;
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

  it("uses und for an invalid explicit locale", async () => {
    await expect(capturedLocale("invalid_locale")).resolves.toBe("und");
  });
});
