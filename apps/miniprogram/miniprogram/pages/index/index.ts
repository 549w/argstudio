import { currentUser } from "../../services/api";
import { client, env } from "../../services/env";
import { describeError, identityText } from "../../services/view";

Page({
  data: {
    envLabel: env.label,
    identity: "正在读取身份…",
    identityFailed: false,
  },
  onShow() {
    void this.loadIdentity();
  },
  async loadIdentity() {
    try {
      const identity = await currentUser(client);
      this.setData({
        identity: identityText(identity, env.mockToken !== null),
        identityFailed: false,
      });
    } catch (error) {
      this.setData({ identity: describeError(error), identityFailed: true });
    }
  },
  retryIdentity() {
    this.setData({ identity: "正在读取身份…", identityFailed: false });
    void this.loadIdentity();
  },
  openAssignments() {
    wx.navigateTo({ url: "/pages/assignments/index" });
  },
});
