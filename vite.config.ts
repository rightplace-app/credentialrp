import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";
import { rightplaceAppletPreset } from "@rightplace/applet-build/vite-preset";

const preset = rightplaceAppletPreset({
  entry: "src/index.ts",
});

const sharedDir = fileURLToPath(new URL("./shared", import.meta.url));
// Host adapters shared with the In-house repository (repo-split design 4.3).
const hostCompatDir = fileURLToPath(new URL("./node_modules/@rightplace/applet-host-compat/src", import.meta.url));

export default defineConfig({
  ...preset,
  resolve: {
    ...preset.resolve,
    alias: {
      ...((preset.resolve?.alias as Record<string, string> | undefined) ?? {}),
      "@rightplace/applet-host-compat": hostCompatDir,
      "@shared": sharedDir,
    },
  },
  build: {
    ...preset.build,
    outDir: "dist",
    emptyOutDir: true,
  },
});
