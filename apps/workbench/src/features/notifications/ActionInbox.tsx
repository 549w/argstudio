import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ApiError, workbenchApi, type ApiResult } from "../../api";

type Confirmation = ApiResult<"pendingConfirmations">[number];

export type ActionInboxProps = {
  token: string;
  onUnauthorized: (failure: ApiError) => void;
};

export type ActionInboxHandle = {
  refresh: () => Promise<void>;
  readonly confirmations: unknown[];
  readonly loading: boolean;
  readonly message: string;
};

function useSyncedState<T>(initial: T) {
  const [value, setValueState] = useState(initial);
  const ref = useRef(initial);
  const setValue = useCallback((next: T | ((previous: T) => T)) => {
    const resolved =
      typeof next === "function"
        ? (next as (previous: T) => T)(ref.current)
        : next;
    ref.current = resolved;
    setValueState(resolved);
  }, []);
  return [value, ref, setValue] as const;
}

function errorText(failure: unknown) {
  if (failure instanceof ApiError) return failure.message;
  return failure instanceof Error ? failure.message : "操作失败，请稍后重试";
}

function summaryLines(summary: unknown): string[] {
  if (!summary || typeof summary !== "object") return [];
  const lines: string[] = [];
  const heading = (summary as Record<string, unknown>).heading;
  if (typeof heading === "string" && heading.trim()) lines.push(heading);
  const list = (summary as Record<string, unknown>).lines;
  if (Array.isArray(list))
    for (const line of list)
      if (typeof line === "string" && line.trim()) lines.push(line);
  return lines;
}

function summaryHeading(summary: unknown) {
  if (summary && typeof summary === "object") {
    const heading = (summary as Record<string, unknown>).heading;
    if (typeof heading === "string" && heading.trim()) return heading;
  }
  return "待确认操作";
}

export const ActionInbox = forwardRef<ActionInboxHandle, ActionInboxProps>(
  function ActionInbox({ token, onUnauthorized }, ref): ReactNode {
    const [confirmations, confirmationsRef, setConfirmations] =
      useSyncedState<Confirmation[]>([]);
    const [loading, loadingRef, setLoading] = useSyncedState(false);
    const [message, messageRef, setMessage] = useSyncedState("");
    const [deciding, decidingRef, setDeciding] = useSyncedState("");
    const aliveRef = useRef(true);
    const tokenRef = useRef(token);
    const onUnauthorizedRef = useRef(onUnauthorized);
    tokenRef.current = token;
    onUnauthorizedRef.current = onUnauthorized;

    useEffect(() => {
      aliveRef.current = true;
      return () => {
        aliveRef.current = false;
      };
    }, []);

    const loadConfirmations = useCallback(async () => {
      const api = workbenchApi(tokenRef.current);
      try {
        const rows = await api.pendingConfirmations();
        if (!aliveRef.current) return;
        setConfirmations(rows);
      } catch (failure) {
        if (!aliveRef.current) return;
        if (failure instanceof ApiError && failure.status === 401)
          onUnauthorizedRef.current(failure);
        else setMessage("暂时无法读取授权操作，请重试");
      }
    }, [setConfirmations, setMessage]);

    const refresh = useCallback(async () => {
      if (loadingRef.current) return;
      setLoading(true);
      setMessage("");
      try {
        await loadConfirmations();
      } finally {
        setLoading(false);
      }
    }, [loadConfirmations, loadingRef, setLoading, setMessage]);

    const decideConfirmation = useCallback(
      async (id: string, decision: "approve" | "deny") => {
        if (decidingRef.current) return;
        setDeciding(id);
        setMessage("");
        try {
          const result = await workbenchApi(
            tokenRef.current,
          ).decideConfirmation(id, { decision });
          await loadConfirmations();
          if (!aliveRef.current) return;
          setMessage(
            decision === "deny"
              ? "已拒绝该操作"
              : result.status === "applied"
                ? "已确认并执行该操作"
                : "已确认该操作",
          );
        } catch (failure) {
          if (failure instanceof ApiError && failure.status === 401) {
            onUnauthorizedRef.current(failure);
            return;
          }
          if (!aliveRef.current) return;
          setMessage(
            failure instanceof ApiError && failure.status === 409
              ? "操作内容或权限已发生变化，请刷新后让应用重新发起确认。"
              : failure instanceof ApiError && failure.status === 403
                ? "关联授权已撤销或当前无权执行该操作。"
                : errorText(failure),
          );
          await loadConfirmations();
        } finally {
          setDeciding("");
        }
      },
      [decidingRef, loadConfirmations, setDeciding, setMessage],
    );

    useImperativeHandle(
      ref,
      () => ({
        refresh,
        get confirmations() {
          return confirmationsRef.current;
        },
        get loading() {
          return loadingRef.current;
        },
        get message() {
          return messageRef.current;
        },
      }),
      [confirmationsRef, loadingRef, messageRef, refresh],
    );

    useEffect(() => {
      aliveRef.current = true;
      void refresh();
      return () => {
        aliveRef.current = false;
      };
    }, [token, refresh]);

    return (
      <>
        {confirmations.length ? (
          <section
            className="inset stack"
            aria-label="待确认的操作"
          >
            <h2 className="section-title">待确认的操作</h2>
            {confirmations.map((item) => (
              <article key={item.id} className="confirm-card">
                <h3>{summaryHeading(item.summary)}</h3>
                <ul className="confirm-lines">
                  {summaryLines(item.summary).map((line, index) => (
                    <li key={index}>{line}</li>
                  ))}
                </ul>
                <p className="muted small">
                  来自应用：{item.clientName || summaryHeading(item.summary)}
                </p>
                <p className="muted small">
                  有效期至 {new Date(item.expiresAt).toLocaleString()}
                </p>
                <div className="confirm-actions">
                  <button
                    type="button"
                    className="primary btn-sm"
                    disabled={Boolean(deciding)}
                    onClick={() =>
                      void decideConfirmation(item.id, "approve")
                    }
                  >
                    确认执行
                  </button>
                  <button
                    type="button"
                    className="quiet btn-sm"
                    disabled={Boolean(deciding)}
                    onClick={() => void decideConfirmation(item.id, "deny")}
                  >
                    拒绝
                  </button>
                </div>
              </article>
            ))}
          </section>
        ) : null}
        {message ? <p role="status">{message}</p> : null}
      </>
    );
  },
);
