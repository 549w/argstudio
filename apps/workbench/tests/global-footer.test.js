// @vitest-environment happy-dom
import { createApp } from "vue";
import { afterEach, expect, it, vi } from "vitest";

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

import App from "../src/App.vue";

const { document, window } = globalThis;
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

function mount() {
  vi.stubGlobal("localStorage", storage());
  vi.stubGlobal("sessionStorage", storage());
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

it("shows one ICP filing link in the global footer on every route and workspace", async () => {
  window.location.hash = "#/";
  mount();
  await vi.waitFor(() => expect(buttonByLabel("我的文书")).toBeDefined());
  expectSingleFilingLink();

  await go("我的文书", () =>
    expect(root.querySelector("#sample-heading")?.textContent).toBe("示例文书"),
  );
  expectSingleFilingLink();

  await go("我的任务", () =>
    expect(root.textContent).toContain("查看分派、提交成果需要微信登录"),
  );
  expectSingleFilingLink();

  await go("通知", () =>
    expect(root.textContent).toContain("微信登录后查看通知"),
  );
  expectSingleFilingLink();

  await go("概览", () => expect(root.textContent).toContain("最近打开"));
  expectSingleFilingLink();

  await go("我的文书", () =>
    expect(root.querySelector("#sample-heading")).not.toBeNull(),
  );
  root.querySelector(".sample-section .resource-title").click();
  await vi.waitFor(() =>
    expect(root.querySelector(".editor-stub")?.textContent).toBe(
      "劳务合同纠纷案",
    ),
  );
  expectSingleFilingLink();
});
