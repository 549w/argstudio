import { decideDeviceLogin, inspectDeviceLogin } from "../../services/api";
import { loginWithWechat, requiresWechatLogin } from "../../services/auth";
import { ApiError } from "../../services/client";
import { client } from "../../services/env";
import { clearToken } from "../../services/session";
import { switchToTab } from "../../services/ui";
import {
  describeDeviceError,
  describeLoginError,
  deviceClientText,
  formatDateTime,
} from "../../services/view";

type State =
  "loading" | "logging" | "ready" | "deciding" | "login" | "done" | "failed";

function readRequestId(query: Record<string, string | undefined>) {
  const raw = query.scene || query.requestId || query.id;
  if (typeof raw !== "string" || !raw) return "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

let requestSeq = 0;

Page({
  data: {
    requestId: "",
    state: "loading" as State,
    clientText: "",
    code: "",
    expiresAt: "",
    decision: "" as "" | "approve" | "reject",
    errorText: "",
    failedTitle: "无法打开电脑登录确认",
    failedHint: "",
    canRetry: true,
  },
  onLoad(query: Record<string, string | undefined>) {
    const requestId = readRequestId(query);
    if (!requestId) {
      this.setData({
        state: "failed",
        failedTitle: "无法打开电脑登录确认",
        errorText: "链接不完整，请用微信重新扫描电脑上的小程序码。",
        canRetry: false,
      });
      return;
    }
    wx.hideShareMenu?.({});
    this.setData({ requestId });
  },
  onShow() {
    const busy =
      this.data.state === "deciding" || this.data.state === "logging";
    if (!this.data.requestId || busy || this.data.state === "done") return;
    if (this.data.state === "login" && !client.getToken()) return;
    void this.load(this.data.state === "ready");
  },
  onUnload() {
    requestSeq += 1;
  },
  enterLogin() {
    requestSeq += 1;
    clearToken();
    this.setData({
      state: "login",
      clientText: "",
      code: "",
      expiresAt: "",
      decision: "",
      errorText: "",
      canRetry: true,
    });
  },
  setFailed(title: string, text: string, hint: string, canRetry: boolean) {
    this.setData({
      state: "failed",
      failedTitle: title,
      errorText: text,
      failedHint: hint,
      canRetry,
      clientText: "",
      code: "",
      expiresAt: "",
      decision: "",
    });
  },
  async load(silent = false) {
    const requestId = this.data.requestId;
    if (!requestId) return;
    const token = client.getToken();
    if (!token) {
      this.enterLogin();
      return;
    }
    const seq = ++requestSeq;
    if (!silent) {
      this.setData({
        state: "loading",
        failedTitle: "无法打开电脑登录确认",
        errorText: "",
        failedHint: "",
        canRetry: true,
        clientText: "",
        code: "",
        expiresAt: "",
        decision: "",
      });
    }
    try {
      const request = await inspectDeviceLogin(client, requestId);
      if (seq !== requestSeq || client.getToken() !== token) return;
      this.setData({
        state: "ready",
        clientText: deviceClientText(request.client),
        code: request.code,
        expiresAt: formatDateTime(request.expiresAt),
        errorText: "",
        failedHint: "",
      });
    } catch (error) {
      if (seq !== requestSeq || client.getToken() !== token) return;
      if (requiresWechatLogin(error)) {
        this.enterLogin();
        return;
      }
      const expired = error instanceof ApiError && error.code === "UNAVAILABLE";
      const forbidden = error instanceof ApiError && error.code === "FORBIDDEN";
      this.setFailed(
        expired ? "电脑登录请求已失效" : "无法确认电脑登录",
        describeDeviceError(error),
        expired ? "请在电脑上重新发起登录，然后再用微信扫码确认。" : "",
        !expired && !forbidden,
      );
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
      this.setData({
        state: "login",
        errorText: describeLoginError(error),
      });
      return;
    }
    if (seq !== requestSeq) return;
    await this.load();
  },
  approve() {
    void this.decide("approve");
  },
  reject() {
    void this.decide("reject");
  },
  async decide(decision: "approve" | "reject") {
    if (this.data.state !== "ready") return;
    const requestId = this.data.requestId;
    if (!requestId) return;
    const seq = ++requestSeq;
    const token = client.getToken();
    this.setData({
      state: "deciding",
      decision,
      errorText: "",
      canRetry: true,
    });
    try {
      await decideDeviceLogin(client, requestId, decision);
      if (seq !== requestSeq || client.getToken() !== token) return;
      this.setData({ state: "done", decision });
    } catch (error) {
      if (seq !== requestSeq || client.getToken() !== token) return;
      if (requiresWechatLogin(error)) {
        this.enterLogin();
        return;
      }
      if (
        error instanceof ApiError &&
        (error.code === "UNAVAILABLE" || error.code === "FORBIDDEN")
      ) {
        this.setFailed(
          error.code === "UNAVAILABLE"
            ? "电脑登录请求已失效"
            : "无法确认电脑登录",
          describeDeviceError(error),
          error.code === "UNAVAILABLE"
            ? "请在电脑上重新发起登录，然后再用微信扫码确认。"
            : "",
          false,
        );
        return;
      }
      this.setData({
        state: "ready",
        decision: "",
        errorText: describeDeviceError(error),
      });
    }
  },
  openTasks() {
    switchToTab("/pages/index/index");
  },
  retry() {
    void this.load();
  },
});
