import {
  acceptWithRecheck,
  type Invitation,
  previewInvitation,
} from "../../services/api";
import { privateProof } from "../../services/wechat";
import { loginWithWechat } from "../../services/auth";
import { ApiError } from "../../services/client";
import { client, env } from "../../services/env";
import { clearToken } from "../../services/session";
import {
  describeAssignmentChoice,
  describeError,
  describeLoginError,
  describeTask,
  invitationHint,
  type AssignmentChoiceView,
  type TaskView,
} from "../../services/view";

type State =
  | "loading"
  | "logging"
  | "ready"
  | "accepting"
  | "rechecking"
  | "accepted"
  | "login"
  | "failed";

let requestSeq = 0;

Page({
  data: {
    id: "",
    state: "loading" as State,
    view: null as TaskView | null,
    hint: "",
    assignmentId: "",
    choices: [] as AssignmentChoiceView[],
    failedTitle: "无法打开邀请",
    errorText: "",
    showPrimary: false,
    primaryText: "",
    primaryBusy: false,
  },
  onLoad(query: Record<string, string | undefined>) {
    const id = query.id;
    if (!id) {
      this.setData({
        state: "failed",
        failedTitle: "无法打开邀请",
        errorText: "链接不完整，无法打开邀请。",
      });
      return;
    }
    wx.hideShareMenu?.({});
    this.setData({ id });
  },
  onShow() {
    const busy =
      this.data.state === "accepting" ||
      this.data.state === "rechecking" ||
      this.data.state === "logging";
    if (this.data.id && !busy) void this.load();
  },
  applyInvitation(invitation: Invitation) {
    const view = describeTask(invitation);
    const accepted = invitation.status === "accepted";
    const assigned = accepted && invitation.allocation === "assigned";
    const choices =
      assigned && invitation.assignments.length > 1
        ? invitation.assignments.map(describeAssignmentChoice)
        : [];
    const assignmentId =
      assigned && invitation.assignments.length === 1
        ? invitation.assignments[0]!.id
        : "";
    const hint =
      assigned && invitation.assignments.length === 0
        ? "暂时没有可打开的分派，请刷新邀请状态后重试。"
        : invitationHint(view);
    this.setData({
      view,
      hint,
      assignmentId,
      choices,
      state: accepted ? "accepted" : "ready",
      errorText: "",
      showPrimary: accepted ? Boolean(assignmentId) : view.canAccept,
      primaryText: accepted ? "查看任务进度" : "确认接受任务",
      primaryBusy: false,
    });
  },
  async load() {
    const id = this.data.id;
    if (!id) return;
    const seq = ++requestSeq;
    const token = client.getToken();
    this.setData({
      state: "loading",
      failedTitle: "无法打开邀请",
      errorText: "",
      view: null,
      hint: "",
      assignmentId: "",
      choices: [],
      showPrimary: false,
      primaryText: "",
      primaryBusy: false,
    });
    try {
      const invitation = await previewInvitation(client, id);
      if (seq !== requestSeq || client.getToken() !== token) return;
      this.applyInvitation(invitation);
    } catch (error) {
      if (seq !== requestSeq || client.getToken() !== token) return;
      if (
        error instanceof ApiError &&
        error.code === "UNAUTHENTICATED" &&
        env.mockToken === null
      ) {
        clearToken();
        this.setData({
          state: "login",
          showPrimary: false,
          primaryText: "",
          primaryBusy: false,
        });
        return;
      }
      this.setData({
        state: "failed",
        failedTitle: "无法打开邀请",
        errorText: describeError(error),
        showPrimary: false,
        primaryText: "",
        primaryBusy: false,
      });
    }
  },
  async accept() {
    const view = this.data.view;
    if (this.data.state !== "ready" || !view || !view.canAccept) return;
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
      if (result.error.code === "UNAUTHENTICATED" && env.mockToken === null) {
        clearToken();
        this.setData({
          state: "login",
          view: null,
          hint: "",
          assignmentId: "",
          choices: [],
          showPrimary: false,
          primaryText: "",
          primaryBusy: false,
        });
        return;
      }
      if (result.error.code === "PROVIDER_UNAVAILABLE" && view) {
        this.setData({
          state: "ready",
          errorText: describeError(result.error),
          showPrimary: view.canAccept,
          primaryText: "确认接受任务",
          primaryBusy: false,
        });
        return;
      }
      this.setData({
        state: "failed",
        failedTitle: "无法完成操作",
        errorText: describeError(result.error),
        view: null,
        hint: "",
        assignmentId: "",
        choices: [],
        showPrimary: false,
        primaryText: "",
        primaryBusy: false,
      });
      return;
    }
    this.applyInvitation(result.invitation);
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
        state: "failed",
        failedTitle: "微信登录未完成",
        errorText: describeLoginError(error),
      });
      return;
    }
    if (seq !== requestSeq) return;
    await this.load();
  },
  primaryAction() {
    if (this.data.state === "ready") void this.accept();
    else if (this.data.state === "accepted") this.openAssignment();
  },
  openAssignment() {
    const id = this.data.assignmentId;
    if (!id) return;
    wx.navigateTo({
      url: "/pages/assignment/index?id=" + encodeURIComponent(id),
    });
  },
  openChoice(event: WechatMiniprogram.BaseEvent) {
    const id = event.currentTarget.dataset.id;
    if (typeof id === "string" && id) {
      wx.navigateTo({
        url: "/pages/assignment/index?id=" + encodeURIComponent(id),
      });
    }
  },
  onShareAppMessage() {
    if (
      !this.data.view ||
      this.data.view.restricted ||
      this.data.view.closed ||
      !["ready", "accepted"].includes(this.data.state)
    ) {
      return {
        title: "ARG",
        path: "/pages/index/index",
        imageUrl: "/assets/share-cover.png",
      };
    }
    return {
      title: "ARG 任务邀请",
      path: "/pages/invitation/index?id=" + encodeURIComponent(this.data.id),
      imageUrl: "/assets/share-cover.png",
    };
  },
});
