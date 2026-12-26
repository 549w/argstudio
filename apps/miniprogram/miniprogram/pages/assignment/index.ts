Page({
  onLoad(query: Record<string, string | undefined>) {
    const id = typeof query.id === "string" ? query.id : "";
    if (id && typeof wx.redirectTo === "function") {
      wx.redirectTo({
        url: "/pages/task/index?assignment=" + encodeURIComponent(id),
      });
      return;
    }
    if (typeof wx.switchTab === "function") {
      wx.switchTab({ url: "/pages/index/index" });
    } else {
      wx.reLaunch?.({ url: "/pages/index/index" });
    }
  },
});
export {};
