import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { notationVersionLabel } from "@arg/annotation-engine";
import { Select, Icon, useModalFocus } from "@arg/ui";
import { NEW_ACTION_GROUPS } from "@arg/workbench-ui";
import {
  ApiError,
  workbenchApi,
  type ApiBody,
  type ApiResult,
} from "../../api";
import type { LocalEntry } from "../../library";
import DeadlinePicker from "./DeadlinePicker";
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
  onPaste: () => void;
  onImport: () => void;
  onNewDocument: () => void;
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
    onPaste,
    onImport,
    onNewDocument,
  },
  ref,
): ReactNode {
  const api = useMemo(() => workbenchApi(token), [token]);
  const [type, setType] = useState<"research" | "teaching">(
    preset?.type ?? "research",
  );
  const [title, setTitle] = useState(preset?.title ?? "");
  const [titleError, setTitleError] = useState("");
  const titleRef = useRef<HTMLInputElement | null>(null);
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

  const onCloseRef = useRef(onClose);
  const onCreatedRef = useRef(onCreated);
  const onRefreshedRef = useRef(onRefreshed);
  const onUnauthorizedRef = useRef(onUnauthorized);
  onCloseRef.current = onClose;
  onCreatedRef.current = onCreated;
  onRefreshedRef.current = onRefreshed;
  onUnauthorizedRef.current = onUnauthorized;

  useEffect(() => {
    if (!preset) return;
    if (preset.type) setType(preset.type);
    if (preset.title !== undefined) {
      setTitle(preset.title);
      if (preset.title.trim()) setTitleError("");
    }
    const material = preset.material;
    if (material) {
      setSelected((current) =>
        current.includes(material) ? current : [...current, material],
      );
    }
  }, [preset, setSelected]);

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

  const documentsReady =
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

  async function publish() {
    if (busyRef.current || unknownRef.current) return;
    if (!title.trim()) {
      setTitleError("请填写任务名称");
      setNotice("");
      titleRef.current?.focus();
      return;
    }
    if (!documentsReady) {
      setNotice(
        missingAnnotation
          ? "所选文书需先完成标注，才能作为参考答案发布。"
          : "所选文书暂不可用，请重新选择。",
      );
      return;
    }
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
    const learners = [...new Set(preset?.learners ?? [])].filter(Boolean);
    const body: ApiBody<"publishTask"> = {
      title: title.trim(),
      creatorReviews: true,
      ...(type === "research"
        ? { workflow }
        : {
            teaching: { feedback, record: true },
            ...(learners.length
              ? {
                  targeted: true,
                  targets: learners.map((actor) => ({
                    actor,
                    duty: "annotator" as const,
                  })),
                }
              : {}),
          }),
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
      onCreatedRef.current(task);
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
      setNotice("创建结果未确认。请先刷新任务列表核对，再决定是否继续创建。");
    } finally {
      setBusy(false);
    }
  }

  function close() {
    if (busyRef.current) return;
    onCloseRef.current();
  }

  if (suspended) return null;

  return (
    <TaskCreateFrame onClose={close}>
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
          void publish();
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
              <Icon name="layers" size={15} />
              科研任务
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
              <Icon name="graduation-cap" size={15} />
              教学任务
            </label>
          </div>
          <label className="field">
            任务名称
            <input
              ref={titleRef}
              value={title}
              maxLength={200}
              placeholder="任务名称"
              aria-required="true"
              aria-invalid={Boolean(titleError)}
              aria-describedby={titleError ? "task-title-error" : undefined}
              disabled={busy}
              onChange={(event) => {
                const next = event.target.value;
                setTitle(next);
                if (titleError && next.trim()) setTitleError("");
              }}
            />
            {titleError ? (
              <span id="task-title-error" className="field-error" role="alert">
                {titleError}
              </span>
            ) : null}
          </label>
          <div className="field task-documents">
            <div className="task-documents-head">
              <span>使用已有文书</span>
              <button
                type="button"
                className="link-action task-doc-new"
                disabled={busy}
                onClick={onNewDocument}
              >
                新建文书
              </button>
            </div>
            {!documents.length && !busy ? (
              <div className="task-doc-empty">
                <p className="muted small">还没有个人文书</p>
                <div className="task-doc-empty-actions">
                  {NEW_ACTION_GROUPS[0]!.items.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      className="quiet btn-sm"
                      onClick={item.key === "paste" ? onPaste : onImport}
                    >
                      <Icon name={item.icon} size={14} />
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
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
                        <small className="muted">{documentLine(entry)}</small>
                      </span>
                    </label>
                    {type === "teaching" &&
                    selected.includes(entry.id) &&
                    entry.document.annotations.length === 0 ? (
                      <div className="task-doc-warning" role="status">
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
                      onChange={(event) => setWorkflow(event.target.checked)}
                    />
                    使用命题划分、标注与裁定阶段
                  </label>
                ) : (
                  <>
                    <label className="field">
                      反馈时机
                      <Select
                        value={feedback}
                        aria-label="反馈时机"
                        disabled={busy}
                        onChange={(event) =>
                          setFeedback(
                            event.target.value as
                              "live" | "submitted" | "manual",
                          )
                        }
                      >
                        <option value="submitted">提交后立即反馈</option>
                        <option value="live">实时反馈</option>
                        <option value="manual">教师手动发布反馈</option>
                      </Select>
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
          <button type="submit" className="primary" disabled={busy || unknown}>
            {busy ? "正在创建…" : "创建任务"}
          </button>
        </div>
      </form>
    </TaskCreateFrame>
  );
});
