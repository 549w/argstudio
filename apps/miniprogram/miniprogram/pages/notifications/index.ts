import {
  listMyTasks,
  listNotifications,
  listPendingInvitations,
  markNoticeRead,
  openNotice,
} from "../../services/api";
import { loginWithWechat, requiresWechatLogin } from "../../services/auth";
import { client } from "../../services/env";
import { clearToken } from "../../services/session";
import { navigateToPage, setUnreadBadge, switchToTab } from "../../services/ui";
import {
  buildNoticeItems,
  describeError,
  describeLoginError,
  describeNoticeError,
  isNoticeGone,
  type NoticeView,
  unreadCount,
} from "../../services/view";

type State = "idle" | "loading" | "login" | "ready" | "failed";

let requestSeq = 0;
let openSeq = 0;

Page({
  data: {
    state: "idle" as State,
    refreshing: false,
    loginBusy: false,
    errorText: "",
    openError: "",
    openErrorGone: false,
    openingId: "",
    markingAll: false,
    items: [] as NoticeView[],
    unread: 0,
  },
  onShow() {
    if (this.data.loginBusy) return;
    if (this.data.state === "login" && !client.getToken()) return;
    void this.load();
  },
  onUnload() {
    requestSeq += 1;
    openSeq += 1;
  },
  onPullDownRefresh() {
    return this.load().finally(() => {
      wx.stopPullDownRefresh();
    });
  },
  enterLogin() {
    requestSeq += 1;
    openSeq += 1;
    clearToken();
    this.setData({
      state: "login",
      refreshing: false,
      errorText: "",
      openError: "",
      openErrorGone: false,
      openingId: "",
      markingAll: false,
      items: [],
      unread: 0,
    });
    setUnreadBadge(0);
  },
  async load() {
    if (this.data.loginBusy) return;
    const seq = ++requestSeq;
    const token = client.getToken();
    if (!token) {
      this.enterLogin();
      return;
    }
    const hasData = this.data.state === "ready";
    if (hasData) {
      this.setData({ refreshing: true, openError: "", openErrorGone: false });
    } else {
      this.setData({
        state: "loading",
        errorText: "",
        openError: "",
        openErrorGone: false,
        markingAll: false,
        items: [],
        unread: 0,
      });
    }
    try {
      const [notices, tasks, pending] = await Promise.all([
        listNotifications(client),
        listMyTasks(client).catch(() => []),
        listPendingInvitations(client).catch(() => []),
      ]);
      if (seq !== requestSeq || client.getToken() !== token) return;
      const items = buildNoticeItems(notices, tasks, pending);
      const unread = unreadCount(items);
      this.setData({
        state: "ready",
        refreshing: false,
        errorText: "",
        items,
        unread,
      });
      setUnreadBadge(unread);
    } catch (error) {
      if (seq !== requestSeq || client.getToken() !== token) return;
      if (requiresWechatLogin(error)) {
        this.enterLogin();
        return;
      }
      if (hasData) {
        this.setData({
          refreshing: false,
          openError: "暂时无法刷新通知，当前显示的是上次结果。",
          openErrorGone: false,
        });
      } else {
        this.setData({
          state: "failed",
          refreshing: false,
          errorText: describeError(error),
        });
      }
    }
  },
  applyItems(items: NoticeView[]) {
    const unread = unreadCount(items);
    this.setData({ items, unread });
    setUnreadBadge(unread);
  },
  async markAllRead() {
    if (
      this.data.state !== "ready" ||
      this.data.markingAll ||
      this.data.unread === 0
    )
      return;
    const seq = requestSeq;
    const token = client.getToken();
    const unreadItems = (this.data.items as NoticeView[]).filter(
      (item) => !item.read,
    );
    if (!unreadItems.length) return;
    this.setData({ markingAll: true, openError: "", openErrorGone: false });
    let authLost = false;
    let failed = 0;
    const outcomes = await Promise.all(
      unreadItems.map(async (item) => {
        try {
          await markNoticeRead(client, item.id);
          return { id: item.id, ok: true };
        } catch (error) {
          if (requiresWechatLogin(error)) authLost = true;
          else failed += 1;
          return { id: item.id, ok: false };
        }
      }),
    );
    if (seq !== requestSeq || client.getToken() !== token) return;
    if (authLost) {
      this.enterLogin();
      return;
    }
    const done = new Set(
      outcomes.filter((entry) => entry.ok).map((entry) => entry.id),
    );
    this.setData({ markingAll: false });
    this.applyItems(
      (this.data.items as NoticeView[]).map((item) =>
        done.has(item.id) ? { ...item, read: true } : item,
      ),
    );
    if (failed > 0) {
      this.setData({
        openError: "有 " + failed + " 条通知未能标为已读，请稍后重试。",
        openErrorGone: false,
      });
    }
  },
  async open(event: WechatMiniprogram.BaseEvent) {
    const id = event.currentTarget.dataset.id;
    if (
      typeof id !== "string" ||
      !id ||
      this.data.state !== "ready" ||
      this.data.openingId
    )
      return;
    const seq = requestSeq;
    const token = client.getToken();
    const tokenSeq = ++openSeq;
    this.setData({ openError: "", openErrorGone: false, openingId: id });
    let notice;
    try {
      notice = await openNotice(client, id);
    } catch (error) {
      if (
        seq !== requestSeq ||
        tokenSeq !== openSeq ||
        client.getToken() !== token
      )
        return;
      this.setData({ openingId: "" });
      if (requiresWechatLogin(error)) {
        this.enterLogin();
        return;
      }
      if (isNoticeGone(error)) {
        const remaining = (this.data.items as NoticeView[]).filter(
          (item) => item.id !== id,
        );
        this.applyItems(remaining);
        this.setData({
          openError: describeNoticeError(error) + " 已从列表中移除。",
          openErrorGone: true,
        });
      } else {
        this.setData({
          openError: "暂时无法打开这条通知，请稍后重试。",
          openErrorGone: false,
        });
      }
      return;
    }
    if (
      seq !== requestSeq ||
      tokenSeq !== openSeq ||
      client.getToken() !== token
    )
      return;
    let read = Boolean(notice.read);
    if (!read) {
      try {
        await markNoticeRead(client, id);
        read = true;
      } catch (error) {
        if (requiresWechatLogin(error)) {
          this.enterLogin();
          return;
        }
        // 标记已读失败不拦截打开通知；目标页会重新校验权限。
      }
      if (
        seq !== requestSeq ||
        tokenSeq !== openSeq ||
        client.getToken() !== token
      )
        return;
    }
    if (read) {
      this.applyItems(
        (this.data.items as NoticeView[]).map((item) =>
          item.id === id ? { ...item, read: true } : item,
        ),
      );
    }
    this.setData({ openingId: "" });
    if (notice.invitationId) {
      navigateToPage(
        "/pages/invitation/index?id=" + encodeURIComponent(notice.invitationId),
      );
    } else if (notice.assignmentId) {
      navigateToPage(
        "/pages/task/index?task=" +
          encodeURIComponent(notice.taskId) +
          "&assignment=" +
          encodeURIComponent(notice.assignmentId),
      );
    } else {
      navigateToPage(
        "/pages/task/index?task=" + encodeURIComponent(notice.taskId),
      );
    }
  },
  async loginAndReload() {
    if (this.data.state !== "login" || this.data.loginBusy) return;
    const seq = ++requestSeq;
    this.setData({ loginBusy: true, errorText: "" });
    try {
      await loginWithWechat(client);
    } catch (error) {
      if (seq !== requestSeq) return;
      this.setData({
        loginBusy: false,
        errorText: describeLoginError(error),
      });
      return;
    }
    if (seq !== requestSeq) return;
    this.setData({ loginBusy: false });
    await this.load();
  },
  retry() {
    void this.load();
  },
  openTasks() {
    switchToTab("/pages/index/index");
  },
});
