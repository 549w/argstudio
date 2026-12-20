import { openAssignment } from "../../services/api";
import { client } from "../../services/env";
import {
  describeError,
  describeProgress,
  type ProgressView,
} from "../../services/view";

let requestSeq = 0;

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
    if (!this.data.id) return;
    const seq = ++requestSeq;
    const token = client.getToken();
    this.setData({ state: "loading", errorText: "", progress: null });
    try {
      const workspace = await openAssignment(client, this.data.id);
      if (seq !== requestSeq || client.getToken() !== token) return;
      this.setData({ progress: describeProgress(workspace), state: "ready" });
    } catch (error) {
      if (seq !== requestSeq || client.getToken() !== token) return;
      this.setData({ state: "failed", errorText: describeError(error) });
    }
  },
  openAssignments() {
    wx.navigateTo({ url: "/pages/assignments/index" });
  },
});
