import {
  currentUser,
  listNotifications,
  updateProfile,
} from "../../services/api";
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

const AVATAR_TYPES: Record<string, string> = {
  png: "image/png",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  webp: "image/webp",
};
const AVATAR_MAX = 256 * 1024;

let requestSeq = 0;

Page({
  data: {
    state: "loading" as State,
    displayName: "",
    initial: "·",
    avatar: "",
    editing: false,
    editName: "",
    editAvatar: "",
    saving: false,
    profileNotice: "",
    profileError: "",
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
      avatar: "",
      editing: false,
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
        avatar: identity.avatar || "",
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
      avatar: "",
      editing: false,
      errorText: "",
    });
    showToast("已退出登录");
  },
  startEdit() {
    this.setData({
      editing: true,
      editName: this.data.displayName,
      editAvatar: this.data.avatar,
      profileNotice: "",
      profileError: "",
    });
  },
  cancelEdit() {
    this.setData({ editing: false, profileError: "" });
  },
  onNameInput(event: WechatMiniprogram.Input) {
    this.setData({ editName: event.detail.value });
  },
  chooseAvatar() {
    wx.chooseImage({
      count: 1,
      sizeType: ["compressed"],
      sourceType: ["album", "camera"],
      success: (chosen) => {
        const filePath = chosen.tempFilePaths?.[0];
        if (!filePath) return;
        wx.getImageInfo({
          src: filePath,
          success: (info) => {
            const mime = AVATAR_TYPES[(info.type || "").toLowerCase()];
            if (!mime) {
              this.setData({
                profileError: "头像仅支持 PNG、JPEG 或 WebP 图片",
              });
              return;
            }
            wx.getFileSystemManager().readFile({
              filePath,
              success: (file) => {
                const data = file.data;
                if (!(data instanceof ArrayBuffer)) {
                  this.setData({ profileError: "无法读取头像文件" });
                  return;
                }
                if (data.byteLength === 0) {
                  this.setData({ profileError: "头像文件为空" });
                  return;
                }
                if (data.byteLength > AVATAR_MAX) {
                  this.setData({ profileError: "头像不能超过 256 KB" });
                  return;
                }
                const base64 = wx.arrayBufferToBase64(data);
                this.setData({
                  editAvatar: `data:${mime};base64,${base64}`,
                  profileError: "",
                });
              },
              fail: () => this.setData({ profileError: "无法读取头像文件" }),
            });
          },
          fail: () => this.setData({ profileError: "无法读取头像文件" }),
        });
      },
    });
  },
  removeAvatar() {
    this.setData({ editAvatar: "", profileError: "" });
  },
  async saveProfile() {
    if (this.data.saving) return;
    const name = String(this.data.editName || "").trim();
    if (!name) {
      this.setData({ profileError: "请填写显示名称" });
      return;
    }
    if (Array.from(name).length > 40) {
      this.setData({ profileError: "显示名称不能超过 40 个字" });
      return;
    }
    const body: { displayName?: string; avatar?: string | null } = {};
    if (name !== this.data.displayName) body.displayName = name;
    const nextAvatar = this.data.editAvatar || null;
    if (nextAvatar !== (this.data.avatar || null)) body.avatar = nextAvatar;
    if (!body.displayName && body.avatar === undefined) {
      this.setData({ editing: false, profileError: "" });
      return;
    }
    const seq = ++requestSeq;
    const token = client.getToken();
    this.setData({ saving: true, profileError: "", profileNotice: "" });
    try {
      const identity = await updateProfile(client, body);
      if (seq !== requestSeq || client.getToken() !== token) return;
      const display = accountName(identity);
      this.setData({
        saving: false,
        editing: false,
        displayName: display,
        initial: initialOf(display),
        avatar: identity.avatar || "",
        profileNotice: "已保存个人资料",
      });
    } catch (error) {
      if (seq !== requestSeq || client.getToken() !== token) return;
      if (requiresWechatLogin(error)) {
        this.setData({ saving: false });
        this.enterLogin();
        return;
      }
      this.setData({
        saving: false,
        profileError: describeError(error),
      });
    }
  },
  toggleDeviceHelp() {
    this.setData({ showDeviceHelp: !this.data.showDeviceHelp });
  },
  openAbout() {
    navigateToPage("/pages/about/index");
  },
  retry() {
    void this.load();
  },
});
