import {
  createPrivateActivity,
  listShareableInvitations,
} from "../../services/api";
import { loginWithWechat, requiresWechatLogin } from "../../services/auth";
import { ApiError } from "../../services/client";
import { client } from "../../services/env";
import { clearToken } from "../../services/session";
import { clearPrivateShare, preparePrivateShare } from "../../services/wechat";
import {
  describeLoginError,
  describePrivateShareCleanupError,
  describePrivateShareError,
  describeShareListError,
  describeShareableInvitation,
  formatTime,
  isExpiredAt,
  type ShareableInvitationView,
} from "../../services/view";

type ShareState = "loading" | "ready" | "login" | "failed";
type ShareMenuState =
  "clean" | "preparing" | "private" | "clearing" | "unclean";

let requestSeq = 0;

const CLEANUP_PENDING_TEXT =
  "正在清理私密分享配置，请稍后再次点击转发；清理完成前不会按普通模式分享。";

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
    shareMenuState: "clean" as ShareMenuState,
    preparedId: "",
    preparedExpiresAt: "",
    preparedExpiresText: "",
    prepareBusyId: "",
    itemErrorId: "",
    shareError: "",
    failedTitle: "无法列出可分享的邀请",
    errorText: "",
  },
  shareMenuCleanup: null as Promise<boolean> | null,
  pendingMenuPrepare: null as Promise<void> | null,
  loginBusy: false,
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
    if (this.data.task && !this.loginBusy) void this.load();
  },
  onUnload() {
    requestSeq += 1;
    const pending = this.pendingMenuPrepare;
    void (async () => {
      try {
        if (pending) await pending;
      } catch {
        // 旧准备失败也要继续恢复干净的分享菜单
      }
      await clearPrivateShare();
    })().catch(() => undefined);
  },
  forceClearShareMenu(): Promise<boolean> {
    if (this.shareMenuCleanup) return this.shareMenuCleanup;
    this.setData({ shareMenuState: "clearing" });
    const pending = this.pendingMenuPrepare;
    const run = (async () => {
      if (pending) {
        try {
          await pending;
        } catch {
          // 失败的准备没有留下有效的私密菜单，仍继续执行清理
        }
      }
      try {
        await clearPrivateShare();
        this.setData({
          shareMenuState: "clean",
          preparedId: "",
          preparedExpiresAt: "",
          preparedExpiresText: "",
        });
        return true;
      } catch {
        this.setData({ shareMenuState: "unclean" });
        return false;
      }
    })();
    this.shareMenuCleanup = run;
    void run.finally(() => {
      if (this.shareMenuCleanup === run) this.shareMenuCleanup = null;
    });
    return run;
  },
  clearShareMenu(): Promise<boolean> {
    if (
      this.data.shareMenuState === "clean" &&
      !this.shareMenuCleanup &&
      !this.pendingMenuPrepare
    )
      return Promise.resolve(true);
    return this.forceClearShareMenu();
  },
  releasePrepared(): Promise<boolean> {
    if (
      this.data.preparedId ||
      this.data.preparedExpiresAt ||
      this.data.preparedExpiresText
    )
      this.setData({
        preparedId: "",
        preparedExpiresAt: "",
        preparedExpiresText: "",
      });
    return this.clearShareMenu();
  },
  blockShareUntilMenuClean(id: string) {
    if (
      this.data.preparedId ||
      this.data.preparedExpiresAt ||
      this.data.preparedExpiresText
    )
      this.setData({
        preparedId: "",
        preparedExpiresAt: "",
        preparedExpiresText: "",
      });
    this.setData({ itemErrorId: id, shareError: CLEANUP_PENDING_TEXT });
    void this.clearShareMenu().then((cleaned: boolean) => {
      if (cleaned) {
        if (this.data.itemErrorId === id)
          this.setData({ itemErrorId: "", shareError: "" });
        return;
      }
      this.setData({
        itemErrorId: id,
        shareError: describePrivateShareCleanupError(),
      });
    });
  },
  async handlePrepareAuthError(error: ApiError) {
    const login = requiresWechatLogin(error);
    if (login) clearToken();
    this.setData({
      state: login ? "login" : "failed",
      items: [],
      preparedId: "",
      preparedExpiresAt: "",
      preparedExpiresText: "",
      prepareBusyId: "",
      itemErrorId: "",
      shareError: "",
      failedTitle:
        error.code === "FORBIDDEN"
          ? "无法管理该任务的邀请"
          : error.code === "UNAUTHENTICATED"
            ? "登录状态已失效"
            : "无法列出可分享的邀请",
      errorText: login ? "" : describeShareListError(error),
    });
    await this.clearShareMenu();
  },
  async load() {
    const task = this.data.task;
    if (!task) return;
    const seq = ++requestSeq;
    const token = client.getToken();
    void this.releasePrepared();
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
      if (requiresWechatLogin(error)) {
        clearToken();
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
          state: "failed",
          failedTitle: "微信登录未完成",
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
  async onPullDownRefresh() {
    if (!this.loginBusy) await this.load();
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
      this.data.shareMenuState === "private" &&
      !isExpiredAt(this.data.preparedExpiresAt) &&
      !isExpiredAt(item.expiresAt)
    )
      return;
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
    if (
      this.data.shareMenuState !== "clean" ||
      this.shareMenuCleanup ||
      this.pendingMenuPrepare
    ) {
      const cleaned = await this.clearShareMenu();
      if (seq !== requestSeq || client.getToken() !== token) return;
      if (!cleaned) {
        this.setData({
          prepareBusyId: "",
          itemErrorId: id,
          shareError: describePrivateShareCleanupError(),
        });
        return;
      }
    }
    let privateMenuRequested = false;
    try {
      const activity = await createPrivateActivity(client, id);
      if (seq !== requestSeq || client.getToken() !== token) return;
      privateMenuRequested = true;
      this.setData({ shareMenuState: "preparing" });
      const menuPromise = preparePrivateShare(activity.activityId);
      this.pendingMenuPrepare = menuPromise;
      try {
        await menuPromise;
      } finally {
        if (this.pendingMenuPrepare === menuPromise)
          this.pendingMenuPrepare = null;
      }
      if (
        seq !== requestSeq ||
        client.getToken() !== token ||
        this.data.shareMenuState !== "preparing"
      ) {
        if (this.data.shareMenuState === "preparing")
          void this.forceClearShareMenu();
        return;
      }
      this.setData({
        shareMenuState: "private",
        preparedId: id,
        preparedExpiresAt: activity.expiresAt,
        preparedExpiresText: formatTime(activity.expiresAt),
        prepareBusyId: "",
      });
    } catch (error) {
      if (seq !== requestSeq || client.getToken() !== token) {
        if (this.data.shareMenuState === "preparing")
          void this.forceClearShareMenu();
        return;
      }
      if (
        error instanceof ApiError &&
        (error.code === "UNAUTHENTICATED" || error.code === "FORBIDDEN")
      ) {
        await this.handlePrepareAuthError(error);
        return;
      }
      if (privateMenuRequested) await this.forceClearShareMenu();
      else await this.clearShareMenu();
      if (seq !== requestSeq || client.getToken() !== token) return;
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
    if (this.data.state !== "ready" || this.data.prepareBusyId)
      return neutralShare();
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
      if (
        this.data.preparedId !== id ||
        this.data.shareMenuState !== "private" ||
        expired
      ) {
        if (this.data.preparedId === id) {
          void this.releasePrepared();
          this.setData({
            itemErrorId: id,
            shareError: expired
              ? "私密分享已过期或尚未准备，请重新准备后再转发；不会改为公开分享。"
              : "私密分享配置不可用，请重新准备后再转发；不会改为公开分享。",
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
    if (this.data.shareMenuState !== "clean") {
      this.blockShareUntilMenuClean(id);
      return neutralShare();
    }
    return {
      title: "ARG 任务邀请",
      path: "/pages/invitation/index?id=" + encodeURIComponent(id),
      imageUrl: "/assets/share-cover.png",
    };
  },
});
