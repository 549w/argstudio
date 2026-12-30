import { defineConfig, mergeConfig } from "vitest/config";
import viteConfig from "./apps/workbench/vite.config.ts";

export default defineConfig((config) =>
  mergeConfig(viteConfig(config), {
    test: {
      setupFiles: ["./apps/workbench/tests/setup-react.ts"],
      exclude: [
        "**/node_modules/**",
        "**/dist/**",
        "**/release/**",
        "tmp/**",
      ],
    },
  }),
);
