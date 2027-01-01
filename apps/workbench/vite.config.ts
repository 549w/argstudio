import react from "@vitejs/plugin-react";
import Ajv from "ajv/dist/2020";
import standaloneCode from "ajv/dist/standalone";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { defineConfig, loadEnv } from "vite";
import schema from "../../packages/contracts/document.schema.json";
import { normalizeSiteFiling } from "./src/siteConfig";

const validatorModule = "virtual:arg-document-validator";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  let siteFiling = "";
  if (process.env.ARG_RELEASE === "1") {
    const validated = normalizeSiteFiling(process.env.VITE_ARG_SITE_ICP);
    if (!validated) {
      throw new Error(
        "ARG_RELEASE=1 requires a valid VITE_ARG_SITE_ICP injected from external site configuration",
      );
    }
    siteFiling = validated;
  }
  return {
    define: {
      __ARG_SITE_FILING__: JSON.stringify(siteFiling),
    },
    plugins: [
      react(),
      {
        name: "arg-distribution-notices",
        apply: "build",
        writeBundle({ dir }) {
          if (!dir) throw new Error("Missing distribution directory");
          execFileSync(
            process.execPath,
            [resolve(__dirname, "../../ops/notices.mjs"), "workbench", dir],
            { stdio: "inherit" },
          );
        },
      },
      {
        name: "arg-document-validator",
        resolveId(id) {
          return id === validatorModule ? "\0" + id : undefined;
        },
        load(id) {
          if (id !== "\0" + validatorModule) return;
          // Compile the shared schema in Node so the renderer's CSP can reject eval.
          const ajv = new Ajv({
            strict: true,
            code: { source: true, esm: true },
          });
          const validate = ajv.compile(schema);
          return standaloneCode(ajv, validate)
            .replace(
              'require("ajv/dist/runtime/ucs2length").default',
              "ucs2length",
            )
            .replace(
              /^/,
              'import ucs2length from "ajv/dist/runtime/ucs2length";\n',
            );
        },
      },
    ],
    base: "./",
    build: {
      rollupOptions: {
        input: {
          main: resolve(__dirname, "index.html"),
          ...(process.env.ARG_RELEASE === "1" || mode === "desktop"
            ? {}
            : { gallery: resolve(__dirname, "gallery.html") }),
        },
      },
    },
    server: {
      proxy: {
        "/api": {
          target: env.ARG_DEV_API_TARGET || "http://127.0.0.1:4310",
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api/, ""),
        },
      },
    },
  };
});
