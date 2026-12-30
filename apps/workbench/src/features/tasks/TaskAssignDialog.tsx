import { useMemo, useRef, useState } from "react";
import { Icon, Modal } from "@arg/ui";
import { BalancedAllocationError, planBalancedAllocation } from "@arg/domain";
import {
  ApiError,
  workbenchApi,
  type BatchAllocationResult,
} from "../../api";
import type { TaskProgressItem } from "../../taskDisplay";
import { TeamAvatar } from "./TeamAvatar";
import "../../styles/components/TaskAssignDialog.css";

export type RosterPerson = {
  actor: string;
  display: string;
  avatar?: string | null;
};

type TaskAssignDialogProps = {
  token: string;
  task: { id: string };
  selectedItems: TaskProgressItem[];
  allItems: TaskProgressItem[];
  roster: RosterPerson[];
  onClose: () => void;
  onDone: (result: BatchAllocationResult | null) => void;
  onUnauthorized: (failure: ApiError) => void;
};

type Mode = "all" | "balanced";

function existingActors(item: TaskProgressItem) {
  return [
    ...new Set(
      item.participants
        .filter((entry) => entry.role === "annotator")
        .map((entry) => entry.actor),
    ),
  ];
}

function chunkList<T>(items: T[], size: number) {
  const list: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    list.push(items.slice(index, index + size));
  }
  return list;
}

export function TaskAssignDialog({
  token,
  task,
  selectedItems,
  allItems,
  roster,
  onClose,
  onDone,
  onUnauthorized,
}: TaskAssignDialogProps) {
  const [actors, setActors] = useState<string[]>([]);
  const [mode, setMode] = useState<Mode>("all");
  const [perItem, setPerItem] = useState(roster.length >= 2 ? 2 : 1);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const busyRef = useRef(false);

  const eligible = useMemo(
    () => selectedItems.filter((item) => !item.closed && !item.final),
    [selectedItems],
  );
  const closedSelected = selectedItems.length - eligible.length;
  const allPicked =
    roster.length > 0 && roster.every((person) => actors.includes(person.actor));

  const taskLoads = useMemo(() => {
    const loads: Record<string, number> = {};
    const annotatorsByItem = new Map(
      allItems.map((item) => [item.id, existingActors(item)]),
    );
    for (const actor of actors) {
      let count = 0;
      for (const list of annotatorsByItem.values()) {
        if (list.includes(actor)) count += 1;
      }
      loads[actor] = count;
    }
    return loads;
  }, [actors, allItems]);

  const plan = useMemo(() => {
    if (!actors.length || !eligible.length) return undefined;
    if (mode === "balanced") {
      try {
        return {
          result: planBalancedAllocation({
            actors,
            items: eligible.map((item) => ({
              id: item.id,
              annotators: existingActors(item),
            })),
            perItem,
            loads: taskLoads,
          }),
          error: "",
        };
      } catch (error) {
        return {
          result: undefined,
          error:
            error instanceof BalancedAllocationError
              ? error.message
              : "无法生成均衡分配结果",
        };
      }
    }
    const additions = eligible.flatMap((item) => {
      const existing = existingActors(item);
      return actors
        .filter((actor) => !existing.includes(actor))
        .map((actor) => ({ actor, item: item.id }));
    });
    const counts = actors.map((actor) => {
      const added = additions.filter((pair) => pair.actor === actor).length;
      const before = taskLoads[actor] ?? 0;
      return { actor, before, added, total: before + added };
    });
    return {
      result: {
        additions,
        skipped: eligible
          .filter((item) => {
            const existing = existingActors(item);
            return actors.every((actor) => existing.includes(actor));
          })
          .map((item) => item.id),
        counts,
        totals: {
          items: eligible.length,
          slots: actors.length,
          additions: additions.length,
        },
      },
      error: "",
    };
  }, [actors, eligible, mode, perItem, taskLoads]);

  const noAdditions =
    Boolean(plan?.result) && plan!.result!.additions.length === 0;

  function displayName(actor: string) {
    return roster.find((person) => person.actor === actor)?.display || actor;
  }

  function toggleAll() {
    if (busyRef.current) return;
    setActors(allPicked ? [] : roster.map((person) => person.actor));
  }

  function toggleActor(actor: string) {
    if (busyRef.current) return;
    setActors((current) =>
      current.includes(actor)
        ? current.filter((entry) => entry !== actor)
        : [...current, actor],
    );
  }

  function changeCount(delta: number) {
    setPerItem((current) => Math.max(1, Math.min(50, current + delta)));
  }

  async function submit() {
    if (busyRef.current) return;
    const current = plan;
    if (
      !actors.length ||
      !eligible.length ||
      !current?.result ||
      current.error
    )
      return;
    busyRef.current = true;
    setBusy(true);
    setMessage("");
    const api = workbenchApi(token);
    const itemIds = eligible.map((item) => item.id);
    const itemChunks = chunkList(itemIds, 2000);
    const actorChunks = chunkList(actors, 100);
    const merged: BatchAllocationResult = {
      mode,
      preview: false,
      created: [],
      planned: [],
      skipped: [],
      counts: [],
      totals: {
        items: 0,
        slots: actors.length,
        additions: 0,
        skippedItems: 0,
        preview: false,
      },
    };
    try {
      for (const actorChunk of actorChunks) {
        for (const items of itemChunks) {
          const result = await api.batchAllocations(task.id, {
            mode,
            items,
            actors: actorChunk,
            ...(mode === "balanced" ? { perItem } : {}),
            preview: false,
          });
          merged.created.push(...(result.created ?? []));
          merged.planned.push(...(result.planned ?? []));
          merged.skipped.push(...(result.skipped ?? []));
          for (const count of result.counts ?? []) {
            const existing = merged.counts.find(
              (entry) => entry.actor === count.actor,
            );
            if (existing) {
              existing.added += count.added;
              existing.total = Math.max(existing.total, count.total);
            } else {
              merged.counts.push({ ...count });
            }
          }
          merged.totals.items = Math.max(
            merged.totals.items,
            result.totals?.items ?? items.length,
          );
          merged.totals.additions +=
            result.totals?.additions ?? (result.created?.length ?? 0);
          merged.totals.skippedItems +=
            result.totals?.skippedItems ?? (result.skipped?.length ?? 0);
        }
      }
      for (const count of merged.counts) {
        count.total = count.before + count.added;
      }
      onDone(merged);
      onClose();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        onUnauthorized(error);
      } else {
        setMessage(
          error instanceof Error ? error.message : "分配未能完成，请重试",
        );
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <Modal
      className="stack task-assign-dialog"
      label="分配标注"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <header className="dialog-head">
        <h2>分配标注</h2>
        <button
          type="button"
          className="icon-btn"
          aria-label="关闭"
          title="关闭"
          disabled={busy}
          onClick={onClose}
        >
          <Icon name="x" size={16} />
        </button>
      </header>
      <p className="assign-summary">
        已选择 <strong>{selectedItems.length}</strong> 份文书
      </p>
      {closedSelected ? (
        <p className="muted small">
          其中 {closedSelected} 份已关闭，不参与本次分配。
        </p>
      ) : null}
      {!eligible.length ? (
        <p className="empty-message">所选文书均已关闭，无法追加标注人员。</p>
      ) : (
        <>
          <div className="assign-people-head">
            <strong>选择人员</strong>
            <button
              type="button"
              className="quiet btn-sm"
              disabled={busy || !roster.length}
              onClick={toggleAll}
            >
              {allPicked ? "取消全选" : "全选"}
            </button>
          </div>
          {!roster.length ? (
            <p className="muted small">还没有可分配的参与者，请先邀请成员。</p>
          ) : (
            <div className="assign-people">
              {roster.map((person) => (
                <label key={person.actor} className="check assign-person">
                  <input
                    type="checkbox"
                    checked={actors.includes(person.actor)}
                    disabled={busy}
                    onChange={() => toggleActor(person.actor)}
                  />
                  <TeamAvatar person={person} />
                  <span>{person.display || "参与者"}</span>
                </label>
              ))}
            </div>
          )}
          <div className="assign-mode">
            <strong>分配方式</strong>
            <div className="segmented" role="tablist" aria-label="分配方式">
              <button
                type="button"
                role="tab"
                aria-selected={mode === "all"}
                className={mode === "all" ? "active" : ""}
                disabled={busy}
                onClick={() => setMode("all")}
              >
                全部分配
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === "balanced"}
                className={mode === "balanced" ? "active" : ""}
                disabled={busy}
                onClick={() => setMode("balanced")}
              >
                均衡分配
              </button>
            </div>
          </div>
          {mode === "all" ? (
            <p className="muted small">
              将所选文书交给所选的每位人员；已分配的不会重复。
            </p>
          ) : (
            <>
              <div className="assign-count-row">
                <span>每份文书的标注人数</span>
                <div className="stepper">
                  <button
                    type="button"
                    aria-label="减少每份文书标注人数"
                    disabled={busy || perItem <= 1}
                    onClick={() => changeCount(-1)}
                  >
                    −
                  </button>
                  <output aria-label="每份文书标注人数">{perItem}</output>
                  <button
                    type="button"
                    aria-label="增加每份文书标注人数"
                    disabled={busy || perItem >= 50}
                    onClick={() => changeCount(1)}
                  >
                    ＋
                  </button>
                </div>
              </div>
              {!actors.length ? (
                <p className="muted small">请先选择参与标注的人员。</p>
              ) : null}
            </>
          )}
          {plan?.error ? (
            <p className="form-error" role="status">
              {plan.error}
            </p>
          ) : null}
          {plan?.result ? (
            <>
              {noAdditions ? (
                <p className="muted small" role="status">
                  所选文书均已有足够的标注人员，无需追加，也不会撤销已有分工。
                </p>
              ) : null}
              <div className="assign-estimate-list">
                <p className="muted small">
                  预计各人实际标注量（含任务内已有分工）：
                </p>
                {plan.result.counts.map((entry) => (
                  <p key={entry.actor} className="assign-estimate">
                    {displayName(entry.actor)} · 共 {entry.total} 份
                    {entry.added ? `（本次 +${entry.added}）` : ""}
                  </p>
                ))}
              </div>
              <p className="muted small">
                本次新增 {plan.result.totals.additions} 个标注分配
                {plan.result.skipped.length
                  ? ` · ${plan.result.skipped.length} 份已达目标人数`
                  : ""}
                ；默认保留已有分工并按目标人数补足。
              </p>
            </>
          ) : null}
          {message ? (
            <p className="form-error" role="status">
              {message}
            </p>
          ) : null}
          <div className="dialog-actions">
            <span className="detail-actions-spacer"></span>
            <button type="button" disabled={busy} onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="primary"
              disabled={
                busy ||
                !actors.length ||
                !eligible.length ||
                !plan?.result ||
                Boolean(plan?.error)
              }
              onClick={() => void submit()}
            >
              {busy ? "正在分配…" : "确认分配"}
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}

export default TaskAssignDialog;
