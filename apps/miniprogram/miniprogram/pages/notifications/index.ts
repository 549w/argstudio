import { listNotifications, markNoticeRead } from "../../services/api";
import { client } from "../../services/env";
import {
  describeError,
  describeNotice,
  type NoticeView,
} from "../../services/view";

Page({
  data: {
    state: "loading" as "loading" | "ready" | "failed",
    items: [] as NoticeView[],
    errorText: "",
  },
  onShow() {
    void this.load();
  },
  async load() {
    this.setData({ state: "loading", errorText: "" });
    try {
      const items = (await listNotifications(client)).map(describeNotice);
      this.setData({ items, state: "ready" });
    } catch (error) {
      this.setData({ state: "failed", errorText: describeError(error) });
    }
  },
  async onPullDownRefresh() {
    await this.load();
    wx.stopPullDownRefresh();
  },
  async open(event: WechatMiniprogram.BaseEvent) {
    const id = event.currentTarget.dataset.id;
    if (typeof id !== "string" || this.data.state !== "ready") return;
    const notice = this.data.items.find((item) => item.id === id);
    if (!notice) return;
    if (!notice.read) {
      try {
        await markNoticeRead(client, id);
      } catch (error) {
        this.setData({ state: "failed", errorText: describeError(error) });
        return;
      }
    }
    wx.navigateTo({
      url: notice.assignmentId
        ? "/pages/assignment/index?id=" +
          encodeURIComponent(notice.assignmentId)
        : "/pages/assignments/index",
    });
  },
});
