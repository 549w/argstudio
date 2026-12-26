import {
  acceptWithRecheck,
  declineInvitation,
  listDocuments,
  openAssignment,
  previewInvitation,
  type Invitation,
} from "../../services/api";
import { loginWithWechat, requiresWechatLogin } from "../../services/auth";
import { ApiError } from "../../services/client";
import { client } from "../../services/env";
import { putAssignmentIntoLibrary } from "../../services/library";
import { clearToken } from "../../services/session";
import {
  confirmModal,
  navigateToPage,
  showToast,
  switchToTab,
} from "../../services/ui";
import {
  describeInvitation,
  describeInvitationError,
  describeLibraryError,
  describeLoginError,
  documentLabel,
  invitationHint,
  libraryAssignmentIds,
  type AssignmentChoiceView,
  type InvitationView,
  type Tone,
} from "../../services/view";
import { hasPrivateEntry, privateProof } from "../../services/wechat";

type State =
  | "loading"
  | "logging"
  | "ready"
  | "accepting"
  | "rechecking"
  | "accepted"
  | "declining"
  | "declined"
  | "login"
  | "failed";

export interface AcceptedItemView {
  assignmentId: string;
  versionId: string;
  label: string;
  statusText: string;
  statusDetail: string;
  statusTone: Tone;
  deadlineText: string;
  deadlineRelative: string;
  deadlineTone: Tone;
  libraryState: "idle" | "adding" | "added" | "already" | "error";
  libraryHint: string;
}

let requestSeq = 0;

const libraryItem = (
  choice: AssignmentChoiceView,
  versionId: string,
  already: boolean,
): AcceptedItemView => ({
  assignmentId: choice.id,
  versionId,
  label: choice.label,
  statusText: choice.statusText,
  statusDetail: choice.statusDetail,
  statusTone: choice.statusTone,
  deadlineText: choice.deadline.text,
  deadlineRelative: choice.deadline.relative,
  deadlineTone: choice.deadline.tone,
  libraryState: already ? "already" : "idle",
  libraryHint: already ? "已在你的文书库中。" : "",
});

Page({
  data: {
    id: "",
    state: "loading" as State,
    view: null as InvitationView | null,
    hint: "",
    restrictedBlocked: false,
    acceptedItems: [] as AcceptedItemView[],
    assignmentId: "",
    choices: [] as AssignmentChoiceView[],
    failedTitle: "无法打开邀请",
    errorText: "",
    showPrimary: false,
    primaryText: "",
    primaryBusy: false,
    canRetry: true,
  },
  rawInvitation: null as Invitation | null,
  onLoad(query: Record<string, string | undefined>) {
    const id = query.id;
    wx.hideShareMenu?.({});
    if (!id) {
      this.setData({
        state: "failed",
        failedTitle: "无法打开邀请",
        errorText: "链接不完整，请从微信聊天中的邀请卡片重新打开。",
        canRetry: false,
      });
      return;
    }
    this.setData({ id });
  },
  onShow() {
    const busy =
      this.data.state === "accepting" ||
      this.data.state === "rechecking" ||
      this.data.state === "declining" ||
      this.data.state === "logging";
    if (!this.data.id || busy) return;
    if (this.data.state === "login" && !client.getToken()) return;
    if (this.data.state === "declined") return;
    void this.load();
  },
  onUnload() {
    requestSeq += 1;
  },
  enterLogin() {
    requestSeq += 1;
    clearToken();
    this.rawInvitation = null;
    this.setData({
      state: "login",
      view: null,
      hint: "",
      restrictedBlocked: false,
      acceptedItems: [],
      assignmentId: "",
      choices: [],
      errorText: "",
      showPrimary: false,
      primaryText: "",
      primaryBusy: false,
      canRetry: true,
    });
  },
  setFailed(title: string, text: string, canRetry: boolean) {
    this.rawInvitation = null;
    this.setData({
      state: "failed",
      failedTitle: title,
      errorText: text,
      view: null,
      hint: "",
      restrictedBlocked: false,
      acceptedItems: [],
      assignmentId: "",
      choices: [],
      showPrimary: false,
      primaryText: "",
      primaryBusy: false,
      canRetry,
    });
  },
  async load() {
    const id = this.data.id;
    if (!id) return;
    const busy =
      this.data.state === "accepting" ||
      this.data.state === "rechecking" ||
      this.data.state === "declining" ||
      this.data.state === "logging";
    if (busy) return;
    const token = client.getToken();
    if (!token) {
      this.enterLogin();
      return;
    }
    const seq = ++requestSeq;
    const silent = Boolean(this.data.view) && this.data.state !== "failed";
    if (!silent) {
      this.setData({
        state: "loading",
        failedTitle: "无法打开邀请",
        errorText: "",
        view: null,
        hint: "",
        restrictedBlocked: false,
        acceptedItems: [],
        assignmentId: "",
        choices: [],
        showPrimary: false,
        primaryText: "",
        primaryBusy: false,
        canRetry: true,
      });
    }
    try {
      const invitation = await previewInvitation(client, id);
      if (seq !== requestSeq || client.getToken() !== token) return;
      this.applyInvitation(invitation);
      if (invitation.status === "accepted") {
        await this.loadAcceptedDetails(seq, token, invitation);
      }
    } catch (error) {
      if (seq !== requestSeq || client.getToken() !== token) return;
      if (requiresWechatLogin(error)) {
        this.enterLogin();
        return;
      }
      const code = error instanceof ApiError ? error.code : "UNKNOWN";
      const retryable =
        code !== "UNAVAILABLE" && code !== "NOT_FOUND" && code !== "FORBIDDEN";
      this.setFailed(
        code === "UNAVAILABLE" || code === "NOT_FOUND"
          ? "邀请已失效"
          : code === "FORBIDDEN"
            ? "无法查看这份邀请"
            : "无法打开邀请",
        describeInvitationError(error, "load"),
        retryable,
      );
    }
  },
  applyInvitation(invitation: Invitation) {
    this.rawInvitation = invitation;
    const view = describeInvitation(invitation);
    const accepted = view.accepted;
    const restrictedBlocked =
      view.restricted && !accepted && !hasPrivateEntry(this.data.id);
    const hint = invitationHint(view, restrictedBlocked);
    const choices = view.assignments;
    const single = choices.length === 1 ? choices[0]!.id : "";
    const acceptedItems = accepted
      ? choices.map((choice) =>
          libraryItem(
            choice,
            invitation.assignments.find((item) => item.id === choice.id)
              ?.versionId ?? "",
            false,
          ),
        )
      : [];
    this.setData({
      view,
      hint,
      restrictedBlocked,
      choices,
      acceptedItems,
      assignmentId: single,
      state: accepted ? "accepted" : "ready",
      errorText: "",
      showPrimary: accepted
        ? Boolean(invitation.taskId)
        : view.canAccept && !restrictedBlocked,
      primaryText: accepted ? "查看任务详情" : "接受邀请",
      primaryBusy: false,
    });
  },
  async loadAcceptedDetails(
    seq: number,
    token: string | null,
    invitation: Invitation,
  ) {
    const assignments = invitation.assignments;
    if (!assignments.length) return;
    const [workspaceResults, documentsResult] = await Promise.all([
      Promise.allSettled(
        assignments.map((item) => openAssignment(client, item.id)),
      ),
      listDocuments(client)
        .then((value) => ({ ok: true as const, value }))
        .catch((error) => ({ ok: false as const, error })),
    ]);
    if (seq !== requestSeq || client.getToken() !== token) return;
    const failures = [
      ...workspaceResults
        .filter((result) => result.status === "rejected")
        .map((result) => (result as PromiseRejectedResult).reason),
      ...(documentsResult.ok ? [] : [documentsResult.error]),
    ];
    if (failures.some((error) => requiresWechatLogin(error))) {
      this.enterLogin();
      return;
    }
    const labels: Record<string, string> = {};
    workspaceResults.forEach((result, index) => {
      if (result.status !== "fulfilled") return;
      const assignment = assignments[index]!;
      labels[assignment.id] = documentLabel(
        result.value.document.metadata,
        index + 1,
      );
    });
    const libraryIds = documentsResult.ok
      ? libraryAssignmentIds(documentsResult.value)
      : null;
    const view = describeInvitation(invitation, labels);
    const acceptedItems = view.assignments.map((choice) =>
      libraryItem(
        choice,
        assignments.find((item) => item.id === choice.id)?.versionId ?? "",
        Boolean(libraryIds?.has(choice.id)),
      ),
    );
    this.setData({ view, choices: view.assignments, acceptedItems });
  },
  async accept() {
    const view = this.data.view;
    if (
      this.data.state !== "ready" ||
      !view ||
      !view.canAccept ||
      this.data.restrictedBlocked
    )
      return;
    const id = this.data.id;
    const seq = ++requestSeq;
    const token = client.getToken();
    this.setData({
      state: "accepting",
      errorText: "",
      showPrimary: true,
      primaryText: "正在接受…",
      primaryBusy: true,
    });
    const result = await acceptWithRecheck(
      client,
      id,
      () => {
        if (seq === requestSeq) {
          this.setData({
            state: "rechecking",
            showPrimary: true,
            primaryText: "正在确认接受结果…",
            primaryBusy: true,
          });
        }
      },
      () => seq === requestSeq && client.getToken() === token,
      view.restricted ? () => privateProof(id) : undefined,
    );
    if (seq !== requestSeq || client.getToken() !== token) return;
    if (result.kind === "rejected") {
      if (requiresWechatLogin(result.error)) {
        this.enterLogin();
        return;
      }
      if (result.error.code === "PROVIDER_UNAVAILABLE" && view) {
        this.setData({
          state: "ready",
          errorText: describeInvitationError(result.error, "accept"),
          showPrimary: view.canAccept && !this.data.restrictedBlocked,
          primaryText: "接受邀请",
          primaryBusy: false,
        });
        return;
      }
      const code = result.error.code;
      const retryable =
        code !== "UNAVAILABLE" && code !== "NOT_FOUND" && code !== "CLOSED";
      this.setFailed(
        code === "UNAVAILABLE" || code === "NOT_FOUND"
          ? "这份邀请已失效"
          : code === "CLOSED"
            ? "任务已结束"
            : "无法接受邀请",
        describeInvitationError(result.error, "accept"),
        retryable,
      );
      return;
    }
    this.applyInvitation(result.invitation);
    await this.loadAcceptedDetails(seq, token, result.invitation);
  },
  async decline() {
    const view = this.data.view;
    if (this.data.state !== "ready" || !view || !view.canAccept) return;
    const confirmed = await confirmModal({
      title: "拒绝邀请",
      content: "拒绝后这份邀请将失效，你不会加入这个任务。",
      confirmText: "拒绝邀请",
      cancelText: "再想想",
    });
    if (!confirmed) return;
    const id = this.data.id;
    const seq = ++requestSeq;
    const token = client.getToken();
    this.setData({ state: "declining", errorText: "" });
    try {
      await declineInvitation(client, id);
      if (seq !== requestSeq || client.getToken() !== token) return;
      this.setData({ state: "declined", errorText: "", primaryBusy: false });
    } catch (error) {
      if (seq !== requestSeq || client.getToken() !== token) return;
      if (requiresWechatLogin(error)) {
        this.enterLogin();
        return;
      }
      const message = describeInvitationError(error, "decline");
      if (
        error instanceof ApiError &&
        (error.code === "VERSION_CONFLICT" || error.code === "UNAVAILABLE")
      ) {
        this.setData({ state: "ready" });
        await this.load();
        if (client.getToken() !== token) return;
        if (this.data.state === "ready") this.setData({ errorText: message });
        return;
      }
      this.setData({ state: "ready", errorText: message });
    }
  },
  async putLibrary(event: WechatMiniprogram.BaseEvent) {
    const assignmentId = event.currentTarget.dataset.id;
    if (typeof assignmentId !== "string" || !assignmentId) return;
    const items = this.data.acceptedItems as AcceptedItemView[];
    const item = items.find((entry) => entry.assignmentId === assignmentId);
    if (
      !item ||
      item.libraryState === "adding" ||
      item.libraryState === "added" ||
      item.libraryState === "already"
    )
      return;
    const seq = requestSeq;
    const token = client.getToken();
    const update = (patch: Partial<AcceptedItemView>) => {
      if (seq !== requestSeq) return;
      this.setData({
        acceptedItems: (this.data.acceptedItems as AcceptedItemView[]).map(
          (entry) =>
            entry.assignmentId === assignmentId
              ? { ...entry, ...patch }
              : entry,
        ),
      });
    };
    update({ libraryState: "adding", libraryHint: "" });
    try {
      const status = await putAssignmentIntoLibrary(
        client,
        assignmentId,
        item.versionId,
      );
      if (seq !== requestSeq || client.getToken() !== token) return;
      update(
        status === "already"
          ? { libraryState: "already", libraryHint: "已在你的文书库中。" }
          : {
              libraryState: "added",
              libraryHint: "已放入我的文书库，可在电脑端「我的文书」查看。",
            },
      );
      if (status === "added") showToast("已放入我的文书库");
    } catch (error) {
      if (seq !== requestSeq || client.getToken() !== token) return;
      if (requiresWechatLogin(error)) {
        this.enterLogin();
        return;
      }
      update({
        libraryState: "error",
        libraryHint: describeLibraryError(error),
      });
    }
  },
  async loginAndReload() {
    if (this.data.state !== "login") return;
    const seq = ++requestSeq;
    this.setData({
      state: "logging",
      errorText: "",
      showPrimary: false,
      primaryText: "",
      primaryBusy: false,
    });
    try {
      await loginWithWechat(client);
    } catch (error) {
      if (seq !== requestSeq) return;
      this.setData({
        state: "login",
        errorText: describeLoginError(error),
      });
      return;
    }
    if (seq !== requestSeq) return;
    this.setData({ state: "loading" });
    await this.load();
  },
  primaryAction() {
    if (this.data.state === "ready") void this.accept();
    else if (this.data.state === "accepted") this.openTask();
  },
  openTask() {
    const taskId = this.rawInvitation?.taskId;
    if (!taskId) return;
    navigateToPage("/pages/task/index?task=" + encodeURIComponent(taskId));
  },
  openTasks() {
    switchToTab("/pages/index/index");
  },
  retry() {
    void this.load();
  },
  onShareAppMessage() {
    return {
      title: "ARG",
      path: "/pages/index/index",
      imageUrl: "/assets/share-cover.png",
    };
  },
});
