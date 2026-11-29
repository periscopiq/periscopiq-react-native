import {
  fitBatch,
  isValidEventName,
  isValidNumber,
  isValidParams,
  MAX_EVENTS_PER_BATCH,
  sendBatch,
} from "./vendor/sdk-core";

export const VERSION = "0.1.0" as const;

type Platform = "ios" | "android";
type DeviceClass = "phone" | "tablet" | "desktop" | "tv" | "watch" | "headset";
type Environment = "production" | "testflight" | "debug";
type ParamValue = string | number | boolean;
type EventOptions = { ts?: number; params?: Record<string, ParamValue> };
type DurationBucket = "lt10s" | "10-30s" | "30s-1m" | "1-3m" | "3-10m" | "10-30m" | "30m+";
type ViewsBucket = "0" | "1" | "2-3" | "4-6" | "7-10" | "11-20" | "21+";
type WireEvent =
  | {
      type: "view" | "feature" | "event";
      name: string;
      ts: number;
      params?: Record<string, ParamValue>;
    }
  | {
      type: "value";
      name: string;
      ts: number;
      value: number;
      unit?: string;
      params?: Record<string, ParamValue>;
    }
  | { type: "info"; name: string; ts: number; value: string | boolean }
  | {
      type: "session";
      ts: number;
      durationBucket: DurationBucket;
      viewsBucket: ViewsBucket;
      features?: string[];
    };

type Context = {
  platform: Platform;
  osMajor: number;
  deviceClass: DeviceClass;
  appVersion: string;
  locale: string;
};

type AutomaticEvents = {
  launch?: boolean;
  foreground?: boolean;
  firstLaunchOfVersion?: boolean;
  update?: boolean;
};
type TransportRequest = {
  url: string;
  init: {
    method: "POST";
    headers: Record<string, string>;
    body: string;
    keepalive: true;
  };
};
type TransportResponse = { status: number; headers: { get(name: string): string | null } };
export type ReactNativeOptions = {
  appId: string;
  ingestKey: string;
  appVersion: string;
  platform: Platform;
  osMajor: number;
  deviceClass: DeviceClass;
  locale?: string;
  endpoint?: string;
  environment?: Environment;
  batchSize?: number;
  flushIntervalSeconds?: number;
  debug?: boolean;
  testMode?: boolean;
  automaticEvents?: AutomaticEvents;
  transport?: (request: TransportRequest) => Promise<TransportResponse>;
  wait?: (milliseconds: number) => Promise<void>;
  random?: () => number;
};

type ActiveOptions = Required<
  Pick<
    ReactNativeOptions,
    "appId" | "ingestKey" | "appVersion" | "platform" | "osMajor" | "deviceClass" | "locale"
  >
> &
  Required<
    Pick<ReactNativeOptions, "endpoint" | "environment" | "batchSize" | "flushIntervalSeconds">
  > &
  Pick<
    ReactNativeOptions,
    "debug" | "testMode" | "automaticEvents" | "transport" | "wait" | "random"
  >;

type PendingBatch = { payload: string; idempotencyKey: string };
type Session = {
  startedAt: number;
  views: number;
  features: Set<string>;
  infoNames: Set<string>;
};

type AppStateSource = {
  currentState?: string;
  addEventListener(
    event: "change",
    listener: (state: string) => void,
  ): { remove(): void } | (() => void);
};

const APP_ID = /^app_[A-Za-z0-9_-]{8,64}$/;
const APP_VERSION =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const ALLOWED_OPTIONS = new Set([
  "appId",
  "ingestKey",
  "appVersion",
  "platform",
  "osMajor",
  "deviceClass",
  "locale",
  "endpoint",
  "environment",
  "batchSize",
  "flushIntervalSeconds",
  "debug",
  "testMode",
  "automaticEvents",
  "transport",
  "wait",
  "random",
]);
const INFO_VALUE = /^[a-z0-9][a-z0-9_.-]{0,31}$/;
const UNIT = /^[a-z][a-z0-9_]{0,15}$/;

function normalizeLocale(value: unknown): string {
  if (typeof value !== "string") return "und";
  const [language, ...subtags] = value.replace(/_/g, "-").split("-");
  if (
    language === undefined ||
    !/^[a-z]{2,3}$/i.test(language) ||
    subtags.some((subtag) => !/^[a-z0-9]{1,8}$/i.test(subtag))
  ) {
    return "und";
  }
  const extensionIndex = subtags.findIndex((subtag) => subtag.length === 1);
  const region = subtags
    .slice(0, extensionIndex === -1 ? undefined : extensionIndex)
    .find((subtag) => /^[a-z]{2}$/i.test(subtag));
  return region === undefined
    ? language.toLowerCase()
    : `${language.toLowerCase()}-${region.toUpperCase()}`;
}

function nativeLocaleCandidates(): unknown[] {
  const nativeRequire = (
    globalThis as typeof globalThis & {
      require?: (moduleName: string) => unknown;
    }
  ).require;
  if (typeof nativeRequire !== "function") return [];

  type ReactNativeLocaleModule = {
    I18nManager?: { localeIdentifier?: unknown };
    NativeModules?: {
      SettingsManager?: {
        settings?: { AppleLocale?: unknown; AppleLanguages?: unknown };
      };
    };
  };
  let reactNative: ReactNativeLocaleModule;
  try {
    reactNative = nativeRequire("react-native") as ReactNativeLocaleModule;
  } catch {
    return [];
  }

  const settings = reactNative.NativeModules?.SettingsManager?.settings;
  const appleLanguages = settings?.AppleLanguages;
  return [
    reactNative.I18nManager?.localeIdentifier,
    settings?.AppleLocale,
    Array.isArray(appleLanguages) ? appleLanguages[0] : undefined,
  ];
}

function deviceLocale(): string {
  let intlLocale: unknown;
  try {
    intlLocale =
      typeof Intl === "undefined"
        ? undefined
        : Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    intlLocale = undefined;
  }

  let languageOnly: string | undefined;
  for (const candidate of [intlLocale]) {
    const locale = normalizeLocale(candidate);
    if (locale.includes("-")) return locale;
    if (locale !== "und" && languageOnly === undefined) languageOnly = locale;
  }
  for (const candidate of nativeLocaleCandidates()) {
    const locale = normalizeLocale(candidate);
    if (locale.includes("-")) return locale;
    if (locale !== "und" && languageOnly === undefined) languageOnly = locale;
  }
  return languageOnly ?? "und";
}

function assertOptions(options: ReactNativeOptions): ActiveOptions {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("invalid configure options");
  }
  if (Object.keys(options).some((key) => !ALLOWED_OPTIONS.has(key))) {
    throw new TypeError("unknown configure option");
  }
  if (!APP_ID.test(options.appId)) throw new TypeError("invalid appId");
  if (!APP_VERSION.test(options.appVersion)) throw new TypeError("invalid appVersion");
  if (!["ios", "android"].includes(options.platform)) throw new TypeError("invalid platform");
  if (!Number.isSafeInteger(options.osMajor) || options.osMajor < 0 || options.osMajor > 999) {
    throw new TypeError("invalid osMajor");
  }
  if (!["phone", "tablet", "desktop", "tv", "watch", "headset"].includes(options.deviceClass)) {
    throw new TypeError("invalid deviceClass");
  }
  if (typeof options.ingestKey !== "string" || options.ingestKey.length === 0) {
    throw new TypeError("ingestKey required");
  }
  if (
    options.environment !== undefined &&
    !["production", "testflight", "debug"].includes(options.environment)
  ) {
    throw new TypeError("invalid environment");
  }
  if (options.debug !== undefined && typeof options.debug !== "boolean") {
    throw new TypeError("invalid debug");
  }
  if (options.testMode !== undefined && typeof options.testMode !== "boolean") {
    throw new TypeError("invalid testMode");
  }
  const endpoint = options.endpoint ?? "https://ingest.periscopiq.com/v1/ingest";
  const endpointUrl = new URL(endpoint);
  if (endpointUrl.protocol !== "https:" || endpointUrl.username || endpointUrl.password) {
    throw new TypeError("invalid endpoint");
  }
  const batchSize = options.batchSize ?? 25;
  const flushIntervalSeconds = options.flushIntervalSeconds ?? 30;
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_EVENTS_PER_BATCH) {
    throw new TypeError("invalid batchSize");
  }
  if (
    !Number.isInteger(flushIntervalSeconds) ||
    flushIntervalSeconds < 1 ||
    flushIntervalSeconds > 600
  ) {
    throw new TypeError("invalid flushIntervalSeconds");
  }
  if (
    options.automaticEvents !== undefined &&
    (options.automaticEvents === null ||
      typeof options.automaticEvents !== "object" ||
      Object.keys(options.automaticEvents).some(
        (key) =>
          !["launch", "foreground", "firstLaunchOfVersion", "update"].includes(key) ||
          typeof options.automaticEvents?.[key as keyof AutomaticEvents] !== "boolean",
      ))
  ) {
    throw new TypeError("invalid automaticEvents");
  }
  return {
    ...options,
    locale: options.locale === undefined ? deviceLocale() : normalizeLocale(options.locale),
    endpoint,
    environment: options.environment ?? "production",
    batchSize,
    flushIntervalSeconds,
    debug: options.debug ?? false,
    testMode: options.testMode ?? false,
    automaticEvents: options.automaticEvents ?? {},
  };
}

function minuteTimestamp(timestamp = Date.now()): number {
  return Math.floor(timestamp / 60_000) * 60;
}

function formatUuidV4(bytes: Uint8Array): string {
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// The key is only a dedup token, so it must never throw (Hermes may lack globalThis.crypto).
function createIdempotencyKey(): string {
  try {
    const cryptoApi = (globalThis as { crypto?: Crypto }).crypto;
    if (typeof cryptoApi?.randomUUID === "function") return cryptoApi.randomUUID();
    if (typeof cryptoApi?.getRandomValues === "function") {
      return formatUuidV4(cryptoApi.getRandomValues(new Uint8Array(16)));
    }
  } catch {
    // fall through to the non-crypto generator
  }
  const bytes = new Uint8Array(16);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Math.floor(Math.random() * 256);
  }
  return formatUuidV4(bytes);
}

function durationBucket(seconds: number): DurationBucket {
  if (seconds < 10) return "lt10s";
  if (seconds < 30) return "10-30s";
  if (seconds < 60) return "30s-1m";
  if (seconds < 180) return "1-3m";
  if (seconds < 600) return "3-10m";
  if (seconds < 1800) return "10-30m";
  return "30m+";
}

function viewsBucket(views: number): ViewsBucket {
  if (views === 0) return "0";
  if (views === 1) return "1";
  if (views <= 3) return "2-3";
  if (views <= 6) return "4-6";
  if (views <= 10) return "7-10";
  if (views <= 20) return "11-20";
  return "21+";
}

function isOptions(value: unknown, allowed: readonly string[]): value is EventOptions {
  return (
    value === undefined ||
    (value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).every((key) => allowed.includes(key)))
  );
}

export class ReactNativeAnalytics {
  private readonly config: ActiveOptions;
  private readonly context: Context;
  private events: WireEvent[] = [];
  private pendingBatch: PendingBatch | undefined;
  private optedOut = false;
  private stopped = false;
  private flushPromise: Promise<void> | undefined;
  private interval: ReturnType<typeof setInterval>;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private session: Session | undefined;
  private readonly assignments = new Map<string, string>();

  constructor(options: ReactNativeOptions) {
    this.config = assertOptions(options);
    this.context = {
      platform: this.config.platform,
      osMajor: this.config.osMajor,
      deviceClass: this.config.deviceClass,
      appVersion: this.config.appVersion,
      locale: this.config.locale,
    };
    this.beginSession();
    if (this.config.automaticEvents?.launch !== false) {
      this.enqueueLifecycle("app.launch", { launch: "cold" });
    }
    if (this.config.automaticEvents?.foreground !== false) {
      this.enqueueLifecycle("app.foreground");
    }
    this.interval = setInterval(() => void this.flush(), this.config.flushIntervalSeconds * 1000);
  }

  view(name: string, options?: EventOptions): void {
    this.enqueue("view", name, options);
  }

  feature(name: string, options?: EventOptions): void {
    this.enqueue("feature", name, options);
  }

  event(name: string, options?: EventOptions): void {
    this.enqueue("event", name, options);
  }

  value(name: string, value: number, options?: EventOptions & { unit?: string }): void {
    if (!isOptions(options, ["ts", "params", "unit"])) {
      this.diagnostic("bad event options");
      return;
    }
    if (options?.unit !== undefined && !UNIT.test(options.unit)) {
      this.diagnostic("bad unit");
      return;
    }
    if (!isValidNumber(value)) {
      this.diagnostic("bad value");
      return;
    }
    this.enqueue("value", name, options, value, options?.unit);
  }

  info(name: string, value: string | boolean, options?: Pick<EventOptions, "ts">): void {
    if (!isOptions(options, ["ts"]) || !isValidEventName(name) || name.startsWith("app.")) {
      this.diagnostic("bad info");
      return;
    }
    if (typeof value !== "boolean" && !INFO_VALUE.test(value)) {
      this.diagnostic("bad info value");
      return;
    }
    if (!this.isCollecting()) return;
    this.beginSessionIfNeeded();
    if (this.session!.infoNames.has(name)) return;
    const ts = this.timestamp(options?.ts);
    if (ts === undefined) return;
    this.session!.infoNames.add(name);
    this.pushEvent({ type: "info", name, value, ts });
    this.touchSession();
  }

  variant(experimentKey: string, variants: readonly { name: string; weight: number }[]): string {
    if (!isValidEventName(experimentKey) || variants.length < 2 || variants.length > 10) {
      throw new TypeError("invalid experiment");
    }
    const total = variants.reduce((sum, item) => sum + item.weight, 0);
    if (
      new Set(variants.map(({ name }) => name)).size !== variants.length ||
      variants.some(
        ({ name, weight }) => !isValidEventName(name) || !Number.isFinite(weight) || weight <= 0,
      ) ||
      !Number.isFinite(total)
    ) {
      throw new TypeError("invalid variants");
    }
    const assigned = this.assignments.get(experimentKey);
    if (assigned !== undefined) return assigned;
    const selected = (this.config.random ?? Math.random)() * total;
    let cumulative = 0;
    const chosen =
      variants.find(({ weight }) => {
        cumulative += weight;
        return selected < cumulative;
      })?.name ?? variants[variants.length - 1]!.name;
    this.assignments.set(experimentKey, chosen);
    this.event("experiment.exposure", {
      params: { experiment: experimentKey, variant: chosen },
    });
    return chosen;
  }

  flush(): Promise<void> {
    if (this.flushPromise !== undefined) return this.flushPromise;
    const operation = this.flushBatches();
    const tracked = operation.finally(() => {
      if (this.flushPromise === tracked) this.flushPromise = undefined;
    });
    this.flushPromise = tracked;
    return tracked;
  }

  private async flushBatches(): Promise<void> {
    while (!this.config.debug && !this.optedOut && !this.stopped) {
      if (this.events.length === 0 && this.pendingBatch === undefined) return;
      if (this.pendingBatch === undefined) {
        const fitted = fitBatch(this.events, this.config.batchSize, (batchEvents) =>
          this.createPayload(batchEvents),
        );
        if (fitted === undefined) {
          this.events.shift();
          this.diagnostic("too large");
          continue;
        }
        const idempotencyKey = createIdempotencyKey();
        this.events.splice(0, fitted.events.length);
        this.pendingBatch = { payload: fitted.payload, idempotencyKey };
      }
      const batch = this.pendingBatch;
      const result = await sendBatch({
        url: this.config.endpoint,
        apiKey: this.config.ingestKey,
        idempotencyKey: batch.idempotencyKey,
        body: batch.payload,
        transport: (request) => this.transport(request),
        ...(this.config.wait === undefined ? {} : { wait: this.config.wait }),
        ...(this.config.random === undefined ? {} : { random: this.config.random }),
        shouldContinue: () => this.pendingBatch === batch && !this.optedOut && !this.stopped,
      });
      if (result === "accepted") this.pendingBatch = undefined;
      if (result === "unauthorized") {
        this.stopped = true;
        this.events = [];
        this.diagnostic("bad key");
      } else if (result === "dropped") {
        this.diagnostic("dropped");
      }
      if (this.pendingBatch === batch) this.pendingBatch = undefined;
    }
  }

  optOut(): void {
    this.optedOut = true;
    this.events = [];
    this.pendingBatch = undefined;
    this.clearSession();
  }

  optIn(): void {
    if (!this.stopped) this.optedOut = false;
  }

  onProcessForeground(): void {
    if (this.session !== undefined) return;
    this.beginSession();
    if (this.config.automaticEvents?.foreground !== false) this.enqueueLifecycle("app.foreground");
  }

  onProcessBackground(): void {
    this.endSession();
    void this.flush();
  }

  observeAppState(appState: AppStateSource): () => void {
    const onChange = (state: string) => {
      if (state === "active") this.onProcessForeground();
      else if (state === "background") this.onProcessBackground();
    };
    const subscription = appState.addEventListener("change", onChange);
    if (appState.currentState === "active") this.onProcessForeground();
    return typeof subscription === "function" ? subscription : () => subscription.remove();
  }

  close(): void {
    clearInterval(this.interval);
    if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    this.session = undefined;
  }

  private enqueue(
    type: "view" | "feature" | "event" | "value",
    name: string,
    options?: EventOptions & { unit?: string },
    value?: number,
    unit?: string,
  ): void {
    if (!isOptions(options, type === "value" ? ["ts", "params", "unit"] : ["ts", "params"])) {
      this.diagnostic("bad event options");
      return;
    }
    if (!this.isCollecting()) return;
    if (!isValidEventName(name) || name.startsWith("app.")) {
      this.diagnostic("bad name");
      return;
    }
    if (!isValidParams(options?.params)) {
      this.diagnostic("bad params");
      return;
    }
    if (type === "value" && (value === undefined || !isValidNumber(value))) {
      this.diagnostic("bad value");
      return;
    }
    const ts = this.timestamp(options?.ts);
    if (ts === undefined) return;
    const event: WireEvent =
      type === "value"
        ? {
            type,
            name,
            ts,
            value: value!,
            ...(unit === undefined ? {} : { unit }),
            ...(options?.params === undefined ? {} : { params: { ...options.params } }),
          }
        : {
            type,
            name,
            ts,
            ...(options?.params === undefined ? {} : { params: { ...options.params } }),
          };
    this.pushEvent(event);
    this.beginSessionIfNeeded();
    if (type === "view") this.session!.views += 1;
    if (type === "feature" && this.session!.features.size < 20) this.session!.features.add(name);
    this.touchSession();
  }

  private enqueueLifecycle(name: string, params?: Record<string, ParamValue>): void {
    if (!this.isCollecting()) return;
    this.pushEvent({ type: "event", name, ts: minuteTimestamp(), ...(params ? { params } : {}) });
  }

  private timestamp(explicit?: number): number | undefined {
    if (explicit === undefined) return minuteTimestamp();
    if (
      !Number.isSafeInteger(explicit) ||
      explicit < 0 ||
      explicit > 253_402_300_799 ||
      explicit % 60 !== 0
    ) {
      this.diagnostic("bad ts");
      return undefined;
    }
    return explicit;
  }

  private pushEvent(event: WireEvent): void {
    this.events.push(event);
    const queueLimit = this.config.batchSize * 10;
    if (this.events.length > queueLimit) {
      this.events.splice(0, this.events.length - queueLimit);
    }
    if (this.events.length >= this.config.batchSize) void this.flush();
  }

  private createPayload(events: WireEvent[]): string {
    return JSON.stringify({
      v: 1,
      appId: this.config.appId,
      env: this.config.environment,
      sdk: { name: "@periscopiq/react-native", version: VERSION },
      privacyMode: "zero_id",
      ...(this.config.testMode ? { test: true } : {}),
      context: this.context,
      events,
    });
  }

  private transport(request: TransportRequest): Promise<TransportResponse> {
    if (this.config.transport !== undefined) return this.config.transport(request);
    if (typeof globalThis.fetch !== "function") {
      return Promise.reject(new Error("fetch unavailable"));
    }
    return globalThis.fetch(request.url, request.init);
  }

  private isCollecting(): boolean {
    return !this.optedOut && !this.stopped;
  }

  private beginSessionIfNeeded(): void {
    if (this.session === undefined) this.beginSession();
  }

  private beginSession(): void {
    this.session = {
      startedAt: Date.now(),
      views: 0,
      features: new Set(),
      infoNames: new Set(),
    };
    this.touchSession();
  }

  private touchSession(): void {
    if (this.session === undefined) return;
    if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.endSession(), 5 * 60 * 1000);
  }

  private endSession(): void {
    const session = this.session;
    if (session === undefined) return;
    this.session = undefined;
    if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    if (!this.isCollecting()) return;
    const durationSeconds = Math.max(0, Date.now() - session.startedAt) / 1000;
    this.pushEvent({
      type: "session",
      ts: minuteTimestamp(),
      durationBucket: durationBucket(durationSeconds),
      viewsBucket: viewsBucket(session.views),
      ...(session.features.size === 0 ? {} : { features: [...session.features] }),
    });
  }

  private clearSession(): void {
    this.session = undefined;
    if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }

  private diagnostic(message: string): void {
    if (this.config.debug) console.warn(`[PeriscopIQ] ${message}`);
  }
}

export function configure(options: ReactNativeOptions): ReactNativeAnalytics {
  return new ReactNativeAnalytics(options);
}

export type NavigationRoute = { name?: string };
export type NavigationHandlers = { onReady(): void; onStateChange(): void };

export function createNavigationHandlers(
  client: Pick<ReactNativeAnalytics, "view">,
  getCurrentRoute: () => NavigationRoute | undefined,
  normalizeRouteName: (routeName: string) => string | undefined,
): NavigationHandlers {
  let lastView: string | undefined;
  const capture = () => {
    const routeName = getCurrentRoute()?.name;
    if (routeName === undefined) return;
    const viewName = normalizeRouteName(routeName);
    if (viewName === undefined || viewName === lastView) return;
    lastView = viewName;
    client.view(viewName);
  };
  return { onReady: capture, onStateChange: capture };
}
