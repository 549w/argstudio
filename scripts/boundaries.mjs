const deny = (name, from, to) => ({
  name,
  severity: "error",
  from: { path: from },
  to: { path: to, reachable: true },
});
export default {
  forbidden: [
    deny(
      "client-to-server",
      "^apps/(desktop|workbench|miniprogram)/",
      "^apps/server/|^@arg/server(/|$)",
    ),
    deny(
      "domain-to-renderer",
      "^packages/(domain|annotation-engine)/",
      "(^|/)@antv/x6(-|/|$)|^apps/",
    ),
    deny(
      "document-to-teaching",
      "^apps/server/src/(modules/)?documents?(/|[.]ts$)",
      "^apps/server/src/(modules/)?teaching(/|[.]ts$)",
    ),
    deny("shared-to-app", "^packages/", "^apps/"),
    deny(
      "application-to-test-data",
      "^(apps|packages)/",
      "^(scripts|tests|docs)/",
    ),
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    exclude: {
      path: "(^|/)(dist|coverage|miniprogram_npm)/|^apps/desktop/release/",
    },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.json" },
  },
};
