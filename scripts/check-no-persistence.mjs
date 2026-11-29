import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";

const sourceRoot = fileURLToPath(new URL("../src/", import.meta.url));
const forbiddenPatterns = [
  ["localStorage", /\blocalStorage\b/i],
  ["sessionStorage", /\bsessionStorage\b/i],
  ["indexedDB", /\bindexedDB\b/i],
  ["cookies", /\b(?:document\s*\.\s*cookie|cookieStore|CookieManager)\b/i],
  ["AsyncStorage", /\bAsyncStorage\b|@react-native-async-storage\/async-storage/i],
  ["SharedPreferences", /\bSharedPreferences\b/i],
  ["UserDefaults", /\bUserDefaults\b/i],
  ["MMKV", /\bMMKV\b/i],
  ["Keychain", /\bKeychain\b/i],
  ["SecureStore", /\bSecureStore\b/i],
  ["FileSystem", /\b(?:FileSystem|expo-file-system|react-native-fs)\b/i],
  ["filesystem APIs", /\b(?:readFile|writeFile|unlink|mkdir|openSync|writeFileSync|readFileSync)\s*\(/i],
  ["SQLite", /\b(?:expo-sqlite|react-native-sqlite-storage|openDatabase)\b/i],
  ["identifierForVendor", /\bidentifierForVendor\b/i],
  ["advertisingIdentifier", /\badvertisingIdentifier\b/i],
  ["identifierForAdvertising", /\bidentifierForAdvertising\b/i],
  ["ANDROID_ID", /\bANDROID_ID\b/i],
  ["device identifiers", /\b(?:getDeviceId|getUniqueId|getAndroidId|getSerialNumber|getMacAddress)\b/i],
  ["advertising identifiers", /\b(?:getAdvertisingId|IDFA|IDFV|GAID)\b/i],
  ["fingerprinting", /\b(?:fingerprint|deviceFingerprint)\b/i],
  ["IP-derived data", /\b(?:getIpAddress|ipAddress|remoteAddress|ipify|CF-Connecting-IP|X-Forwarded-For)\b/i],
];

function findForbiddenUsage(source) {
  return forbiddenPatterns
    .filter(([, pattern]) => pattern.test(source))
    .map(([name]) => name);
}

const selfCheckFixtures = [
  "localStorage.getItem('state')",
  "sessionStorage.setItem('state', value)",
  "indexedDB.open('state')",
  "document.cookie",
  "AsyncStorage.getItem('state')",
  "SharedPreferences",
  "UserDefaults.standard",
  "MMKV",
  "Keychain",
  "SecureStore",
  "FileSystem.writeAsStringAsync",
  "writeFileSync('state', value)",
  "openDatabase('state')",
  "identifierForVendor",
  "advertisingIdentifier",
  "identifierForAdvertising",
  "ANDROID_ID",
  "getDeviceId()",
  "getUniqueId()",
  "getAndroidId()",
  "getSerialNumber()",
  "getMacAddress()",
  "getAdvertisingId()",
  "IDFA",
  "IDFV",
  "GAID",
  "deviceFingerprint",
  "getIpAddress()",
  "ipAddress",
  "remoteAddress",
  "https://api.ipify.org",
  "CF-Connecting-IP",
  "X-Forwarded-For",
];
for (const fixture of selfCheckFixtures) {
  if (findForbiddenUsage(fixture).length === 0) {
    throw new Error(`Persistence scan self-check failed to detect planted usage: ${fixture}`);
  }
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
