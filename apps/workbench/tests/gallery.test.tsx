// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import labor from "../../../packages/contracts/examples/labor.json";
import { GalleryApp } from "../src/gallery/GalleryApp";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("renders every showcase component from fixed sample data without network calls", () => {
  const fetchMock = vi.fn(async () => {
    throw new Error("gallery must not call fetch");
  });
  vi.stubGlobal("fetch", fetchMock);
  const { container } = render(<GalleryApp />);

  // Brand and sidebar
  const sidebars = screen.getAllByLabelText("全局导航");
  expect(sidebars).toHaveLength(2);
  expect(sidebars[0]!.querySelector(".brand-wordmark")?.textContent).toBe(
    "ARG",
  );
  expect(sidebars[1]!.querySelector(".brand-glyph")).not.toBeNull();
  for (const sidebar of sidebars) {
    expect(sidebar.classList.contains("sidebar")).toBe(true);
    expect(
      within(sidebar).getByRole("button", { name: "我的文书" }),
    ).toBeTruthy();
    expect(sidebar.querySelector(".side-profile")?.textContent).toContain(
      "林老师",
    );
  }
  expect(container.querySelectorAll(".brand-wordmark").length).toBeGreaterThan(
    2,
  );

  // TaskCard
  const taskSection = container.querySelector("#task-cards") as HTMLElement;
  expect(taskSection).not.toBeNull();
  const cards = taskSection.querySelectorAll(".arg-task-card");
  expect(cards).toHaveLength(3);
  expect(taskSection.textContent).toContain("劳务合同纠纷裁判说理研究");
  expect(taskSection.textContent).toContain("你还有 12 份文书需要标注");
  fireEvent.click(
    within(taskSection).getByRole("button", { name: /继续标注/ }),
  );
  expect(within(taskSection).getByRole("status").textContent).toContain(
    "已进入下一份待标注文书（示意）",
  );
  fireEvent.click(
    within(taskSection).getByRole("button", { name: /管理任务/ }),
  );
  expect(within(taskSection).getByRole("status").textContent).toContain(
    "已打开任务管理（示意）",
  );

  // TaskProgress (read-only phases)
  const taskProgressSection = container.querySelector(
    "#task-progress",
  ) as HTMLElement;
  const taskProgress = taskProgressSection.querySelector(".arg-task-progress")!;
  expect(taskProgress.getAttribute("aria-label")).toBe("任务阶段进度");
  const progressSteps = taskProgress.querySelectorAll(".arg-phase-step");
  expect(progressSteps).toHaveLength(4);
  expect(
    taskProgress
      .querySelector(".arg-phase-step.state-active")
      ?.querySelector(".arg-phase-label")?.textContent,
  ).toBe("独立标注");
  expect(taskProgress.querySelector("button")).toBeNull();

  // DocumentProgress
  const documentProgressSection = container.querySelector(
    "#document-progress",
  ) as HTMLElement;
  const documentProgress =
    documentProgressSection.querySelector(".arg-doc-progress")!;
  expect(documentProgress.querySelectorAll(".arg-doc-step")).toHaveLength(5);
  expect(documentProgress.textContent).toContain("结构化标注");
  expect(
    documentProgress.querySelector(".arg-doc-status")?.textContent,
  ).toContain("结构化标注 1/2");

  // Annotated source text
  const textSection = container.querySelector("#annotated-text") as HTMLElement;
  const annotated = textSection.querySelector(".arg-annotated-text")!;
  const [reasonStart, reasonEnd] = labor.source.reasoningSpan;
  const fullSource = labor.source.text;
  expect(annotated.textContent).toContain(
    Array.from(fullSource).slice(reasonStart, reasonEnd).join(""),
  );
  expect(annotated.querySelectorAll(".arg-mark").length).toBeGreaterThan(0);
  fireEvent.click(within(textSection).getByRole("button", { name: "全文" }));
  expect(annotated.textContent).toContain(fullSource);

  // PropositionList and RelationList
  const propositionSection = container.querySelector(
    "#propositions",
  ) as HTMLElement;
  const propositionList = propositionSection.querySelector(
    'ol.arg-propositions[aria-label="命题列表"]',
  )!;
  expect(propositionList.querySelectorAll(".arg-proposition")).toHaveLength(
    labor.annotations.length,
  );
  expect(
    propositionSection.querySelector('ol.arg-relations[aria-label="关系列表"]'),
  ).not.toBeNull();

  // Dual-pane review demo
  const reviewSection = container.querySelector("#review-panes") as HTMLElement;
  const panes = reviewSection.querySelectorAll(".gallery-review-pane");
  expect(panes).toHaveLength(2);
  expect(panes[0]!.textContent).toContain("小陈的独立提交");
  expect(panes[1]!.textContent).toContain("当前裁定稿");
  for (const pane of panes) {
    expect(pane.querySelector(".arg-annotated-text")).not.toBeNull();
    expect(pane.querySelector(".arg-propositions")).not.toBeNull();
  }

  // ArgumentDiagram SVG
  const diagram = container.querySelector(
    '#diagram svg[role="img"][aria-label="论证图"]',
  )!;
  expect(diagram).not.toBeNull();
  expect(diagram.querySelectorAll("line").length).toBeGreaterThan(0);
  expect(diagram.querySelectorAll(".arg-diagram-node").length).toBeGreaterThan(
    0,
  );

  // TeachingFeedback
  const feedback = container.querySelector(
    '#teaching-feedback .arg-feedback[aria-label="评价内容"]',
  )!;
  expect(feedback).not.toBeNull();
  expect(feedback.textContent).toContain("分项匹配率");
  expect(feedback.textContent).toContain("边界差异");
  expect(feedback.textContent).toContain("标签差异");
  expect(feedback.textContent).toContain("关系差异");
  expect(feedback.textContent).toContain("教师评语");
  expect(feedback.textContent).toContain("命题切分基本准确");
  expect(feedback.textContent).toContain("对应作答");
  expect(feedback.textContent).toContain("当次参考答案");
  expect(feedback.textContent).toContain("依据：按文本区间匹配");

  expect(fetchMock).not.toHaveBeenCalled();
});
