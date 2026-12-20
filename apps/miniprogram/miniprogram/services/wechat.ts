import { ApiError } from "./client";

// The server must validate the encrypted activity against the original invitation.
export async function privateProof(id: string): Promise<string | undefined> {
  const entry = wx.getEnterOptionsSync?.();
  if (
    !entry?.shareTicket ||
    entry.path !== "pages/invitation/index" ||
    entry.query?.id !== id
  )
    return undefined;
  const unavailable = new ApiError("PROVIDER_UNAVAILABLE");
  if (!wx.authPrivateMessage) throw unavailable;
  return new Promise((resolve, reject) => {
    wx.authPrivateMessage({
      shareTicket: entry.shareTicket!,
      success({ valid, encryptedData, iv }) {
        if (!valid || !encryptedData || !iv)
          return reject(new ApiError("FORBIDDEN"));
        resolve(JSON.stringify({ encryptedData, iv }));
      },
      fail: () => reject(unavailable),
    });
  });
}

export function requestReminder(template: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    if (!template || !wx.requestSubscribeMessage)
      return reject(new ApiError("PROVIDER_UNAVAILABLE"));
    wx.requestSubscribeMessage({
      tmplIds: [template],
      success: (result) => resolve(result[template] === "accept"),
      fail: reject,
    });
  });
}
