import {
  listNotifications,
  markNoticeRead,
  openNotice,
} from "../../services/api";
import { client } from "../../services/env";
import {
  describeError,
  describeNotice,
  describeNoticeError,
  isNoticeGone,
  type NoticeView,
} from "../../services/view";

let requestSeq = 0;

Page({
  data: {
    state: "loading" as "loading" | "ready" | "failed",
    items: [] as NoticeView[],
    openError: "",
    errorText: "",
  },
  onShow() {
    void this.load();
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
    const seq = ++requestSeq;
    const token = client.getToken();
    this.setData({ openError: "" });
    let notice;
    try {
      notice = await openNotice(client, id);
    } catch (error) {
      if (seq !== requestSeq || client.getToken() !== token) return;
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
