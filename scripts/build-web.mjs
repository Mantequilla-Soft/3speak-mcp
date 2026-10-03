// Bundles the browser scripts (login, sign, widget) into dist/public.
import { build } from "esbuild";
import { cpSync, mkdirSync } from "node:fs";

await build({
  entryPoints: { login: "web/login.ts", sign: "web/sign.ts", widget: "web/widget.ts" },
  outdir: "dist/public",
  bundle: true,
  minify: true,
  format: "iife",
  target: ["es2020"],
  platform: "browser",
  legalComments: "none",
  alias: { assert: "./web/assert-shim.ts" },
  logLevel: "warning",
});
// static assets: logo, self-hosted Roboto (the 3speak.tv brand font)
mkdirSync("dist/public/fonts", { recursive: true });
cpSync("web/static", "dist/public", { recursive: true });
for (const w of [400, 500, 700]) cpSync(`node_modules/@fontsource/roboto/files/roboto-latin-${w}-normal.woff2`, `dist/public/fonts/roboto-${w}.woff2`);
console.log("web bundles built");
