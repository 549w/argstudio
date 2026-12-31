import { describe, expect, it } from "vitest";
import { describeSubmissionState } from "../src/submissionState";

const base = {
  isAnnotator: true,
  pendingSubmission: false,
  latestSubmittedVersion: null as string | null,
  currentVersionId: "v1",
  dirty: false,
  pendingSave: false,
  conflict: false,
  saveFailed: false,
  closed: false,
  submitAllowed: true,
  baseSubmitLabel: "提交练习",
};

describe("describeSubmissionState", () => {
  it("distinguishes saved-but-unsubmitted from submitted and modified states", () => {
    const saved = describeSubmissionState(base);
    expect(saved).toMatchObject({
      status: { label: "未提交", detail: "已保存", tone: "muted" },
      submitLabel: "提交练习",
      matchesCurrent: false,
    });
    const dirty = describeSubmissionState({ ...base, dirty: true });
    expect(dirty.status).toMatchObject({
      label: "未提交",
      detail: "有未保存修改",
    });

    const submitted = describeSubmissionState({
      ...base,
      latestSubmittedVersion: "v1",
      number: 2,
      created: "2026-12-30T05:19:00.000Z",
    });
    expect(submitted).toMatchObject({
      status: { label: "已提交", tone: "success" },
      submitLabel: "已提交",
      matchesCurrent: true,
      canResubmit: false,
    });
    expect(submitted.status?.detail).toContain("第 2 次");
    expect(submitted.status?.detail).toContain("当前版本已提交");

    const modified = describeSubmissionState({
      ...base,
      latestSubmittedVersion: "v1",
      currentVersionId: "v2",
    });
    expect(modified).toMatchObject({
      status: {
        label: "提交后有新修改",
        detail: "可重新提交",
        tone: "warning",
      },
      submitLabel: "重新提交",
      matchesCurrent: false,
      canResubmit: true,
    });
    const dirtyAfterSubmit = describeSubmissionState({
      ...base,
      latestSubmittedVersion: "v1",
      dirty: true,
    });
    expect(dirtyAfterSubmit.matchesCurrent).toBe(false);
    expect(dirtyAfterSubmit.status?.label).toBe("提交后有新修改");
    expect(dirtyAfterSubmit.canResubmit).toBe(true);
    const closedAfterSubmit = describeSubmissionState({
      ...base,
      latestSubmittedVersion: "v1",
      currentVersionId: "v2",
      closed: true,
    });
    expect(closedAfterSubmit.status?.detail).toBe("提交已结束");
    expect(closedAfterSubmit.canResubmit).toBe(false);
  });

  it("handles pending confirmation and non-annotator roles", () => {
    const pending = describeSubmissionState({
      ...base,
      pendingSubmission: true,
      latestSubmittedVersion: "v1",
    });
    expect(pending).toMatchObject({
      status: { label: "提交确认中", tone: "warning" },
      submitLabel: "重试原提交",
      matchesCurrent: false,
    });
    const reviewer = describeSubmissionState({
      ...base,
      isAnnotator: false,
      baseSubmitLabel: "",
    });
    expect(reviewer.status).toBeNull();
    expect(reviewer.submitLabel).toBe("");
  });
});
