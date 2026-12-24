import {
  listNotifications,
  markNoticeRead,
  openNotice,
  readSubscription,
  readSubscriptionConfig,
  updateSubscription,
} from "../../services/api";
import { loginWithWechat } from "../../services/auth";
import { ApiError } from "../../services/client";
import { client, env } from "../../services/env";
import { clearToken } from "../../services/session";
import {
  describeError,
  describeLoginError,
  describeNotice,
  describeNoticeError,
  isNoticeGone,
  type NoticeView,
} from "../../services/view";

let requestSeq = 0;
let reminderSeq = 0;

Page({
  data: {
    state: "loading" as "loading" | "logging" | "ready" | "login" | "failed",
    reminderEnabled: false,
    reminderAvailable: false,
    reminderBusy: false,
    reminderHint: "",
    items: [] as NoticeView[],
    openError: "",
    errorText: "",
  },
  onShow() {
    if (this.data.state !== "logging") void this.load();
    if (!this.data.reminderBusy) void this.loadReminder();
  },
  async loadReminder() {
    const seq = ++reminderSeq;
    const token = client.getToken();
    this.setData({
      reminderEnabled: false,
      reminderAvailable: false,
      reminderHint: "",
      reminderBusy: true,
    });
    let available = false;
    let hint = "";
    try {
      const config = await readSubscriptionConfig(client);
      if (seq !== reminderSeq || client.getToken() !== token) return;
      available = Boolean(config.templateId && config.field);
      if (!available)
        hint =
          "服务端尚未配置订阅消息模板，截止提醒暂不可用；站内通知仍可使用。";
    } catch (error) {
      if (seq !== reminderSeq || client.getToken() !== token) return;
      if (
        error instanceof ApiError &&
        error.code === "UNAUTHENTICATED" &&
        env.mockToken === null
      )
        return;
      hint = "无法读取订阅配置，截止提醒暂不可用；站内通知仍可使用。";
    }
    try {
      const result = await readSubscription(client);
      if (seq !== reminderSeq || client.getToken() !== token) return;
      this.setData({
        reminderAvailable: available,
        reminderEnabled: result.allowed,
        reminderHint: hint,
      });
    } catch {
      if (seq !== reminderSeq || client.getToken() !== token) return;
      this.setData({
        reminderAvailable: available,
        reminderHint: hint || "无法读取提醒偏好，站内通知仍可使用。",
      });
    } finally {
      if (seq === reminderSeq && client.getToken() === token)
        this.setData({ reminderBusy: false });
    }
  },
  async disableAll() {
    if (this.data.reminderBusy || !this.data.reminderEnabled) return;
    const token = client.getToken();
    this.setData({ reminderBusy: true, reminderHint: "" });
    try {
      const result = await updateSubscription(client, false);
      if (client.getToken() !== token) return;
      this.setData({
        reminderEnabled: result.allowed,
        reminderHint: "已关闭全部提醒，站内通知仍可使用。",
      });
    } catch (error) {
      if (client.getToken() !== token) return;
      if (
        error instanceof ApiError &&
        error.code === "UNAUTHENTICATED" &&
        env.mockToken === null
      ) {
        clearToken();
        this.setData({
          state: "login",
          reminderEnabled: false,
          reminderAvailable: false,
          reminderBusy: false,
          reminderHint: "",
          items: [],
          openError: "",
          errorText: "",
        });
        return;
      }
      this.setData({
        reminderHint: "关闭提醒未完成，请稍后重试；站内通知仍可使用。",
      });
    } finally {
      if (client.getToken() === token) this.setData({ reminderBusy: false });
    }
  },
  async load() {
    const seq = ++requestSeq;
    const token = client.getToken();
    this.setData({ state: "loading", errorText: "", openError: "", items: [] });
    try {
      const items = (await listNotifications(client)).map(describeNotice);
      if (seq !== requestSeq || client.getToken() !== token) return;
      this.setData({ items, state: "ready" });
    } catch (error) {
      if (seq !== requestSeq || client.getToken() !== token) return;
      if (
        error instanceof ApiError &&
        error.code === "UNAUTHENTICATED" &&
        env.mockToken === null
      ) {
        clearToken();
        this.setData({
          state: "login",
          errorText: "",
          openError: "",
          items: [],
        });
        return;
      }
      this.setData({ state: "failed", errorText: describeError(error) });
    }
  },
  async loginAndReload() {
    if (this.data.state !== "login") return;
    const seq = ++requestSeq;
    this.setData({ state: "logging", errorText: "" });
    try {
      await loginWithWechat(client);
    } catch (error) {
      if (seq !== requestSeq) return;
      this.setData({ state: "login", errorText: describeLoginError(error) });
      return;
    }
    if (seq !== requestSeq) return;
    await this.load();
    if (!this.data.reminderBusy) void this.loadReminder();
  },
  openHome() {
    wx.reLaunch?.({ url: "/pages/index/index" });
  },
  async onPullDownRefresh() {
    await this.load();
    if (!this.data.reminderBusy) await this.loadReminder();
    wx.stopPullDownRefresh();
  },
  async open(event: WechatMiniprogram.BaseEvent) {
    const id = event.currentTarget.dataset.id;
    if (typeof id !== "string" || this.data.state !== "ready") return;
    const seq = ++requestSeq;
    const token = client.getToken();
    this.setData({ openError: "" });
    let notice;
    try {
      notice = await openNotice(client, id);
    } catch (error) {
      if (seq !== requestSeq || client.getToken() !== token) return;
      if (
        error instanceof ApiError &&
        error.code === "UNAUTHENTICATED" &&
        env.mockToken === null
      ) {
        clearToken();
        this.setData({
          state: "login",
          items: [],
          openError: "",
          errorText: "",
        });
        return;
      }
      this.setData({
        openError: describeNoticeError(error),
        ...(isNoticeGone(error)
          ? {
              items: (this.data.items as NoticeView[]).filter(
                (item) => item.id !== id,
              ),
            }
          : {}),
      });
      return;
    }
    if (seq !== requestSeq || client.getToken() !== token) return;
    if (!notice.read) {
      try {
        await markNoticeRead(client, id);
      } catch {
        // 标记失败不拦截跳转，目标页会重新校验权限并解释原因
      }
      if (seq !== requestSeq || client.getToken() !== token) return;
    }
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
        openError:
          "这条通知没有对应的任务或邀请，请在“我参与的任务”中查看最新进度。",
      });
    }
  },
});
