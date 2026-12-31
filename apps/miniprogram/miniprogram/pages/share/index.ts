import {
  createPrivateActivity,
  createPrivateShare,
  readTaskShare,
  resolveShare,
  type TaskShare,
} from "../../services/api";
import { loginWithWechat, requiresWechatLogin } from "../../services/auth";
import { ApiError } from "../../services/client";
import { client } from "../../services/env";
import { clearToken } from "../../services/session";
import { switchToTab } from "../../services/ui";
import {
  buildShareCover,
  SHARE_COVER_FALLBACK,
} from "../../services/shareCover";
import { preparePrivateShare } from "../../services/wechat";
import {
  deadlineView,
  describeError,
  describeLoginError,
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

function shareFailure(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 503 || error.code === "PROVIDER_UNAVAILABLE")
      return "微信私密卡片暂不可用，请稍后重试。";
    if (error.code === "CLOSED")
      return "任务已结束提交，当前不能再继续分享新的邀请。";
    if (error.code === "FORBIDDEN") return "当前账号无权管理这个任务的分享。";
    if (error.code === "UNAVAILABLE" || error.code === "NOT_FOUND")
      return "这个任务已不可用或分享入口已失效。";
  }
  return describeError(error);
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
    shareReady: false,
    shareBusy: false,
    invitationId: "",
    invitationExpiresText: "",
    shareError: "",
    failedTitle: "无法读取分享设置",
    errorText: "",
    canRetry: true,
  },
  activityId: "",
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
    else if (
      this.data.state === "ready" &&
      this.data.shareReady &&
      this.activityId
    )
      void preparePrivateShare(this.activityId).catch(() => {
        if (this.data.state !== "ready") return;
        this.setData({
          shareReady: false,
          shareError: "微信私密卡片暂不可用，请稍后重试。",
        });
      });
  },
  onUnload() {
    requestSeq += 1;
    this.activityId = "";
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
    this.activityId = "";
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
      shareReady: false,
      shareBusy: !share.closed && !share.targeted,
      invitationId: "",
      invitationExpiresText: "",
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
      creatorAvatar: share.creatorAvatar,
      inviter: share.inviter,
      inviterAvatar: share.inviterAvatar,
      deadlineText: share.deadline ? formatDateTime(share.deadline, now) : "",
    }).then((imageUrl) => {
      if (seq !== coverSeq || this.data.state !== "ready") return;
      if (title !== this.data.taskTitle) return;
      this.setData({ shareCover: imageUrl });
    });
  },
  async prepareShare(seq: number, token: string, share: TaskShare) {
    const task = this.data.task;
    if (!task || share.closed || share.targeted) return;
    this.setData({ shareBusy: true, shareError: "" });
    try {
      let invitation = share.privateInvitation;
      if (!invitation) {
        const created = await createPrivateShare(client, task);
        if (seq !== requestSeq || client.getToken() !== token) return;
        invitation = { id: created.id, expiresAt: created.expiresAt };
      }
      const activity = await createPrivateActivity(client, invitation.id);
      if (seq !== requestSeq || client.getToken() !== token) return;
      await preparePrivateShare(activity.activityId);
      if (seq !== requestSeq || client.getToken() !== token) return;
      this.activityId = activity.activityId;
      this.setData({
        shareBusy: false,
        shareReady: true,
        invitationId: invitation.id,
        invitationExpiresText: formatDateTime(activity.expiresAt),
        shareError: "",
      });
    } catch (error) {
      if (seq !== requestSeq || client.getToken() !== token) return;
      if (requiresWechatLogin(error)) {
        clearToken();
        this.setData({ state: "login", shareBusy: false, errorText: "" });
        return;
      }
      const code = error instanceof ApiError ? error.code : "UNKNOWN";
      if (
        code === "FORBIDDEN" ||
        code === "UNAVAILABLE" ||
        code === "NOT_FOUND"
      ) {
        this.setData({
          state: "failed",
          shareBusy: false,
          failedTitle:
            code === "FORBIDDEN" ? "无法管理这个任务的分享" : "分享入口已失效",
          errorText: shareFailure(error),
          canRetry: false,
        });
        return;
      }
      this.setData({
        shareBusy: false,
        shareReady: false,
        shareError: shareFailure(error),
      });
    }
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
      shareReady: false,
      shareBusy: false,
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
      const share = await readTaskShare(client, task);
      if (seq !== requestSeq || client.getToken() !== token) return;
      this.applyShare(task, share);
      await this.prepareShare(seq, token, share);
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
        errorText: shareFailure(error),
        canRetry: !forbidden && !gone,
        shareBusy: false,
        shareReady: false,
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
  onShareAppMessage() {
    if (
      this.data.state !== "ready" ||
      !this.data.shareReady ||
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
});
