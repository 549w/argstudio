import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

export default {
  root: here,
  server: {
    host: "127.0.0.1",
    port: 4180,
    strictPort: true,
    fs: {
      allow: [path.resolve(here, "../..")],
    },
  },
};
