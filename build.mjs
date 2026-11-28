import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

mkdirSync(new URL("./dist/", import.meta.url), { recursive: true });

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const requireFromWebSdk = createRequire(
  new URL("../../packages/sdk-web/package.json", import.meta.url),
);
const { build } = requireFromWebSdk("esbuild");

execFileSync("pnpm", ["--filter", "@periscopiq/sdk-core", "build"], {
  cwd: repoRoot,
  stdio: "inherit",
});

await build({
  entryPoints: [new URL("./src/index.ts", import.meta.url).pathname],
  bundle: true,
  format: "esm",
  platform: "neutral",
  target: ["es2020"],
  legalComments: "none",
  outfile: new URL("./dist/index.js", import.meta.url).pathname,
});

execFileSync("pnpm", ["exec", "tsc", "-p", "sdks/react-native/tsconfig.build.json"], {
  cwd: repoRoot,
  stdio: "inherit",
});
