import { describe, expect, it } from "vitest";
import {
  diagnose,
  reviseTextTo,
  type ArgumentDocument,
} from "../packages/annotation-engine/src/index";
import laborJson from "../packages/contracts/examples/labor.json";
import {
  ApiError,
  isDefiniteSubmissionRejection,
} from "../apps/workbench/src/api";
import { graphImageBlob } from "../apps/workbench/src/graphImage";
import {
  prepareLibraryWrite,
  type LocalEntry,
} from "../apps/workbench/src/library";
import { compareVersions } from "../apps/workbench/src/review";

const labor = laborJson as unknown as ArgumentDocument;

describe("PR 5 feedback regressions", () => {
  it("preserves the shared labor case anchors and all nested operands on a two-ended revision", () => {
    const updated = reviseTextTo(
      labor,
      `𠮷${labor.source.text}尾`,
      "revision-two-ends",
    );
    expect(updated.source.text).toBe(`𠮷${labor.source.text}尾`);
    expect(updated.annotations).toEqual(
      labor.annotations.map((annotation) => ({
        ...annotation,
        span: annotation.span.map((position) => position + 1),
      })),
    );
    expect(updated.relations).toEqual(labor.relations);
    expect(diagnose(updated).filter(({ level }) => level === "error")).toEqual(
      diagnose(labor).filter(({ level }) => level === "error"),
    );
  });

  it("clears deleted operands even when the surrounding source repeats a phrase", () => {
    const points = Array.from(labor.source.text);
    points.splice(770, 45);
    const updated = reviseTextTo(labor, points.join(""), "revision-delete");
    expect(updated.annotations.some(({ id }) => id === "p122")).toBe(false);
    expect(updated.annotations.some(({ id }) => id === "p129")).toBe(false);
    expect(updated.relations.find(({ id }) => id === "r201")?.args).toEqual([
      null,
      null,
    ]);
    expect(updated.relations.find(({ id }) => id === "r211")?.args).toEqual([
      "r206",
      "p136",
    ]);
  });

  it("reports ambiguous same-span objects instead of claiming perfect agreement", () => {
    const original = labor.annotations[0]!;
    const attempt = {
      ...labor,
      annotations: [
        { ...original, id: "same-anchor", label: null },
        ...labor.annotations,
      ],
    };
    const result = compareVersions(labor, attempt);
    expect(result.agreement).toBeLessThan(100);
    expect(result.boundaries).toEqual(
      expect.arrayContaining([expect.stringContaining("same-anchor")]),
    );
    expect(result.boundaries[0]).toContain("待人工核对");
    expect(compareVersions(labor, labor)).toMatchObject({
      agreement: 100,
      boundaries: [],
      labels: [],
      relationships: [],
    });
  });

  it("archives the other window's document when its persisted revision has advanced", () => {
    const incoming: LocalEntry = {
      id: labor.documentId,
      title: "劳务案",
      document: labor,
      updated: 1,
      storageRevision: "first",
    };
    const stored = {
      ...incoming,
      storageRevision: "other-window",
      document: {
        ...labor,
        metadata: { ...labor.metadata, court: "另一窗口修改" },
      },
    };
    const result = prepareLibraryWrite(incoming, stored);
    expect(result.entry.document).toEqual(labor);
    expect(result.archived?.id).not.toBe(labor.documentId);
    expect(result.archived?.document.metadata.court).toBe("另一窗口修改");
    expect(prepareLibraryWrite(incoming, incoming).archived).toBeUndefined();
  });

  it("discards a definitively rejected operation and retains one with an unknown outcome", () => {
    expect(isDefiniteSubmissionRejection(new ApiError("CLOSED", 409))).toBe(
      true,
    );
    expect(isDefiniteSubmissionRejection(new ApiError("FORBIDDEN", 403))).toBe(
      true,
    );
    expect(
      isDefiniteSubmissionRejection(new ApiError("UNAUTHENTICATED", 401)),
    ).toBe(false);
    expect(
      isDefiniteSubmissionRejection(new ApiError("UNAVAILABLE", 503)),
    ).toBe(false);
    expect(isDefiniteSubmissionRejection(new ApiError("UNKNOWN", 409))).toBe(
      false,
    );
    expect(
      isDefiniteSubmissionRejection(new TypeError("network response lost")),
    ).toBe(false);
  });

  it("preserves assignment operations during stale draft writes and keeps forks under the assignment", () => {
    const incoming: LocalEntry = {
      id: "assignment-a1",
      title: "劳务案分派",
      document: labor,
      updated: 2,
      assignment: {
        id: "a1",
        taskId: "t1",
        title: "劳务案",
        documentId: labor.documentId,
        versionId: labor.versionId,
      },
      storageRevision: "first",
      dirty: true,
    };
    const otherDraft = {
      ...labor,
      metadata: { ...labor.metadata, court: "另一窗口" },
    };
    const stored: LocalEntry = {
      ...incoming,
      storageRevision: "second",
      document: otherDraft,
      pendingSave: { operationId: "original-save", document: otherDraft },
      pendingSubmission: {
        operationId: "original-submit",
        versionId: labor.versionId,
      },
    };
    const result = prepareLibraryWrite(incoming, stored);
    expect(result.archived).toBeUndefined();
    expect(result.entry).toMatchObject({
      assignment: stored.assignment,
      document: incoming.document,
      pendingSave: stored.pendingSave,
      pendingSubmission: stored.pendingSubmission,
      checkpoints: [{ document: otherDraft }],
    });
    expect(
      prepareLibraryWrite(stored, { ...result.entry, pendingSave: undefined })
        .entry.pendingSave,
    ).toBeUndefined();
  });

  it("decodes PNG, JPEG and SVG locally without a fetch of the data URL", async () => {
    for (const [format, mime] of [
      ["png", "image/png"],
      ["jpg", "image/jpeg"],
    ] as const) {
      const blob = graphImageBlob(`data:${mime};base64,AAH/`, format);
      expect(blob.type).toBe(mime);
      expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([
        0, 1, 255,
      ]);
    }
    const svg = '<svg xmlns="http://www.w3.org/2000/svg">𠮷</svg>';
    expect(await graphImageBlob(svg, "svg").text()).toBe(svg);
    expect(
      await graphImageBlob(
        `data:image/svg+xml,${encodeURIComponent(svg)}`,
        "svg",
      ).text(),
    ).toBe(svg);
  });
});
