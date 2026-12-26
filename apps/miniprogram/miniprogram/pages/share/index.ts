import {
  createOpenInvitation,
  createPrivateActivity,
  listMyTasks,
  listShareableInvitations,
  listTaskProgress,
  resolveShare,
} from "../../services/api";
import { loginWithWechat, requiresWechatLogin } from "../../services/auth";
import { ApiError } from "../../services/client";
import { client } from "../../services/env";
import { clearToken } from "../../services/session";
import { switchToTab } from "../../services/ui";
import { clearPrivateShare, preparePrivateShare } from "../../services/wechat";
import {
  describeLoginError,
  describeOpenShareError,
  describePrivateShareCleanupError,
  describePrivateShareError,
  describeShareListError,
  describeShareableInvitation,
  formatDateTime,
  isExpiredAt,
  type ShareableInvitationView,
} from "../../services/view";

type ShareState = "loading" | "ready" | "login" | "failed";
type ShareMenuState =
  "clean" | "preparing" | "private" | "clearing" | "unclean";

let requestSeq = 0;

const CLEANUP_PENDING_TEXT =
  "正在清理私密分享配置，请稍后再次点击转发；清理完成前不会按普通方式转发。";

const neutralShare = () => ({
  title: "ARG",
  path: "/pages/index/index",
  imageUrl: "/assets/share-cover.png",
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
    state: "loading" as ShareState,
    items: [] as ShareableInvitationView[],
    shareMenuState: "clean" as ShareMenuState,
    preparedId: "",
    preparedExpiresAt: "",
    preparedExpiresText: "",
    preparedValid: false,
    prepareBusyId: "",
    openBusy: false,
    hasOpenInvite: false,
    itemErrorId: "",
    shareError: "",
    failedTitle: "无法读取分享邀请",
    errorText: "",
    canRetry: true,
  },
  shareMenuCleanup: null as Promise<boolean> | null,
  pendingMenuPrepare: null as Promise<void> | null,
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
    if (this.data.preparedId && this.data.state === "ready") {
      const expired =
        !this.data.preparedValid ||
        isExpiredAt(this.data.preparedExpiresAt) ||
        this.data.shareMenuState !== "private";
      if (expired) {
        const id = this.data.preparedId;
        void this.releasePrepared().then((released: boolean) => {
          if (!released) return;
          this.setData({
            itemErrorId: id,
            shareError: "私密分享已过期，请重新准备后再转发。",
          });
        });
      }
      return;
    }
    if (this.data.state === "loading" && this.data.items.length > 0) return;
    if (this.data.state !== "ready" && this.data.state !== "failed")
      void this.load();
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
  onPullDownRefresh() {
    if (this.loginBusy) {
      wx.stopPullDownRefresh();
      return Promise.resolve();
    }
    return this.load().finally(() => {
      wx.stopPullDownRefresh();
    });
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
          preparedValid: false,
        });
        return true;
      } catch {
        this.setData({ shareMenuState: "unclean", preparedValid: false });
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
      this.data.preparedExpiresText ||
      this.data.preparedValid
    )
      this.setData({
        preparedId: "",
        preparedExpiresAt: "",
        preparedExpiresText: "",
        preparedValid: false,
      });
    return this.clearShareMenu();
  },
  blockShareUntilMenuClean(id: string) {
    if (
      this.data.preparedId ||
      this.data.preparedExpiresAt ||
      this.data.preparedExpiresText ||
      this.data.preparedValid
    )
      this.setData({
        preparedId: "",
        preparedExpiresAt: "",
        preparedExpiresText: "",
        preparedValid: false,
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
      preparedValid: false,
      prepareBusyId: "",
      openBusy: false,
      hasOpenInvite: false,
      itemErrorId: "",
      shareError: "",
      canRetry: true,
      failedTitle:
        error.code === "FORBIDDEN"
          ? "无法管理这个任务的邀请"
          : error.code === "UNAUTHENTICATED"
            ? "登录状态已失效"
            : "无法读取分享邀请",
      errorText: login ? "" : describeShareListError(error),
    });
    await this.clearShareMenu();
  },
  async load() {
    const initialTask = this.data.task;
    const scene = this.data.scene;
    if (!initialTask && !scene) return;
    const seq = ++requestSeq;
    const token = client.getToken();
    void this.releasePrepared();
    if (!token) {
      clearToken();
      this.setData({ state: "login", items: [] });
      return;
    }
    this.setData({
      state: "loading",
      items: [],
      preparedId: "",
      preparedExpiresAt: "",
      preparedExpiresText: "",
      preparedValid: false,
      prepareBusyId: "",
      openBusy: false,
      hasOpenInvite: false,
      itemErrorId: "",
      shareError: "",
      failedTitle: "无法读取分享邀请",
      errorText: "",
      canRetry: true,
    });
    try {
      let task = initialTask;
      if (!task && scene) {
        const resolved = await resolveShare(client, scene);
        if (seq !== requestSeq || client.getToken() !== token) return;
        task = resolved.task;
        this.setData({
          task,
          taskTitle: resolved.title || this.data.taskTitle,
        });
      }
      const invitations = await listShareableInvitations(client, task);
      const [tasksResult, progressResult] = await Promise.allSettled([
        listMyTasks(client),
        listTaskProgress(client, task),
      ]);
      if (seq !== requestSeq || client.getToken() !== token) return;
      for (const result of [tasksResult, progressResult]) {
        if (
          result.status === "rejected" &&
          requiresWechatLogin(result.reason)
        ) {
          clearToken();
          this.setData({ state: "login", items: [] });
          await this.clearShareMenu();
          return;
        }
      }
      const tasks = tasksResult.status === "fulfilled" ? tasksResult.value : [];
      const progress =
        progressResult.status === "fulfilled" ? progressResult.value : [];
      const title =
        tasks.find((item) => item.id === task)?.title || this.data.taskTitle;
      const items = invitations
        .map((invitation) => describeShareableInvitation(invitation, progress))
        .filter((item) => !item.expired);
      const hasOpenInvite = invitations.some(
        (invitation) =>
          invitation.actor === null &&
          invitation.item === null &&
          !invitation.restricted &&
          !isExpiredAt(invitation.expiresAt),
      );
      this.setData({
        state: "ready",
        items,
        hasOpenInvite,
        taskTitle: title,
      });
    } catch (error) {
      if (seq !== requestSeq || client.getToken() !== token) return;
      if (requiresWechatLogin(error)) {
        clearToken();
        this.setData({ state: "login", items: [] });
        await this.clearShareMenu();
        return;
      }
      const code = error instanceof ApiError ? error.code : "UNKNOWN";
      this.setData({
        state: "failed",
        items: [],
        failedTitle:
          code === "FORBIDDEN" ? "无法管理这个任务的邀请" : "无法读取分享邀请",
        errorText: describeShareListError(error),
        canRetry: code !== "FORBIDDEN" && code !== "UNAVAILABLE",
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
  async prepareOpenShare() {
    const task = this.data.task;
    if (this.data.state !== "ready" || this.data.openBusy || !task) return;
    const seq = requestSeq;
    const token = client.getToken();
    this.setData({ openBusy: true, shareError: "" });
    try {
      const created = await createOpenInvitation(client, task);
      if (seq !== requestSeq || client.getToken() !== token) return;
      const view = describeShareableInvitation(created, []);
      const items = [
        ...(this.data.items as ShareableInvitationView[]).filter(
          (item) => item.id !== view.id,
        ),
        view,
      ].filter((item) => !item.expired);
      this.setData({ openBusy: false, items, hasOpenInvite: true });
    } catch (error) {
      if (seq !== requestSeq || client.getToken() !== token) return;
      if (
        error instanceof ApiError &&
        (error.code === "UNAUTHENTICATED" || error.code === "FORBIDDEN")
      ) {
        await this.handlePrepareAuthError(error);
        return;
      }
      this.setData({
        openBusy: false,
        shareError: describeOpenShareError(error),
      });
    }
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
      this.data.preparedValid &&
      !isExpiredAt(this.data.preparedExpiresAt)
    )
      return;
    const seq = ++requestSeq;
    const token = client.getToken();
    this.setData({
      preparedId: "",
      preparedExpiresAt: "",
      preparedExpiresText: "",
      preparedValid: false,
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
        preparedExpiresText: formatDateTime(activity.expiresAt),
        preparedValid: !isExpiredAt(activity.expiresAt),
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
        preparedValid: false,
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
        !this.data.preparedValid ||
        isExpiredAt(this.data.preparedExpiresAt) ||
        isExpiredAt(item.expiresAt);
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
              ? "私密分享已过期或尚未准备，请重新准备后再转发。"
              : "私密分享配置不可用，请重新准备后再转发。",
          });
        }
        return neutralShare();
      }
      return {
        title: "ARG 任务邀请",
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
