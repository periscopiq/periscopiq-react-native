import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";

const sourceRoot = fileURLToPath(new URL("../src/", import.meta.url));
const forbiddenPatterns = [
  ["localStorage", /\blocalStorage\b/i],
  ["sessionStorage", /\bsessionStorage\b/i],
  ["indexedDB", /\bindexedDB\b/i],
  ["document.cookie", /\bdocument\s*\.\s*cookie\b/i],
  ["AsyncStorage", /\bAsyncStorage\b/i],
  ["SharedPreferences", /\bSharedPreferences\b/i],
  ["UserDefaults", /\bUserDefaults\b/i],
  ["MMKV", /\bMMKV\b/i],
  ["Keychain", /\bKeychain\b/i],
  ["SecureStore", /\bSecureStore\b/i],
  ["CookieManager", /\bCookieManager\b/i],
  ["identifierForVendor", /\bidentifierForVendor\b/i],
  ["advertisingIdentifier", /\badvertisingIdentifier\b/i],
  ["identifierForAdvertising", /\bidentifierForAdvertising\b/i],
  ["ANDROID_ID", /\bANDROID_ID\b/i],
  ["getDeviceId", /\bgetDeviceId\b/i],
  ["getUniqueId", /\bgetUniqueId\b/i],
  ["getAdvertisingId", /\bgetAdvertisingId\b/i],
  ["IDFA", /\bIDFA\b/i],
  ["GAID", /\bGAID\b/i],
];

function findForbiddenUsage(source) {
  return forbiddenPatterns
    .filter(([, pattern]) => pattern.test(source))
    .map(([name]) => name);
}

if (!findForbiddenUsage("const storage = AsyncStorage;").includes("AsyncStorage")) {
  throw new Error("Persistence scan self-check failed to detect planted AsyncStorage usage");
}

function isProductionSource(path) {
  return (
    /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(path) &&
    !/(?:^|\/)(?:__tests__|tests?)(?:\/|$)/i.test(path) &&
    !/\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(path)
  );
}

function scanDirectory(directory) {
  const findings = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      findings.push(...scanDirectory(path));
    } else if (entry.isFile() && isProductionSource(relative(sourceRoot, path))) {
      const source = readFileSync(path, "utf8");
      for (const name of findForbiddenUsage(source)) {
        findings.push(`${relative(sourceRoot, path)}: forbidden API ${name}`);
      }
    }
  }
  return findings;
}

const findings = scanDirectory(sourceRoot);
if (findings.length > 0) {
  console.error(findings.join("\n"));
  process.exitCode = 1;
}
