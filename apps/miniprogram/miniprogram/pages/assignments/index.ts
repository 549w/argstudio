import { listAssignments } from "../../services/api";
import { client } from "../../services/env";
import {
  describeAssignmentItem,
  describeError,
  type AssignmentItemView,
} from "../../services/view";

Page({
  data: {
    state: "loading" as "loading" | "ready" | "failed",
    items: [] as AssignmentItemView[],
    errorText: "",
  },
  onShow() {
    void this.load();
  },
  async load() {
    this.setData({ state: "loading", errorText: "" });
    try {
      const items = (await listAssignments(client)).map(describeAssignmentItem);
      this.setData({ items, state: "ready" });
    } catch (error) {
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
      wx.navigateTo({ url: "/pages/assignment/index?id=" + id });
    }
  },
});
