// @vitest-environment happy-dom
import { createApp } from "vue";
import { afterEach, expect, it, vi } from "vitest";
import labor from "../../../packages/contracts/examples/labor.json";

vi.mock("../src/DocumentEditor.vue", async () => {
  const { defineComponent, h } = await import("vue");
  return {
    __esModule: true,
    default: defineComponent({
      name: "DocumentEditorStub",
      props: ["doc", "title", "locked", "readonly", "docKey"],
      setup(props) {
        return () => h("div", { class: "editor-stub" }, props.title);
      },
    }),
  };
});

vi.mock("../src/CloudExports.vue", async () => {
  const { defineComponent } = await import("vue");
  return {
    __esModule: true,
    default: defineComponent({
      name: "CloudExportsStub",
      setup() {
        return () => null;
      },
    }),
  };
});

import App from "../src/App.vue";

const { document, window, Response } = globalThis;
let app;
let root;

afterEach(() => {
  app?.unmount();
  root?.remove();
  app = root = undefined;
  delete window.argDesktop;
  window.history.replaceState(null, "", "#/");
  vi.unstubAllGlobals();
});

function storage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, String(value)),
    removeItem: (key) => void values.delete(key),
    clear: () => values.clear(),
  };
}

function mount(options = {}) {
  vi.stubGlobal("localStorage", storage(options.local));
  vi.stubGlobal("sessionStorage", storage(options.session));
  vi.stubGlobal("fetch", options.fetch ?? vi.fn(async () => Response.json([])));
  window.argDesktop = {
    readLibrary: async () => "[]",
    writeLibrary: async () => undefined,
  };
  root = document.createElement("div");
  document.body.append(root);
  app = createApp(App);
  app.mount(root);
}

function expectSingleFilingLink() {
  const links = root.querySelectorAll('a[href="https://beian.miit.gov.cn/"]');
  expect(links).toHaveLength(1);
  const link = links[0];
  expect(link.textContent.trim()).toBe("苏ICP备2026015844号");
  expect(link.getAttribute("href")).toBe("https://beian.miit.gov.cn/");
  expect(link.target).toBe("_blank");
  expect(link.rel).toBe("noopener noreferrer");
  expect(link.closest("footer.statusbar")).not.toBeNull();
  expect(root.textContent.split("苏ICP备2026015844号")).toHaveLength(2);
  return link;
}

const buttonByLabel = (label) =>
  root.querySelector(`button[aria-label="${label}"]`);

async function go(label, ready) {
  const button = buttonByLabel(label);
  await vi.waitFor(() => expect(button).toBeDefined());
  button.click();
  await vi.waitFor(ready);
}

it("shows one ICP filing link on the landing page, trial experience and logged-in routes", async () => {
  mount();
  await vi.waitFor(() =>
    expect(root.textContent).toContain("体验内置劳务合同纠纷案例"),
  );
  expectSingleFilingLink();
  root.querySelector(".landing-case button").click();
  await vi.waitFor(() =>
    expect(root.querySelector(".editor-stub")?.textContent).toBe(
      "劳务合同纠纷案",
    ),
  );
  expectSingleFilingLink();
  app.unmount();
  root.remove();
  window.history.replaceState(null, "", "#/");

  const doc = {
    ...labor,
    documentId: "cloud-1",
    versionId: "cloud-v1",
    metadata: { ...labor.metadata, title: "我的劳务案" },
  };
  mount({
    session: { "arg.session.token": "session-token" },
    fetch: vi.fn(async (url) => {
      if (url === "/api/me") return Response.json({ id: "student" });
      if (url === "/api/documents")
        return Response.json([
          {
            id: "cloud-1",
            head: "cloud-v1",
            origin: null,
            metadata: doc.metadata,
          },
        ]);
      if (url === "/api/documents/cloud-1")
        return Response.json({
          document: doc,
          history: [
            {
              id: "cloud-v1",
              parent: null,
              author: "student",
              created: "2026-01-01T00:00:00Z",
            },
          ],
        });
      return Response.json([]);
    }),
  });
  await vi.waitFor(() => expect(buttonByLabel("我的文书")).not.toBeNull());
  expectSingleFilingLink();
  await go("我的文书", () => expect(root.textContent).toContain("我的劳务案"));
  expectSingleFilingLink();
  await go("我的任务", () =>
    expect(root.textContent).toContain("我参与的任务"),
  );
  expectSingleFilingLink();
  await go("通知", () => expect(root.textContent).toContain("通知中心"));
  expectSingleFilingLink();
  await go("概览", () => expect(root.textContent).toContain("最近打开"));
  expectSingleFilingLink();
  await go("我的文书", () => expect(root.textContent).toContain("我的劳务案"));
  root.querySelector(".doc-row:not(.sample-row) .resource-title").click();
  await vi.waitFor(() =>
    expect(root.querySelector(".editor-stub")?.textContent).toBe("我的劳务案"),
  );
  expectSingleFilingLink();
});
