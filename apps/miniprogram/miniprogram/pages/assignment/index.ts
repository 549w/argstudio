import { openAssignment } from "../../services/api";
import { client } from "../../services/env";
import {
  describeError,
  describeProgress,
  type ProgressView,
} from "../../services/view";

Page({
  data: {
    id: "",
    state: "loading" as "loading" | "ready" | "failed",
    progress: null as ProgressView | null,
    errorText: "",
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
    if (this.data.id) void this.load();
  },
  async load() {
    this.setData({ state: "loading", errorText: "" });
    try {
      const progress = describeProgress(
        await openAssignment(client, this.data.id),
      );
      this.setData({ progress, state: "ready" });
    } catch (error) {
      this.setData({ state: "failed", errorText: describeError(error) });
    }
  },
  openAssignments() {
    wx.navigateTo({ url: "/pages/assignments/index" });
  },
});
