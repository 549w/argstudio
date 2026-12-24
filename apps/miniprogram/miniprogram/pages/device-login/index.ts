import { decideDeviceLogin, inspectDeviceLogin } from "../../services/api";
import { loginWithWechat } from "../../services/auth";
import { ApiError } from "../../services/client";
import { client, env } from "../../services/env";
import { clearToken } from "../../services/session";
import {
  describeDeviceError,
  describeLoginError,
  deviceClientText,
  formatTime,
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
    canRetry: true,
  },
  onLoad(query: Record<string, string | undefined>) {
    const requestId = readRequestId(query);
    if (!requestId) {
      this.setData({
        state: "failed",
        failedTitle: "无法打开电脑登录确认",
        errorText: "链接不完整，缺少电脑登录请求标识。",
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
    if (this.data.requestId && !busy && this.data.state !== "done")
      void this.load();
  },
  onUnload() {
    requestSeq += 1;
  },
  resetDevice() {
    this.setData({
      clientText: "",
      code: "",
      expiresAt: "",
      decision: "",
      errorText: "",
    });
  },
  async load() {
    const requestId = this.data.requestId;
    if (!requestId) return;
    const seq = ++requestSeq;
    const token = client.getToken();
    this.setData({
      state: "loading",
      failedTitle: "无法打开电脑登录确认",
      canRetry: true,
      clientText: "",
      code: "",
      expiresAt: "",
      decision: "",
      errorText: "",
    });
    try {
      const request = await inspectDeviceLogin(client, requestId);
      if (seq !== requestSeq || client.getToken() !== token) return;
      this.setData({
        state: "ready",
        clientText: deviceClientText(request.client),
        code: request.code,
        expiresAt: formatTime(request.expiresAt),
        errorText: "",
      });
    } catch (error) {
      if (seq !== requestSeq || client.getToken() !== token) return;
      if (
        error instanceof ApiError &&
        error.code === "UNAUTHENTICATED" &&
        env.mockToken === null
      ) {
        clearToken();
        this.resetDevice();
        this.setData({ state: "login" });
        return;
      }
      const expired = error instanceof ApiError && error.code === "UNAVAILABLE";
      this.setData({
        state: "failed",
        failedTitle: expired ? "电脑登录请求已失效" : "无法确认电脑登录",
        errorText: describeDeviceError(error),
        canRetry:
          !expired &&
          !(error instanceof ApiError && error.code === "FORBIDDEN"),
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
      this.setData({
        state: "failed",
        failedTitle: "微信登录未完成",
        errorText: describeLoginError(error),
        canRetry: false,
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
  openHome() {
    wx.reLaunch?.({ url: "/pages/index/index" });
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
      if (
        error instanceof ApiError &&
        error.code === "UNAUTHENTICATED" &&
        env.mockToken === null
      ) {
        clearToken();
        this.resetDevice();
        this.setData({ state: "login" });
        return;
      }
      if (
        error instanceof ApiError &&
        (error.code === "UNAVAILABLE" || error.code === "FORBIDDEN")
      ) {
        this.resetDevice();
        this.setData({
          state: "failed",
          failedTitle:
            error.code === "UNAVAILABLE"
              ? "电脑登录请求已失效"
              : "无法确认电脑登录",
          errorText: describeDeviceError(error),
          canRetry: error.code !== "UNAVAILABLE",
        });
        return;
      }
      this.setData({
        state: "ready",
        decision: "",
        errorText: describeDeviceError(error),
      });
    }
  },
});
