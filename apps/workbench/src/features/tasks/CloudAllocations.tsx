import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Select, Icon, Modal, UserName } from "@arg/ui";
import {
  ApiError,
  workbenchApi,
  type ApiResult,
  type TaskCapabilities,
  type TaskSchedule,
} from "../../api";
import {
  documentProgress,
  kindLabels,
  type TaskProgressItem,
} from "../../taskDisplay";
import { TeamAvatar } from "./TeamAvatar";
import { TaskAssignDialog, type RosterPerson } from "./TaskAssignDialog";
import { TaskInviteDialog } from "./TaskInviteDialog";
import { documentStatusBrief } from "./taskUi";
import { useDelayedFlag } from "../../hooks/useDelayedFlag";
import "../../styles/components/CloudAllocations.css";

type AcceptedRow = ApiResult<"participants">[number];
type ManagerRow = ApiResult<"listManagers">[number];
type MemberPerson = RosterPerson & {
  manager?: ManagerRow;
  creator: boolean;
  review: boolean;
  annotatedCount: number;
  annotatedDone: number;
  reviewCount: number;
  reviewedDone: number;
  rank: number;
  isManager: boolean;
};

type TaskLike = ApiResult<"myTasks">[number] & {
  capabilities?: TaskCapabilities;
  created?: boolean;
  creatorId?: string;
};

type CloudAllocationsProps = {
  token: string;
  task: TaskLike;
  items: TaskProgressItem[];
  peopleTab?: boolean;
  inviteOpen?: boolean;
  stageFilter?: string | null;
  onUnauthorized: (failure: ApiError) => void;
  onChanged: () => void;
  onReadInvitations?: () => void;
  onDismiss?: () => void;
  onRosterCount?: (count: number | null) => void;
  onExport: (ids: string[]) => void;
  onAddDocuments?: () => void;
  onOpenDocument?: (item: TaskProgressItem) => void;
  rowsLoading?: boolean;
};

type Filters = {
  kind: string;
  category: string;
  cause: string;
  status: string;
  annotator: string;
};

const EMPTY_FILTERS: Filters = {
  kind: "",
  category: "",
  cause: "",
  status: "",
  annotator: "",
};

const STATUS_OPTIONS = [
  { value: "unassigned", label: "尚未分配" },
  { value: "cutting", label: "命题划分" },
  { value: "unifying", label: "待确认命题划分" },
  { value: "annotating", label: "结构化标注" },
  { value: "reviewing", label: "待定稿" },
  { value: "finalized", label: "已定稿" },
  { value: "exported", label: "已导出" },
];

function participantsOf(item: TaskProgressItem) {
  return Array.isArray(item.participants) ? item.participants : [];
}

function metaValue(item: TaskProgressItem, key: string) {
  const value = (item.metadata ?? {})[key];
  return typeof value === "string" ? value.trim() : "";
}

export function CloudAllocations({
  token,
  task,
  items,
  peopleTab = false,
  inviteOpen = false,
  onUnauthorized,
  onChanged,
  onReadInvitations,
  onDismiss,
  onRosterCount,
  onExport,
  onAddDocuments,
  onOpenDocument,
  rowsLoading = false,
}: CloudAllocationsProps) {
  const [people, setPeople] = useState<AcceptedRow[]>([]);
  const [managers, setManagers] = useState<ManagerRow[]>([]);
  const [schedule, setSchedule] = useState<TaskSchedule | null>(null);
  const [loading, setLoading] = useState(true);
  const [rosterReady, setRosterReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [status, setStatus] = useState("");
  const busyRef = useRef(false);
  const requestRef = useRef(0);
  const unauthorizedRef = useRef(onUnauthorized);
  unauthorizedRef.current = onUnauthorized;
  const changedRef = useRef(onChanged);
  changedRef.current = onChanged;
  const readInvitationsRef = useRef(onReadInvitations);
  readInvitationsRef.current = onReadInvitations;
  const rosterCountRef = useRef(onRosterCount);
  rosterCountRef.current = onRosterCount;
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const taskRef = useRef(task);
  taskRef.current = task;

  const loadRoster = useCallback(async () => {
    const requestId = ++requestRef.current;
    setLoading(true);
    const api = workbenchApi(tokenRef.current);
    const [acceptedResult, managersResult, scheduleResult] =
      await Promise.allSettled([
        api.participants(task.id),
        api.listManagers(task.id),
        api.taskSchedule(task.id),
      ]);
    if (requestId !== requestRef.current) return;
    if (acceptedResult.status === "rejected") {
      const failure = acceptedResult.reason;
      if (failure instanceof ApiError && failure.status === 401) {
        unauthorizedRef.current(failure);
      } else {
        setPeople([]);
        setManagers([]);
        setMessage(
          failure instanceof Error ? failure.message : "无法读取参与者",
        );
      }
      setRosterReady(false);
    } else {
      setPeople(acceptedResult.value ?? []);
      setRosterReady(true);
    }
    if (managersResult.status === "fulfilled") {
      setManagers(managersResult.value ?? []);
    } else {
      const failure = managersResult.reason;
      if (failure instanceof ApiError && failure.status === 401) {
        unauthorizedRef.current(failure);
      } else if (!(
        failure instanceof ApiError && [403, 404].includes(failure.status)
      )) {
        setManagers([]);
      }
    }
    if (scheduleResult.status === "fulfilled") {
      setSchedule(scheduleResult.value ?? null);
    } else {
      const failure = scheduleResult.reason;
      if (failure instanceof ApiError && failure.status === 401) {
        unauthorizedRef.current(failure);
      } else {
        setSchedule(null);
      }
    }
    setLoading(false);
  }, [task.id, token]);

  useEffect(() => {
    void loadRoster();
    return () => {
      requestRef.current += 1;
    };
  }, [loadRoster]);

  const roster = useMemo<RosterPerson[]>(() => {
    const merged = new Map<string, RosterPerson>();
    for (const person of people) {
      merged.set(person.actor, {
        actor: person.actor,
        display: person.display,
        avatar: person.avatar,
      });
    }
    for (const manager of managers) {
      const prior = merged.get(manager.actor);
      merged.set(manager.actor, {
        ...(prior ?? {}),
        actor: manager.actor,
        display: manager.display,
        avatar: manager.avatar,
      });
    }
    return [...merged.values()];
  }, [people, managers]);

  const rosterByActor = useMemo(() => {
    const map = new Map<string, RosterPerson>();
    for (const person of roster) map.set(person.actor, person);
    return map;
  }, [roster]);

  const capabilities = useMemo<TaskCapabilities | null>(() => {
    if (schedule?.capabilities) return schedule.capabilities;
    if (task.capabilities) return task.capabilities;
    return null;
  }, [schedule, task.capabilities]);

  const canManage = capabilities
    ? capabilities.manage
    : Boolean(task.canManage ?? task.created);
  const isCreator = capabilities
    ? capabilities.isCreator
    : Boolean(task.created);
  const canManageManagers = isCreator && (capabilities?.manageManagers ?? true);
  const canManageReviewers =
    canManage && (capabilities?.manageReviewers ?? true);
  const canRemoveParticipants =
    canManage && (capabilities?.removeParticipants ?? true);
  const canAllocate = canManage && (capabilities?.allocate ?? true);
  const creatorActor =
    managers.find((entry) => entry.creator)?.actor ??
    (task.creatorId || undefined);

  const statusList = useMemo<MemberPerson[]>(() => {
    return roster
      .map((person) => {
        const manager = managers.find((entry) => entry.actor === person.actor);
        const annotated = items.filter((item) =>
          participantsOf(item).some(
            (entry) =>
              entry.actor === person.actor && entry.role === "annotator",
          ),
        );
        const reviewAssigned = items.filter((item) =>
          participantsOf(item).some(
            (entry) =>
              entry.actor === person.actor && entry.role === "reviewer",
          ),
        );
        const creator = Boolean(
          manager?.creator || person.actor === creatorActor,
        );
        const isManager = Boolean(manager || creator);
        const review = Boolean(manager?.taskReviewer || reviewAssigned.length);
        const annotatedDone = annotated.filter((item) =>
          participantsOf(item).some(
            (entry) =>
              entry.actor === person.actor &&
              entry.role === "annotator" &&
              entry.submittedVersionId != null,
          ),
        ).length;
        const reviewedDone = reviewAssigned.filter(
          (item) => item.final != null,
        ).length;
        const rank =
          (creator ? 5 : isManager ? 4 : 0) +
          (review ? 2 : 0) +
          (annotated.length ? 1 : 0);
        return {
          ...person,
          manager,
          creator,
          isManager,
          review,
          annotatedCount: annotated.length,
          annotatedDone,
          reviewCount: reviewAssigned.length,
          reviewedDone,
          rank,
        };
      })
      .sort(
        (a, b) =>
          b.rank - a.rank ||
          String(a.display ?? "").localeCompare(
            String(b.display ?? ""),
            "zh-CN",
          ) ||
          a.actor.localeCompare(b.actor),
      );
  }, [roster, managers, items, creatorActor]);

  const rosterCount = statusList.length;
  useEffect(() => {
    rosterCountRef.current?.(rosterReady ? rosterCount : null);
  }, [rosterReady, rosterCount]);

  const run = useCallback(async (action: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setMessage("");
    try {
      await action();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        unauthorizedRef.current(error);
      } else {
        if (error instanceof ApiError && [403, 404].includes(error.status)) {
          setPeople([]);
        }
        setMessage(error instanceof Error ? error.message : "无法完成分派操作");
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, []);

  function personByActor(actor: string) {
    return rosterByActor.get(actor);
  }

  function assignedAnnotators(item: TaskProgressItem) {
    return [
      ...new Set(
        participantsOf(item)
          .filter((entry) => entry.role === "annotator")
          .map((entry) => entry.actor),
      ),
    ].map(
      (actor) =>
        personByActor(actor) ?? {
          actor,
          display: actor,
          avatar: null,
        },
    );
  }

  function hasDuty(itemId: string, actor: string, duty: string) {
    const item = items.find((entry) => entry.id === itemId);
    return item
      ? participantsOf(item).some(
          (entry) => entry.actor === actor && entry.role === duty,
        )
      : false;
  }

  async function refreshAfterChange(includeInvitations = false) {
    await loadRoster();
    changedRef.current?.();
    if (includeInvitations) readInvitationsRef.current?.();
  }

  function setDuty(
    actor: string,
    duty: "annotator" | "reviewer",
    enabled: boolean,
    item?: string,
  ) {
    return run(async () => {
      await workbenchApi(token).assignMemberRole(task.id, {
        actor,
        duty,
        enabled,
        ...(item ? { item } : {}),
      });
      setStatus(
        duty === "reviewer"
          ? enabled
            ? "已设为裁定者，可审核该任务全部文书"
            : "已取消裁定者权限"
          : enabled
            ? "已添加标注分工"
            : "已取消该文书标注分工，历史提交仍保留",
      );
      await refreshAfterChange(true);
    });
  }

  function changeManager(actor: string, enabled: boolean) {
    return run(async () => {
      await workbenchApi(token).setManager(task.id, { actor, enabled });
      setStatus(enabled ? "已设为管理者" : "已取消管理者权限");
      await refreshAfterChange(true);
    });
  }

  const [pendingRemove, setPendingRemove] = useState<{
    actor: string;
    item?: string;
    name: string;
  } | null>(null);

  function askRemoveAnnotator(actor: string, item: string) {
    setPendingRemove({
      actor,
      item,
      name: personByActor(actor)?.display || actor,
    });
  }

  function askRemoveParticipant(actor: string) {
    const person = statusList.find((entry) => entry.actor === actor);
    setPendingRemove({ actor, name: person?.display || actor });
    setMenuActor("");
  }

  function confirmPendingRemove() {
    const pending = pendingRemove;
    if (!pending) return;
    return run(async () => {
      setPendingRemove(null);
      if (pending.item) {
        await workbenchApi(token).assignMemberRole(task.id, {
          actor: pending.actor,
          item: pending.item,
          duty: "annotator",
          enabled: false,
        });
        setStatus("已移除标注分工，历史提交仍保留");
        await refreshAfterChange();
        return;
      }
      await workbenchApi(token).removeParticipant(task.id, pending.actor);
      setStatus("已从任务中移除，历史记录仍保留");
      await refreshAfterChange(true);
    });
  }

  const [menuActor, setMenuActor] = useState("");
  const menuCloseRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menuActor) return;
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node | null;
      if (!target) return;
      if (menuCloseRef.current?.contains(target)) return;
      if ((target as HTMLElement).closest?.(".member-more")) return;
      setMenuActor("");
    }
    document.addEventListener("pointerdown", onPointerDown, true);
    return () =>
      document.removeEventListener("pointerdown", onPointerDown, true);
  }, [menuActor]);

  const [memberActor, setMemberActor] = useState("");
  const memberPerson = statusList.find((entry) => entry.actor === memberActor);

  function openMemberPanel(actor: string) {
    setMenuActor("");
    setMemberActor(actor);
  }

  const [docId, setDocId] = useState("");
  const [docQuery, setDocQuery] = useState("");
  const [docPicked, setDocPicked] = useState<string[]>([]);
  const docItem = items.find((item) => item.id === docId);
  const docCandidates = roster.filter(
    (person) =>
      (person.display ?? "")
        .toLocaleLowerCase()
        .includes(docQuery.trim().toLocaleLowerCase()) &&
      !hasDuty(docId, person.actor, "annotator"),
  );

  function openDocPanel(itemId: string) {
    setDocId(itemId);
    setDocQuery("");
    setDocPicked([]);
  }

  function addDocAnnotators() {
    const item = docItem;
    if (!item || !docPicked.length) return;
    return run(async () => {
      await workbenchApi(token).assignAnnotators(task.id, {
        actors: docPicked,
        items: [item.id],
      });
      setStatus(`已添加 ${docPicked.length} 位标注人员`);
      setDocPicked([]);
      await refreshAfterChange();
    });
  }

  function docLabels() {
    const fallback = kindLabels(items);
    return items.map((item, index) => {
      const meta = item.metadata ?? {};
      const title =
        typeof meta.title === "string" && meta.title.trim()
          ? meta.title.trim()
          : "";
      if (title) return title;
      const candidate = [
        meta.cause,
        meta.caseName,
        meta.caseTitle,
        item.kind,
      ].find((value) => typeof value === "string" && value.trim()) as
        string | undefined;
      return (candidate ?? fallback[index] ?? `文书 ${index + 1}`).trim();
    });
  }
  const labels = useMemo(docLabels, [items]);
  function docLabel(item: TaskProgressItem) {
    const index = items.findIndex((entry) => entry.id === item.id);
    return labels[index] ?? item.kind ?? `文书 ${index + 1}`;
  }

  function docMetaLine(item: TaskProgressItem) {
    return [
      metaValue(item, "kind") || item.kind,
      metaValue(item, "category"),
      metaValue(item, "cause"),
    ].filter(Boolean);
  }

  const filterOptions = useMemo(() => {
    const collect = (key: string) =>
      [
        ...new Set(items.map((item) => metaValue(item, key)).filter(Boolean)),
      ].sort((a, b) => a.localeCompare(b, "zh-CN"));
    return {
      kinds: collect("kind"),
      categories: collect("category"),
      causes: collect("cause"),
    };
  }, [items]);

  const annotatorOptions = useMemo(() => {
    const actors = new Set<string>();
    for (const item of items) {
      for (const entry of participantsOf(item)) {
        if (entry.role === "annotator") actors.add(entry.actor);
      }
    }
    return [...actors]
      .map((actor) => ({
        actor,
        display: rosterByActor.get(actor)?.display || actor,
      }))
      .sort((a, b) => a.display.localeCompare(b.display, "zh-CN"));
  }, [items, rosterByActor]);

  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [filterOpen, setFilterOpen] = useState(false);

  function detailOf(item: TaskProgressItem) {
    if (task.teaching) {
      if (!item.assigned) return "unassigned";
      if (item.exported) return "exported";
      if (item.final) return "finalized";
      if ((item.submitted ?? 0) >= (item.assigned ?? 0)) return "reviewing";
      return "annotating";
    }
    return documentProgress(item, Boolean(task.workflow)).detail;
  }

  const filteredItems = useMemo(
    () =>
      items.filter((item) => {
        if (
          filters.kind &&
          (metaValue(item, "kind") || item.kind) !== filters.kind
        )
          return false;
        if (
          filters.category &&
          metaValue(item, "category") !== filters.category
        )
          return false;
        if (filters.cause && metaValue(item, "cause") !== filters.cause)
          return false;
        if (filters.status && detailOf(item) !== filters.status) return false;
        if (filters.annotator) {
          const annotators = assignedAnnotators(item).map(
            (person) => person.actor,
          );
          if (filters.annotator === "__none__") {
            if (annotators.length) return false;
          } else if (!annotators.includes(filters.annotator)) {
            return false;
          }
        }
        return true;
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, filters, task.teaching, task.workflow, rosterByActor],
  );

  const activeFilters = useMemo(() => {
    const chips: { key: keyof Filters; label: string; value: string }[] = [];
    if (filters.kind)
      chips.push({ key: "kind", label: "文书类型", value: filters.kind });
    if (filters.category)
      chips.push({
        key: "category",
        label: "案件性质",
        value: filters.category,
      });
    if (filters.cause)
      chips.push({ key: "cause", label: "案由", value: filters.cause });
    if (filters.status) {
      const label =
        STATUS_OPTIONS.find((entry) => entry.value === filters.status)?.label ||
        filters.status;
      chips.push({ key: "status", label: "当前状态", value: label });
    }
    if (filters.annotator) {
      const label =
        filters.annotator === "__none__"
          ? "未分配标注人员"
          : rosterByActor.get(filters.annotator)?.display || filters.annotator;
      chips.push({ key: "annotator", label: "标注人员", value: label });
    }
    return chips;
  }, [filters, rosterByActor]);

  const [selectedDocs, setSelectedDocs] = useState<string[]>([]);
  useEffect(() => {
    setSelectedDocs([]);
  }, [
    filters.kind,
    filters.category,
    filters.cause,
    filters.status,
    filters.annotator,
  ]);
  useEffect(() => {
    const existing = new Set(items.map((item) => item.id));
    setSelectedDocs((current) => current.filter((id) => existing.has(id)));
  }, [items]);

  const selectedItems = items.filter((item) => selectedDocs.includes(item.id));
  const selectedAssignable = selectedItems.filter(
    (item) => !item.closed && !item.final,
  );
  const allFilteredSelected =
    filteredItems.length > 0 &&
    filteredItems.every((item) => selectedDocs.includes(item.id));
  const someFilteredSelected =
    filteredItems.some((item) => selectedDocs.includes(item.id)) &&
    !allFilteredSelected;
  const selectAllRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someFilteredSelected;
    }
  }, [someFilteredSelected]);

  function toggleDoc(id: string) {
    setSelectedDocs((current) =>
      current.includes(id)
        ? current.filter((entry) => entry !== id)
        : [...current, id],
    );
  }

  function toggleAllFiltered() {
    if (allFilteredSelected) {
      const visible = new Set(filteredItems.map((item) => item.id));
      setSelectedDocs((current) => current.filter((id) => !visible.has(id)));
    } else {
      setSelectedDocs((current) => [
        ...new Set([...current, ...filteredItems.map((item) => item.id)]),
      ]);
    }
  }

  function setFilter<K extends keyof Filters>(key: K, value: string) {
    setFilters((current) => ({ ...current, [key]: value }));
  }

  function clearFilters() {
    setFilters(EMPTY_FILTERS);
  }

  const [assignOpen, setAssignOpen] = useState(false);
  function openAssign() {
    if (!selectedAssignable.length) return;
    setAssignOpen(true);
  }
  function assignDone() {
    setAssignOpen(false);
    setSelectedDocs([]);
    setStatus("已完成分配标注");
    void run(async () => {
      await refreshAfterChange();
    });
  }

  function handleInviteChanged() {
    void loadRoster();
    changedRef.current?.();
  }

  const activeFilterCount = activeFilters.length;
  const showPeopleLoading = useDelayedFlag(loading && !rosterReady, 260);
  const showDocsLoading = useDelayedFlag(rowsLoading && !items.length, 260);
  const assigned = docItem ? assignedAnnotators(docItem) : [];

  const memberName = memberPerson?.display || "成员";
  const docTitle = docItem ? docLabel(docItem) : "文书";

  const roleControls = (person: MemberPerson) => {
    const managerControl = (() => {
      if (person.creator) {
        return (
          <span
            className="role-icon has-tip selected role-manager"
            role="img"
            aria-label="创建者"
            data-tip="创建者"
          >
            <Icon name="shield" size={16} />
          </span>
        );
      }
      if (person.isManager) {
        if (!canManageManagers) {
          return (
            <span
              className="role-icon has-tip selected role-manager"
              role="img"
              aria-label="管理者"
              data-tip="管理者"
            >
              <Icon name="shield" size={16} />
            </span>
          );
        }
        return (
          <button
            type="button"
            className="role-icon has-tip selected role-manager"
            aria-label="取消管理者"
            data-tip="取消管理者"
            aria-pressed="true"
            disabled={busy}
            onClick={() => void changeManager(person.actor, false)}
          >
            <Icon name="shield" size={16} />
          </button>
        );
      }
      if (!canManageManagers) return null;
      return (
        <button
          type="button"
          className="role-icon has-tip grantable"
          aria-label="设为管理者"
          data-tip="设为管理者"
          aria-pressed="false"
          disabled={busy}
          onClick={() => void changeManager(person.actor, true)}
        >
          <Icon name="shield" size={16} />
        </button>
      );
    })();

    const reviewerControl = (() => {
      if (person.review) {
        if (!canManageReviewers) {
          return (
            <span
              className="role-icon has-tip selected"
              role="img"
              aria-label="裁定者"
              data-tip="裁定者"
            >
              <Icon name="gavel" size={16} />
            </span>
          );
        }
        return (
          <button
            type="button"
            className="role-icon has-tip selected"
            aria-label="取消裁定者"
            data-tip="取消裁定者"
            aria-pressed="true"
            disabled={busy}
            onClick={() => void setDuty(person.actor, "reviewer", false)}
          >
            <Icon name="gavel" size={16} />
          </button>
        );
      }
      if (!canManageReviewers) return null;
      return (
        <button
          type="button"
          className="role-icon has-tip grantable"
          aria-label="设为裁定者"
          data-tip="设为裁定者"
          aria-pressed="false"
          disabled={busy}
          onClick={() => void setDuty(person.actor, "reviewer", true)}
        >
          <Icon name="gavel" size={16} />
        </button>
      );
    })();

    return (
      <>
        {managerControl}
        {reviewerControl}
      </>
    );
  };

  return (
    <>
      {peopleTab ? (
        <section className="member-list" aria-label="参与者列表">
          <div className="doc-list-toolbar member-toolbar">
            <span className="member-toolbar-count">
              {statusList.length
                ? `共 ${statusList.length} 位参与者`
                : "参与者"}
            </span>
          </div>
          {showPeopleLoading ? (
            <p role="status" className="muted small member-loading">
              正在读取参与者…
            </p>
          ) : null}
          {!loading && rosterReady && !statusList.length && !busy ? (
            <p className="empty-message">
              还没有参与者，点击「邀请成员」添加。
            </p>
          ) : null}
          {statusList.map((person) => {
            const canRemove =
              canRemoveParticipants && !person.creator && !person.isManager;
            const hasMenu = canAllocate || canRemove;
            const progressParts: string[] = [];
            if (person.annotatedCount) {
              progressParts.push(
                `标注 ${person.annotatedDone}/${person.annotatedCount}`,
              );
            }
            if (person.reviewCount) {
              progressParts.push(
                `${task.teaching ? "批阅" : "裁定"} ${person.reviewedDone}/${person.reviewCount}`,
              );
            }
            return (
              <div
                key={person.actor}
                className={`member-row team-line${menuActor === person.actor ? " menu-open" : ""}`}
              >
                <TeamAvatar
                  person={{
                    display: person.display || "参与者",
                    avatar: person.avatar,
                  }}
                />
                <div className="member-main">
                  <div className="member-name-line">
                    <UserName>{person.display || "参与者"}</UserName>
                    {person.creator ? (
                      <span className="role-chip">创建者</span>
                    ) : null}
                  </div>
                  <small className="muted member-progress">
                    {progressParts.length
                      ? progressParts.join(" · ")
                      : "尚未分配"}
                  </small>
                </div>
                <div className="member-actions">
                  {roleControls(person)}
                  {hasMenu ? (
                    <div className="member-more">
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={`${person.display || "参与者"}的更多操作`}
                        aria-expanded={menuActor === person.actor}
                        title="更多操作"
                        onClick={() =>
                          setMenuActor((current) =>
                            current === person.actor ? "" : person.actor,
                          )
                        }
                      >
                        <Icon name="more-horizontal" size={16} />
                      </button>
                      {menuActor === person.actor ? (
                        <div
                          ref={menuCloseRef}
                          className="member-menu"
                          role="menu"
                          aria-label={`${person.display || "参与者"}的操作`}
                        >
                          {canAllocate ? (
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => openMemberPanel(person.actor)}
                            >
                              分配文书
                            </button>
                          ) : null}
                          {canRemove ? (
                            <button
                              type="button"
                              role="menuitem"
                              className="danger"
                              onClick={() => askRemoveParticipant(person.actor)}
                            >
                              从任务中移除
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })}
        </section>
      ) : showDocsLoading ? (
        <div
          className="doc-list-skeleton"
          role="status"
          aria-label="正在读取文书"
        >
          <span className="skeleton-line" />
          <span className="skeleton-line" />
          <span className="skeleton-line short" />
        </div>
      ) : (
        <>
          <div className="doc-list-toolbar">
            <div className="doc-toolbar-main">
              <label className="doc-select-all">
                <input
                  ref={selectAllRef}
                  type="checkbox"
                  checked={allFilteredSelected}
                  disabled={!filteredItems.length}
                  aria-label="全选筛选结果"
                  onChange={toggleAllFiltered}
                />
                <span>
                  {filteredItems.length !== items.length
                    ? `筛选结果 ${filteredItems.length} / ${items.length} 份`
                    : `全部 ${items.length} 份`}
                </span>
              </label>
              {selectedDocs.length ? (
                <>
                  <span className="batch-count">
                    已选 {selectedDocs.length} 份
                  </span>
                  <button
                    type="button"
                    className="primary btn-sm"
                    disabled={busy || !selectedAssignable.length}
                    onClick={openAssign}
                  >
                    分配标注
                  </button>
                  <button
                    type="button"
                    className="quiet btn-sm"
                    onClick={() => setSelectedDocs([])}
                  >
                    取消选择
                  </button>
                </>
              ) : null}
            </div>
            <div className="doc-toolbar-actions">
              {onAddDocuments ? (
                <button
                  type="button"
                  className="quiet btn-sm add-doc-btn"
                  disabled={busy}
                  onClick={onAddDocuments}
                >
                  <Icon name="plus" size={14} />
                  添加文书
                </button>
              ) : null}
              <button
                type="button"
                className={`quiet btn-sm docs-filter-toggle${
                  activeFilterCount ? " active" : ""
                }`}
                aria-expanded={filterOpen}
                aria-controls="task-doc-filters"
                disabled={!items.length}
                onClick={() => setFilterOpen((current) => !current)}
              >
                <Icon name="filter" size={14} />
                筛选
                {activeFilterCount ? `（${activeFilterCount}）` : ""}
              </button>
              <button
                type="button"
                className="quiet btn-sm docs-export-btn"
                disabled={busy || !items.length}
                onClick={() => onExport([...selectedDocs])}
              >
                {selectedDocs.length
                  ? `导出所选（${selectedDocs.length}）`
                  : "导出成果"}
              </button>
            </div>
          </div>
          {filterOpen && items.length ? (
            <div
              id="task-doc-filters"
              className="doc-filter-panel"
              role="group"
              aria-label="筛选文书"
            >
              <label className="compact-field">
                <span>文书类型</span>
                <Select
                  value={filters.kind}
                  aria-label="按文书类型筛选"
                  onChange={(event) => setFilter("kind", event.target.value)}
                >
                  <option value="">全部类型</option>
                  {filterOptions.kinds.map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </Select>
              </label>
              <label className="compact-field">
                <span>案件性质</span>
                <Select
                  value={filters.category}
                  aria-label="按案件性质筛选"
                  onChange={(event) =>
                    setFilter("category", event.target.value)
                  }
                >
                  <option value="">全部</option>
                  {filterOptions.categories.map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </Select>
              </label>
              <label className="compact-field">
                <span>案由</span>
                <Select
                  value={filters.cause}
                  aria-label="按案由筛选"
                  onChange={(event) => setFilter("cause", event.target.value)}
                >
                  <option value="">全部</option>
                  {filterOptions.causes.map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </Select>
              </label>
              <label className="compact-field">
                <span>当前状态</span>
                <Select
                  value={filters.status}
                  aria-label="按当前状态筛选"
                  onChange={(event) => setFilter("status", event.target.value)}
                >
                  <option value="">全部</option>
                  {STATUS_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </Select>
              </label>
              <label className="compact-field">
                <span>标注人员</span>
                <Select
                  value={filters.annotator}
                  aria-label="按标注人员筛选"
                  onChange={(event) =>
                    setFilter("annotator", event.target.value)
                  }
                >
                  <option value="">全部</option>
                  <option value="__none__">未分配标注人员</option>
                  {annotatorOptions.map((option) => (
                    <option key={option.actor} value={option.actor}>
                      {option.display}
                    </option>
                  ))}
                </Select>
              </label>
            </div>
          ) : null}
          {activeFilters.length ? (
            <div className="filter-chips" aria-label="当前筛选条件">
              {activeFilters.map((chip) => (
                <button
                  key={chip.key}
                  type="button"
                  className="filter-chip"
                  aria-label={`移除筛选条件 ${chip.label} ${chip.value}`}
                  onClick={() => setFilter(chip.key, "")}
                >
                  <span>
                    {chip.label}：{chip.value}
                  </span>
                  <Icon name="x" size={12} />
                </button>
              ))}
              <button
                type="button"
                className="quiet btn-sm filter-clear-all"
                onClick={clearFilters}
              >
                清除全部
              </button>
            </div>
          ) : null}
          {!items.length ? (
            <div className="doc-empty-state">
              <p className="empty-message">还没有文书</p>
            </div>
          ) : !filteredItems.length && !busy ? (
            <div className="doc-empty-state">
              <p className="empty-message">没有符合筛选条件的文书</p>
            </div>
          ) : (
            <div className="doc-rows">
              {filteredItems.map((item) => {
                const annotators = assignedAnnotators(item);
                const brief = documentStatusBrief(
                  item,
                  Boolean(task.workflow),
                  Boolean(task.teaching),
                );
                const selected = selectedDocs.includes(item.id);
                const label = docLabel(item);
                const meta = docMetaLine(item);
                return (
                  <div
                    key={item.id}
                    className={`doc-row-item progress-entry${selected ? " selected" : ""}`}
                  >
                    <label className="doc-check">
                      <input
                        type="checkbox"
                        checked={selected}
                        aria-label={`选择 ${label}`}
                        onChange={() => toggleDoc(item.id)}
                      />
                    </label>
                    <div className="doc-main">
                      {onOpenDocument ? (
                        <button
                          type="button"
                          className="doc-open"
                          title="打开工作区"
                          aria-label={`打开 ${label}`}
                          onClick={() => onOpenDocument(item)}
                        >
                          <strong className="doc-name">{label}</strong>
                          <Icon
                            name="chevron-right"
                            size={13}
                            className="doc-open-icon"
                          />
                        </button>
                      ) : (
                        <strong className="doc-name">{label}</strong>
                      )}
                      {meta.length ? (
                        <small className="doc-sub">{meta.join(" · ")}</small>
                      ) : null}
                    </div>
                    <span
                      className={`doc-status-text tone-${brief.tone}`}
                      title={brief.detail}
                    >
                      {brief.text}
                    </span>
                    <button
                      type="button"
                      className="quiet face-stack doc-faces"
                      title="标注人员"
                      aria-label={`${label}标注人员`}
                      onClick={() => openDocPanel(item.id)}
                    >
                      {annotators.slice(0, 3).map((person) => (
                        <TeamAvatar key={person.actor} person={person} />
                      ))}
                      {annotators.length > 3 ? (
                        <span className="team-avatar more">
                          +{annotators.length - 3}
                        </span>
                      ) : null}
                      {!annotators.length ? (
                        <span className="doc-unassigned-face">＋</span>
                      ) : null}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
      {message || status ? (
        <p
          role="status"
          className={`task-message${message ? " form-error" : ""}`}
        >
          {message || status}
        </p>
      ) : null}

      {peopleTab && inviteOpen && onDismiss ? (
        <TaskInviteDialog
          token={token}
          task={{
            id: task.id,
            title: task.title,
            creatorId: task.creatorId,
          }}
          items={items}
          roster={roster}
          onClose={onDismiss}
          onUnauthorized={onUnauthorized}
          onChanged={handleInviteChanged}
          onReadInvitations={() => readInvitationsRef.current?.()}
        />
      ) : null}

      {memberActor ? (
        <Modal
          className="team-dialog member-assign-dialog"
          label={`${memberName} · 标注分工`}
          onClose={() => {
            if (!busy) setMemberActor("");
          }}
        >
          <header>
            <strong>{memberName} · 标注分工</strong>
            <button
              type="button"
              className="quiet"
              aria-label="关闭"
              disabled={busy}
              onClick={() => setMemberActor("")}
            >
              <Icon name="x" size={15} />
            </button>
          </header>
          {!items.length ? <p className="muted small">尚未添加文书</p> : null}
          <p className="muted small">
            取消分工只停止继续编辑，历史提交仍保留。
          </p>
          <div className="member-doc-list">
            {items.map((item) => {
              const assigned = hasDuty(item.id, memberActor, "annotator");
              const brief = documentStatusBrief(
                item,
                Boolean(task.workflow),
                Boolean(task.teaching),
              );
              return (
                <label key={item.id} className="check member-doc-option">
                  <input
                    type="checkbox"
                    disabled={
                      busy ||
                      !canAllocate ||
                      (Boolean(item.closed) && !assigned)
                    }
                    checked={assigned}
                    onChange={() =>
                      void setDuty(memberActor, "annotator", !assigned, item.id)
                    }
                  />
                  <span>{docLabel(item)}</span>
                  <small className="muted">{brief.text}</small>
                </label>
              );
            })}
          </div>
        </Modal>
      ) : null}

      {docItem ? (
        <Modal
          className="team-dialog doc-annotators-dialog"
          label={`${docTitle} · 标注人员`}
          onClose={() => {
            if (!busy) setDocId("");
          }}
        >
          <header>
            <strong>{docTitle} · 标注人员</strong>
            <button
              type="button"
              className="quiet"
              aria-label="关闭"
              disabled={busy}
              onClick={() => setDocId("")}
            >
              <Icon name="x" size={15} />
            </button>
          </header>
          <div className="annotator-dialog">
            <section className="annotator-assigned" aria-label="已分派标注人员">
              <div className="annotator-section-head">
                <span>已分派</span>
                <small className="muted">{assigned.length} 人</small>
              </div>
              {assigned.length ? (
                <div className="annotator-list">
                  {assigned.map((person) => (
                    <div key={person.actor} className="annotator-row team-line">
                      <TeamAvatar person={person} />
                      <div className="annotator-name">
                        <UserName>{person.display || "参与者"}</UserName>
                        <small className="muted">标注者</small>
                      </div>
                      <button
                        type="button"
                        className="quiet btn-sm annotator-remove"
                        aria-label={`移除 ${person.display || "参与者"}`}
                        disabled={busy || !canAllocate}
                        onClick={() =>
                          askRemoveAnnotator(person.actor, docItem.id)
                        }
                      >
                        移除
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="muted small annotator-empty">未分配</p>
              )}
            </section>
            {docItem.closed ? (
              <p className="muted small">提交已关闭，历史提交保留。</p>
            ) : null}
            {!docItem.closed && canAllocate ? (
              <section className="annotator-pick" aria-label="添加标注人员">
                <div className="annotator-section-head">
                  <span>添加标注人员</span>
                </div>
                <input
                  type="search"
                  className="annotator-search"
                  value={docQuery}
                  aria-label="搜索成员"
                  placeholder="搜索任务参与者"
                  onChange={(event) => setDocQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Escape" &&
                      docQuery &&
                      !event.nativeEvent.isComposing
                    ) {
                      event.preventDefault();
                      event.stopPropagation();
                      setDocQuery("");
                    }
                  }}
                />
                {!docCandidates.length ? (
                  <p className="muted small annotator-empty">
                    {roster.length
                      ? "没有其他可添加的参与者"
                      : "还没有可添加的参与者"}
                  </p>
                ) : (
                  <div
                    className="annotator-candidates"
                    role="group"
                    aria-label="可添加的参与者"
                  >
                    {docCandidates.map((person) => (
                      <label
                        key={person.actor}
                        className="annotator-row check annotator-candidate"
                      >
                        <input
                          type="checkbox"
                          checked={docPicked.includes(person.actor)}
                          aria-label={person.display || "参与者"}
                          onChange={() =>
                            setDocPicked((current) =>
                              current.includes(person.actor)
                                ? current.filter(
                                    (entry) => entry !== person.actor,
                                  )
                                : [...current, person.actor],
                            )
                          }
                        />
                        <TeamAvatar person={person} />
                        <span className="annotator-name">
                          <UserName>{person.display || "参与者"}</UserName>
                        </span>
                        {docPicked.includes(person.actor) ? (
                          <span className="annotator-selected-tag">已选</span>
                        ) : null}
                      </label>
                    ))}
                  </div>
                )}
                <div className="annotator-footer">
                  <span className="muted small">
                    已选 {docPicked.length} 位
                  </span>
                  <div className="compact-actions">
                    {docPicked.length ? (
                      <button
                        type="button"
                        className="quiet btn-sm"
                        disabled={busy}
                        onClick={() => setDocPicked([])}
                      >
                        清空
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="primary btn-sm"
                      disabled={!docPicked.length || busy}
                      onClick={() => void addDocAnnotators()}
                    >
                      添加（{docPicked.length}）
                    </button>
                  </div>
                </div>
              </section>
            ) : null}
          </div>
        </Modal>
      ) : null}

      {assignOpen ? (
        <TaskAssignDialog
          token={token}
          task={task}
          selectedItems={selectedItems}
          allItems={items}
          roster={roster}
          onClose={() => setAssignOpen(false)}
          onDone={assignDone}
          onUnauthorized={onUnauthorized}
        />
      ) : null}

      {pendingRemove ? (
        <Modal
          className="stack"
          label="确认移除"
          onClose={() => {
            if (!busy) setPendingRemove(null);
          }}
        >
          <h2>
            {pendingRemove.item
              ? `移除 ${pendingRemove.name} 的标注分工？`
              : `从任务中移除 ${pendingRemove.name}？`}
          </h2>
          <p>
            {pendingRemove.item
              ? "移除后该成员不能继续编辑此文书，已提交的历史版本仍然保留。"
              : "移除后该成员失去此任务的访问权限；其历史提交、裁定和版本记录仍然保留。"}
          </p>
          <div className="dialog-actions">
            <button
              type="button"
              disabled={busy}
              onClick={() => setPendingRemove(null)}
            >
              取消
            </button>
            <button
              type="button"
              className="danger"
              disabled={busy}
              onClick={() => void confirmPendingRemove()}
            >
              确认移除
            </button>
          </div>
        </Modal>
      ) : null}
    </>
  );
}

export default CloudAllocations;
