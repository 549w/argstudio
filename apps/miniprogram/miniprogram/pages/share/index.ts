import {
  createPrivateActivity,
  listShareableInvitations,
} from "../../services/api";
import { loginWithWechat } from "../../services/auth";
import { ApiError } from "../../services/client";
import { client, env } from "../../services/env";
import { clearPrivateShare, preparePrivateShare } from "../../services/wechat";
import {
  describeLoginError,
  describePrivateShareError,
  describeShareListError,
  describeShareableInvitation,
  formatTime,
  isExpiredAt,
  type ShareableInvitationView,
} from "../../services/view";

type ShareState = "loading" | "ready" | "login" | "failed";

let requestSeq = 0;

const neutralShare = () => ({
  title: "ARG",
  path: "/pages/index/index",
  imageUrl: "/assets/share-cover.png",
});

Page({
  data: {
    task: "",
    state: "loading" as ShareState,
    items: [] as ShareableInvitationView[],
    preparedId: "",
    preparedExpiresAt: "",
    preparedExpiresText: "",
    prepareBusyId: "",
    itemErrorId: "",
    shareError: "",
    failedTitle: "无法列出可分享的邀请",
    errorText: "",
  },
  onLoad(query: Record<string, string | undefined>) {
    const task = query.task;
    if (!task) {
      this.setData({
        state: "failed",
        failedTitle: "无法打开分享管理",
        errorText: "链接不完整，缺少任务标识。",
      });
      return;
    }
    wx.hideShareMenu?.({});
    this.setData({ task });
  },
  onShow() {
    if (this.data.task) void this.load();
  },
  onUnload() {
    requestSeq += 1;
    clearPrivateShare();
  },
  releasePrepared() {
    clearPrivateShare();
    if (this.data.preparedId || this.data.preparedExpiresAt)
      this.setData({
        preparedId: "",
        preparedExpiresAt: "",
        preparedExpiresText: "",
      });
  },
  async load() {
    const task = this.data.task;
    if (!task) return;
    const seq = ++requestSeq;
    const token = client.getToken();
    this.releasePrepared();
    this.setData({
      state: "loading",
      items: [],
      preparedId: "",
      preparedExpiresAt: "",
      preparedExpiresText: "",
      prepareBusyId: "",
      itemErrorId: "",
      shareError: "",
      failedTitle: "无法列出可分享的邀请",
      errorText: "",
    });
    try {
      const invitations = await listShareableInvitations(client, task);
      if (seq !== requestSeq || client.getToken() !== token) return;
      this.setData({
        items: invitations.map(describeShareableInvitation),
        state: "ready",
      });
    } catch (error) {
      if (seq !== requestSeq || client.getToken() !== token) return;
      if (
        error instanceof ApiError &&
        error.code === "UNAUTHENTICATED" &&
        env.mockToken === null
      ) {
        this.setData({ state: "login", items: [] });
        return;
      }
      this.setData({
        state: "failed",
        items: [],
        failedTitle:
          error instanceof ApiError && error.code === "FORBIDDEN"
            ? "无法管理该任务的邀请"
            : "无法列出可分享的邀请",
        errorText: describeShareListError(error),
      });
    }
  },
  async loginAndReload() {
    if (this.data.state !== "login") return;
    const seq = ++requestSeq;
    this.setData({ state: "loading", errorText: "" });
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
  async onPullDownRefresh() {
    await this.load();
    wx.stopPullDownRefresh();
  },
  openHome() {
    wx.reLaunch?.({ url: "/pages/index/index" });
  },
  async prepare(event: WechatMiniprogram.BaseEvent) {
    if (this.data.state !== "ready" || this.data.prepareBusyId) return;
    const id = event.currentTarget?.dataset?.id ?? event.target?.dataset?.id;
    if (typeof id !== "string" || !id) return;
    const item = (this.data.items as ShareableInvitationView[]).find(
      (entry) => entry.id === id,
    );
    if (!item || !item.restricted) return;
    if (
      this.data.preparedId === id &&
      !isExpiredAt(this.data.preparedExpiresAt) &&
      !isExpiredAt(item.expiresAt)
    )
      return;
    if (this.data.preparedId !== id) this.releasePrepared();
    const seq = ++requestSeq;
    const token = client.getToken();
    this.setData({
      preparedId: "",
      preparedExpiresAt: "",
      preparedExpiresText: "",
      prepareBusyId: id,
      itemErrorId: "",
      shareError: "",
    });
    try {
      const activity = await createPrivateActivity(client, id);
      if (seq !== requestSeq || client.getToken() !== token) return;
      await preparePrivateShare(activity.activityId);
      if (seq !== requestSeq || client.getToken() !== token) return;
      this.setData({
        preparedId: id,
        preparedExpiresAt: activity.expiresAt,
        preparedExpiresText: formatTime(activity.expiresAt),
        prepareBusyId: "",
      });
    } catch (error) {
      if (seq !== requestSeq || client.getToken() !== token) return;
      clearPrivateShare();
      this.setData({
        preparedId: "",
        preparedExpiresAt: "",
        preparedExpiresText: "",
        prepareBusyId: "",
        itemErrorId: id,
        shareError: describePrivateShareError(error),
      });
    }
  },
  onShareAppMessage(event?: { target?: { dataset?: { id?: unknown } } }) {
    if (this.data.state !== "ready") return neutralShare();
    const datasetId = event?.target?.dataset?.id;
    const id =
      typeof datasetId === "string" && datasetId
        ? datasetId
        : this.data.preparedId;
    if (!id) return neutralShare();
    const item = (this.data.items as ShareableInvitationView[]).find(
      (entry) => entry.id === id,
    );
    if (!item) return neutralShare();
    if (item.restricted) {
      const expired =
        isExpiredAt(this.data.preparedExpiresAt) || isExpiredAt(item.expiresAt);
      if (this.data.preparedId !== id || expired) {
        if (this.data.preparedId === id) {
          this.releasePrepared();
          this.setData({
            itemErrorId: id,
            shareError:
              "私密分享已过期或尚未准备，请重新准备后再转发；不会改为公开分享。",
          });
        }
        return neutralShare();
      }
      return {
        title: "ARG 任务邀请（需身份核验）",
        path: "/pages/invitation/index?id=" + encodeURIComponent(id),
        imageUrl: "/assets/share-cover.png",
      };
    }
    return {
      title: "ARG 任务邀请",
      path: "/pages/invitation/index?id=" + encodeURIComponent(id),
      imageUrl: "/assets/share-cover.png",
    };
  },
});
