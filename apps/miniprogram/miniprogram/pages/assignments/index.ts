import { listAssignments, listMyTasks } from "../../services/api";
import { loginWithWechat, requiresWechatLogin } from "../../services/auth";
import { client } from "../../services/env";
import { clearToken } from "../../services/session";
import {
  describeAssignmentItem,
  describeError,
  describeLoginError,
  describeManagedTasks,
  describeWaitingTasks,
  type AssignmentItemView,
  type ManagedTaskView,
  type WaitingTaskView,
} from "../../services/view";

let requestSeq = 0;

Page({
  data: {
    state: "loading" as "loading" | "logging" | "ready" | "login" | "failed",
    items: [] as AssignmentItemView[],
    waiting: [] as WaitingTaskView[],
    managed: [] as ManagedTaskView[],
    errorText: "",
  },
  onShow() {
    if (this.data.state !== "logging") void this.load();
  },
  onUnload() {
    requestSeq += 1;
  },
  async load() {
    const seq = ++requestSeq;
    const token = client.getToken();
    this.setData({
      state: "loading",
      errorText: "",
      items: [],
      waiting: [],
      managed: [],
    });
    try {
      const [tasks, assignments] = await Promise.all([
        listMyTasks(client),
        listAssignments(client),
      ]);
      if (seq !== requestSeq || client.getToken() !== token) return;
      this.setData({
        items: assignments.map(describeAssignmentItem),
        waiting: describeWaitingTasks(tasks, assignments),
        managed: describeManagedTasks(tasks),
        state: "ready",
      });
    } catch (error) {
      if (seq !== requestSeq || client.getToken() !== token) return;
      if (requiresWechatLogin(error)) {
        clearToken();
        this.setData({
          state: "login",
          errorText: "",
          items: [],
          waiting: [],
          managed: [],
        });
        return;
      }
      this.setData({
        state: "failed",
        errorText: describeError(error),
        items: [],
        waiting: [],
        managed: [],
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
  openHome() {
    wx.reLaunch?.({ url: "/pages/index/index" });
  },
  async onPullDownRefresh() {
    if (this.data.state === "logging") {
      wx.stopPullDownRefresh();
      return;
    }
    await this.load();
    wx.stopPullDownRefresh();
  },
  open(event: WechatMiniprogram.BaseEvent) {
    const id = event.currentTarget.dataset.id;
    if (typeof id === "string") {
      wx.navigateTo({
        url: "/pages/assignment/index?id=" + encodeURIComponent(id),
      });
    }
  },
  openShare(event: WechatMiniprogram.BaseEvent) {
    const id = event.currentTarget.dataset.id;
    if (typeof id === "string") {
      wx.navigateTo({
        url: "/pages/share/index?task=" + encodeURIComponent(id),
      });
    }
  },
});
