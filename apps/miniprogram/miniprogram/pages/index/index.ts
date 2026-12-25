import {
  currentUser,
  listNotifications,
  listPendingInvitations,
  markNoticeRead,
  openNotice,
  previewInvitation,
} from "../../services/api";
import {
  loginWithWechat,
  logout,
  requiresWechatLogin,
} from "../../services/auth";
import { client, env } from "../../services/env";
import { clearToken } from "../../services/session";
import {
  describeError,
  describeInvitationFailure,
  describeInvitationItem,
  describeLoginError,
  describeNoticeError,
  identityText,
  type InvitationItemView,
  unreadCount,
} from "../../services/view";

type InvitationListState = "idle" | "loading" | "ready" | "failed";

let generation = 0;
let unreadSeq = 0;

Page({
  data: {
    envLabel: env.label,
    mock: env.mockToken !== null,
    identity: "正在读取身份…",
    identityFailed: false,
    needsLogin: false,
    busy: false,
    unread: 0,
    invitations: [] as InvitationItemView[],
    invitationsState: "idle" as InvitationListState,
    invitationsError: "",
    noticeId: "",
    noticeHint: "",
  },
  onLoad(query: Record<string, string | undefined>) {
    if (query.notice) this.setData({ noticeId: query.notice });
  },
  onShow() {
    void this.refresh();
  },
  onUnload() {
    generation += 1;
    unreadSeq += 1;
  },
  expireSession(gen: number) {
    if (gen !== generation) return;
    generation += 1;
    clearToken();
    this.setData({
      identity: "未登录，请先用微信登录。",
      identityFailed: true,
      needsLogin: true,
      unread: 0,
      invitations: [],
      invitationsState: "idle",
      invitationsError: "",
      noticeHint: "",
    });
  },
  async refresh() {
    // 登录或注销中的前台事件不能重启旧会话的读取。
    if (this.data.busy) return;
    const gen = ++generation;
    const ready = await this.loadIdentity(gen);
    if (!ready || gen !== generation) return;
    this.setData({
      unread: 0,
      invitations: [],
      invitationsState: "loading",
      invitationsError: "",
      noticeHint: "",
    });
    await Promise.all([
      this.loadUnread(gen),
      this.loadInvitations(gen),
      this.handleNotice(gen),
    ]);
  },
  async loadIdentity(gen: number): Promise<boolean> {
    try {
      const identity = await currentUser(client);
      if (gen !== generation) return false;
      this.setData({
        identity: identityText(identity, env.mockToken !== null),
        identityFailed: false,
        needsLogin: false,
      });
      return true;
    } catch (error) {
      if (gen !== generation) return false;
      const needsLogin = requiresWechatLogin(error);
      if (needsLogin) clearToken();
      this.setData({
        identity: needsLogin
          ? "未登录，请先用微信登录。"
          : describeError(error),
        identityFailed: true,
        needsLogin,
        unread: 0,
        invitations: [],
        invitationsState: "idle",
        invitationsError: "",
        noticeHint: "",
      });
      return false;
    }
  },
  async loadUnread(gen: number) {
    const seq = ++unreadSeq;
    try {
      const unread = unreadCount(await listNotifications(client));
      if (gen !== generation || seq !== unreadSeq) return;
      this.setData({ unread });
    } catch (error) {
      if (gen !== generation || seq !== unreadSeq) return;
      if (requiresWechatLogin(error)) {
        this.expireSession(gen);
        return;
      }
      this.setData({ unread: 0 });
    }
  },
  async loadInvitations(gen: number) {
    try {
      const pending = await listPendingInvitations(client);
      if (gen !== generation) return;
      let authLost = false;
      const items = await Promise.all(
        pending.map(async (entry) => {
          try {
            const invitation = await previewInvitation(client, entry.id);
            return describeInvitationItem(entry, invitation);
          } catch (error) {
            if (requiresWechatLogin(error)) authLost = true;
            return describeInvitationFailure(entry, error);
          }
        }),
      );
      if (gen !== generation) return;
      if (authLost) {
        this.expireSession(gen);
        return;
      }
      this.setData({
        invitations: items,
        invitationsState: "ready",
        invitationsError: "",
      });
    } catch (error) {
      if (gen !== generation) return;
      if (requiresWechatLogin(error)) {
        this.expireSession(gen);
        return;
      }
      this.setData({
        invitations: [],
        invitationsState: "failed",
        invitationsError: describeError(error),
      });
    }
  },
  async handleNotice(gen: number) {
    const id = this.data.noticeId;
    if (!id) return;
    this.setData({ noticeId: "" });
    try {
      const notice = await openNotice(client, id);
      if (gen !== generation) return;
      let markedRead = false;
      if (!notice.read) {
        try {
          await markNoticeRead(client, id);
          markedRead = true;
        } catch (error) {
          if (gen !== generation) return;
          if (requiresWechatLogin(error)) {
            this.setData({ noticeId: id });
            this.expireSession(gen);
            return;
          }
          // 标记失败不拦截跳转，目标页会重新校验权限并解释原因
        }
        if (gen !== generation) return;
      }
      this.setData({ noticeHint: "" });
      if (markedRead) void this.loadUnread(gen);
      if (notice.assignmentId) {
        wx.navigateTo({
          url:
            "/pages/assignment/index?id=" +
            encodeURIComponent(notice.assignmentId),
        });
      } else if (notice.invitationId) {
        wx.navigateTo({
          url:
            "/pages/invitation/index?id=" +
            encodeURIComponent(notice.invitationId),
        });
      } else {
        this.setData({
          noticeHint:
            "这条提醒没有对应的任务或邀请，请在“我参与的任务”中查看最新进度。",
        });
      }
    } catch (error) {
      if (gen !== generation) return;
      if (requiresWechatLogin(error)) {
        this.setData({ noticeId: id });
        this.expireSession(gen);
        return;
      }
      this.setData({ noticeHint: describeNoticeError(error) });
    }
  },
  retryIdentity() {
    if (this.data.busy) return;
    this.setData({ identity: "正在读取身份…", identityFailed: false });
    void this.refresh();
  },
  retryInvitations() {
    if (this.data.busy || this.data.invitationsState === "loading") return;
    const gen = ++generation;
    this.setData({
      invitations: [],
      invitationsState: "loading",
      invitationsError: "",
    });
    void this.loadInvitations(gen);
  },
  async login() {
    if (this.data.busy) return;
    const gen = ++generation;
    this.setData({
      busy: true,
      identity: "正在登录…",
      identityFailed: false,
      noticeHint: "",
      unread: 0,
      invitations: [],
      invitationsState: "idle",
      invitationsError: "",
    });
    try {
      await loginWithWechat(client);
    } catch (error) {
      if (gen !== generation) return;
      this.setData({
        busy: false,
        identity: describeLoginError(error),
        identityFailed: true,
        needsLogin: true,
      });
      return;
    }
    if (gen !== generation) return;
    this.setData({ busy: false });
    await this.refresh();
  },
  async logout() {
    if (this.data.busy) return;
    const gen = ++generation;
    this.setData({
      busy: true,
      identity: "正在读取身份…",
      identityFailed: false,
      needsLogin: false,
      unread: 0,
      invitations: [],
      invitationsState: "idle",
      invitationsError: "",
      noticeHint: "",
    });
    await logout(client);
    if (gen !== generation) return;
    this.setData({ busy: false });
    await this.refresh();
  },
  openInvitation(event: WechatMiniprogram.BaseEvent) {
    if (this.data.busy) return;
    const id = event.currentTarget.dataset.id;
    if (typeof id === "string") {
      wx.navigateTo({
        url: "/pages/invitation/index?id=" + encodeURIComponent(id),
      });
    }
  },
  openAssignments() {
    if (this.data.busy) return;
    wx.navigateTo({ url: "/pages/assignments/index" });
  },
  openNotifications() {
    if (this.data.busy) return;
    wx.navigateTo({ url: "/pages/notifications/index" });
  },
});
