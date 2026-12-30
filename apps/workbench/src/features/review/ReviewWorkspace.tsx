import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import {
  displayNames,
  expression,
  orderedAnnotations,
  textAt,
  type ArgumentDocument,
} from "@arg/annotation-engine";
import { Select, Icon, UserName } from "@arg/ui";
import {
  ApiError,
  workbenchApi,
  type ApiBody,
  type ApiResult,
} from "../../api";
import { useCloudWrite } from "../../hooks/useCloudWrite";
import { agreementText, pendingDisputes } from "../../cloudRules";
import {
  buildSourceRuns,
  markTones,
  toneFor,
  type SourceRun,
} from "../../annotationView";
import { stageLabel } from "../../taskDisplay";
import type { Assignment } from "../../taskParticipation";
import { ArgumentCanvas } from "../documents/ArgumentCanvas";
import { DocumentSnapshot } from "../documents/DocumentSnapshot";
import "../../styles/components/ReviewWorkspace.css";

type Comparison = ApiResult<"compareSubmissions">;
type Row = Comparison["rows"][number];
type VersionKind = "row" | "draft" | "final";
type VersionOption = {
  key: string;
  label: string;
  display?: string;
  body: ArgumentDocument;
  kind: VersionKind;
  detail: string;
  actor?: string;
};
type VersionMark = {
  id: string;
  number: string;
  label: string;
  text: string;
  span: [number, number];
  tone: number;
};
type VersionRelation = { id: string; text: string; signature: string };
type VersionDetail = { marks: VersionMark[]; relations: VersionRelation[] };
type PickedSpan = { side: "left" | "right"; start: number; end: number };
type Side = "left" | "right";
type VersionDiff = {
  markDiffs: Map<string, string>;
  relationDiffs: Set<string>;
};

export type ReviewWorkspaceHandle = {
  startConfirm(): void;
  selectFinal(): void;
};

export type ReviewWorkspaceProps = {
  token: string;
  assignment: Assignment;
  draft: ArgumentDocument;
  dirty: boolean;
  displayedVersion?: string;
  editorBusy?: boolean;
  saveStatus?: string;
  onConfirmed?: (assignmentId: string) => void;
  onEditDraft?: (document: ArgumentDocument, command?: string) => void;
  onSaveDraft?: () => void;
  onEditMode?: () => void;
  onReloadDraft?: () => void;
  onSync?: () => void;
  onReadiness?: (ready: boolean, reason: string) => void;
  onStageReady?: (ready: boolean) => void;
  onUnauthorized?: (failure: ApiError) => void;
  hideTopline?: boolean;
  ref?: Ref<ReviewWorkspaceHandle>;
};

const outcomeLabels: Record<string, string> = {
  comment: "意见",
  disputed: "提出争议",
  resolved: "解决争议",
  approved: "认可",
  changes: "需修改",
};

const noop = () => undefined;

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function kindLabel(kind: VersionKind) {
  if (kind === "row") return "独立提交";
  if (kind === "draft") return "裁定稿";
  return "当前定稿";
}

function labelOf(
  option: VersionOption,
  annotation: { label: string | null },
  isCut: boolean,
) {
  return annotation.label
    ? (option.body.notation.labels[annotation.label] ?? annotation.label)
    : isCut
      ? "已切割"
      : "待分类";
}

function markLabelFor(
  option: VersionOption | undefined,
  id: string,
  isCut: boolean,
) {
  if (!option || !id) return "";
  const annotation = option.body.annotations.find((item) => item.id === id);
  if (annotation) return labelOf(option, annotation, isCut);
  const edge = option.body.relations.find((item) => item.id === id);
  if (edge) return option.body.notation.relations[edge.kind] ?? edge.kind;
  return "标注";
}

function relationSignature(doc: ArgumentDocument, root: string) {
  const spans = new Map(
    doc.annotations.map((item) => [item.id, item.span.join(":")]),
  );
  const edges = new Map(doc.relations.map((item) => [item.id, item]));
  const visit = (id: string | null, path: ReadonlySet<string>): string => {
    if (!id) return "?";
    const span = spans.get(id);
    if (span) return span;
    const edge = edges.get(id);
    if (!edge || path.has(id)) return "?";
    const next = new Set(path).add(id);
    const args = edge.args.map((arg) => visit(arg, next));
    if (edge.kind === "J" || edge.kind === "I") args.sort();
    return `${edge.kind}(${args.join(",")})`;
  };
  return visit(root, new Set());
}

function buildVersionDetail(
  option: VersionOption | undefined,
  isCut: boolean,
): VersionDetail {
  if (!option) return { marks: [], relations: [] };
  const names = displayNames(option.body);
  const tones = markTones(option.body);
  return {
    marks: orderedAnnotations(option.body).map((annotation) => ({
      id: annotation.id,
      number: names.get(annotation.id) ?? "命题",
      label: labelOf(option, annotation, isCut),
      text: textAt(option.body.source.text, annotation.span),
      span: [annotation.span[0], annotation.span[1]],
      tone: toneFor(tones, annotation.id),
    })),
    relations: option.body.relations.map((relation) => ({
      id: relation.id,
      text: expression(option.body, relation.id, names),
      signature: relationSignature(option.body, relation.id),
    })),
  };
}

function diffVersionDetail(
  mine: VersionDetail,
  other: VersionDetail,
): VersionDiff {
  const otherMarks = new Map(
    other.marks.map((mark) => [`${mark.span[0]}:${mark.span[1]}`, mark]),
  );
  const markDiffs = new Map<string, string>();
  for (const mark of mine.marks) {
    const match = otherMarks.get(`${mark.span[0]}:${mark.span[1]}`);
    if (!match) markDiffs.set(mark.id, "另一侧没有相同边界的命题");
    else if (match.label !== mark.label)
      markDiffs.set(mark.id, `另一侧：${match.label}`);
  }
  const otherRelations = new Set(other.relations.map((item) => item.signature));
  const relationDiffs = new Set(
    mine.relations
      .filter((item) => !otherRelations.has(item.signature))
      .map((item) => item.id),
  );
  return { markDiffs, relationDiffs };
}

function buildOptions(
  comparison: Comparison | undefined,
  draft: ArgumentDocument,
  dirty: boolean,
): VersionOption[] {
  const list: VersionOption[] = (comparison?.rows ?? []).map((row) => ({
    key: "row:" + row.id,
    label: `${row.display || "提交"}的版本`,
    display: row.display || "提交",
    body: row.body,
    kind: "row",
    actor: row.actor,
    detail: `${row.body.annotations.length} 命题 · ${row.body.relations.length} 关系`,
  }));
  list.push({
    key: "draft",
    label: "裁定稿",
    body: draft,
    kind: "draft",
    detail: dirty
      ? "有未保存修改"
      : `${draft.annotations.length} 命题 · ${draft.relations.length} 关系`,
  });
  const decision = comparison?.decisions.find(
    (entry) => entry.id === comparison.current,
  );
  if (decision?.result)
    list.push({
      key: "final:" + decision.id,
      label: "当前定稿",
      body: decision.result,
      kind: "final",
      detail: `${decision.result.annotations.length} 命题 · ${decision.result.relations.length} 关系`,
    });
  return list;
}

function nextSelections(keys: string[], left: string, right: string) {
  const rowKeys = keys.filter((key) => key.startsWith("row:"));
  let nextLeft = left;
  let nextRight = right;
  if (!keys.includes(nextLeft))
    nextLeft =
      rowKeys[0] ?? (keys.includes("draft") ? "draft" : (keys[0] ?? "draft"));
  if (!keys.includes(nextRight)) {
    nextRight =
      rowKeys.find((key) => key !== nextLeft) ??
      (nextLeft !== "draft" ? "draft" : (rowKeys[0] ?? keys[0] ?? "draft"));
  }
  return [nextLeft, nextRight] as const;
}

function charAnchor(pane: HTMLElement) {
  const runs = Array.from(pane.querySelectorAll<HTMLElement>("[data-from]"));
  if (!runs.length) return null;
  const top = pane.getBoundingClientRect().top + 1;
  for (const run of runs) {
    const rect = run.getBoundingClientRect();
    if (rect.bottom > top) {
      const from = Number(run.dataset.from);
      const to = Number(run.dataset.to);
      const height = rect.height || 1;
      const frac = Math.min(0.99, Math.max(0, (top - rect.top) / height));
      return from + (to - from) * frac;
    }
  }
  const last = runs[runs.length - 1]!;
  return Number(last.dataset.to);
}

function applyAnchor(pane: HTMLElement, offset: number) {
  const runs = Array.from(pane.querySelectorAll<HTMLElement>("[data-from]"));
  if (!runs.length) return;
  const run =
    runs.find(
      (entry) =>
        Number(entry.dataset.from) <= offset &&
        offset < Number(entry.dataset.to),
    ) ?? runs[runs.length - 1]!;
  const from = Number(run.dataset.from);
  const to = Number(run.dataset.to);
  const rect = run.getBoundingClientRect();
  const paneTop = pane.getBoundingClientRect().top;
  const relTop = rect.top - paneTop + pane.scrollTop;
  const frac =
    to > from ? Math.min(1, Math.max(0, (offset - from) / (to - from))) : 0;
  pane.scrollTop = Math.max(0, relTop + (rect.height || 1) * frac - 1);
}

function OptionOwner({ option }: { option: VersionOption }) {
  if (option.kind === "row") {
    return (
      <>
        <UserName>{option.display || "提交"}</UserName>的版本
      </>
    );
  }
  return <strong>{option.kind === "draft" ? "裁定稿" : "当前定稿"}</strong>;
}

export function ReviewWorkspace({
  token,
  assignment,
  draft,
  dirty,
  displayedVersion,
  editorBusy,
  saveStatus,
  onConfirmed,
  onEditDraft,
  onSaveDraft,
  onEditMode,
  onReloadDraft,
  onSync,
  onReadiness,
  onStageReady,
  onUnauthorized,
  hideTopline = false,
  ref,
}: ReviewWorkspaceProps) {
  const api = useMemo(() => workbenchApi(token), [token]);
  const id = assignment.id;

  const [results, setResults] = useState<Comparison>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [leftKey, setLeftKey] = useState("");
  const [rightKey, setRightKey] = useState("");
  const [syncScroll, setSyncScroll] = useState(true);
  const [rightView, setRightView] = useState<"review" | "diagram">("review");
  const [showLeft, setShowLeft] = useState(
    () => typeof window === "undefined" || window.innerWidth >= 1360,
  );
  const [showRight, setShowRight] = useState(true);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pickedSpan, setPickedSpan] = useState<PickedSpan>();
  const [noteTarget, setNoteTarget] = useState("");
  const [noteCategory, setNoteCategory] =
    useState<ApiBody<"recordReview">["category"]>("label");
  const [noteOutcome, setNoteOutcome] =
    useState<NonNullable<ApiBody<"recordReview">["outcome"]>>("comment");
  const [noteResolves, setNoteResolves] = useState("");
  const [noteReason, setNoteReason] = useState("");
  const [noteFeedback, setNoteFeedback] = useState("");

  const write = useCloudWrite();
  const writeRef = useRef(write);
  writeRef.current = write;

  const propsRef = useRef({
    assignment,
    draft,
    dirty,
    editorBusy,
    onConfirmed,
    onEditDraft,
    onSaveDraft,
    onEditMode,
    onReloadDraft,
    onSync,
    onReadiness,
    onStageReady,
    onUnauthorized,
  });
  propsRef.current = {
    assignment,
    draft,
    dirty,
    editorBusy,
    onConfirmed,
    onEditDraft,
    onSaveDraft,
    onEditMode,
    onReloadDraft,
    onSync,
    onReadiness,
    onStageReady,
    onUnauthorized,
  };

  const busyRef = useRef(false);
  const aliveRef = useRef(false);
  const loadSeqRef = useRef(0);
  const leftKeyRef = useRef(leftKey);
  leftKeyRef.current = leftKey;
  const rightKeyRef = useRef(rightKey);
  rightKeyRef.current = rightKey;
  const resultsRef = useRef(results);
  resultsRef.current = results;
  const leftPaneRef = useRef<HTMLElement>(null);
  const rightPaneRef = useRef<HTMLElement>(null);
  const programmaticRef = useRef<Side | null>(null);
  const scrollFrameRef = useRef(0);
  const resetFrameRef = useRef(0);
  const pendingAnchorRef = useRef<{ side: Side; anchor: number } | null>(null);
  const canConfirmRef = useRef(false);
  const optionsRef = useRef<VersionOption[]>([]);
  const confirmReasonRef = useRef<HTMLTextAreaElement>(null);

  const rows = useMemo<Row[]>(() => results?.rows ?? [], [results]);
  const stage = results?.stage ?? assignment.stage;
  const isCut = stage === "cut";
  const outputNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of rows) map.set(row.actor, row.display || "提交");
    return map;
  }, [rows]);

  const options = useMemo(
    () => buildOptions(results, draft, dirty),
    [results, draft, dirty],
  );
  optionsRef.current = options;
  const leftOption = useMemo(
    () => options.find((option) => option.key === leftKey),
    [options, leftKey],
  );
  const rightOption = useMemo(
    () => options.find((option) => option.key === rightKey),
    [options, rightKey],
  );

  const leftNames = useMemo(
    () =>
      leftOption ? displayNames(leftOption.body) : new Map<string, string>(),
    [leftOption],
  );
  const rightNames = useMemo(
    () =>
      rightOption ? displayNames(rightOption.body) : new Map<string, string>(),
    [rightOption],
  );
  const leftTones = useMemo(
    () => (leftOption ? markTones(leftOption.body) : new Map<string, number>()),
    [leftOption],
  );
  const rightTones = useMemo(
    () =>
      rightOption ? markTones(rightOption.body) : new Map<string, number>(),
    [rightOption],
  );

  const sourceRuns = useMemo(() => {
    function make(option: VersionOption | undefined): SourceRun[] {
      if (!option) return [];
      const points = Array.from(option.body.source.text);
      return buildSourceRuns(
        points,
        [0, points.length],
        option.body.annotations,
      );
    }
    return { left: make(leftOption), right: make(rightOption) };
  }, [leftOption, rightOption]);

  const leftDetail = useMemo(
    () => buildVersionDetail(leftOption, isCut),
    [leftOption, isCut],
  );
  const rightDetail = useMemo(
    () => buildVersionDetail(rightOption, isCut),
    [rightOption, isCut],
  );
  const leftDiff = useMemo(
    () => diffVersionDetail(leftDetail, rightDetail),
    [leftDetail, rightDetail],
  );
  const rightDiff = useMemo(
    () => diffVersionDetail(rightDetail, leftDetail),
    [rightDetail, leftDetail],
  );

  const currentDecision = results?.decisions.find(
    (entry) => entry.id === results?.current,
  );
  const publishedVersion =
    Boolean(currentDecision) &&
    currentDecision?.result.versionId === draft.versionId;

  const readinessReason = (() => {
    if (!results) return "正在读取提交…";
    if (!rows.length) return "还没有有效提交";
    if (isCut && rows.length < 2) return "当前需要至少两份独立切割提交";
    if (publishedVersion) return "此版本已发布，保存新的裁定稿后可以再次确认";
    if (!displayedVersion || displayedVersion !== draft.versionId)
      return "裁定稿版本已发生变化，请载入或保存裁定稿";
    if (dirty || editorBusy || write.needsRead || write.uncertain)
      return "裁定稿有未保存修改";
    if (!results.ready)
      return rows.length < (results.assigned || 0)
        ? "尚有人员未提交，提交尚未结束"
        : "尚未结束当前阶段提交";
    if (isCut && !draft.annotations.length)
      return "裁定稿还没有命题，请采用提交版本或编辑裁定稿";
    return "";
  })();
  const canConfirm = !readinessReason && !busy;
  canConfirmRef.current = canConfirm;

  const confirmTitle = isCut ? "确认统一切割" : "确认定稿";
  const submitVerb = isCut ? "提交统一切割" : "提交定稿";

  const picked = useMemo(() => {
    if (!pickedSpan) return undefined;
    const option = pickedSpan.side === "left" ? leftOption : rightOption;
    if (!option) return undefined;
    const annotation = option.body.annotations.find(
      (item) =>
        item.span[0] === pickedSpan.start && item.span[1] === pickedSpan.end,
    );
    if (!annotation) return undefined;
    return { side: pickedSpan.side, option, annotation };
  }, [pickedSpan, leftOption, rightOption]);

  const localAdopt = useMemo(() => {
    if (!picked || picked.option.kind === "draft") return undefined;
    const { annotation } = picked;
    const same = draft.annotations.find(
      (item) =>
        item.span[0] === annotation.span[0] &&
        item.span[1] === annotation.span[1],
    );
    if (same) return { kind: "label" as const, annotation, same };
    const overlap = draft.annotations.some(
      (item) =>
        item.span[0] < annotation.span[1] && item.span[1] > annotation.span[0],
    );
    if (overlap) return { kind: "conflict" as const, annotation };
    return { kind: "add" as const, annotation };
  }, [picked, draft]);

  const pickedInfo = useMemo(() => {
    if (!picked) return undefined;
    const { side, option, annotation } = picked;
    const otherOption = side === "left" ? rightOption : leftOption;
    const relationsOf = (opt: VersionOption, annotationId: string) => {
      const names = displayNames(opt.body);
      return opt.body.relations
        .filter((relation) => relation.args.includes(annotationId))
        .map((relation) => expression(opt.body, relation.id, names));
    };
    const same = otherOption?.body.annotations.find(
      (item) =>
        item.span[0] === annotation.span[0] &&
        item.span[1] === annotation.span[1],
    );
    const overlap = otherOption
      ? otherOption.body.annotations.filter(
          (item) =>
            item !== same &&
            item.span[0] < annotation.span[1] &&
            item.span[1] > annotation.span[0],
        )
      : [];
    const correspondence = options
      .filter((entry) => entry.key !== option.key)
      .map((entry) => {
        const names = displayNames(entry.body);
        const match = entry.body.annotations.find(
          (item) =>
            item.span[0] === annotation.span[0] &&
            item.span[1] === annotation.span[1],
        );
        if (match)
          return {
            option: entry,
            state: "same" as const,
            text: `${names.get(match.id) ?? "命题"} · ${labelOf(entry, match, isCut)}`,
          };
        const hasOverlap = entry.body.annotations.some(
          (item) =>
            item.span[0] < annotation.span[1] &&
            item.span[1] > annotation.span[0],
        );
        if (hasOverlap)
          return { option: entry, state: "overlap" as const, text: "边界不同" };
        return { option: entry, state: "none" as const, text: "未标注" };
      });
    return {
      side,
      otherOption,
      otherSameLabel:
        same && otherOption ? labelOf(otherOption, same, isCut) : undefined,
      otherOverlapLabels: otherOption
        ? overlap.map(
            (item) =>
              `${displayNames(otherOption.body).get(item.id) ?? "命题"} · ${labelOf(otherOption, item, isCut)}`,
          )
        : [],
      ownRelations: relationsOf(option, annotation.id),
      otherRelations:
        same && otherOption ? relationsOf(otherOption, same.id) : [],
      correspondence,
    };
  }, [picked, leftOption, rightOption, options, isCut]);

  const draftMarks = useMemo(() => {
    const ordered = [...draft.annotations].sort(
      (a, b) => a.span[0] - b.span[0],
    );
    const names = displayNames(draft);
    const tones = markTones(draft);
    return ordered.map((annotation) => ({
      id: annotation.id,
      name: names.get(annotation.id) ?? "命题",
      label: annotation.label
        ? (draft.notation.labels[annotation.label] ?? annotation.label)
        : isCut
          ? "已切割"
          : "待分类",
      text: textAt(draft.source.text, annotation.span),
      tone: toneFor(tones, annotation.id),
    }));
  }, [draft, isCut]);

  const draftRelations = useMemo(
    () =>
      draft.relations.map((relation) => ({
        id: relation.id,
        text: expression(draft, relation.id),
      })),
    [draft],
  );

  const handleError = useCallback((error: unknown) => {
    const callbacks = propsRef.current;
    if (error instanceof ApiError && error.status === 401) {
      callbacks.onUnauthorized?.(error);
      return;
    }
    if (error instanceof ApiError && [403, 404].includes(error.status)) {
      setResults(undefined);
      writeRef.current.reset();
    }
    setMessage(
      error instanceof ApiError && error.status === 403
        ? "暂时无法查看。若你也负责标注这篇文书，请先独立提交。"
        : error instanceof Error
          ? error.message
          : "读取裁定信息失败",
    );
  }, []);

  const run = useCallback(
    (action: () => Promise<void>) => {
      if (busyRef.current) return;
      busyRef.current = true;
      setBusy(true);
      setMessage("");
      return action()
        .catch(handleError)
        .finally(() => {
          busyRef.current = false;
          setBusy(false);
        });
    },
    [handleError],
  );

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    const comparison = await api.comparison(id);
    if (seq !== loadSeqRef.current || !aliveRef.current) return;
    const nextOptions = buildOptions(
      comparison,
      propsRef.current.draft,
      propsRef.current.dirty,
    );
    setResults(comparison);
    propsRef.current.onStageReady?.(comparison.ready);
    const keys = nextOptions.map((option) => option.key);
    const [nextLeft, nextRight] = nextSelections(
      keys,
      leftKeyRef.current,
      rightKeyRef.current,
    );
    if (nextLeft !== leftKeyRef.current) {
      leftKeyRef.current = nextLeft;
      setLeftKey(nextLeft);
    }
    if (nextRight !== rightKeyRef.current) {
      rightKeyRef.current = nextRight;
      setRightKey(nextRight);
    }
    setNoteTarget((previous) =>
      comparison.rows.some((row) => row.id === previous)
        ? previous
        : (comparison.rows[0]?.id ?? ""),
    );
    setPickedSpan((previous) => {
      if (!previous) return previous;
      const option = nextOptions.find(
        (entry) =>
          entry.key === (previous.side === "left" ? nextLeft : nextRight),
      );
      const exists = option?.body.annotations.some(
        (item) =>
          item.span[0] === previous.start && item.span[1] === previous.end,
      );
      return exists ? previous : undefined;
    });
  }, [api, id]);

  const refresh = useCallback(
    () =>
      run(async () => {
        await writeRef.current.read(load);
      }),
    [run, load],
  );

  useEffect(() => {
    aliveRef.current = true;
    busyRef.current = true;
    setBusy(true);
    setResults(undefined);
    setMessage("");
    setConfirmOpen(false);
    setPickedSpan(undefined);
    setNoteTarget("");
    setNoteReason("");
    setNoteFeedback("");
    setNoteResolves("");
    leftKeyRef.current = "";
    rightKeyRef.current = "";
    setLeftKey("");
    setRightKey("");
    setRightView("review");
    writeRef.current.reset();
    let cancelled = false;
    void (async () => {
      try {
        await writeRef.current.read(load);
      } catch (error) {
        if (!cancelled && aliveRef.current) handleError(error);
      } finally {
        if (!cancelled) {
          busyRef.current = false;
          setBusy(false);
        }
      }
    })();
    return () => {
      cancelled = true;
      aliveRef.current = false;
      cancelAnimationFrame(scrollFrameRef.current);
      cancelAnimationFrame(resetFrameRef.current);
    };
  }, [token, id, load, handleError]);

  useEffect(() => {
    if (!results) return;
    const keys = options.map((option) => option.key);
    const [nextLeft, nextRight] = nextSelections(
      keys,
      leftKeyRef.current,
      rightKeyRef.current,
    );
    if (nextLeft !== leftKeyRef.current) {
      leftKeyRef.current = nextLeft;
      setLeftKey(nextLeft);
    }
    if (nextRight !== rightKeyRef.current) {
      rightKeyRef.current = nextRight;
      setRightKey(nextRight);
    }
  }, [options, results]);

  useEffect(() => {
    propsRef.current.onReadiness?.(!readinessReason, readinessReason);
  }, [readinessReason]);

  const confirmKey = results
    ? `${results.epoch}:${results.stage}:${results.rows.map((row) => row.id).join(",")}`
    : "";
  const previousConfirmKeyRef = useRef(confirmKey);
  useEffect(() => {
    if (previousConfirmKeyRef.current === confirmKey) return;
    previousConfirmKeyRef.current = confirmKey;
    setConfirmOpen(false);
  }, [confirmKey]);

  useEffect(() => {
    if (noteOutcome !== "resolved" || noteResolves) return;
    const first = pendingDisputes(results?.notes ?? [])[0];
    if (first) setNoteResolves(first.id);
  }, [noteOutcome, noteResolves, results]);

  useEffect(() => {
    const maybeRefresh = () => {
      if (document.visibilityState !== "visible") return;
      if (
        busyRef.current ||
        propsRef.current.dirty ||
        propsRef.current.editorBusy
      )
        return;
      void refresh();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") maybeRefresh();
    };
    window.addEventListener("focus", maybeRefresh);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("focus", maybeRefresh);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [refresh]);

  const previousDisplayedRef = useRef(displayedVersion);
  useEffect(() => {
    if (displayedVersion === previousDisplayedRef.current) return;
    previousDisplayedRef.current = displayedVersion;
    if (!displayedVersion || !resultsRef.current) return;
    if (dirty || editorBusy || busyRef.current) return;
    void refresh();
  }, [displayedVersion, dirty, editorBusy, refresh]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    let previous = window.innerWidth;
    const onResize = () => {
      const width = window.innerWidth;
      if (width < 1100 && previous >= 1100) setShowLeft(false);
      if (width < 900 && previous >= 900) setShowRight(false);
      previous = width;
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const switchVersion = (side: Side, key: string) => {
    const pane = side === "left" ? leftPaneRef.current : rightPaneRef.current;
    const anchor = pane ? charAnchor(pane) : null;
    if (side === "left") {
      leftKeyRef.current = key;
      setLeftKey(key);
    } else {
      rightKeyRef.current = key;
      setRightKey(key);
    }
    setPickedSpan(undefined);
    pendingAnchorRef.current = anchor === null ? null : { side, anchor };
  };

  useLayoutEffect(() => {
    const pending = pendingAnchorRef.current;
    if (!pending) return;
    pendingAnchorRef.current = null;
    const pane =
      pending.side === "left" ? leftPaneRef.current : rightPaneRef.current;
    if (!pane) return;
    programmaticRef.current = pending.side;
    applyAnchor(pane, pending.anchor);
    cancelAnimationFrame(resetFrameRef.current);
    resetFrameRef.current = requestAnimationFrame(() => {
      if (programmaticRef.current === pending.side)
        programmaticRef.current = null;
    });
  }, [leftKey, rightKey]);

  const onPaneScroll = (side: Side) => {
    if (programmaticRef.current === side) return;
    if (!syncScroll) return;
    const pane = side === "left" ? leftPaneRef.current : rightPaneRef.current;
    const otherSide: Side = side === "left" ? "right" : "left";
    const other =
      otherSide === "left" ? leftPaneRef.current : rightPaneRef.current;
    if (!pane || !other) return;
    cancelAnimationFrame(scrollFrameRef.current);
    scrollFrameRef.current = requestAnimationFrame(() => {
      const anchor = charAnchor(pane);
      if (anchor === null) return;
      programmaticRef.current = otherSide;
      applyAnchor(other, anchor);
      cancelAnimationFrame(resetFrameRef.current);
      resetFrameRef.current = requestAnimationFrame(() => {
        if (programmaticRef.current === otherSide)
          programmaticRef.current = null;
      });
    });
  };

  const selectMark = (side: Side, ids: string[]) => {
    if (!ids.length) return;
    const option = side === "left" ? leftOption : rightOption;
    if (!option) return;
    const annotation = option.body.annotations.find(
      (item) => item.id === ids[0],
    );
    if (!annotation) return;
    setPickedSpan({
      side,
      start: annotation.span[0],
      end: annotation.span[1],
    });
  };

  const isRunPicked = (side: Side, ids: string[]) => {
    if (!pickedSpan || pickedSpan.side !== side) return false;
    const option = side === "left" ? leftOption : rightOption;
    return Boolean(
      option?.body.annotations.some(
        (item) =>
          ids.includes(item.id) &&
          item.span[0] === pickedSpan.start &&
          item.span[1] === pickedSpan.end,
      ),
    );
  };

  const isRunRelated = (side: Side, run: SourceRun) => {
    if (!pickedSpan || pickedSpan.side === side) return false;
    if (!run.ids.length) return false;
    return run.from < pickedSpan.end && run.to > pickedSpan.start;
  };

  const adoptLocal = () => {
    if (!localAdopt || localAdopt.kind === "conflict") return;
    const annotation = localAdopt.annotation;
    const next = clone(propsRef.current.draft);
    if (localAdopt.kind === "label") {
      const sameId = localAdopt.same.id;
      next.annotations = next.annotations.map((item) =>
        item.id === sameId
          ? { ...item, label: isCut ? null : annotation.label }
          : item,
      );
    } else {
      next.annotations.push({
        id: crypto.randomUUID(),
        span: [annotation.span[0], annotation.span[1]] as [number, number],
        label: isCut ? null : annotation.label,
      });
      next.annotations.sort((a, b) => a.span[0] - b.span[0]);
    }
    propsRef.current.onEditDraft?.(
      next,
      isCut ? "采用局部切割" : "采用局部标注",
    );
    setPickedSpan(undefined);
  };

  const adoptWhole = (side: Side) => {
    const option = side === "left" ? leftOption : rightOption;
    const currentDraft = propsRef.current.draft;
    if (!option || propsRef.current.dirty || propsRef.current.editorBusy)
      return;
    if (
      option.body.source.revisionId !== currentDraft.source.revisionId ||
      option.body.source.text !== currentDraft.source.text
    ) {
      setMessage("该版本与当前题面原文不同，请刷新后核对。");
      return;
    }
    const next = clone(currentDraft);
    const source = clone(option.body);
    if (isCut) {
      next.annotations = source.annotations.map((item) => ({
        id: item.id,
        span: [item.span[0], item.span[1]] as [number, number],
        label: null,
      }));
      next.relations = [];
      next.layout = {};
    } else {
      next.annotations = source.annotations;
      next.relations = source.relations;
      next.layout = source.layout;
    }
    propsRef.current.onEditDraft?.(
      next,
      isCut ? "采用完整切割版本" : "采用完整标注版本",
    );
    setMessage(`已采用${option.label}作为裁定稿基础，可继续调整后保存。`);
  };

  const startConfirm = useCallback(() => {
    if (!canConfirmRef.current) return;
    setConfirmOpen(true);
  }, []);

  const selectFinal = useCallback(() => {
    const option = optionsRef.current.find((entry) => entry.kind === "final");
    if (!option) {
      setMessage("当前还没有定稿。");
      return;
    }
    rightKeyRef.current = option.key;
    setRightKey(option.key);
    setRightView("review");
  }, []);

  useImperativeHandle(ref, () => ({ startConfirm, selectFinal }), [
    startConfirm,
    selectFinal,
  ]);

  const submitDecision = async () => {
    if (busyRef.current) return;
    const current = resultsRef.current;
    if (!current || !canConfirmRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setMessage("");
    try {
      const latest = await api.comparison(id);
      if (!aliveRef.current) return;
      const currentVersions = current.rows
        .map((row) => `${row.id}:${row.version}`)
        .join(",");
      const latestVersions = latest.rows
        .map((row) => `${row.id}:${row.version}`)
        .join(",");
      if (
        latest.epoch !== current.epoch ||
        latest.current !== current.current ||
        latest.stage !== current.stage ||
        latestVersions !== currentVersions ||
        !latest.ready
      ) {
        const nextOptions = buildOptions(
          latest,
          propsRef.current.draft,
          propsRef.current.dirty,
        );
        setResults(latest);
        propsRef.current.onStageReady?.(latest.ready);
        const [nextLeft, nextRight] = nextSelections(
          nextOptions.map((option) => option.key),
          leftKeyRef.current,
          rightKeyRef.current,
        );
        if (nextLeft !== leftKeyRef.current) {
          leftKeyRef.current = nextLeft;
          setLeftKey(nextLeft);
        }
        if (nextRight !== rightKeyRef.current) {
          rightKeyRef.current = nextRight;
          setRightKey(nextRight);
        }
        setConfirmOpen(false);
        setMessage("裁定依据已更新，请核对新的阶段、提交和草稿版本后重新确认");
        return;
      }
      const [first, ...rest] = latest.rows.map((row) => row.id);
      if (!first) return;
      const targets: [string, ...string[]] = [first, ...rest];
      const body: ApiBody<"decideCase"> = {
        epoch: latest.epoch,
        expectedFinal: latest.current ?? null,
        version: propsRef.current.draft.versionId,
        targets,
        reason: confirmReasonRef.current?.value.trim() || "人工比对后确认",
      };
      const accepted = await writeRef.current.send(
        () => api.decide(id, body),
        () => "已记录裁定",
        "裁定",
        "裁定依据已更新，请核对新的阶段、提交和草稿版本后重新确认",
      );
      setConfirmOpen(false);
      if (accepted) propsRef.current.onConfirmed?.(id);
      const loaded = await writeRef.current.read(load);
      if (!accepted && loaded) {
        setTimeout(() => {
          if (aliveRef.current && writeRef.current.uncertain)
            propsRef.current.onSync?.();
        }, 0);
      }
    } catch (error) {
      if (aliveRef.current) handleError(error);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const recordNote = () =>
    run(async () => {
      if (
        writeRef.current.needsRead ||
        writeRef.current.uncertain ||
        !noteReason.trim()
      )
        return;
      const resolution = resultsRef.current?.notes.find(
        (note) => note.id === noteResolves,
      );
      const targets =
        noteOutcome === "resolved" ? resolution?.targets : [noteTarget];
      if (!targets) return;
      const [firstTarget, ...restTargets] = targets;
      if (!firstTarget) return;
      const body: ApiBody<"recordReview"> = {
        category: noteCategory,
        reason: noteReason.trim(),
        targets: [firstTarget, ...restTargets],
        outcome: noteOutcome,
      };
      if (noteOutcome === "resolved" && resolution)
        body.resolves = resolution.id;
      if (body.targets.length === 1 && noteFeedback.trim())
        body.feedback = noteFeedback.trim();
      await writeRef.current.send(
        () => api.review(id, body),
        () => "已添加批注",
        "批注",
        "其他窗口已更新裁定，请核对刷新后的提交内容再提交",
      );
      setNoteReason("");
      setNoteFeedback("");
      await writeRef.current.read(load);
    });

  const viewNoteTarget = (target: string) => {
    const option = optionsRef.current.find(
      (entry) => entry.key === "row:" + target,
    );
    if (!option) return;
    rightKeyRef.current = option.key;
    setRightKey(option.key);
    setPickedSpan(undefined);
  };

  const renderPane = (side: Side) => {
    const option = side === "left" ? leftOption : rightOption;
    const detail = side === "left" ? leftDetail : rightDetail;
    const diff = side === "left" ? leftDiff : rightDiff;
    const names = side === "left" ? leftNames : rightNames;
    const tones = side === "left" ? leftTones : rightTones;
    const runs = side === "left" ? sourceRuns.left : sourceRuns.right;
    const key = side === "left" ? leftKey : rightKey;
    const paneLabel = side === "left" ? "左侧" : "右侧";
    return (
      <div className="compare-pane" key={side}>
        <header className="compare-head">
          <div className="compare-head-main">
            <Select
              value={key}
              aria-label={side === "left" ? "左侧版本" : "右侧版本"}
              disabled={busy}
              onChange={(event) => switchVersion(side, event.target.value)}
            >
              {options.map((entry) => (
                <option key={entry.key} value={entry.key}>
                  {entry.label}
                </option>
              ))}
            </Select>
            <span className={`compare-kind kind-${option?.kind ?? "none"}`}>
              {option ? kindLabel(option.kind) : "暂无版本"}
            </span>
          </div>
          <small className="compare-meta">{option?.detail || "暂无版本"}</small>
        </header>
        {option && (
          <div className="compare-owner">
            <span className="compare-owner-main">
              {option.kind === "row" ? (
                <>
                  正在查看 <UserName>{option.display || "提交"}</UserName>{" "}
                  的独立提交（只读参考）
                </>
              ) : option.kind === "draft" ? (
                <>
                  正在查看 <strong>当前裁定稿</strong>
                  （采用、采用此处或编辑会修改它）
                </>
              ) : (
                <>
                  正在查看 <strong>当前定稿</strong>（只读参考）
                </>
              )}
            </span>
            <span className="compare-side-tag">{paneLabel}</span>
          </div>
        )}
        {detail.marks.length > 0 && (
          <div className="version-marks" aria-label={`${paneLabel}命题与标签`}>
            {detail.marks.map((mark) => {
              const difference = diff.markDiffs.get(mark.id);
              return (
                <button
                  key={mark.id}
                  type="button"
                  className={`mark-chip tone-${mark.tone}${difference ? " is-diff" : ""}`}
                  title={`${mark.number} · ${mark.label} · ${mark.text}${difference ? `（${difference}）` : ""}`}
                  onClick={() => selectMark(side, [mark.id])}
                >
                  <b>{mark.number}</b>
                  <span>{mark.label}</span>
                  {difference && (
                    <span className="mark-diff-flag" aria-hidden="true">
                      ≠
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
        {detail.relations.length > 0 && (
          <div className="version-relations" aria-label={`${paneLabel}关系`}>
            {detail.relations.map((relation) => (
              <code
                key={relation.id}
                className={
                  diff.relationDiffs.has(relation.id)
                    ? "relation-chip is-diff"
                    : "relation-chip"
                }
                title={
                  diff.relationDiffs.has(relation.id)
                    ? `${relation.text}（另一侧没有相同关系）`
                    : relation.text
                }
              >
                {relation.text}
              </code>
            ))}
          </div>
        )}
        {(detail.marks.length > 0 || detail.relations.length > 0) && (
          <details className="version-details">
            <summary>
              命题与关系明细（{detail.marks.length} 命题 ·{" "}
              {detail.relations.length} 关系）
            </summary>
            <div className="version-detail-body">
              {detail.marks.map((mark) => {
                const difference = diff.markDiffs.get(mark.id);
                return (
                  <div
                    key={mark.id}
                    className={`version-mark tone-${mark.tone}${difference ? " is-diff" : ""}`}
                  >
                    <b>{mark.number}</b>
                    <span>
                      {mark.label} · {mark.text}
                      {difference ? `（${difference}）` : ""}
                    </span>
                  </div>
                );
              })}
              {detail.relations.map((relation) => (
                <code
                  key={relation.id}
                  className={
                    diff.relationDiffs.has(relation.id)
                      ? "relation-chip is-diff"
                      : "relation-chip"
                  }
                >
                  {relation.text}
                </code>
              ))}
            </div>
          </details>
        )}
        {option && (
          <article
            ref={side === "left" ? leftPaneRef : rightPaneRef}
            className="review-source-pane"
            aria-label={
              side === "left" ? "左侧完整原文与标注" : "右侧完整原文与标注"
            }
            onScroll={() => onPaneScroll(side)}
          >
            <div className="review-source-inner">
              <div className="review-case-meta">
                <strong>
                  {option.kind === "row" ? (
                    <>
                      <UserName>{option.display || "提交"}</UserName>的版本
                    </>
                  ) : (
                    option.label
                  )}
                </strong>
                {option.kind === "row" ? (
                  <span>独立提交</span>
                ) : option.kind === "draft" ? (
                  <span>裁定稿</span>
                ) : (
                  <span>当前定稿</span>
                )}
              </div>
              <div className="source-text reasoning-block review-source">
                {runs.map((run) => {
                  const ids = run.ids;
                  const classes = [
                    ids.length ? `tone-${toneFor(tones, ids[0])}` : "",
                    ids.length ? "marked" : "",
                    ids.length > 1 ? "overlap" : "",
                    isRunPicked(side, ids) ? "picked" : "",
                    isRunRelated(side, run) ? "corresponding" : "",
                  ]
                    .filter(Boolean)
                    .join(" ");
                  const numberText = run.starting
                    .map((markId) => names.get(markId))
                    .filter((name): name is string => Boolean(name))
                    .join(" · ");
                  const title = ids.length
                    ? ids
                        .map((markId) => {
                          const name = names.get(markId);
                          const label = markLabelFor(option, markId, isCut);
                          const difference = diff.markDiffs.get(markId);
                          return `${name ? name + " · " : ""}${label}${
                            difference ? `（${difference}）` : ""
                          }`;
                        })
                        .join(" / ")
                    : undefined;
                  return (
                    <span
                      key={run.from}
                      data-from={run.from}
                      data-to={run.to}
                      data-number={numberText || undefined}
                      className={classes || undefined}
                      title={title}
                      onClick={() => selectMark(side, ids)}
                    >
                      {run.text}
                    </span>
                  );
                })}
              </div>
            </div>
          </article>
        )}
      </div>
    );
  };

  const columnsClass = [
    "review-columns",
    showLeft ? "" : "left-collapsed",
    showRight ? "" : "right-collapsed",
    rightView === "diagram" && showRight ? "diagram-view" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <section className={`review-workspace${showLeft ? "" : " left-hidden"}`}>
      {!hideTopline ? (
        <div className="review-topline">
          <div className="review-title">
            <strong>
              {assignment.role === "reviewer"
                ? isCut
                  ? "切割裁定"
                  : "标注裁定"
                : "标注比对"}
            </strong>
            <span className="review-stage">{stageLabel(stage)}</span>
            {results?.closed ? (
              <span className="review-closed">提交已结束</span>
            ) : (
              <span className="review-open">
                提交开放中
                {results?.assigned ? (
                  <>
                    {" · "}
                    {results.submitted}/{results.assigned} 已提交
                  </>
                ) : null}
              </span>
            )}
          </div>
        </div>
      ) : null}

      <div className={columnsClass}>
        {showLeft ? (
          <aside
            id="review-draft-pane"
            className="review-draft-pane"
            aria-label="命题与关系"
          >
            <header className="draft-pane-head">
              <div className="draft-pane-title">
                <strong>命题与关系</strong>
                <span className="draft-origin-chip">当前裁定稿</span>
              </div>
              <div className="draft-pane-controls">
                <small>
                  {draftMarks.length} 命题 · {draftRelations.length} 关系
                </small>
                <button
                  type="button"
                  className="quiet icon-btn pane-collapse"
                  aria-expanded="true"
                  aria-controls="review-draft-pane"
                  title="收起命题与关系栏"
                  aria-label="收起命题与关系栏"
                  onClick={() => setShowLeft(false)}
                >
                  <Icon name="chevron-left" size={14} />
                </button>
              </div>
            </header>
            <p className="draft-origin-note">
              以下命题与关系始终来自当前裁定稿，切换左右版本不会修改它。
            </p>
            {!draftMarks.length ? (
              <p className="muted small">
                裁定稿还没有命题，可从右侧采用版本或在编辑裁定稿中标注。
              </p>
            ) : (
              <div className="draft-list">
                {draftMarks.map((mark) => (
                  <div key={mark.id} className={`draft-item tone-${mark.tone}`}>
                    <span className="draft-pill">{mark.name}</span>
                    <div>
                      <strong>{mark.label}</strong>
                      <small title={mark.text}>{mark.text}</small>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {draftRelations.length > 0 && (
              <header className="draft-relation-head">
                <strong>关系</strong>
              </header>
            )}
            <div className="draft-relations">
              {draftRelations.map((relation) => (
                <code key={relation.id}>{relation.text}</code>
              ))}
            </div>
          </aside>
        ) : (
          <aside
            className="review-draft-rail"
            aria-label="命题与关系（已收起）"
          >
            <button
              type="button"
              className="quiet rail-toggle"
              aria-expanded="false"
              aria-controls="review-draft-pane"
              title="展开命题与关系栏"
              aria-label="展开命题与关系栏"
              onClick={() => setShowLeft(true)}
            >
              <Icon name="chevron-right" size={14} />
              <span className="rail-label">命题与关系</span>
            </button>
            <span className="rail-meta">{draftMarks.length} 命题</span>
          </aside>
        )}

        <div className="review-compare">
          <div className="compare-sync-bar">
            <button
              type="button"
              className={`sync-scroll-toggle${syncScroll ? " active" : ""}`}
              aria-pressed={syncScroll}
              title={
                syncScroll
                  ? "同步滚动已开启，点击可关闭"
                  : "同步滚动已关闭，点击可开启"
              }
              onClick={() => setSyncScroll((value) => !value)}
            >
              <Icon name="link" size={14} />
              <span>同步滚动{syncScroll ? "已开启" : "已关闭"}</span>
            </button>
            <small className="sync-hint">
              {syncScroll
                ? "两侧原文按阅读位置联动"
                : "两侧可独立滚动，点击开启联动"}
            </small>
          </div>
          {renderPane("left")}
          {renderPane("right")}
        </div>

        {showRight ? (
          <aside
            id="review-action-pane"
            className="review-action-pane"
            aria-label="裁定操作"
          >
            <div className="action-pane-head">
              <div
                className="segmented action-tabs"
                role="tablist"
                aria-label="裁定视图"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={rightView === "review"}
                  className={rightView === "review" ? "active" : undefined}
                  onClick={() => setRightView("review")}
                >
                  裁定
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={rightView === "diagram"}
                  className={rightView === "diagram" ? "active" : undefined}
                  onClick={() => setRightView("diagram")}
                >
                  论证图
                </button>
              </div>
              <button
                type="button"
                className="quiet icon-btn pane-collapse"
                aria-expanded="true"
                aria-controls="review-action-pane"
                title="收起裁定操作栏"
                aria-label="收起裁定操作栏"
                onClick={() => setShowRight(false)}
              >
                <Icon name="chevron-right" size={14} />
              </button>
            </div>

            {rightView === "diagram" && (
              <div className="review-diagram">
                <ArgumentCanvas
                  doc={draft}
                  selected={null}
                  readonly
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
            )}

            {rightView === "review" && (
              <div className="review-actions stack">
                {!rows.length && (
                  <div className="inset">
                    <p>还没有人提交{stageLabel(stage)}结果。</p>
                    <p className="muted small">
                      标注者提交后可直接在此比对；也可先编辑裁定稿。
                    </p>
                  </div>
                )}
                <p className="action-hint">
                  采用版本、采用此处或编辑裁定稿会修改当前裁定稿，保存后才写入云端；原始提交与定稿只读。
                </p>
                <div className="action-group">
                  <strong>采用整份版本</strong>
                  <p className="muted small">
                    将所选版本的命题、标签与关系整体复制到当前裁定稿作为基础。
                  </p>
                  <div className="adopt-grid">
                    <button
                      type="button"
                      disabled={
                        !leftOption ||
                        busy ||
                        editorBusy ||
                        dirty ||
                        leftOption.kind === "draft"
                      }
                      title={
                        dirty
                          ? "请先保存当前裁定稿修改"
                          : "以左侧版本作为裁定稿基础"
                      }
                      onClick={() => adoptWhole("left")}
                    >
                      采用左侧
                    </button>
                    <button
                      type="button"
                      disabled={
                        !rightOption ||
                        busy ||
                        editorBusy ||
                        dirty ||
                        rightOption.kind === "draft"
                      }
                      title={
                        dirty
                          ? "请先保存当前裁定稿修改"
                          : "以右侧版本作为裁定稿基础"
                      }
                      onClick={() => adoptWhole("right")}
                    >
                      采用右侧
                    </button>
                  </div>
                  <button
                    type="button"
                    className="quiet btn-sm"
                    onClick={() => {
                      rightKeyRef.current = "draft";
                      setRightKey("draft");
                      setRightView("review");
                    }}
                  >
                    查看当前裁定稿
                  </button>
                  {dirty && (
                    <p className="muted small">
                      当前裁定稿有未保存修改，请先保存后再采用整份版本。
                    </p>
                  )}
                </div>

                {picked && (
                  <div className="action-group inset picked-group">
                    <div className="picked-head">
                      <strong>
                        {markLabelFor(
                          picked.option,
                          picked.annotation.id,
                          isCut,
                        )}
                      </strong>
                      <span className="picked-side">
                        {picked.side === "left" ? "左栏" : "右栏"} ·{" "}
                        {kindLabel(picked.option.kind)}
                      </span>
                    </div>
                    <small className="muted picked-text">
                      {textAt(
                        picked.option.body.source.text,
                        picked.annotation.span,
                      )}
                    </small>
                    {pickedInfo && pickedInfo.correspondence.length > 0 && (
                      <div className="picked-correspondence">
                        <small className="muted">在其他版本中的位置</small>
                        <ul className="correspondence-list">
                          {pickedInfo.correspondence.map((entry) => (
                            <li
                              key={entry.option.key}
                              className={`correspondence-${entry.state}`}
                            >
                              <OptionOwner option={entry.option} />
                              <span> · {entry.text}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {pickedInfo &&
                      (pickedInfo.ownRelations.length > 0 ||
                        pickedInfo.otherRelations.length > 0) && (
                        <div className="picked-relations">
                          {pickedInfo.ownRelations.length > 0 && (
                            <small className="muted">
                              本版本关系：{pickedInfo.ownRelations.join("；")}
                            </small>
                          )}
                          {pickedInfo.otherRelations.length > 0 && (
                            <small className="muted">
                              另一侧关系：
                              {pickedInfo.otherRelations.join("；")}
                            </small>
                          )}
                        </div>
                      )}
                    {picked.option.kind === "draft" ? (
                      <small className="muted">当前正在查看裁定稿。</small>
                    ) : localAdopt ? (
                      localAdopt.kind === "conflict" ? (
                        <p className="muted small">
                          该标注边界与裁定稿重叠但范围不同，请在「编辑裁定稿」中手动调整。
                        </p>
                      ) : (
                        <>
                          <p className="muted small">
                            采用此处会修改当前裁定稿（
                            {localAdopt.kind === "label"
                              ? "更新同一位置的标签"
                              : "新增这一处标注"}
                            ）。
                          </p>
                          <button
                            type="button"
                            disabled={busy || editorBusy}
                            onClick={adoptLocal}
                          >
                            采用此处
                          </button>
                        </>
                      )
                    ) : null}
                  </div>
                )}

                <div className="action-group">
                  <button
                    type="button"
                    className="quiet"
                    disabled={busy || editorBusy}
                    onClick={() => propsRef.current.onEditMode?.()}
                  >
                    <Icon name="pen-line" size={14} />
                    编辑裁定稿
                  </button>
                  <p className="muted small">
                    进入编辑器手动调整裁定稿（会修改当前裁定稿）。
                  </p>
                  <button
                    type="button"
                    className="quiet"
                    disabled={!dirty || busy || editorBusy}
                    onClick={() => propsRef.current.onSaveDraft?.()}
                  >
                    保存裁定稿
                  </button>
                  {saveStatus && (
                    <span className="save-state" role="status">
                      {saveStatus}
                    </span>
                  )}
                </div>

                {Boolean(results?.agreement.length) && (
                  <div className="agreement-list">
                    {results?.agreement.map((pair, index) => {
                      const names = pair.actors
                        .map((actor) => outputNames.get(actor))
                        .filter((name): name is string => Boolean(name));
                      return (
                        <p key={index} className="muted small">
                          {names.length
                            ? names.map((name, nameIndex) => (
                                <span key={nameIndex}>
                                  {nameIndex > 0 ? " / " : ""}
                                  <UserName>{name}</UserName>
                                </span>
                              ))
                            : `第 ${index + 1} 组`}
                          {" · "}切割一致率 {agreementText(pair)}
                        </p>
                      );
                    })}
                  </div>
                )}

                <div className="action-group confirm-group">
                  <strong className="confirm-heading">确认条件</strong>
                  <button
                    type="button"
                    className="confirm-trigger"
                    disabled={!canConfirm || confirmOpen}
                    title={readinessReason || confirmTitle}
                    onClick={startConfirm}
                  >
                    {confirmTitle}
                  </button>
                  {readinessReason ? (
                    <p className="muted small" role="status">
                      {readinessReason}
                    </p>
                  ) : (
                    <p className="muted small">
                      已满足确认条件；顶部主操作或此处均可展开确认框，确认前可核对全部依据版本。
                    </p>
                  )}
                  {confirmOpen && (
                    <div className="confirm-box stack">
                      <strong>{confirmTitle}</strong>
                      <p className="muted small">
                        将记录以下你正在确认的当前提交版本作为裁定依据：
                      </p>
                      <ul className="basis-list">
                        {rows.map((row) => (
                          <li key={row.id}>
                            <strong>
                              <UserName>{row.display || "提交"}</UserName>
                            </strong>
                            {" · "}
                            {row.body.annotations.length} 命题 ·{" "}
                            {row.body.relations.length} 关系
                          </li>
                        ))}
                      </ul>
                      <p className="muted small">
                        裁定稿版本将作为确认结果；原始提交保持不变。
                      </p>
                      <label>
                        裁定说明（可选）
                        <textarea
                          ref={confirmReasonRef}
                          defaultValue=""
                          maxLength={4000}
                          rows={2}
                          placeholder="默认记录为“人工比对后确认”"
                        />
                      </label>
                      <div className="compact-actions">
                        <button
                          type="button"
                          className="quiet btn-sm"
                          disabled={busy}
                          onClick={() => setConfirmOpen(false)}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          className="primary btn-sm"
                          disabled={!canConfirm}
                          onClick={() => void submitDecision()}
                        >
                          {submitVerb}
                        </button>
                      </div>
                    </div>
                  )}
                  {!displayedVersion && !dirty && (
                    <button
                      type="button"
                      className="quiet btn-sm"
                      disabled={busy || editorBusy}
                      onClick={() => propsRef.current.onReloadDraft?.()}
                    >
                      载入裁定稿
                    </button>
                  )}
                </div>

                <details className="review-disclosure">
                  <summary>批注与争议（{results?.notes.length ?? 0}）</summary>
                  <div className="stack">
                    {(results?.notes ?? []).map((note) => (
                      <div key={note.id} className="note-item">
                        <p>{note.reason}</p>
                        <small className="muted">
                          {outcomeLabels[note.outcome] ?? "批注"} ·{" "}
                          {note.current ? "当前" : "历史"}
                          {note.feedback ? ` · 反馈 ${note.feedback}` : ""}
                        </small>
                        <div className="compact-actions">
                          {note.targets.map((target, index) => (
                            <button
                              key={target}
                              type="button"
                              className="quiet btn-sm"
                              onClick={() => viewNoteTarget(target)}
                            >
                              查看关联提交 {index + 1}
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                    {rows.length > 0 && (
                      <form
                        className="stack note-form"
                        onSubmit={(event) => {
                          event.preventDefault();
                          void recordNote();
                        }}
                      >
                        <label>
                          关联提交
                          <Select
                            value={noteTarget}
                            onChange={(event) => {
                              setNoteTarget(event.target.value);
                              setNoteFeedback("");
                            }}
                          >
                            {rows.map((row) => (
                              <option key={row.id} value={row.id}>
                                {row.display || "提交"}
                              </option>
                            ))}
                          </Select>
                        </label>
                        <label>
                          分类
                          <Select
                            value={noteCategory}
                            onChange={(event) =>
                              setNoteCategory(
                                event.target
                                  .value as ApiBody<"recordReview">["category"],
                              )
                            }
                          >
                            <option value="label">标签</option>
                            <option value="cut">切分</option>
                            <option value="relation">关系</option>
                            <option value="graph">图示</option>
                            <option value="expert">专业判断</option>
                          </Select>
                        </label>
                        <label>
                          意见类型
                          <Select
                            value={noteOutcome}
                            onChange={(event) => {
                              const value = event.target.value as NonNullable<
                                ApiBody<"recordReview">["outcome"]
                              >;
                              setNoteOutcome(value);
                              if (value === "resolved" && !noteResolves) {
                                const first = pendingDisputes(
                                  results?.notes ?? [],
                                )[0];
                                if (first) setNoteResolves(first.id);
                              }
                            }}
                          >
                            <option value="comment">意见</option>
                            <option value="disputed">提出争议</option>
                            <option value="resolved">解决争议</option>
                          </Select>
                        </label>
                        {noteOutcome === "resolved" && (
                          <label>
                            待解决争议
                            <Select
                              value={noteResolves}
                              onChange={(event) =>
                                setNoteResolves(event.target.value)
                              }
                            >
                              {pendingDisputes(results?.notes ?? []).map(
                                (note) => (
                                  <option key={note.id} value={note.id}>
                                    {note.reason}
                                  </option>
                                ),
                              )}
                            </Select>
                          </label>
                        )}
                        <label>
                          批注内容
                          <textarea
                            value={noteReason}
                            required
                            rows={2}
                            onChange={(event) =>
                              setNoteReason(event.target.value)
                            }
                            onInput={(event) =>
                              setNoteReason(event.currentTarget.value)
                            }
                          />
                        </label>
                        <label>
                          发给作者的定向反馈
                          <textarea
                            value={noteFeedback}
                            rows={2}
                            onChange={(event) =>
                              setNoteFeedback(event.target.value)
                            }
                            onInput={(event) =>
                              setNoteFeedback(event.currentTarget.value)
                            }
                          />
                        </label>
                        <button
                          type="submit"
                          className="quiet btn-sm"
                          disabled={
                            busy ||
                            !noteReason.trim() ||
                            (noteOutcome === "resolved" && !noteResolves)
                          }
                        >
                          添加批注
                        </button>
                      </form>
                    )}
                  </div>
                </details>

                <details className="review-disclosure">
                  <summary>
                    裁定记录（{results?.decisions.length ?? 0}）
                  </summary>
                  <div className="stack">
                    {!results?.decisions.length ? (
                      <p className="muted small">暂无裁定记录。</p>
                    ) : null}
                    {(results?.decisions ?? []).map((decision) => {
                      const reviewerName = outputNames.get(decision.reviewer);
                      return (
                        <div key={decision.id} className="decision-item">
                          <strong>
                            {stageLabel(decision.stage)} ·{" "}
                            {decision.method === "automatic"
                              ? "完全一致 · 自动入库"
                              : "人工确认"}
                            {decision.method !== "automatic" && reviewerName ? (
                              <>
                                {" · "}
                                <UserName>{reviewerName}</UserName>
                              </>
                            ) : null}
                            {decision.id === results?.current ? "（当前）" : ""}
                          </strong>
                          <small className="muted">
                            {new Date(decision.created).toLocaleString()} ·{" "}
                            {decision.reason}
                          </small>
                          {(decision.agreement ?? []).map((pair, index) => (
                            <p key={index} className="muted small">
                              当次一致率 {agreementText(pair)}
                            </p>
                          ))}
                          {decision.result && (
                            <DocumentSnapshot
                              key={decision.id}
                              title="查看裁定成果"
                              document={decision.result}
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                </details>
              </div>
            )}
          </aside>
        ) : (
          <aside className="review-action-rail" aria-label="裁定操作（已收起）">
            <button
              type="button"
              className="quiet rail-toggle"
              aria-expanded="false"
              aria-controls="review-action-pane"
              title="展开裁定操作栏"
              aria-label="展开裁定操作栏"
              onClick={() => setShowRight(true)}
            >
              <Icon name="chevron-left" size={14} />
              <span className="rail-label">裁定操作</span>
            </button>
          </aside>
        )}
      </div>

      {write.status && (
        <p role="status" className="review-message">
          {write.status}
        </p>
      )}
      {write.uncertain && !write.needsRead && (
        <button
          type="button"
          className="quiet btn-sm"
          disabled={busy}
          onClick={() => write.reset()}
        >
          已核对记录，开始新的确认
        </button>
      )}
      {message && (
        <p role="status" className="review-message">
          {message}
        </p>
      )}
      {busy && !results && (
        <p role="status" className="review-message">
          正在读取提交与裁定信息…
        </p>
      )}
    </section>
  );
}

export default ReviewWorkspace;
