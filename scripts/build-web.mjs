// Bundles the browser scripts (login, sign, widget) into dist/public.
import { build } from "esbuild";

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
console.log("web bundles built");
