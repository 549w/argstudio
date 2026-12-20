const TOKEN_KEY = "arg.session.token";

export function getToken(): string | null {
  const token = wx.getStorageSync(TOKEN_KEY);
  return typeof token === "string" && token ? token : null;
}

export function setToken(token: string): void {
  wx.setStorageSync(TOKEN_KEY, token);
}

export function clearToken(): void {
  wx.removeStorageSync(TOKEN_KEY);
}
