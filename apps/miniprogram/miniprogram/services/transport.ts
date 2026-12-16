export interface RawRequest {
  method: "GET" | "POST";
  url: string;
  token: string | null;
  body?: unknown;
}

export interface RawResponse {
  status: number;
  body: unknown;
}

export type Transport = (req: RawRequest) => Promise<RawResponse>;

export const wxTransport: Transport = (req) =>
  new Promise((resolve, reject) => {
    wx.request({
      url: req.url,
      method: req.method,
      data: req.body === undefined ? undefined : JSON.stringify(req.body),
      timeout: 10_000,
      header: {
        "Content-Type": "application/json",
        ...(req.token ? { Authorization: "Bearer " + req.token } : {}),
      },
      success: (res) => resolve({ status: res.statusCode, body: res.data }),
      fail: reject,
    });
  });
