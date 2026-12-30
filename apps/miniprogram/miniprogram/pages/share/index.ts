import {
  createOpenInvitation,
  readTaskShare,
  resolveShare,
  stopTaskShare,
  type TaskShare,
} from "../../services/api";
import { loginWithWechat, requiresWechatLogin } from "../../services/auth";
import { ApiError } from "../../services/client";
import { client } from "../../services/env";
import { clearToken } from "../../services/session";
import { showToast, switchToTab } from "../../services/ui";
import {
  buildShareCover,
  SHARE_COVER_FALLBACK,
} from "../../services/shareCover";
import {
  deadlineView,
  describeError,
  describeLoginError,
  describeOpenShareError,
  formatDateTime,
  type Tone,
} from "../../services/view";

type ShareState = "loading" | "ready" | "login" | "failed";

let requestSeq = 0;
let coverSeq = 0;

const neutralShare = () => ({
  title: "ARG",
  path: "/pages/index/index",
  imageUrl: SHARE_COVER_FALLBACK,
});

function backOrTasks() {
  const pages = typeof getCurrentPages === "function" ? getCurrentPages() : [];
  if (pages.length > 1 && typeof wx.navigateBack === "function") {
    wx.navigateBack({ delta: 1 });
  } else {
    switchToTab("/pages/index/index");
  }
}

Page({
  data: {
    task: "",
    scene: "",
    taskTitle: "",
    taskCreator: "",
    taskTeaching: false,
    shareCover: SHARE_COVER_FALLBACK,
    deadlineText: "",
    deadlineRelative: "",
    deadlineTone: "muted" as Tone,
    state: "loading" as ShareState,
    closed: false,
    targeted: false,
    shareActive: false,
    invitationId: "",
    invitationExpiresText: "",
    openBusy: false,
    stopBusy: false,
    shareError: "",
    failedTitle: "无法读取分享设置",
    errorText: "",
    canRetry: true,
  },
  loginBusy: false,
  onLoad(query: Record<string, string | undefined>) {
    const task = typeof query.task === "string" ? query.task : "";
    const title = typeof query.title === "string" ? query.title : "";
    let scene = "";
    if (typeof query.scene === "string" && query.scene) {
      try {
        scene = decodeURIComponent(query.scene);
      } catch {
        scene = query.scene;
      }
    }
    wx.hideShareMenu?.({});
    if (!task && !scene) {
      this.setData({
        state: "failed",
        failedTitle: "无法打开分享",
        errorText: "缺少任务信息，请返回任务后重试。",
        canRetry: false,
      });
      return;
    }
    this.setData({ task, scene, taskTitle: title });
  },
  onShow() {
    if ((!this.data.task && !this.data.scene) || this.loginBusy) return;
    if (this.data.state === "login" && !client.getToken()) return;
    if (this.data.state !== "ready" && this.data.state !== "failed")
      void this.load();
  },
  onUnload() {
    requestSeq += 1;
  },
  onPullDownRefresh() {
    if (this.loginBusy) {
      wx.stopPullDownRefresh();
      return Promise.resolve();
    }
    return this.load().finally(() => {
      wx.stopPullDownRefresh();
    });
  },
  applyShare(task: string, share: TaskShare) {
    const now = Date.now();
    const deadline = deadlineView(share.deadline, now, share.closed);
    this.setData({
      state: "ready",
      task,
      taskTitle: share.title || this.data.taskTitle || "任务",
      taskCreator: share.creator || "成员",
      taskTeaching: Boolean(share.teaching),
      shareCover: SHARE_COVER_FALLBACK,
      deadlineText: deadline.text,
      deadlineRelative: deadline.relative,
      deadlineTone: deadline.tone,
      closed: Boolean(share.closed),
      targeted: Boolean(share.targeted),
      shareActive: Boolean(share.shareActive && share.openInvitation),
      invitationId: share.openInvitation?.id ?? "",
      invitationExpiresText: share.openInvitation
        ? formatDateTime(share.openInvitation.expiresAt, now)
        : "",
      openBusy: false,
      stopBusy: false,
      shareError: "",
      errorText: "",
      canRetry: true,
    });
    const seq = ++coverSeq;
    const title = share.title || this.data.taskTitle;
    void buildShareCover({
      title,
      teaching: Boolean(share.teaching),
      creator: share.creator,
      inviter: share.inviter,
      deadlineText: share.deadline ? formatDateTime(share.deadline, now) : "",
    }).then((imageUrl) => {
      if (seq !== coverSeq || this.data.state !== "ready") return;
      if (title !== this.data.taskTitle) return;
      this.setData({ shareCover: imageUrl });
    });
  },
  async load() {
    const initialTask = this.data.task;
    const scene = this.data.scene;
    if (!initialTask && !scene) return;
    const seq = ++requestSeq;
    const token = client.getToken();
    if (!token) {
      clearToken();
      this.setData({ state: "login", errorText: "" });
      return;
    }
    this.setData({
      state: "loading",
      openBusy: false,
      stopBusy: false,
      shareError: "",
      failedTitle: "无法读取分享设置",
      errorText: "",
      canRetry: true,
    });
    try {
      let task = initialTask;
      let resolvedTitle = this.data.taskTitle;
      if (!task && scene) {
        const resolved = await resolveShare(client, scene);
        if (seq !== requestSeq || client.getToken() !== token) return;
        task = resolved.task;
        resolvedTitle = resolved.title || resolvedTitle;
        this.setData({ task, taskTitle: resolvedTitle });
      }
      let share = await readTaskShare(client, task);
      if (!share.closed && !share.targeted && !share.openInvitation) {
        try {
          const invitation = await createOpenInvitation(client, task);
          if (seq !== requestSeq || client.getToken() !== token) return;
          share = {
            ...share,
            openInvitation: {
              id: invitation.id,
              expiresAt: invitation.expiresAt,
            },
            shareActive: true,
          };
        } catch (error) {
          if (error instanceof ApiError && error.code === "CLOSED") {
            share = { ...share, closed: true };
          } else {
            throw error;
          }
        }
      }
      if (seq !== requestSeq || client.getToken() !== token) return;
      this.applyShare(task, share);
    } catch (error) {
      if (seq !== requestSeq || client.getToken() !== token) return;
      if (requiresWechatLogin(error)) {
        clearToken();
        this.setData({ state: "login", errorText: "" });
        return;
      }
      const code = error instanceof ApiError ? error.code : "UNKNOWN";
      const forbidden = code === "FORBIDDEN";
      const gone = code === "UNAVAILABLE" || code === "NOT_FOUND";
      this.setData({
        state: "failed",
        failedTitle: forbidden
          ? "无法管理这个任务的分享"
          : gone
            ? "分享入口已失效"
            : "无法读取分享设置",
        errorText: forbidden
          ? "当前账号无权管理这个任务的分享。"
          : gone
            ? "这个任务已不可用或分享入口已失效。"
            : describeError(error),
        canRetry: !forbidden && !gone,
        openBusy: false,
        stopBusy: false,
      });
    }
  },
  async loginAndReload() {
    if (this.data.state !== "login" || this.loginBusy) return;
    const seq = ++requestSeq;
    this.loginBusy = true;
    this.setData({ state: "loading", errorText: "" });
    try {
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
    } finally {
      this.loginBusy = false;
    }
    await this.load();
  },
  async handleShareError(error: unknown, seq: number, token: string | null) {
    if (seq !== requestSeq || client.getToken() !== token) return;
    if (requiresWechatLogin(error)) {
      clearToken();
      this.setData({
        state: "login",
        openBusy: false,
        stopBusy: false,
        shareError: "",
        errorText: "",
      });
      return;
    }
    if (
      error instanceof ApiError &&
      (error.code === "FORBIDDEN" ||
        error.code === "UNAVAILABLE" ||
        error.code === "NOT_FOUND")
    ) {
      this.setData({
        state: "failed",
        openBusy: false,
        stopBusy: false,
        failedTitle:
          error.code === "FORBIDDEN"
            ? "无法管理这个任务的分享"
            : "分享入口已失效",
        errorText:
          error.code === "FORBIDDEN"
            ? "当前账号无权管理这个任务的分享。"
            : "这个任务已不可用或分享入口已失效。",
        canRetry: false,
      });
      return;
    }
    this.setData({
      openBusy: false,
      stopBusy: false,
      shareError: describeOpenShareError(error),
    });
  },
  async regenerateShare() {
    const task = this.data.task;
    if (
      this.data.state !== "ready" ||
      this.data.openBusy ||
      this.data.stopBusy ||
      !task ||
      this.data.closed ||
      this.data.targeted
    )
      return;
    const seq = requestSeq;
    const token = client.getToken();
    this.setData({ openBusy: true, shareError: "" });
    try {
      const invitation = await createOpenInvitation(client, task, true);
      if (seq !== requestSeq || client.getToken() !== token) return;
      this.setData({
        openBusy: false,
        shareActive: true,
        invitationId: invitation.id,
        invitationExpiresText: formatDateTime(invitation.expiresAt),
        shareError: "",
      });
    } catch (error) {
      await this.handleShareError(error, seq, token);
    }
  },
  async stopShare() {
    const task = this.data.task;
    if (
      this.data.state !== "ready" ||
      this.data.stopBusy ||
      this.data.openBusy ||
      !task ||
      !this.data.shareActive
    )
      return;
    const seq = requestSeq;
    const token = client.getToken();
    this.setData({ stopBusy: true, shareError: "" });
    try {
      await stopTaskShare(client, task);
      if (seq !== requestSeq || client.getToken() !== token) return;
      this.setData({
        stopBusy: false,
        shareActive: false,
        invitationId: "",
        invitationExpiresText: "",
        shareError: "",
      });
      showToast("已停止当前分享");
    } catch (error) {
      await this.handleShareError(error, seq, token);
    }
  },
  onShareAppMessage() {
    if (
      this.data.state !== "ready" ||
      !this.data.shareActive ||
      !this.data.invitationId ||
      this.data.closed ||
      this.data.targeted
    )
      return neutralShare();
    return {
      title: `邀请加入「${this.data.taskTitle || "任务"}」`,
      path:
        "/pages/invitation/index?id=" +
        encodeURIComponent(this.data.invitationId),
      imageUrl: this.data.shareCover || SHARE_COVER_FALLBACK,
    };
  },
  openTasks() {
    backOrTasks();
  },
  retry() {
    void this.load();
  },
  loadAgain() {
    void this.load();
  },
});
