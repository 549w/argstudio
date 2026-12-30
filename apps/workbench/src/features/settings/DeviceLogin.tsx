import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ApiError,
  workbenchApi,
  type ApiBody,
  type ApiResult,
} from "../../api";
import "../../styles/components/DeviceLogin.css";

type Session = Extract<
  ApiResult<"pollDeviceLogin">,
  { status: "approved" }
>["session"];

export type DeviceLoginProps = {
  client: ApiBody<"startDeviceLogin">["client"];
  busy: boolean;
  connect: (session: Session) => Promise<boolean>;
};

export function DeviceLogin({
  client,
  busy,
  connect,
}: DeviceLoginProps): ReactNode {
  const api = useMemo(() => workbenchApi(""), []);
  const [request, setRequestState] = useState<{
    expiresAt: string;
    image: string;
  }>();
  const [starting, setStarting] = useState(false);
  const [message, setMessage] = useState("");
  const requestRef = useRef<{ expiresAt: string; image: string } | undefined>(
    undefined,
  );
  const credentialsRef = useRef<ApiBody<"pollDeviceLogin"> | undefined>(
    undefined,
  );
  const startingRef = useRef(false);
  const generationRef = useRef(0);
  const startSeqRef = useRef(0);
  const timerRef = useRef<number | undefined>(undefined);
  const aliveRef = useRef(true);
  const clientRef = useRef(client);
  const connectRef = useRef(connect);
  clientRef.current = client;
  connectRef.current = connect;

  function setRequest(value: { expiresAt: string; image: string } | undefined) {
    requestRef.current = value;
    setRequestState(value);
  }

  function clear() {
    if (timerRef.current !== undefined) {
      window.clearTimeout(timerRef.current);
      timerRef.current = undefined;
    }
    const previous = credentialsRef.current;
    credentialsRef.current = undefined;
    setRequest(undefined);
    generationRef.current += 1;
    return previous;
  }

  function later(current: number) {
    if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = undefined;
      void poll(current);
    }, 1250);
  }

  async function poll(current: number) {
    const proof = credentialsRef.current;
    if (!proof || current !== generationRef.current) return;
    const active = requestRef.current;
    if (active && Date.now() >= Date.parse(active.expiresAt)) {
      clear();
      if (aliveRef.current) setMessage("登录小程序码已过期，请重新获取。");
      return;
    }
    try {
      const result = await api.pollDeviceLogin(proof);
      if (current !== generationRef.current) {
        if (result.status === "approved")
          void workbenchApi(result.session.token)
            .logout()
            .catch(() => {});
        return;
      }
      if (result.status === "pending") {
        later(current);
        return;
      }
      clear();
      const connected = await connectRef.current(result.session);
      if (!connected) {
        void workbenchApi(result.session.token)
          .logout()
          .catch(() => {});
        if (aliveRef.current)
          setMessage("本次登录未完成，请重新获取小程序码。");
      }
    } catch (error) {
      if (current !== generationRef.current) return;
      clear();
      if (!aliveRef.current) return;
      setMessage(
        error instanceof ApiError && error.status === 410
          ? "登录请求已结束或已取消，请重新获取小程序码。"
          : error instanceof ApiError && error.status === 503
            ? "微信登录暂不可用，请稍后重试。"
            : "登录结果未确认，请重新获取小程序码。",
      );
    }
  }

  async function beginStart() {
    const current = ++generationRef.current;
    const startSeq = ++startSeqRef.current;
    startingRef.current = true;
    setStarting(true);
    setMessage("");
    try {
      const value = await api.startDeviceLogin(clientRef.current);
      const proof = { requestId: value.requestId, pollToken: value.pollToken };
      if (current !== generationRef.current) {
        void api.cancelDeviceLogin(proof).catch(() => {});
        return;
      }
      credentialsRef.current = proof;
      if (!value.qrImage.startsWith("data:image/")) {
        clear();
        void api.cancelDeviceLogin(proof).catch(() => {});
        if (aliveRef.current) setMessage("登录小程序码生成失败，请重新获取。");
        return;
      }
      setRequest({
        expiresAt: value.expiresAt,
        image: value.qrImage,
      });
      later(current);
    } catch (error) {
      if (current !== generationRef.current) return;
      const previous = clear();
      if (previous) void api.cancelDeviceLogin(previous).catch(() => {});
      if (!aliveRef.current) return;
      setMessage(
        error instanceof ApiError && error.status === 503
          ? "微信登录暂不可用，请稍后重试。"
          : "无法获取登录小程序码，请稍后重试。",
      );
    } finally {
      if (startSeq === startSeqRef.current) {
        startingRef.current = false;
        setStarting(false);
      }
    }
  }

  async function start() {
    if (startingRef.current || credentialsRef.current) return;
    await beginStart();
  }

  useEffect(() => {
    aliveRef.current = true;
    void beginStart();
    return () => {
      aliveRef.current = false;
      const previous = clear();
      if (previous) void api.cancelDeviceLogin(previous).catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="stack login-center">
      {request ? (
        <div className="stack login-center">
          <img
            src={request.image}
            width={218}
            height={218}
            alt="ARG 登录小程序码"
          />
          <p className="login-scan-hint">请使用微信扫码并在手机上确认登录</p>
        </div>
      ) : (
        <div className="login-placeholder" role="status">
          {starting || busy ? "正在获取登录小程序码…" : "正在准备登录…"}
        </div>
      )}
      {message ? <p role="status">{message}</p> : null}
      {!request && !starting && message ? (
        <button
          type="button"
          className="quiet btn-sm"
          disabled={busy}
          onClick={() => void start()}
        >
          重新获取小程序码
        </button>
      ) : null}
    </div>
  );
}
