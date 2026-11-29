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
  locale?: string;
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
    signal?: AbortSignal;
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
    "appId" | "ingestKey" | "appVersion" | "platform" | "osMajor" | "deviceClass"
  >
> &
  Pick<ReactNativeOptions, "locale"> &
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

function normalizeLocale(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  let normalized = value.replace(/_/g, "-");
  if (typeof Intl !== "undefined" && typeof Intl.getCanonicalLocales === "function") {
    try {
      normalized = Intl.getCanonicalLocales(normalized)[0] ?? normalized;
    } catch {
      return undefined;
    }
  }
  const [language, ...subtags] = normalized.split("-");
  if (
    language === undefined ||
    !/^[a-z]{2,3}$/i.test(language) ||
    subtags.some((subtag) => !/^[a-z0-9]{1,8}$/i.test(subtag))
  ) {
    return undefined;
  }
  const extensionIndex = subtags.findIndex((subtag) => subtag.length === 1);
  const region = subtags
    .slice(0, extensionIndex === -1 ? undefined : extensionIndex)
    .find((subtag) => /^[a-z]{2}$/i.test(subtag));
  return region === undefined ? undefined : `${language.toLowerCase()}-${region.toUpperCase()}`;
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

function deviceLocale(): string | undefined {
  let intlLocale: unknown;
  try {
    intlLocale =
      typeof Intl === "undefined"
        ? undefined
        : Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    intlLocale = undefined;
  }

  for (const candidate of [intlLocale]) {
    const locale = normalizeLocale(candidate);
    if (locale?.includes("-")) return locale;
  }
  for (const candidate of nativeLocaleCandidates()) {
    const locale = normalizeLocale(candidate);
    if (locale?.includes("-")) return locale;
  }
  return undefined;
}

function assertOptions(options: ReactNativeOptions): ActiveOptions {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("invalid configure options");
  }
  if (Reflect.ownKeys(options).some((key) => typeof key !== "string" || !ALLOWED_OPTIONS.has(key))) {
    throw new TypeError("unknown configure option");
  }
  if (typeof options.appId !== "string" || !APP_ID.test(options.appId)) {
    throw new TypeError("invalid appId");
  }
  if (typeof options.appVersion !== "string" || !APP_VERSION.test(options.appVersion)) {
    throw new TypeError("invalid appVersion");
  }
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
  if (typeof endpoint !== "string") throw new TypeError("invalid endpoint");
  const endpointUrl = new URL(endpoint);
  if (
    endpointUrl.protocol !== "https:" ||
    endpointUrl.username ||
    endpointUrl.password ||
    endpointUrl.search ||
    endpointUrl.hash
  ) {
    throw new TypeError("invalid endpoint");
  }
  if (options.transport !== undefined && typeof options.transport !== "function") {
    throw new TypeError("invalid transport");
  }
  if (options.wait !== undefined && typeof options.wait !== "function") {
    throw new TypeError("invalid wait");
  }
  if (options.random !== undefined && typeof options.random !== "function") {
    throw new TypeError("invalid random");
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
      Reflect.ownKeys(options.automaticEvents).some(
        (key) =>
          typeof key !== "string" ||
          !["launch", "foreground", "firstLaunchOfVersion", "update"].includes(key) ||
          typeof options.automaticEvents?.[key as keyof AutomaticEvents] !== "boolean",
      ))
  ) {
    throw new TypeError("invalid automaticEvents");
  }
  const locale = options.locale === undefined ? deviceLocale() : normalizeLocale(options.locale);
  const activeOptions: ActiveOptions = {
    ...options,
    endpoint,
    environment: options.environment ?? "production",
    batchSize,
    flushIntervalSeconds,
    debug: options.debug ?? false,
    testMode: options.testMode ?? false,
    automaticEvents: options.automaticEvents ?? {},
  };
  if (locale === undefined) delete activeOptions.locale;
  else activeOptions.locale = locale;
  return activeOptions;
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
  try {
    return (
      value === undefined ||
      (value !== null &&
        typeof value === "object" &&
        !Array.isArray(value) &&
      Reflect.ownKeys(value).every((key) => typeof key === "string" && allowed.includes(key)))
    );
  } catch {
    return false;
  }
}

export class ReactNativeAnalytics {
  private readonly config: ActiveOptions;
  private readonly context: Context;
  private events: WireEvent[] = [];
  private pendingBatch: PendingBatch | undefined;
  private optedOut = false;
  private stopped = false;
  private flushPromise: Promise<void> | undefined;
  private flushController: AbortController | undefined;
  private interval: ReturnType<typeof setInterval>;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private session: Session | undefined;
  private readonly assignments = new Map<string, string>();
  private readonly appStateSubscriptions = new Set<() => void>();

  constructor(options: ReactNativeOptions) {
    this.config = assertOptions(options);
    this.context = {
      platform: this.config.platform,
      osMajor: this.config.osMajor,
      deviceClass: this.config.deviceClass,
      appVersion: this.config.appVersion,
      ...(this.config.locale === undefined ? {} : { locale: this.config.locale }),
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
    if (
      options?.unit !== undefined &&
      (typeof options.unit !== "string" || !UNIT.test(options.unit))
    ) {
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
    if (typeof value !== "boolean" && (typeof value !== "string" || !INFO_VALUE.test(value))) {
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

  variant(
    experimentKey: string,
    variants: readonly { name: string; weight: number }[],
  ): string | undefined {
    const variantsInput: unknown = variants;
    if (!isValidEventName(experimentKey)) {
      this.diagnostic("invalid experiment");
      return undefined;
    }
    let variantItems: unknown[];
    try {
      if (!Array.isArray(variantsInput)) {
        this.diagnostic("invalid experiment");
        return undefined;
      }
      variantItems = Array.from(variantsInput as readonly unknown[]);
    } catch {
      this.diagnostic("invalid experiment");
      return undefined;
    }
    if (variantItems.length < 2 || variantItems.length > 10) {
      this.diagnostic("invalid experiment");
      return undefined;
    }
    const validVariants: Array<{ name: string; weight: number }> = [];
    let total = 0;
    const names = new Set<string>();
    for (const candidate of variantItems) {
      if (candidate === null || typeof candidate !== "object" || Array.isArray(candidate)) {
        this.diagnostic("invalid variants");
        return undefined;
      }
      let name: unknown;
      let weight: unknown;
      try {
        const record = candidate as Record<string, unknown>;
        name = record.name;
        weight = record.weight;
      } catch {
        this.diagnostic("invalid variants");
        return undefined;
      }
      if (
        typeof name !== "string" ||
        !isValidEventName(name) ||
        typeof weight !== "number" ||
        !Number.isFinite(weight) ||
        weight <= 0 ||
        names.has(name)
      ) {
        this.diagnostic("invalid variants");
        return undefined;
      }
      names.add(name);
      total += weight;
      validVariants.push({ name, weight });
    }
    if (!Number.isFinite(total)) {
      this.diagnostic("invalid variants");
      return undefined;
    }
    const assigned = this.assignments.get(experimentKey);
    if (assigned !== undefined) return assigned;
    let sample: number;
    try {
      sample = (this.config.random ?? Math.random)();
    } catch {
      this.diagnostic("variant assignment failed");
      return undefined;
    }
    if (!Number.isFinite(sample) || sample < 0) {
      this.diagnostic("variant assignment failed");
      return undefined;
    }
    const selected = Math.min(sample, 1 - Number.EPSILON) * total;
    let cumulative = 0;
    const chosen =
      validVariants.find(({ weight }) => {
        cumulative += weight;
        return selected < cumulative;
      })?.name ?? validVariants[validVariants.length - 1]!.name;
    this.assignments.set(experimentKey, chosen);
    this.event("experiment.exposure", {
      params: { experiment: experimentKey, variant: chosen },
    });
    return chosen;
  }

  flush(): Promise<void> {
    if (this.flushPromise !== undefined) return this.flushPromise;
    const controller = typeof AbortController === "undefined" ? undefined : new AbortController();
    this.flushController = controller;
    const operation = this.flushBatches(controller?.signal);
    const tracked = operation.finally(() => {
      if (this.flushPromise === tracked) {
        this.flushPromise = undefined;
        this.flushController = undefined;
        if (!this.config.debug && !this.optedOut && !this.stopped && this.events.length > 0) {
          void this.flush();
        }
      }
    });
    this.flushPromise = tracked;
    return tracked;
  }

  private async flushBatches(signal?: AbortSignal): Promise<void> {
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
        ...(signal === undefined ? {} : { signal }),
      });
      if (result === "cancelled") {
        if (this.pendingBatch === batch) this.pendingBatch = undefined;
        return;
      }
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
    this.flushController?.abort();
    this.events = [];
    this.pendingBatch = undefined;
    this.clearSession();
  }

  optIn(): void {
    if (!this.stopped) this.optedOut = false;
  }

  onProcessForeground(): void {
    if (!this.isCollecting()) return;
    if (this.session !== undefined) return;
    this.beginSession();
    if (this.config.automaticEvents?.foreground !== false) this.enqueueLifecycle("app.foreground");
  }

  onProcessBackground(): void {
    if (this.stopped) return;
    this.endSession();
    void this.flush();
  }

  observeAppState(appState: AppStateSource): () => void {
    if (this.stopped) return () => {};
    const onChange = (state: string) => {
      if (state === "active") this.onProcessForeground();
      else if (state === "background") this.onProcessBackground();
    };
    const subscription = appState.addEventListener("change", onChange);
    if (appState.currentState === "active") this.onProcessForeground();
    let active = true;
    const unsubscribe = () => {
      if (!active) return;
      active = false;
      this.appStateSubscriptions.delete(unsubscribe);
      if (typeof subscription === "function") subscription();
      else subscription.remove();
    };
    this.appStateSubscriptions.add(unsubscribe);
    return unsubscribe;
  }

  close(): void {
    this.stopped = true;
    this.flushController?.abort();
    clearInterval(this.interval);
    for (const unsubscribe of this.appStateSubscriptions) unsubscribe();
    this.events = [];
    this.pendingBatch = undefined;
    this.clearSession();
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
    let params: Record<string, ParamValue> | undefined;
    try {
      params = options?.params === undefined ? undefined : { ...options.params };
    } catch {
      this.diagnostic("bad params");
      return;
    }
    if (!isValidParams(params)) {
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
            ...(params === undefined ? {} : { params }),
          }
        : {
            type,
            name,
            ts,
            ...(params === undefined ? {} : { params }),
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
