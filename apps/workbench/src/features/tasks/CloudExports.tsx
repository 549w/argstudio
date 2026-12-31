import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ReactNode,
} from "react";
import type { ArgumentDocument } from "@arg/annotation-engine";
import { Select, Icon, useModalFocus } from "@arg/ui";
import {
  ApiError,
  workbenchApi,
  type ApiBody,
  type ApiResult,
} from "../../api";
import { exportName } from "../../cloudRules";
import { download } from "../../files";
import type { Assignment } from "../../taskParticipation";
import {
  ArgumentCanvas,
  type ArgumentCanvasHandle,
} from "../documents/ArgumentCanvas";

export type CloudExportsProps = {
  token: string;
  open: boolean;
  assignments: Assignment[];
  taskId?: string | null;
  itemIds?: string[];
  onClose: () => void;
  onUnauthorized: (failure: ApiError) => void;
};

type ExportEntry = ApiBody<"requestExport">["entries"][number];

type Selection = {
  kind: "assignment" | "library" | "item";
  id: string;
  version: string;
  decision?: string;
  name: string;
  png: boolean;
};

const mib = 1024 * 1024;
const noop = () => {};

function base64(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
    reader.readAsDataURL(blob);
  });
}

function nextFrame() {
  return new Promise<void>((resolve) => {
    if (typeof requestAnimationFrame === "function")
      requestAnimationFrame(() => resolve());
    else window.setTimeout(resolve, 0);
  });
}

async function settleCanvas() {
  await nextFrame();
  await nextFrame();
}

function taskItemLabel(item: ApiResult<"taskProgress">[number]) {
  const meta = item.metadata ?? {};
  const title = typeof meta.title === "string" ? meta.title.trim() : "";
  if (title) return title;
  const candidate = [meta.cause, meta.caseName, item.kind].find(
    (value) => typeof value === "string" && value.trim(),
  );
  return String(candidate ?? "任务成果");
}

function selectedSource(value: string) {
  const [kind, ...parts] = value.split(":");
  if (kind === "item") {
    const [id = "", decision = ""] = parts;
    return {
      kind: "item" as const,
      id,
      decision: decision || undefined,
    };
  }
  return {
    kind:
      kind === "assignment" ? ("assignment" as const) : ("library" as const),
    id: parts.join(":"),
  };
}

function libraryTitle(item: { metadata: Record<string, unknown> }) {
  const title = item.metadata.title;
  return typeof title === "string" && title.trim()
    ? title.trim()
    : "未命名文书";
}

function historyLabel(item: { created: string }, index: number) {
  return `版本 ${index + 1} · ${new Date(item.created).toLocaleString()}`;
}

function CloudExportsFrame({
  onClose,
  extra,
  children,
}: {
  onClose: () => void;
  extra?: ReactNode;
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
        className="dialog dialog-wide stack"
        role="dialog"
        aria-modal="true"
        aria-label="成果导出"
      >
        {children}
      </section>
      {extra}
    </div>
  );
}

export function CloudExports({
  token,
  open,
  assignments,
  taskId,
  itemIds,
  onClose,
  onUnauthorized,
}: CloudExportsProps): ReactNode {
  const [documents, setDocuments] = useState<ApiResult<"listDocuments">>([]);
  const [taskItems, setTaskItemsState] = useState<ApiResult<"taskProgress">>(
    [],
  );
  const taskItemsRef = useRef<ApiResult<"taskProgress">>([]);
  const [history, setHistory] = useState<{ id: string; created: string }[]>([]);
  const [source, setSource] = useState("");
  const [version, setVersion] = useState("");
  const [name, setName] = useState("");
  const [includePng, setIncludePng] = useState(true);
  const [batch, setBatch] = useState<Selection[]>([]);
  const [format, setFormat] = useState<"json" | "zip">("zip");
  const [job, setJob] = useState("");
  const [status, setStatus] = useState<ApiResult<"exportStatus">>();
  const [busy, setBusyState] = useState(false);
  const [message, setMessage] = useState("");
  const [stage, setStage] = useState<ArgumentDocument>();
  const canvasRef = useRef<ArgumentCanvasHandle | null>(null);
  const busyRef = useRef(false);
  const aliveRef = useRef(true);
  const tokenRef = useRef(token);
  const onCloseRef = useRef(onClose);
  const onUnauthorizedRef = useRef(onUnauthorized);
  const pendingTimers = useRef(new Set<{ id: number; resolve: () => void }>());

  function setTaskItems(next: ApiResult<"taskProgress">) {
    taskItemsRef.current = next;
    setTaskItemsState(next);
  }

  function setBusy(value: boolean) {
    busyRef.current = value;
    setBusyState(value);
  }

  function sleep(ms: number) {
    return new Promise<void>((resolve) => {
      const entry = { id: 0, resolve };
      entry.id = window.setTimeout(() => {
        pendingTimers.current.delete(entry);
        resolve();
      }, ms);
      pendingTimers.current.add(entry);
    });
  }

  async function run(
    action: (api: ReturnType<typeof workbenchApi>) => Promise<void>,
  ) {
    if (busyRef.current) return;
    setBusy(true);
    setMessage("");
    try {
      await action(workbenchApi(tokenRef.current));
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401)
        onUnauthorizedRef.current(failure);
      else if (aliveRef.current)
        setMessage(failure instanceof Error ? failure.message : "成果操作失败");
    } finally {
      setBusy(false);
      setStage(undefined);
    }
  }

  const itemIdsKey = itemIds?.join("\u0000") ?? "";

  useEffect(() => {
    aliveRef.current = true;
    const timers = pendingTimers.current;
    return () => {
      aliveRef.current = false;
      for (const entry of timers) {
        window.clearTimeout(entry.id);
        entry.resolve();
      }
      timers.clear();
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setBusy(true);
    setMessage("");
    const api = workbenchApi(token);
    void (async () => {
      try {
        const docs = await api.documents();
        if (cancelled) return;
        setDocuments(docs);
        const items = taskId ? await api.progress(taskId) : [];
        if (cancelled) return;
        setTaskItems(items);
        if (taskId && itemIds?.length) {
          const selection: Selection[] = [];
          let skipped = 0;
          for (const id of itemIds) {
            const row = items.find((item) => item.id === id);
            if (!row?.final) {
              skipped += 1;
              continue;
            }
            selection.push({
              kind: "item",
              id: row.id,
              version: "",
              decision: row.final,
              name: exportName(taskItemLabel(row)),
              png: false,
            });
          }
          if (cancelled) return;
          setBatch(selection);
          if (selection.length)
            setMessage(
              `已加入 ${selection.length} 份已定稿成果${
                skipped ? `，${skipped} 份尚未定稿未加入` : ""
              }`,
            );
        }
      } catch (failure) {
        if (cancelled) return;
        if (failure instanceof ApiError && failure.status === 401)
          onUnauthorizedRef.current(failure);
        else
          setMessage(
            failure instanceof Error ? failure.message : "成果操作失败",
          );
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();
    return () => {
      cancelled = true;
      setBusy(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, token, taskId, itemIdsKey]);

  const isItemSource = source.startsWith("item:");

  function loadHistory(nextSource: string = source) {
    setVersion("");
    setHistory([]);
    return run(async (api) => {
      const { kind, id } = selectedSource(nextSource);
      if (!id) return;
      if (kind === "item") {
        const row = taskItemsRef.current.find((item) => item.id === id);
        if (!row?.final) {
          setMessage("该文书尚未定稿，不能作为任务最终成果导出。");
          return;
        }
        setHistory([]);
        setVersion(row.final);
        setIncludePng(false);
        setName(exportName(taskItemLabel(row)));
        return;
      }
      if (kind === "assignment") {
        setHistory((await api.assignmentHistory(id)).versions);
        setName(
          exportName(
            assignments.find((item) => item.id === id)?.title ?? "分派成果",
          ),
        );
      } else {
        const value = await api.document(id);
        setHistory(value.history);
        const title = value.document.metadata.title;
        setName(exportName(typeof title === "string" ? title : "个人文书"));
      }
      setIncludePng(true);
    });
  }

  function addSelection() {
    const selected = selectedSource(source);
    const selection: Selection = {
      kind: selected.kind,
      id: selected.id,
      ...(selected.kind === "item" ? { decision: selected.decision } : {}),
      version,
      name: name.trim(),
      png: includePng,
    };
    if (
      !selection.id ||
      !selection.name ||
      (selection.kind === "item" ? !selection.decision : !selection.version)
    )
      return;
    if (exportName(selection.name) !== selection.name) {
      setMessage("成果名称限 80 个字，仅支持文字、数字、下划线和短横线");
      return;
    }
    setMessage("");
    setBatch((current) => [...current, selection]);
  }

  async function build(api: ReturnType<typeof workbenchApi>, jobId: string) {
    let failure: unknown;
    try {
      await api.buildExport(jobId);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) throw error;
      failure = error;
    }
    if (!aliveRef.current) return;
    let current = await api.exportStatus(jobId);
    if (!aliveRef.current) return;
    setStatus(current);
    if (failure) {
      for (
        let attempt = 0;
        attempt < 3 && current.state === "queued";
        attempt++
      ) {
        await sleep(700);
        if (!aliveRef.current) return;
        current = await api.exportStatus(jobId);
        if (!aliveRef.current) return;
        setStatus(current);
      }
    }
    if (failure && current.state === "queued" && aliveRef.current)
      setMessage("构建结果暂未确认。可刷新任务状态，或重试同一个构建任务。");
  }

  function start() {
    return run(async (api) => {
      if (!batch.length || (format === "json" && batch.length !== 1))
        throw new Error("单份 JSON 请选择一项。批量成果请选择 ZIP。");
      const entries: ExportEntry[] = [];
      let pixels = 0;
      for (const item of batch) {
        const itemSource =
          item.kind === "item"
            ? {
                item: item.id,
                ...(item.decision ? { decision: item.decision } : {}),
              }
            : item.kind === "assignment"
              ? { assignment: item.id, version: item.version }
              : { library: item.id, version: item.version };
        const entry: ExportEntry = { name: item.name, source: itemSource };
        if (format === "zip" && item.png) {
          let document: ArgumentDocument | undefined;
          if (item.kind === "assignment") {
            document = await api.assignmentVersion(item.id, item.version);
          } else if (item.kind === "library") {
            document = await api.revision(item.id, item.version);
          } else {
            try {
              document = (await api.itemFinal(item.id)).result;
            } catch (failure) {
              if (
                failure instanceof ApiError &&
                [404, 405].includes(failure.status)
              ) {
                document = undefined;
              } else throw failure;
            }
          }
          if (document) {
            if (!aliveRef.current) return;
            setStage(document);
            await settleCanvas();
            if (!aliveRef.current) return;
            if (!canvasRef.current) throw new Error("画布尚未准备好，请重试");
            const png = await canvasRef.current.saveImage("png");
            const size = new DataView(await png.slice(16, 24).arrayBuffer());
            const width = size.getUint32(0);
            const height = size.getUint32(4);
            pixels += width * height;
            if (
              width > 8192 ||
              height > 8192 ||
              pixels > 12_000_000 ||
              4 * Math.ceil(png.size / 3) > 4 * mib
            )
              throw new Error("图片超出容量限制，请减少图示或拆批导出");
            entry.diagram = {
              documentId: document.documentId,
              versionId: document.versionId,
              png: await base64(png),
            };
          }
        }
        entries.push(entry);
      }
      const body: ApiBody<"requestExport"> = { format, entries };
      if (new TextEncoder().encode(JSON.stringify(body)).byteLength > 10 * mib)
        throw new Error("成果请求超过 10 MiB，请拆批导出");
      let requested: ApiResult<"requestExport">;
      try {
        requested = await api.createExport(body);
      } catch (failure) {
        if (failure instanceof ApiError && failure.status === 409) {
          setDocuments(await api.documents());
          const { kind, id } = selectedSource(source);
          setHistory(
            !id
              ? []
              : kind === "assignment"
                ? (await api.assignmentHistory(id)).versions
                : (await api.document(id)).history,
          );
          setVersion("");
          setMessage(
            "版本或图示已不匹配，已刷新可选版本。请重新选择并渲染图示。",
          );
          return;
        }
        throw failure;
      }
      if (!aliveRef.current) return;
      setJob(requested.id);
      setStatus(undefined);
      await build(api, requested.id);
    });
  }

  function retrieve() {
    return run(async (api) => {
      if (status?.state !== "ready") return;
      const result = await api.downloadExport(job);
      const bytes = Uint8Array.from(atob(result.base64), (ch) =>
        ch.charCodeAt(0),
      );
      download(new Blob([bytes]), result.filename);
    });
  }

  function reimport(event: ChangeEvent<HTMLInputElement>) {
    const input = event.target;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    void run(async (api) => {
      if (file.size > 24 * mib) throw new Error("ZIP 超过 24 MiB，请拆批导入");
      await api.importResults({ zip: await base64(file) });
      setDocuments(await api.documents());
      setMessage("已导入为独立文书");
    });
  }

  tokenRef.current = token;
  onCloseRef.current = onClose;
  onUnauthorizedRef.current = onUnauthorized;

  function requestClose() {
    if (busyRef.current) return;
    onCloseRef.current();
  }

  function refreshStatus() {
    return run(async (api) => {
      if (!job) return;
      const next = await api.exportStatus(job);
      if (aliveRef.current) setStatus(next);
    });
  }

  function retryBuild() {
    return run((api) => build(api, job));
  }

  if (!open) return null;

  return (
    <CloudExportsFrame
      onClose={requestClose}
      extra={
        stage ? (
          <div
            aria-hidden="true"
            inert
            style={{
              position: "fixed",
              left: "-10000px",
              top: 0,
              width: 1024,
              height: 768,
            }}
          >
            <ArgumentCanvas
              ref={canvasRef}
              key={stage.versionId}
              doc={stage}
              selected={null}
              onSelect={noop}
              onSelectRange={noop}
              onClear={noop}
              onMove={noop}
              onConnect={noop}
              onContextmenu={noop}
              onEdit={noop}
              onModeChange={noop}
            />
          </div>
        ) : null
      }
    >
      <header className="dialog-head">
        <h2>成果导出</h2>
        <button
          type="button"
          className="icon-btn"
          aria-label="关闭"
          title="关闭"
          disabled={busy}
          onClick={requestClose}
        >
          <Icon name="x" size={16} />
        </button>
      </header>
      <label>
        成果来源
        <Select
          value={source}
          disabled={busy}
          onChange={(event) => {
            const next = event.target.value;
            setSource(next);
            void loadHistory(next);
          }}
        >
          <option value="">选择一份文书</option>
          <optgroup label="任务分派">
            {assignments.map((item) => (
              <option key={item.id} value={"assignment:" + item.id}>
                {item.title}
                {item.creator ? ` · ${item.creator}` : ""}
              </option>
            ))}
          </optgroup>
          {taskItems.length ? (
            <optgroup label="任务最终成果">
              {taskItems.map((item) => (
                <option
                  key={"item:" + item.id}
                  value={"item:" + item.id + ":" + (item.final ?? "")}
                  disabled={!item.final}
                >
                  {taskItemLabel(item)}
                  {item.final ? "" : "（未定稿）"}
                </option>
              ))}
            </optgroup>
          ) : null}
          <optgroup label="我的文书">
            {documents.map((item) => (
              <option key={item.id} value={"library:" + item.id}>
                {libraryTitle(item)}
              </option>
            ))}
          </optgroup>
        </Select>
      </label>
      <label>
        固定版本
        <Select
          value={version}
          disabled={busy || !history.length || isItemSource}
          onChange={(event) => setVersion(event.target.value)}
        >
          {!isItemSource ? <option value="">选择一个版本</option> : null}
          {isItemSource && version ? (
            <option value={version}>当前定稿</option>
          ) : null}
          {history.map((item, index) => (
            <option key={item.id} value={item.id}>
              {historyLabel(item, index)}
            </option>
          ))}
        </Select>
      </label>
      <label>
        成果名称{" "}
        <input
          value={name}
          disabled={busy}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <label>
        <input
          type="checkbox"
          checked={includePng}
          disabled={busy || isItemSource}
          onChange={(event) => setIncludePng(event.target.checked)}
        />
        ZIP 附所选版本的 PNG
      </label>
      <button
        type="button"
        disabled={busy || !name.trim() || (isItemSource ? !version : !version)}
        onClick={addSelection}
      >
        加入导出列表
      </button>
      {batch.length ? (
        <ul>
          {batch.map((item, index) => (
            <li key={index}>
              {item.name}{" "}
              <button
                type="button"
                className="quiet btn-sm text-danger"
                disabled={busy}
                onClick={() =>
                  setBatch((current) =>
                    current.filter((_, position) => position !== index),
                  )
                }
              >
                移除
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <label>
        格式
        <Select
          value={format}
          disabled={busy}
          onChange={(event) => setFormat(event.target.value as "json" | "zip")}
        >
          <option value="zip">ZIP</option>
          <option value="json">单份 JSON</option>
        </Select>
      </label>
      <button
        type="button"
        className="primary"
        disabled={busy || !batch.length}
        onClick={() => void start()}
      >
        创建并构建成果
      </button>
      {job ? (
        <div>
          {status?.state === "ready" ? (
            <p>成果已就绪</p>
          ) : status?.state === "failed" ? (
            <p>
              {status.retryable
                ? "构建服务暂不可用，服务恢复后可重试原任务。"
                : "构建失败，请重新渲染图示或拆批后另建任务。"}
            </p>
          ) : (
            <p>等待构建状态 · {status?.progress ?? 0}%</p>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => void refreshStatus()}
          >
            刷新状态
          </button>
          {status?.retryable || status?.state === "queued" ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void retryBuild()}
            >
              重试原构建
            </button>
          ) : null}
          {status?.state === "ready" ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void retrieve()}
            >
              下载成果
            </button>
          ) : null}
        </div>
      ) : null}
      <label>
        导入成果 ZIP
        <input type="file" accept=".zip" disabled={busy} onChange={reimport} />
      </label>
      {message ? <p role="status">{message}</p> : null}
      <button type="button" disabled={busy} onClick={requestClose}>
        关闭
      </button>
    </CloudExportsFrame>
  );
}
