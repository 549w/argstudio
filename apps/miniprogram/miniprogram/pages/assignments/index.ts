import { listAssignments, listMyTasks } from "../../services/api";
import { client } from "../../services/env";
import {
  describeAssignmentItem,
  describeError,
  describeWaitingTasks,
  type AssignmentItemView,
  type WaitingTaskView,
} from "../../services/view";

let requestSeq = 0;

Page({
  data: {
    state: "loading" as "loading" | "ready" | "failed",
    items: [] as AssignmentItemView[],
    waiting: [] as WaitingTaskView[],
    errorText: "",
  },
  onShow() {
    void this.load();
  },
  async load() {
    const seq = ++requestSeq;
    const token = client.getToken();
    this.setData({ state: "loading", errorText: "", items: [], waiting: [] });
    try {
      const [tasks, assignments] = await Promise.all([
        listMyTasks(client),
        listAssignments(client),
      ]);
      if (seq !== requestSeq || client.getToken() !== token) return;
      this.setData({
        items: assignments.map(describeAssignmentItem),
        waiting: describeWaitingTasks(tasks, assignments),
        state: "ready",
      });
    } catch (error) {
      if (seq !== requestSeq || client.getToken() !== token) return;
      this.setData({ state: "failed", errorText: describeError(error) });
    }
  },
  async onPullDownRefresh() {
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
});
