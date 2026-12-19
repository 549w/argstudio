import vue from "@vitejs/plugin-vue";
import Ajv from "ajv/dist/2020";
import standaloneCode from "ajv/dist/standalone";
import { defineConfig, loadEnv } from "vite";
import schema from "../../packages/contracts/document.schema.json";

const validatorModule = "virtual:arg-document-validator";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  return {
    plugins: [
      vue(),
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
