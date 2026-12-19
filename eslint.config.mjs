import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import ts from "typescript-eslint";

export default defineConfig(
  globalIgnores([
    "**/dist/**",
    "**/coverage/**",
    "**/miniprogram_npm/**",
    "apps/miniprogram/typings/**",
    "apps/desktop/release/**",
  ]),
  js.configs.recommended,
  ts.configs.recommended,
);
