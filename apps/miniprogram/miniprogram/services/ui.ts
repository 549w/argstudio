export function showToast(title: string): void {
  if (typeof wx !== "undefined" && typeof wx.showToast === "function") {
    wx.showToast({ title, icon: "none" });
  }
}

export function confirmModal(options: {
  title: string;
  content: string;
  confirmText: string;
  cancelText?: string;
}): Promise<boolean> {
  return new Promise((resolve) => {
    if (typeof wx === "undefined" || typeof wx.showModal !== "function") {
      resolve(true);
      return;
    }
    wx.showModal({
      title: options.title,
      content: options.content,
      confirmText: options.confirmText,
      cancelText: options.cancelText ?? "取消",
      success: (result) => resolve(Boolean(result.confirm)),
      fail: () => resolve(false),
    });
  });
}

export function switchToTab(url: string): void {
  if (typeof wx.switchTab === "function") wx.switchTab({ url });
  else wx.reLaunch?.({ url });
}

export function navigateToPage(url: string): void {
  wx.navigateTo({ url });
}

export function setNavigationTitle(title: string): void {
  wx.setNavigationBarTitle?.({ title });
}

export function setUnreadBadge(count: number): void {
  if (typeof wx === "undefined") return;
  try {
    if (count > 0) {
      wx.setTabBarBadge?.({
        index: 1,
        text: count > 99 ? "99+" : String(count),
      });
    } else {
      wx.removeTabBarBadge?.({ index: 1 });
    }
  } catch {
    // The tab bar may not exist in isolated test hosts.
  }
}
