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

export function preparePrivateShare(activityId: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!activityId || !wx.updateShareMenu)
      return reject(new ApiError("PROVIDER_UNAVAILABLE"));
    wx.updateShareMenu({
      withShareTicket: true,
      isPrivateMessage: true,
      activityId,
      success: () => resolve(),
      fail: () => reject(new ApiError("PROVIDER_UNAVAILABLE")),
    });
  });
}

export function clearPrivateShare(): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!wx.updateShareMenu)
      return reject(new ApiError("PROVIDER_UNAVAILABLE"));
    try {
      wx.updateShareMenu({
        withShareTicket: false,
        isPrivateMessage: false,
        success: () => resolve(),
        fail: () => reject(new ApiError("PROVIDER_UNAVAILABLE")),
      });
    } catch {
      reject(new ApiError("PROVIDER_UNAVAILABLE"));
    }
  });
}

export function requestReminder(template: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    if (!template || !wx.requestSubscribeMessage)
      return reject(new ApiError("PROVIDER_UNAVAILABLE"));
    wx.requestSubscribeMessage({
      tmplIds: [template],
      success: (result) => {
        const choice = result[template];
        if (
          choice === "accept" ||
          choice === "reject" ||
          choice === "ban" ||
          choice === "filter"
        ) {
          resolve(choice === "accept");
          return;
        }
        reject(new ApiError("UNKNOWN"));
      },
      fail: () => reject(new ApiError("PROVIDER_UNAVAILABLE")),
    });
  });
}
