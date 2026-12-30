import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type ReactNode,
} from "react";
import { notationVersionLabel } from "@arg/annotation-engine";
import { Icon, useModalFocus } from "@arg/ui";
import { ApiError, workbenchApi, type ApiBody, type ApiResult } from "../../api";
import type { LocalEntry } from "../../library";
import DeadlinePicker from "./DeadlinePicker";
import MemberPicker from "./MemberPicker";
import "../../styles/components/TaskCreateDialog.css";

export type TaskCreatePreset = {
  type?: "research" | "teaching";
  title?: string;
  learners?: string[];
  material?: string;
};

export type TaskCreateDialogHandle = {
  selectCreated: (id: string) => void;
};

export type TaskCreateDialogProps = {
  token: string;
  documents: LocalEntry[];
  suspended?: boolean;
  preset?: TaskCreatePreset | null;
  onClose: () => void;
  onCreated: (task: ApiResult<"publishTask">) => void;
  onRefreshed: () => void;
  onUnauthorized: (failure: ApiError) => void;
  onOpenDocument: (id: string) => void;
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

function defaultDeadline() {
  const nextWeek = new Date();
  nextWeek.setDate(nextWeek.getDate() + 7);
  nextWeek.setHours(23, 59, 0, 0);
  return new Date(nextWeek.getTime() - nextWeek.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}

function documentLine(entry: LocalEntry) {
  return `规范 ${notationVersionLabel(entry.document.notation.version)} · ${entry.document.annotations.length} 命题 · ${entry.document.relations.length} 关系`;
}

function TaskCreateFrame({
  onClose,
  children,
}: {
  onClose: () => void;
  children: ReactNode;
}) {
  const panelRef = useRef<HTMLElement | null>(null);
  useModalFocus(panelRef, onClose);
  return (
    <div
      className="dialog-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={panelRef}
        className="dialog dialog-wide stack task-create-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="新建任务"
      >
        {children}
      </section>
    </div>
  );
}

export const TaskCreateDialog = forwardRef<
  TaskCreateDialogHandle,
  TaskCreateDialogProps
>(function TaskCreateDialog(
  {
    token,
    documents,
    suspended,
    preset,
    onClose,
    onCreated,
    onRefreshed,
    onUnauthorized,
    onOpenDocument,
  },
  ref,
): ReactNode {
  const api = useMemo(() => workbenchApi(token), [token]);
  const [type, setType] = useState<"research" | "teaching">(
    preset?.type ?? "research",
  );
  const [title, setTitle] = useState(preset?.title ?? "");
  const [selected, , setSelected] = useSyncedState<string[]>(
    preset?.material ? [preset.material] : [],
  );
  const [deadline, setDeadline] = useState(defaultDeadline);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [workflow, setWorkflow] = useState(false);
  const [feedback, setFeedback] = useState<"live" | "submitted" | "manual">(
    "submitted",
  );

  const [busy, busyRef, setBusy] = useSyncedState(false);
  const [notice, setNotice] = useState("");
  const [unknown, unknownRef, setUnknown] = useSyncedState(false);
  const [previewing, setPreviewing] = useState(false);
  const [createdTask, createdTaskRef, setCreatedTask] = useSyncedState<
    ApiResult<"publishTask"> | null
  >(null);
  const [shareCode, shareCodeRef, setShareCode] = useSyncedState<
    ApiResult<"taskShareCode"> | null
  >(null);
  const [shareBusy, shareBusyRef, setShareBusy] = useSyncedState(false);
  const [shareMessage, setShareMessage] = useState("");
  const [shareError, setShareError] = useState("");
  const [copyFailed, setCopyFailed] = useState(false);
  const [inviteActors, inviteActorsRef, setInviteActors] = useSyncedState<
    string[]
  >([...(preset?.learners ?? [])]);
  const [inviting, invitingRef, setInviting] = useSyncedState(false);
  const [targetedInvitesSent, setTargetedInvitesSent] = useState(false);

  const onCloseRef = useRef(onClose);
  const onCreatedRef = useRef(onCreated);
  const onRefreshedRef = useRef(onRefreshed);
  const onUnauthorizedRef = useRef(onUnauthorized);
  onCloseRef.current = onClose;
  onCreatedRef.current = onCreated;
  onRefreshedRef.current = onRefreshed;
  onUnauthorizedRef.current = onUnauthorized;

  const targetedPreset = Boolean(preset?.learners?.length);

  useEffect(() => {
    if (!preset) return;
    if (preset.type) setType(preset.type);
    if (preset.title !== undefined) setTitle(preset.title);
    const material = preset.material;
    if (material) {
      setSelected((current) =>
        current.includes(material) ? current : [...current, material],
      );
    }
    if (preset.learners?.length) setInviteActors([...preset.learners]);
  }, [preset, setInviteActors, setSelected]);

  const chosen = useMemo(
    () =>
      selected
        .map((id) => documents.find((entry) => entry.id === id))
        .filter((entry): entry is LocalEntry => Boolean(entry)),
    [selected, documents],
  );

  const missingAnnotation =
    type === "teaching" &&
    chosen.some((entry) => entry.document.annotations.length === 0);

  const canCreate =
    Boolean(title.trim()) &&
    chosen.length === selected.length &&
    chosen.every((entry) => Boolean(entry.cloud)) &&
    !missingAnnotation;

  const deadlineIso = (() => {
    if (!deadline) return undefined;
    const date = new Date(deadline);
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
  })();

  function toggleDocument(entry: LocalEntry) {
    setSelected((current) =>
      current.includes(entry.id)
        ? current.filter((id) => id !== entry.id)
        : [...current, entry.id],
    );
  }

  useImperativeHandle(
    ref,
    () => ({
      selectCreated(id: string) {
        setSelected((current) =>
          current.includes(id) ? current : [...current, id],
        );
      },
    }),
    [setSelected],
  );

  function openPreview() {
    if (busyRef.current || unknownRef.current || !canCreate) return;
    setNotice("");
    setPreviewing(true);
  }

  async function publish() {
    if (busyRef.current || unknownRef.current) return;
    if (!canCreate) return;
    setBusy(true);
    setNotice("");
    const iso = deadlineIso;
    if (deadline && !iso) {
      setBusy(false);
      setNotice("请填写有效的截止时间");
      return;
    }
    if (iso && Date.parse(iso) <= Date.now()) {
      setBusy(false);
      setNotice("截止时间需要晚于现在");
      return;
    }
    const body: ApiBody<"publishTask"> = {
      title: title.trim(),
      creatorReviews: true,
      ...(type === "research"
        ? { workflow }
        : { teaching: { feedback, record: true } }),
      ...(iso ? { deadline: iso } : {}),
      materials: chosen.map((entry) => ({
        from: {
          library: entry.cloud!.id,
          version: entry.cloud!.head,
        },
      })),
    };
    try {
      const task = await api.publishTask(body);
      setPreviewing(false);
      setCreatedTask(task);
      setShareCode(null);
      setShareError("");
      setShareMessage("");
      setTargetedInvitesSent(false);
      onCreatedRef.current(task);
      if (!targetedPreset) void loadShareCode(false, task);
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) {
        onUnauthorizedRef.current(failure);
        return;
      }
      if (
        failure instanceof ApiError &&
        failure.status >= 400 &&
        failure.status < 500 &&
        failure.status !== 408
      ) {
        setNotice(failure.message);
        return;
      }
      setUnknown(true);
      onRefreshedRef.current();
      setPreviewing(false);
      setNotice("创建结果未确认。请先刷新任务列表核对，再决定是否继续创建。");
    } finally {
      setBusy(false);
    }
  }

  async function loadShareCode(
    open = false,
    task: ApiResult<"publishTask"> | null = createdTaskRef.current,
  ) {
    if (!task || shareBusyRef.current) return null;
    setShareBusy(true);
    setShareError("");
    setShareMessage("");
    setCopyFailed(false);
    try {
      const result = await api.taskShareCode(task.id, { open });
      const previous = shareCodeRef.current;
      const merged =
        !result.qrImage && previous?.qrImage
          ? { ...result, qrImage: previous.qrImage }
          : result;
      setShareCode(merged);
      return merged;
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) {
        onUnauthorizedRef.current(failure);
        return null;
      }
      if (failure instanceof ApiError && failure.status === 503)
        setShareError(
          open
            ? "暂时无法生成邀请链接，请稍后重试"
            : "小程序分享码暂不可用，请稍后重试",
        );
      else if (failure instanceof ApiError && failure.status === 409)
        setShareError("任务当前已结束或已关闭，无法继续生成分享邀请");
      else if (failure instanceof ApiError && failure.status === 403)
        setShareError("当前账号已无权管理这个任务的邀请");
      else
        setShareError(
          failure instanceof Error ? failure.message : "无法生成分享码",
        );
      return null;
    } finally {
      setShareBusy(false);
    }
  }

  async function copyShareLink(link = shareCodeRef.current?.link) {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopyFailed(false);
      setShareMessage("已复制分享链接");
    } catch {
      setCopyFailed(true);
      setShareMessage("无法自动复制，请手动复制链接");
    }
  }

  async function enableOpenLink() {
    const result = await loadShareCode(true);
    if (result?.link) await copyShareLink(result.link);
    else if (result && !result.link)
      setShareError("暂时无法生成邀请链接，请稍后重试");
  }

  function selectInviteLink(event: FocusEvent<HTMLInputElement>) {
    event.target.select();
  }

  async function sendInvites() {
    const task = createdTaskRef.current;
    const actors = inviteActorsRef.current;
    if (!task || !actors.length || invitingRef.current) return;
    setInviting(true);
    setShareMessage("");
    setShareError("");
    const duty = "annotator";
    try {
      await api.allocateInvitations(task.id, {
        items: task.items,
        targets: actors.map((actor) => ({ actor, duty })),
      });
      setShareMessage(`已向 ${actors.length} 位成员发送邀请`);
      setInviteActors([]);
      setTargetedInvitesSent(true);
      if (targetedPreset && !shareCodeRef.current)
        void loadShareCode(false, task);
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) {
        onUnauthorizedRef.current(failure);
        return;
      }
      setShareError(
        failure instanceof Error ? failure.message : "邀请发送失败，请重试",
      );
    } finally {
      setInviting(false);
    }
  }

  function close() {
    if (busyRef.current || invitingRef.current) return;
    onCloseRef.current();
  }

  function summaryLabel() {
    return type === "teaching" ? "教学" : "科研";
  }

  if (suspended) return null;

  return (
    <TaskCreateFrame onClose={close}>
      {createdTask ? (
        <>
          <header className="dialog-head">
            <div>
              <h2>任务已创建</h2>
              <p className="muted small">{title.trim()}</p>
            </div>
            <button
              type="button"
              className="icon-btn"
              aria-label="关闭"
              title="关闭"
              onClick={close}
            >
              <Icon name="x" size={16} />
            </button>
          </header>
          <div className="stack task-share-step">
            <section className="inset stack">
              <h3>微信扫码分享</h3>
              {shareBusy ? (
                <p className="muted small">正在生成分享码…</p>
              ) : (
                <>
                  {shareCode && shareCode.qrImage ? (
                    <div className="share-qr">
                      <img
                        src={shareCode.qrImage}
                        alt="ARG 小程序分享码"
                        width={168}
                        height={168}
                      />
                      <div>
                        <p>
                          用微信扫码打开 ARG
                          小程序分享页，转发给参与者。
                        </p>
                        {targetedPreset && !shareCode.link ? (
                          <p className="muted small">
                            当前任务仅向指定成员发出邀请，未创建开放链接。
                          </p>
                        ) : null}
                        {shareCode.link ? (
                          <button
                            type="button"
                            className="quiet btn-sm"
                            onClick={() => void copyShareLink()}
                          >
                            <Icon name="copy" size={14} />
                            复制分享链接
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="quiet btn-sm"
                            disabled={shareBusy}
                            onClick={() => void enableOpenLink()}
                          >
                            {targetedPreset
                              ? "允许通过链接邀请并复制"
                              : "复制邀请链接"}
                          </button>
                        )}
                      </div>
                    </div>
                  ) : shareCode && shareCode.link ? (
                    <div className="inset stack share-link-only">
                      <p>已生成邀请链接，可复制后发送给参与者。</p>
                      <button
                        type="button"
                        className="quiet btn-sm"
                        onClick={() => void copyShareLink()}
                      >
                        <Icon name="copy" size={14} />
                        复制分享链接
                      </button>
                    </div>
                  ) : targetedPreset && !targetedInvitesSent ? (
                    <p className="muted small">
                      请先向下方选定的成员发送邀请，再生成分享码。
                    </p>
                  ) : (
                    <div className="compact-actions">
                      <button
                        type="button"
                        className="quiet btn-sm"
                        disabled={shareBusy}
                        onClick={() => void loadShareCode(false)}
                      >
                        生成分享码
                      </button>
                      <button
                        type="button"
                        className="quiet btn-sm"
                        disabled={shareBusy}
                        onClick={() => void enableOpenLink()}
                      >
                        {targetedPreset
                          ? "允许通过链接邀请并复制"
                          : "复制邀请链接"}
                      </button>
                    </div>
                  )}
                  {shareError ? (
                    <p className="form-error" role="status">
                      {shareError}
                    </p>
                  ) : null}
                  {shareMessage ? <p role="status">{shareMessage}</p> : null}
                  {copyFailed && shareCode?.link ? (
                    <p className="share-link-text" role="status">
                      <input
                        readOnly
                        value={shareCode.link}
                        aria-label="邀请链接"
                        onFocus={selectInviteLink}
                      />
                    </p>
                  ) : null}
                </>
              )}
            </section>
            <section className="inset stack">
              <h3>从历史任务成员邀请</h3>
              <MemberPicker
                token={token}
                value={inviteActors}
                onChange={setInviteActors}
                onUnauthorized={onUnauthorized}
              />
              <div className="compact-actions">
                <button
                  type="button"
                  className="quiet btn-sm invite-send-btn"
                  disabled={!inviteActors.length || inviting}
                  onClick={() => void sendInvites()}
                >
                  {inviting
                    ? "正在发送…"
                    : `发送邀请${inviteActors.length ? `（${inviteActors.length}）` : ""}`}
                </button>
              </div>
              {shareMessage ? <p role="status">{shareMessage}</p> : null}
              {shareError ? (
                <p className="form-error" role="status">
                  {shareError}
                </p>
              ) : null}
            </section>
          </div>
          <div className="dialog-actions">
            <span className="detail-actions-spacer"></span>
            <button
              type="button"
              disabled={inviting}
              onClick={close}
            >
              稍后邀请
            </button>
            <button
              type="button"
              className="primary"
              disabled={inviting}
              onClick={close}
            >
              完成
            </button>
          </div>
        </>
      ) : previewing ? (
        <>
          <header className="dialog-head">
            <h2>确认创建任务</h2>
            <button
              type="button"
              className="icon-btn"
              aria-label="关闭"
              title="关闭"
              onClick={close}
            >
              <Icon name="x" size={16} />
            </button>
          </header>
          <dl className="task-preview">
            <div>
              <dt>类型</dt>
              <dd>{summaryLabel()}</dd>
            </div>
            <div>
              <dt>名称</dt>
              <dd>{title.trim()}</dd>
            </div>
            <div>
              <dt>文书</dt>
              <dd>
                {!chosen.length ? (
                  <span>创建后添加</span>
                ) : (
                  chosen.map((entry) => (
                    <span key={entry.id} className="preview-doc">
                      {entry.title}
                    </span>
                  ))
                )}
              </dd>
            </div>
            <div>
              <dt>截止时间</dt>
              <dd>
                {deadline
                  ? new Date(deadline).toLocaleString()
                  : "不限"}
              </dd>
            </div>
            {type === "research" ? (
              <div>
                <dt>阶段工作流</dt>
                <dd>
                  {workflow ? "使用切割、标注与裁定阶段" : "不使用"}
                </dd>
              </div>
            ) : (
              <div>
                <dt>反馈时机</dt>
                <dd>
                  {feedback === "live"
                    ? "实时反馈"
                    : feedback === "manual"
                      ? "教师手动发布反馈"
                      : "提交后立即反馈"}{" "}
                  · 自动记录编辑过程
                </dd>
              </div>
            )}
          </dl>
          {notice ? (
            <p role="status" className="task-create-notice">
              {notice}
            </p>
          ) : null}
          <p className="muted small">
            你将担任管理者和裁定者，创建后可调整分工。
          </p>
          <div className="dialog-actions">
            <button
              type="button"
              disabled={busy}
              onClick={() => setPreviewing(false)}
            >
              返回修改
            </button>
            <span className="detail-actions-spacer"></span>
            <button
              type="button"
              className="primary"
              disabled={busy || !canCreate}
              onClick={() => void publish()}
            >
              {busy ? "正在创建…" : "确认创建"}
            </button>
          </div>
        </>
      ) : (
        <>
          <header className="dialog-head">
            <h2>新建任务</h2>
            <button
              type="button"
              className="icon-btn"
              aria-label="关闭"
              title="关闭"
              disabled={busy}
              onClick={close}
            >
              <Icon name="x" size={16} />
            </button>
          </header>
          <form
            className="stack task-form"
            onSubmit={(event) => {
              event.preventDefault();
              openPreview();
            }}
          >
            <div className="task-form-scroll">
              <div
                className="task-type-picker"
                role="radiogroup"
                aria-label="任务类型"
              >
                <label className="check">
                  <input
                    type="radio"
                    name="task-type"
                    value="research"
                    checked={type === "research"}
                    disabled={busy}
                    onChange={() => setType("research")}
                  />
                  科研
                </label>
                <label className="check">
                  <input
                    type="radio"
                    name="task-type"
                    value="teaching"
                    checked={type === "teaching"}
                    disabled={busy}
                    onChange={() => setType("teaching")}
                  />
                  教学
                </label>
              </div>
              <label className="field">
                任务名称
                <input
                  value={title}
                  maxLength={200}
                  placeholder="任务名称"
                  required
                  disabled={busy}
                  onChange={(event) => setTitle(event.target.value)}
                />
              </label>
              <div className="field task-documents">
                <div className="task-documents-head">
                  <span>我的文书 · 可稍后添加</span>
                </div>
                {!documents.length && !busy ? (
                  <p className="muted small">还没有文书</p>
                ) : null}
                {documents.length ? (
                  <div className="task-doc-options">
                    {documents.map((entry) => (
                      <div key={entry.id} className="task-doc-option">
                        <label className="check material-option">
                          <input
                            type="checkbox"
                            checked={selected.includes(entry.id)}
                            disabled={busy}
                            onChange={() => toggleDocument(entry)}
                          />
                          <span>
                            {entry.title}
                            <small className="muted">
                              {documentLine(entry)}
                            </small>
                          </span>
                        </label>
                        {type === "teaching" &&
                        selected.includes(entry.id) &&
                        entry.document.annotations.length === 0 ? (
                          <div
                            className="task-doc-warning"
                            role="status"
                          >
                            <span>需先完成标注才能作为参考发布。</span>
                            <button
                              type="button"
                              className="quiet btn-sm"
                              onClick={() => onOpenDocument(entry.id)}
                            >
                              去标注
                            </button>
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
              <DeadlinePicker
                value={deadline}
                onChange={setDeadline}
                disabled={busy}
              />
              <div className="task-more">
                <button
                  type="button"
                  className="quiet btn-sm task-more-toggle"
                  aria-expanded={advancedOpen}
                  onClick={() => setAdvancedOpen((open) => !open)}
                >
                  更多设置
                  <Icon
                    name={advancedOpen ? "chevron-down" : "chevron-right"}
                    size={14}
                  />
                </button>
                {advancedOpen ? (
                  <div className="inset stack task-advanced">
                    {type === "research" ? (
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={workflow}
                          disabled={busy}
                          onChange={(event) =>
                            setWorkflow(event.target.checked)
                          }
                        />
                        使用切割、标注与裁定阶段
                      </label>
                    ) : (
                      <>
                        <label className="field">
                          反馈时机
                          <select
                            value={feedback}
                            aria-label="反馈时机"
                            disabled={busy}
                            onChange={(event) =>
                              setFeedback(
                                event.target.value as
                                  | "live"
                                  | "submitted"
                                  | "manual",
                              )
                            }
                          >
                            <option value="submitted">
                              提交后立即反馈
                            </option>
                            <option value="live">实时反馈</option>
                            <option value="manual">
                              教师手动发布反馈
                            </option>
                          </select>
                        </label>
                        {feedback === "live" ? (
                          <p className="muted small">
                            实时反馈允许学生在提交前查看完整参考答案与差异，可能影响独立判断。
                          </p>
                        ) : null}
                      </>
                    )}
                  </div>
                ) : null}
              </div>
            </div>
            {notice ? (
              <p role="status" className="task-create-notice">
                {notice}
              </p>
            ) : null}
            {unknown ? (
              <p className="muted small">
                如果尚未在任务列表中看到新任务，可刷新列表核对后再尝试。
              </p>
            ) : null}
            <p className="muted small task-create-hint">
              你将担任管理者和裁定者，创建后可调整分工。
            </p>
            <div className="dialog-actions">
              {unknown ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setUnknown(false)}
                >
                  已核对任务列表
                </button>
              ) : null}
              <span className="detail-actions-spacer"></span>
              <button type="button" disabled={busy} onClick={close}>
                取消
              </button>
              <button
                type="submit"
                className="primary"
                disabled={busy || unknown || !canCreate}
              >
                创建任务
              </button>
            </div>
          </form>
        </>
      )}
    </TaskCreateFrame>
  );
});
