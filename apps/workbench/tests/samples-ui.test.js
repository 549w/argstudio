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
      props: [
        "doc",
        "title",
        "locked",
        "readonly",
        "readonlyHint",
        "allowReadonlyExport",
        "docKey",
      ],
      setup(props) {
        return () =>
          h("div", { class: "editor-stub" }, [
            h("span", { class: "stub-title" }, props.title),
            h(
              "span",
              { class: "stub-mode" },
              props.readonly
                ? props.allowReadonlyExport
                  ? "readonly-export"
                  : "readonly"
                : "editable",
            ),
          ]);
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

function storage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, String(value)),
    removeItem: (key) => void values.delete(key),
    clear: () => values.clear(),
  };
}

function mount(initial = "[]", options = {}) {
  let disk = initial;
  const writes = [];
  const local = storage();
  const session = storage();
  for (const [key, value] of Object.entries(options.local ?? {}))
    local.setItem(key, value);
  if (options.sessionToken)
    session.setItem("arg.session.token", options.sessionToken);
  vi.stubGlobal("localStorage", local);
  vi.stubGlobal("sessionStorage", session);
  if (options.fetch) vi.stubGlobal("fetch", options.fetch);
  window.argDesktop = {
    readLibrary: async () => disk,
    writeLibrary: async (_owner, content) => {
      writes.push(JSON.parse(content));
      disk = content;
    },
  };
  root = document.createElement("div");
  document.body.append(root);
  app = createApp(App);
  app.mount(root);
  return {
    writes,
    snapshot: () => disk,
    stored: () => JSON.parse(disk),
  };
}

const buttonByText = (text) =>
  [...root.querySelectorAll("button")].find(
    (element) => element.textContent.trim() === text,
  );
const buttonByLabel = (label) =>
  root.querySelector(`button[aria-label="${label}"]`);

async function openLibrary() {
  const nav = buttonByLabel("我的文书");
  await vi.waitFor(() => expect(nav).toBeDefined());
  nav.click();
  await vi.waitFor(() =>
    expect(root.querySelector("#sample-heading")?.textContent).toBe("示例文书"),
  );
}

it("shows the built-in sample separately and opens it read-only without login", async () => {
  window.location.hash = "#/library";
  const env = mount();
  await openLibrary();
  const section = root.querySelector(".sample-section");
  expect(section).not.toBeNull();
  expect(section.textContent).toContain("劳务合同纠纷案");
  expect(section.textContent).toContain("示例");
  expect(section.textContent).toContain("13 命题");
  expect(section.textContent).toContain("10 关系");
  expect(section.textContent).not.toContain("更新于");
  expect(root.querySelector(".doc-row:not(.sample-row)")).toBeNull();

  section.querySelector(".resource-title").click();
  await vi.waitFor(() =>
    expect(root.querySelector(".stub-title")?.textContent).toBe(
      "劳务合同纠纷案",
    ),
  );
  expect(root.querySelector(".stub-mode").textContent).toBe("readonly-export");
  expect(root.querySelector(".sample-banner").textContent).toContain(
    "只读原始样例",
  );
  expect(buttonByText("保存当前版本")).toBeUndefined();
  expect(env.writes).toEqual([]);
  expect(JSON.stringify(labor)).toContain("余某、徐某劳务合同纠纷");
});

it("copies the sample into the personal list and restores the copy after reload", async () => {
  window.location.hash = "#/library";
  const env = mount();
  await openLibrary();
  const section = root.querySelector(".sample-section");
  section.querySelector(".resource-title").click();
  await vi.waitFor(() =>
    expect(root.querySelector(".sample-banner")).not.toBeNull(),
  );
  buttonByText("复制到我的文书").click();
  await vi.waitFor(() =>
    expect(root.querySelector(".stub-title")?.textContent).toBe(
      "劳务合同纠纷案（副本）",
    ),
  );
  expect(root.querySelector(".sample-banner")).toBeNull();
  expect(root.querySelector(".stub-mode").textContent).toBe("editable");
  await vi.waitFor(() => expect(env.stored()).toHaveLength(1));
  const stored = env.stored()[0];
  expect(stored.id).not.toBe("sample-labor");
  expect(stored.sample).toBeUndefined();
  expect(stored.origin).toBeUndefined();
  expect(stored.assignment).toBeUndefined();
  expect(stored.document.documentId).not.toBe(labor.documentId);
  expect(stored.document.annotations).toEqual(labor.annotations);

  buttonByText("我的文书").click();
  await vi.waitFor(() =>
    expect(root.querySelector("#sample-heading")).not.toBeNull(),
  );
  const personalRows = [...root.querySelectorAll(".doc-row:not(.sample-row)")];
  expect(personalRows).toHaveLength(1);
  expect(personalRows[0].textContent).toContain("劳务合同纠纷案（副本）");
  expect(personalRows[0].textContent).not.toContain("示例");
  expect(root.querySelector(".sample-section").textContent).toContain(
    "劳务合同纠纷案",
  );

  app.unmount();
  root.remove();
  app = root = undefined;
  window.location.hash = "#/library";
  const reloaded = mount(env.snapshot());
  await openLibrary();
  const reloadedRows = [...root.querySelectorAll(".doc-row:not(.sample-row)")];
  expect(reloadedRows).toHaveLength(1);
  expect(reloadedRows[0].textContent).toContain("劳务合同纠纷案（副本）");
  expect(reloaded.writes).toEqual([]);
});

it("lets a signed-in user open and copy the sample without cloud writes", async () => {
  window.location.hash = "#/library";
  const requests = [];
  const fetchMock = vi.fn(async (url) => {
    requests.push(url);
    if (url === "/api/me") return Response.json({ id: "user-1" });
    if (url === "/api/tasks" || url === "/api/assignments")
      return Response.json([]);
    throw new Error(`Unexpected request ${url}`);
  });
  const env = mount("[]", {
    sessionToken: "session-token",
    local: { "arg.device.user-1": "private" },
    fetch: fetchMock,
  });
  await vi.waitFor(() => expect(buttonByLabel("退出登录")).toBeDefined());
  await openLibrary();
  root.querySelector(".sample-section .resource-title").click();
  await vi.waitFor(() =>
    expect(root.querySelector(".stub-mode")?.textContent).toBe(
      "readonly-export",
    ),
  );
  buttonByText("复制到我的文书").click();
  await vi.waitFor(() => expect(env.stored()).toHaveLength(1));
  const stored = env.stored()[0];
  expect(stored.id).not.toBe("sample-labor");
  expect(stored.sample).toBeUndefined();
  expect(root.querySelector(".sample-banner")).toBeNull();
  expect(requests.sort()).toEqual([
    "/api/assignments",
    "/api/me",
    "/api/tasks",
  ]);
});
