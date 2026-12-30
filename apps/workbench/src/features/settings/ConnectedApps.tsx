import { useEffect, useRef, useState, type ReactNode } from "react";
import { ApiError, workbenchApi, type ApiResult } from "../../api";

export type ConnectedAppsProps = {
  token: string;
  onUnauthorized: (failure: ApiError) => void;
};

const scopeText: Record<string, string> = {
  "arg:read": "读取获准访问的文书、版本、任务进度与学情",
  "arg:write":
    "编辑获准文书、创建个人文书，并提交需在 ARG 中确认的邀请、发布、删除与教学设置",
};

function errorText(failure: unknown) {
  if (failure instanceof ApiError) return failure.message;
  return failure instanceof Error ? failure.message : "操作失败，请稍后重试";
}

export function ConnectedApps({
  token,
  onUnauthorized,
}: ConnectedAppsProps): ReactNode {
  const [message, setMessage] = useState("");
  const [connections, setConnections] = useState<ApiResult<"connectedApps">>(
    [],
  );
  const [revokeTarget, setRevokeTarget] = useState("");
  const [deciding, setDecidingState] = useState("");
  const decidingRef = useRef("");
  const aliveRef = useRef(true);
  const onUnauthorizedRef = useRef(onUnauthorized);
  onUnauthorizedRef.current = onUnauthorized;

  function setDeciding(value: string) {
    decidingRef.current = value;
    setDecidingState(value);
  }

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  async function loadConnections(api = workbenchApi(token)) {
    try {
      const rows = await api.connectedApps();
      if (aliveRef.current) setConnections(rows);
    } catch (failure) {
      if (!aliveRef.current) return;
      if (failure instanceof ApiError && failure.status === 401)
        onUnauthorizedRef.current(failure);
      else setMessage("暂时无法读取授权操作，请重试");
    }
  }

  useEffect(() => {
    let cancelled = false;
    const api = workbenchApi(token);
    void api
      .connectedApps()
      .then((rows) => {
        if (!cancelled) setConnections(rows);
      })
      .catch((failure: unknown) => {
        if (cancelled) return;
        if (failure instanceof ApiError && failure.status === 401)
          onUnauthorizedRef.current(failure);
        else setMessage("暂时无法读取授权操作，请重试");
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  async function revokeConnection(id: string) {
    if (decidingRef.current) return;
    setDeciding(id);
    setMessage("");
    const api = workbenchApi(token);
    try {
      await api.revokeConnection(id);
      if (!aliveRef.current) return;
      setRevokeTarget("");
      await loadConnections(api);
      if (aliveRef.current) setMessage("已撤销该应用的访问权限");
    } catch (failure) {
      if (!aliveRef.current) return;
      if (failure instanceof ApiError && failure.status === 401)
        onUnauthorizedRef.current(failure);
      else setMessage(errorText(failure));
    } finally {
      setDeciding("");
    }
  }

  return (
    <section className="stack">
      <h2 className="section-title">已连接的应用</h2>
      <p className="muted small">
        通过 MCP 授权的外部助手可以在你允许的范围内使用
        ARG。涉及邀请、删除或发布的请求，请到「通知」确认。
      </p>
      {!connections.length && !message ? (
        <p className="muted">尚未授权任何应用</p>
      ) : null}
      {connections.map((connection) => (
        <article key={connection.id} className="connection-card">
          <div className="connection-main">
            <strong>{connection.clientName}</strong>
            <small className="muted">
              {connection.scopes
                .map((scope) => scopeText[scope] ?? scope)
                .join("；")}
            </small>
            <small className="muted">
              连接于 {new Date(connection.createdAt).toLocaleString()}
            </small>
          </div>
          {revokeTarget === connection.id ? (
            <div className="confirm-actions">
              <p>
                撤销后，此应用将无法继续访问，未确认的请求也会失效。已完成的修改会保留。
              </p>
              <button
                type="button"
                className="quiet btn-sm text-danger"
                disabled={Boolean(deciding)}
                onClick={() => void revokeConnection(connection.id)}
              >
                确认撤销
              </button>
              <button
                type="button"
                className="quiet btn-sm"
                disabled={Boolean(deciding)}
                onClick={() => setRevokeTarget("")}
              >
                取消
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="quiet btn-sm text-danger"
              onClick={() => setRevokeTarget(connection.id)}
            >
              撤销
            </button>
          )}
        </article>
      ))}
      {message ? <p role="status">{message}</p> : null}
    </section>
  );
}
