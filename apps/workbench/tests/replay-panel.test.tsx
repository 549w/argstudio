// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultNotation } from "../../../packages/annotation-engine/src/index";
import type { ArgumentDocument } from "@arg/annotation-engine";
import { ReplayPanel } from "../src/features/teaching/ReplayPanel";
import { cloudReplay, replayDocumentAt } from "../src/teachingReplay";
import { chooseByLabel } from "./selectHelpers";

afterEach(() => cleanup());

function makeDoc(
  text: string,
  versionId: string,
  annotations: ArgumentDocument["annotations"],
  relations: ArgumentDocument["relations"] = [],
): ArgumentDocument {
  return {
    formatVersion: "draft-02",
    documentId: "doc-1",
    versionId,
    source: { revisionId: "rev", text, reasoningSpan: [0, text.length] },
    metadata: { kind: "原始判决书" },
    notation: defaultNotation,
    annotations,
    relations,
    layout: {},
  } as unknown as ArgumentDocument;
}

const docV1 = makeDoc("甲乙丙丁", "v1", [
  { id: "a1", span: [0, 2], label: "SF" },
]);
const docV2 = makeDoc(
  "甲乙丙丁",
  "v2",
  [
    { id: "a1", span: [0, 2], label: "SM" },
    { id: "a2", span: [2, 4], label: "SF" },
  ],
  [{ id: "r1", kind: "S", args: ["a2", "a1"] }],
);

function replayCloud() {
  return {
    events: [
      {
        at: 1000,
        description: "1 · 保存版本",
        fragments: ["甲乙"],
        document: docV1,
        changedIds: ["a1"],
        versionId: "v1",
      },
      {
        at: 2000,
        description: "2 · 关系操作",
        fragments: ["丙丁"],
        document: docV2,
        changedIds: ["a2", "r1"],
        versionId: "v2",
      },
      {
        at: 5000,
        description: "3 · 保存版本",
        fragments: [],
        document: docV2,
        changedIds: [],
        versionId: "v2",
      },
    ],
    gap: false,
    paused: [],
  };
}

describe("replay panel controls", () => {
  it("drives step, scrub, speed, skip, play/pause and changed-object location", () => {
    const onIndex = vi.fn();
    const onPlaying = vi.fn();
    const onSpeed = vi.fn();
    const onSkip = vi.fn();
    const onExit = vi.fn();
    const onLocate = vi.fn();
    const cloud = replayCloud();
    const props = {
      cloud,
      index: 1,
      playing: false,
      speed: 1,
      skip: true,
      onIndex,
      onPlaying,
      onSpeed,
      onSkip,
      onExit,
      onLocate,
    };
    const { rerender } = render(<ReplayPanel {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));
    expect(onIndex).toHaveBeenLastCalledWith(2);
    fireEvent.click(screen.getByRole("button", { name: "上一步" }));
    expect(onIndex).toHaveBeenLastCalledWith(0);
    fireEvent.change(screen.getByLabelText("回放时间轴"), {
      target: { value: "2" },
    });
    expect(onIndex).toHaveBeenLastCalledWith(2);
    expect(onPlaying).toHaveBeenCalledWith(false);
    chooseByLabel(document.body, "播放倍速", "2 倍速");
    expect(onSpeed).toHaveBeenCalledWith(2);
    fireEvent.click(screen.getByLabelText("跳过空闲"));
    expect(onSkip).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByRole("button", { name: "播放" }));
    expect(onPlaying).toHaveBeenCalledWith(true);
    rerender(<ReplayPanel {...props} playing />);
    fireEvent.click(screen.getByRole("button", { name: "暂停" }));
    expect(onPlaying).toHaveBeenLastCalledWith(false);
    const locate = [
      ...document.querySelectorAll(".replay-changes button"),
    ].find((button) => button.textContent?.includes("P2")) as HTMLButtonElement;
    fireEvent.click(locate);
    expect(onLocate).toHaveBeenCalledWith("a2", docV2);
    fireEvent.click(screen.getAllByRole("button", { name: "退出回放" })[0]!);
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(screen.getByText("2 / 3 ·", { exact: false })).toBeTruthy();
  });
});

describe("cloud replay conversion", () => {
  it("builds changed object lists, gap details and resolves the document at a step", () => {
    const replay = cloudReplay({
      events: [
        {
          seq: 1,
          atMs: 1000,
          action: { kind: "checkpoint", version: "v1", changes: {} },
        },
        {
          seq: 2,
          atMs: 2000,
          action: { kind: "link", version: "v2", changes: { element: "r1" } },
        },
        {
          seq: 4,
          atMs: 3000,
          action: { kind: "delete", version: "v2", changes: {} },
        },
      ],
      gaps: [[3, 3]],
      paused: [{ from: 10, to: 20 }],
      versions: [docV1, docV2],
    } as never);
    expect(replay.events).toHaveLength(3);
    expect(replay.events[1]).toMatchObject({
      description: expect.stringContaining("关系操作"),
      changedIds: ["a1", "a2", "r1"],
      versionId: "v2",
    });
    expect(replay.events[1]?.description).toContain("3 项变更");
    expect(replay.events[2]?.description).toContain("删除");
    expect(replay.gap).toBe(true);
    expect(replay.missing).toBe("3");
    expect(replay.paused).toEqual([{ from: 10, to: 20 }]);
    expect(replayDocumentAt(replay, 0)).toBe(docV1);
    expect(replayDocumentAt(replay, 1)).toBe(docV2);
    expect(replayDocumentAt(replay, 2)).toBe(docV2);
    expect(replayDocumentAt({ events: [], gap: false }, 0)).toBeUndefined();
  });
});
