# PeriscopIQ React Native SDK

`@periscopiq/react-native` is the React Native client for
[PeriscopIQ](https://periscopiq.com), a privacy-first app analytics service. PeriscopIQ's default
privacy mode is **Zero-ID**: no user, device or advertising identifier is read, stored or derived,
and timestamps are quantized to the minute. The service also offers an optional, per-app
**Anonymous Cohort** mode; **this SDK supports Zero-ID only** and does not implement Cohort mode.

What the SDK does:

- Records `view`, `feature`, `event`, `value` and `info` events and coarse in-memory session
  summaries, validates names and parameters against the wire-schema limits, batches them and sends
  them to PeriscopIQ ingest with idempotency keys and bounded retries.
- Keeps all events, sessions and opt-out state in memory only; nothing is written to storage, and
  anything not yet acknowledged is lost when the process ends.
- Is plain TypeScript with no native module, config plugin or runtime dependencies, so it works in
  Expo managed projects without ejecting. The app passes in React Native's `AppState` and the
  coarse platform context (platform, OS major version and device class). If `locale` is omitted,
  the SDK uses `Intl.DateTimeFormat` and then available React Native locale settings. It sends
  only the locale language and alpha-2 region (normalizing script subtags); when no region is
  available it omits `locale`, allowing the service to use Cloudflare's `cf.country`. The SDK
  never reads, derives or sends IP addresses or IP-derived data.

## Install

The package is **not yet published to npm**. Build it from source and install the tarball:

```sh
git clone https://github.com/periscopiq/periscopiq-react-native.git
cd periscopiq-react-native
npm ci
npm run build
npm pack            # produces periscopiq-react-native-<version>.tgz
# in your app:
npm install /path/to/periscopiq-react-native-<version>.tgz
```

Requires React Native 0.76 or later (peer dependency).

## Usage

```ts
import { AppState, Platform } from "react-native";
import { configure, createNavigationHandlers } from "@periscopiq/react-native";

const analytics = configure({
  appId: "app_YOUR_APP_ID",
  ingestKey: "YOUR_PUBLIC_INGEST_KEY", // write-only ingest key; load from build config
  appVersion: "1.0.0",
  platform: Platform.OS === "ios" ? "ios" : "android",
  osMajor: 18, // coarse OS major version supplied by your app
  deviceClass: "phone",
});
const stopObserving = analytics.observeAppState(AppState);

analytics.view("page.checkout");
analytics.event("purchase_completed", { params: { plan: "pro" } });
analytics.value("checkout_total", 42, { unit: "usd" });

// React Navigation: map static route names to event names; route params are never read.
const navigationHandlers = createNavigationHandlers(
  analytics,
  () => navigationRef.current?.getCurrentRoute(),
  (routeName) => ({ Home: "page.home", Checkout: "page.checkout" })[routeName],
);

// On teardown:
stopObserving();
analytics.close();
```

Event names must be static and match `^[a-z][a-z0-9_.]{0,63}$`; parameters must be small bounded
values. Never send personal data, free text, URLs or identifiers. `optOut()` / `optIn()` apply to
the running process only — the app is responsible for persisting the user's choice.
`locale` is optional: the SDK normalizes the device locale to its language and first alpha-2 region
(for example, `zh-Hans-CN` becomes `zh-CN`); if no region is available or the locale is invalid,
the field is omitted.

[`AGENTS.md`](AGENTS.md) contains the full integration guide (options, naming rules, forbidden data,
Live Tail verification). Specification documents are at https://docs.periscopiq.com.

Documentation: https://docs.periscopiq.com

## Draft store-label contribution (pending legal review)

This describes only the PeriscopIQ SDK contribution; apps must declare their own data practices.
Apple: **Product Interaction** (and **Diagnostics** only when diagnostics are enabled);
**Not Linked to You**; **Not used for tracking**; no user, device or advertising identifiers and
no ATT. See [Apple privacy labels](https://docs.periscopiq.com/privacy/privacy-labels/).

Google Play: **App activity → App interactions** (and **Diagnostics** when enabled); collected,
not shared, and no user, device or advertising identifiers. See
[Google Play data safety](https://docs.periscopiq.com/privacy/google-play-data-safety/).

## Development

```sh
npm ci
npm run lint
npm run typecheck
npm test        # unit tests and iOS/Android protocol conformance scenarios
npm run build   # dist/index.js (bundled ESM) + dist/*.d.ts
```

Some sources are vendored from the PeriscopIQ monorepo and should be kept in sync with it:

- `src/vendor/sdk-core.ts` — shared protocol core (batching, limits, retries), bundled into
  `dist/index.js`.
- `conformance/scenarios.json` and `conformance/src/*` — shared cross-SDK conformance scenarios,
  mock ingest server and test driver.
- `conformance/src/vendor/schemas.ts` — wire-schema validator (zod, test-only) used to check every
  request the SDK sends.

## License

[MIT](LICENSE) © 2026 PeriscopIQ
