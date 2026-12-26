import { currentUser, listNotifications } from "../../services/api";
import {
  loginWithWechat,
  logout,
  requiresWechatLogin,
} from "../../services/auth";
import { client } from "../../services/env";
import { clearToken } from "../../services/session";
import {
  confirmModal,
  navigateToPage,
  setUnreadBadge,
  showToast,
} from "../../services/ui";
import {
  accountName,
  describeError,
  describeLoginError,
  initialOf,
  unreadCount,
} from "../../services/view";

type State = "loading" | "login" | "ready" | "failed";

let requestSeq = 0;

Page({
  data: {
    state: "loading" as State,
    displayName: "",
    initial: "·",
    loginBusy: false,
    loggingOut: false,
    errorText: "",
    showDeviceHelp: false,
  },
  onShow() {
    if (this.data.loginBusy || this.data.loggingOut) return;
    void this.load();
  },
  onUnload() {
    requestSeq += 1;
  },
  enterLogin() {
    requestSeq += 1;
    clearToken();
    this.setData({
      state: "login",
      displayName: "",
      initial: "·",
      errorText: "",
      loggingOut: false,
    });
    setUnreadBadge(0);
  },
  async load() {
    if (this.data.loginBusy || this.data.loggingOut) return;
    const seq = ++requestSeq;
    const token = client.getToken();
    if (!token) {
      this.enterLogin();
      return;
    }
    if (this.data.state !== "ready") {
      this.setData({ state: "loading", errorText: "" });
    }
    try {
      const identity = await currentUser(client);
      if (seq !== requestSeq || client.getToken() !== token) return;
      const name = accountName(identity);
      this.setData({
        state: "ready",
        displayName: name,
        initial: initialOf(name),
        errorText: "",
      });
      void this.syncBadge(seq, token);
    } catch (error) {
      if (seq !== requestSeq || client.getToken() !== token) return;
      if (requiresWechatLogin(error)) {
        this.enterLogin();
        return;
      }
      this.setData({
        state: "failed",
        errorText: describeError(error),
      });
    }
  },
  async syncBadge(seq: number, token: string) {
    try {
      const notices = await listNotifications(client);
      if (seq !== requestSeq || client.getToken() !== token) return;
      setUnreadBadge(unreadCount(notices));
    } catch {
      // 未读角标同步失败不影响“我的”页面。
    }
  },
  async login() {
    if (this.data.loginBusy) return;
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
  async logout() {
    if (this.data.loggingOut || this.data.state !== "ready") return;
    const confirmed = await confirmModal({
      title: "退出登录",
      content:
        "退出后本机将清除登录状态，需要重新用微信登录才能查看任务与通知。",
      confirmText: "退出登录",
    });
    if (!confirmed) return;
    const seq = ++requestSeq;
    this.setData({ loggingOut: true, errorText: "" });
    await logout(client);
    if (seq !== requestSeq) return;
    setUnreadBadge(0);
    this.setData({
      loggingOut: false,
      state: "login",
      displayName: "",
      initial: "·",
      errorText: "",
    });
    showToast("已退出登录");
  },
  toggleDeviceHelp() {
    this.setData({ showDeviceHelp: !this.data.showDeviceHelp });
  },
  openAbout(event: WechatMiniprogram.BaseEvent) {
    const section = event.currentTarget.dataset.section;
    if (typeof section === "string" && section) {
      navigateToPage(
        "/pages/about/index?section=" + encodeURIComponent(section),
      );
    }
  },
  retry() {
    void this.load();
  },
});
