import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { execFileSync } from "node:child_process";

const root = fileURLToPath(new URL("./", import.meta.url));
rmSync(new URL("./dist/", import.meta.url), { recursive: true, force: true });

// The vendored protocol core (src/vendor) is bundled into dist/index.js, so the
// published package has no runtime dependencies.
await build({
  entryPoints: [fileURLToPath(new URL("./src/index.ts", import.meta.url))],
  bundle: true,
  format: "esm",
  platform: "neutral",
  target: ["es2020"],
  legalComments: "none",
  outfile: fileURLToPath(new URL("./dist/index.js", import.meta.url)),
});

execFileSync(process.execPath, [fileURLToPath(import.meta.resolve("typescript/bin/tsc")), "-p", "tsconfig.build.json"], {
  cwd: root,
  stdio: "inherit",
});
