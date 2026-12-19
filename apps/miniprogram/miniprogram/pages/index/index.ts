import {
  currentUser,
  listNotifications,
  listPendingInvitations,
  markNoticeRead,
  previewInvitation,
} from "../../services/api";
import { loginWithWechat, logout } from "../../services/auth";
import { ApiError } from "../../services/client";
import { client, env } from "../../services/env";
import {
  describeError,
  describeInvitationItem,
  describeLoginError,
  identityText,
  type InvitationItemView,
  unreadCount,
} from "../../services/view";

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
    noticeId: "",
    noticeHint: "",
  },
  onLoad(query: Record<string, string | undefined>) {
    if (query.notice) this.setData({ noticeId: query.notice });
  },
  onShow() {
    void this.refresh();
  },
  async refresh() {
    await this.loadIdentity();
    if (this.data.identityFailed) return;
    await Promise.all([
      this.loadUnread(),
      this.loadInvitations(),
      this.handleNotice(),
    ]);
  },
  async loadIdentity() {
    try {
      const identity = await currentUser(client);
      this.setData({
        identity: identityText(identity, env.mockToken !== null),
        identityFailed: false,
        needsLogin: false,
      });
    } catch (error) {
      const unauth =
        error instanceof ApiError && error.code === "UNAUTHENTICATED";
      this.setData({
        identity:
          unauth && env.mockToken === null
            ? "未登录，请先用微信登录。"
            : describeError(error),
        identityFailed: true,
        needsLogin: unauth && env.mockToken === null,
      });
    }
  },
  async loadUnread() {
    try {
      this.setData({ unread: unreadCount(await listNotifications(client)) });
    } catch {
      this.setData({ unread: 0 });
    }
  },
  async loadInvitations() {
    try {
      const pending = await listPendingInvitations(client);
      const items = (
        await Promise.all(
          pending.map(async (entry) => {
            try {
              const invitation = await previewInvitation(client, entry.id);
              return describeInvitationItem(entry.id, invitation);
            } catch {
              return null;
            }
          }),
        )
      ).filter((item): item is InvitationItemView => item !== null);
      this.setData({ invitations: items });
    } catch {
      this.setData({ invitations: [] });
    }
  },
  async handleNotice() {
    const id = this.data.noticeId;
    if (!id) return;
    this.setData({ noticeId: "" });
    try {
      const notices = await listNotifications(client);
      const notice = notices.find((item) => item.id === id);
      if (!notice) {
        this.setData({
          noticeHint:
            "这条提醒已失效或不属于当前账号，请在“我参与的任务”中查看最新进度。",
        });
        return;
      }
      if (!notice.read) {
        try {
          await markNoticeRead(client, id);
        } catch {
          // 标记失败不拦截跳转，目标页会重新校验权限并解释原因
        }
      }
      wx.navigateTo({
        url: notice.assignmentId
          ? "/pages/assignment/index?id=" +
            encodeURIComponent(notice.assignmentId)
          : "/pages/assignments/index",
      });
    } catch (error) {
      this.setData({ noticeHint: describeError(error) });
    }
  },
  retryIdentity() {
    this.setData({ identity: "正在读取身份…", identityFailed: false });
    void this.refresh();
  },
  async login() {
    if (this.data.busy) return;
    this.setData({ busy: true, identity: "正在登录…", noticeHint: "" });
    try {
      await loginWithWechat(client);
    } catch (error) {
      this.setData({
        busy: false,
        identity: describeLoginError(error),
        identityFailed: true,
        needsLogin: false,
      });
      return;
    }
    this.setData({ busy: false });
    await this.refresh();
  },
  async logout() {
    if (this.data.busy) return;
    this.setData({ busy: true });
    await logout(client);
    this.setData({ busy: false, unread: 0, noticeHint: "" });
    await this.refresh();
  },
  openInvitation(event: WechatMiniprogram.BaseEvent) {
    const id = event.currentTarget.dataset.id;
    if (typeof id === "string") {
      wx.navigateTo({
        url: "/pages/invitation/index?id=" + encodeURIComponent(id),
      });
    }
  },
  openAssignments() {
    wx.navigateTo({ url: "/pages/assignments/index" });
  },
  openNotifications() {
    wx.navigateTo({ url: "/pages/notifications/index" });
  },
});
