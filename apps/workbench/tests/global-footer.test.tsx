// @vitest-environment happy-dom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import labor from "../../../packages/contracts/examples/labor.json";

const filingState = vi.hoisted(() => ({ value: null as string | null }));

vi.mock("../src/siteConfig", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/siteConfig")>();
  return { ...actual, configuredSiteFiling: () => filingState.value };
});

const FIXTURE_FILING = ["藏", "ICP备", "12345678", "号"].join("");

vi.mock("../src/features/documents/DocumentEditor", async () => {
  function DocumentEditorStub(props: { title?: string }) {
    return (
      <div className="editor-stub">
        <span className="stub-title">{props.title}</span>
      </div>
    );
  }
  return { DocumentEditor: DocumentEditorStub };
});

vi.mock("../src/features/tasks/CloudExports", () => {
  const CloudExports = () => null;
  return { CloudExports };
});

vi.mock("../src/features/documents/ArgumentCanvas", async () => {
  const React = await import("react");
  const ArgumentCanvas = React.forwardRef(function ArgumentCanvasStub(
    _props: unknown,
    ref: React.ForwardedRef<unknown>,
  ) {
    React.useImperativeHandle(ref, () => ({
      center() {},
      fit() {},
      focusArgument() {},
      zoomIn() {},
      zoomOut() {},
      resetZoom() {},
      selectionAnchor() {
        return null;
      },
      saveImage() {
        return Promise.resolve(new Blob());
      },
    }));
    return <div className="canvas-stub" />;
  });
  return { ArgumentCanvas };
});

import { App } from "../src/app/App";
import { WorkbenchProvider } from "../src/state/WorkbenchContext";
import { createWorkbenchStore } from "../src/state/workbenchStore";

const { window, Response } = globalThis;

afterEach(() => {
  filingState.value = null;
  cleanup();
  delete window.argDesktop;
  window.history.replaceState(null, "", "#/");
  vi.unstubAllGlobals();
});

function storage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) =>
      void values.set(key, String(value)),
    removeItem: (key: string) => void values.delete(key),
    clear: () => values.clear(),
  };
}

function mount(
  options: {
    local?: Record<string, string>;
    session?: Record<string, string>;
    fetch?: any;
  } = {},
) {
  vi.stubGlobal("localStorage", storage(options.local));
  vi.stubGlobal("sessionStorage", storage(options.session));
  vi.stubGlobal("fetch", options.fetch ?? vi.fn(async () => Response.json([])));
  window.argDesktop = {
    readLibrary: async () => "[]",
    writeLibrary: async () => undefined,
  } as any;
  const store = createWorkbenchStore();
  const view = render(
    <WorkbenchProvider store={store}>
      <App />
    </WorkbenchProvider>,
  );
  return { ...view, store };
}

function expectSingleFilingLink(root: HTMLElement) {
  const links = root.querySelectorAll('a[href="https://beian.miit.gov.cn/"]');
  expect(links).toHaveLength(1);
  const link = links[0]!;
  expect(link.textContent?.trim()).toBe(FIXTURE_FILING);
  expect(link.getAttribute("href")).toBe("https://beian.miit.gov.cn/");
  expect(link.getAttribute("target")).toBe("_blank");
  expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  expect(link.closest("footer.statusbar")).not.toBeNull();
  expect(root.textContent?.split(FIXTURE_FILING)).toHaveLength(2);
  return link;
}

it("hides the filing item by default without an empty link or placeholder text", async () => {
  filingState.value = null;
  const landing = mount();
  await waitFor(() =>
    expect(landing.container.textContent).toContain("体验内置劳务合同纠纷案例"),
  );
  expect(
    landing.container.querySelectorAll('a[href="https://beian.miit.gov.cn/"]'),
  ).toHaveLength(0);
  expect(landing.container.querySelector(".statusbar-beian")).toBeNull();
  expect(landing.container.textContent).not.toContain("ICP备");
  expect(landing.container.textContent).not.toContain("备案");
});

const buttonByLabel = (label: string, root: HTMLElement = document.body) =>
  root.querySelector(
    `button[aria-label="${label}"]`,
  ) as HTMLButtonElement | null;

async function go(label: string, ready: () => void, root: HTMLElement) {
  const button = buttonByLabel(label, root);
  await waitFor(() => expect(button).not.toBeNull());
  fireEvent.click(button!);
  await waitFor(ready);
}

it("shows one configured ICP filing link on landing, login, trial and logged-in routes", async () => {
  filingState.value = FIXTURE_FILING;
  const landing = mount();
  await waitFor(() =>
    expect(landing.container.textContent).toContain("体验内置劳务合同纠纷案例"),
  );
  expectSingleFilingLink(landing.container);
  fireEvent.click(landing.container.querySelector(".wechat-login")!);
  await waitFor(() =>
    expect(landing.container.querySelector(".wechat-login")).not.toBeNull(),
  );
  expectSingleFilingLink(landing.container);
  fireEvent.click(landing.container.querySelector(".landing-try")!);
  await waitFor(() =>
    expect(landing.container.querySelector(".stub-title")?.textContent).toBe(
      "劳务合同纠纷案",
    ),
  );
  expectSingleFilingLink(landing.container);
  landing.unmount();
  cleanup();
  window.history.replaceState(null, "", "#/");

  const doc = {
    ...labor,
    documentId: "cloud-1",
    versionId: "cloud-v1",
    metadata: { ...labor.metadata, title: "我的劳务案" },
  };
  const signed = mount({
    session: { "arg.session.token": "session-token" },
    fetch: vi.fn(async (url: string) => {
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
  await waitFor(() =>
    expect(buttonByLabel("我的文书", signed.container)).not.toBeNull(),
  );
  expectSingleFilingLink(signed.container);
  await go(
    "我的文书",
    () => expect(signed.container.textContent).toContain("我的劳务案"),
    signed.container,
  );
  expectSingleFilingLink(signed.container);
  await go(
    "我的任务",
    () => expect(signed.container.textContent).toContain("还没有任务"),
    signed.container,
  );
  expectSingleFilingLink(signed.container);
  await go(
    "通知",
    () => expect(signed.container.textContent).toContain("暂无消息"),
    signed.container,
  );
  expectSingleFilingLink(signed.container);
  await go(
    "概览",
    () => expect(signed.container.textContent).toContain("最近打开"),
    signed.container,
  );
  expectSingleFilingLink(signed.container);
  await go(
    "我的文书",
    () => expect(signed.container.textContent).toContain("我的劳务案"),
    signed.container,
  );
  fireEvent.click(
    signed.container.querySelector(
      ".doc-row:not(.sample-row) .resource-title",
    )!,
  );
  await waitFor(() =>
    expect(signed.container.querySelector(".stub-title")?.textContent).toBe(
      "我的劳务案",
    ),
  );
  expectSingleFilingLink(signed.container);
});
