import {
  openAssignment,
  readSubscriptionConfig,
  updateSubscription,
} from "../../services/api";
import { ApiError } from "../../services/client";
import { client, env } from "../../services/env";
import { loginWithWechat } from "../../services/auth";
import { clearToken } from "../../services/session";
import { requestReminder } from "../../services/wechat";
import {
  describeError,
  describeLoginError,
  describeProgress,
  type ProgressView,
} from "../../services/view";

let requestSeq = 0;

Page({
  data: {
    id: "",
    state: "loading" as "loading" | "logging" | "ready" | "login" | "failed",
    progress: null as ProgressView | null,
    errorText: "",
    templateId: "",
    subscribed: false,
    subscribeBusy: false,
    subscribeHint: "",
  },
  onLoad(query: Record<string, string | undefined>) {
    const id = query.id;
    if (!id) {
      this.setData({
        state: "failed",
        errorText: "链接不完整，无法打开任务。",
      });
      return;
    }
    this.setData({ id });
  },
  onShow() {
    if (this.data.id && this.data.state !== "logging") void this.load();
  },
  async load() {
    if (!this.data.id) return;
    const seq = ++requestSeq;
    const token = client.getToken();
    this.setData({
      state: "loading",
      errorText: "",
      progress: null,
      templateId: "",
      subscribed: false,
      subscribeBusy: false,
      subscribeHint: "",
    });
    let workspace;
    try {
      workspace = await openAssignment(client, this.data.id);
      if (seq !== requestSeq || client.getToken() !== token) return;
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
          progress: null,
          templateId: "",
          subscribed: false,
          subscribeBusy: false,
          subscribeHint: "",
          errorText: "",
        });
        return;
      }
      const forbidden = error instanceof ApiError && error.code === "FORBIDDEN";
      this.setData({
        state: "failed",
        progress: null,
        errorText: forbidden
          ? "当前账号已无权访问这份任务，已清除本地详情。"
          : describeError(error),
      });
      return;
    }
    const progress = describeProgress(workspace);
    this.setData({ progress, state: "ready" });
    let templateId = "";
    let configHint = "";
    try {
      const config = await readSubscriptionConfig(client);
      if (seq !== requestSeq || client.getToken() !== token) return;
      if (config.templateId && config.field) templateId = config.templateId;
      else
        configHint =
          "服务端尚未配置订阅消息模板，截止提醒暂不可用；站内通知仍可使用。";
    } catch {
      if (seq !== requestSeq || client.getToken() !== token) return;
      configHint = "无法读取订阅配置，截止提醒暂不可用；站内通知仍可使用。";
    }
    if (seq !== requestSeq || client.getToken() !== token) return;
    this.setData({ templateId, subscribeHint: configHint });
  },
  async subscribeDeadline() {
    const progress = this.data.progress;
    if (
      this.data.state !== "ready" ||
      this.data.subscribeBusy ||
      this.data.subscribed ||
      !progress ||
      !progress.canSubscribeDeadline ||
      !this.data.templateId
    )
      return;
    const seq = ++requestSeq;
    const token = client.getToken();
    const templateId = this.data.templateId;
    this.setData({ subscribeBusy: true, subscribeHint: "" });
    let allowed;
    try {
      allowed = await requestReminder(templateId);
    } catch {
      if (seq !== requestSeq || client.getToken() !== token) return;
      this.setData({
        subscribeBusy: false,
        subscribeHint: "微信订阅弹窗未完成，本次未登记；站内通知仍可使用。",
      });
      return;
    }
    if (seq !== requestSeq || client.getToken() !== token) return;
    if (!allowed) {
      this.setData({
        subscribeBusy: false,
        subscribeHint: "未允许本次截止提醒，本次未登记；站内通知仍可使用。",
      });
      return;
    }
    try {
      const result = await updateSubscription(client, true, {
        assignmentId: progress.assignmentId,
        epoch: progress.epoch,
        templateId,
      });
      if (seq !== requestSeq || client.getToken() !== token) return;
      if (result.allowed) {
        this.setData({
          subscribeBusy: false,
          subscribed: true,
          subscribeHint:
            "已登记本次截止提醒。实际送达以微信平台为准；任务改期或重开后需重新订阅。",
        });
      } else {
        this.setData({
          subscribeBusy: false,
          subscribeHint: "提醒未登记，请稍后重试；站内通知仍可使用。",
        });
      }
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
          progress: null,
          templateId: "",
          subscribed: false,
          subscribeBusy: false,
          subscribeHint: "",
          errorText: "",
        });
        return;
      }
      if (error instanceof ApiError && error.code === "FORBIDDEN") {
        this.setData({
          state: "failed",
          progress: null,
          templateId: "",
          subscribed: false,
          subscribeBusy: false,
          subscribeHint: "",
          errorText: "当前账号已无权访问这份任务，已清除本地详情。",
        });
        return;
      }
      if (error instanceof ApiError && error.code === "VERSION_CONFLICT") {
        await this.load();
        if (client.getToken() !== token) return;
        this.setData({
          subscribeHint: "任务或订阅配置已更新，请确认后重新订阅。",
        });
        return;
      }
      this.setData({
        subscribeBusy: false,
        subscribeHint: "提醒登记失败，请稍后重试；站内通知仍可使用。",
      });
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
  },
  openAssignments() {
    wx.navigateTo({ url: "/pages/assignments/index" });
  },
  openHome() {
    wx.reLaunch?.({ url: "/pages/index/index" });
  },
});
