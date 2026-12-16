import { env, identityText } from "../../services/env";

Page({
  data: {
    envLabel: env.label,
    identity: identityText(),
  },
  openAssignments() {
    wx.navigateTo({ url: "/pages/assignments/index" });
  },
});
