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
import { createPortal } from "react-dom";
import {
  displayNames,
  expression,
  orderedAnnotations,
  textAt,
  type Annotation,
  type ArgumentDocument,
  type Relation,
} from "@arg/annotation-engine";
import { Select, Icon, Modal, UserName } from "@arg/ui";
import {
  ApiError,
  workbenchApi,
  type ApiBody,
  type ApiResult,
} from "../../api";
import { useCloudWrite } from "../../hooks/useCloudWrite";
import { useDelayedFlag } from "../../hooks/useDelayedFlag";
import { agreementText } from "../../cloudRules";
import {
  buildSourceRuns,
  markTones,
  toneFor,
  type SourceRun,
} from "../../annotationView";
import { stageLabel } from "../../taskDisplay";
import type { Assignment } from "../../taskParticipation";
import {
  applyDiffChoice,
  buildDiffItems,
  diffChoice,
  diffFocusTarget,
  diffSummary,
  relationSpan,
  type DiffChoice,
  type DiffItem,
} from "../../reviewDiff";
import { ArgumentCanvas } from "../documents/ArgumentCanvas";
import { DocumentSnapshot } from "../documents/DocumentSnapshot";
import { ReviewNoteComposer } from "./ReviewNoteComposer";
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
  rowId?: string;
};

type ReviewNote = Comparison["notes"][number];

type ComposerState = {
  mode:
    "selection" | "element" | "relation" | "overall" | "dispute" | "resolve";
  rowId: string;
  targets: string[];
  category: ApiBody<"recordReview">["category"];
  outcome: NonNullable<ApiBody<"recordReview">["outcome"]>;
  resolves?: string;
  element?: string;
  start?: number;
  end?: number;
  quote?: string;
  context?: string;
  floating?: boolean;
  position?: { left: number; top: number };
};

type SelectionAction = {
  side: Side;
  rowId: string;
  start: number;
  end: number;
  quote: string;
  left: number;
  top: number;
  bottom: number;
};

type ActiveNote = { noteId: string; rowId: string };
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
  onEditMode?: (target?: { id: string }) => void;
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
      ? "已划分"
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
    rowId: row.id,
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
  const [pickedRelation, setPickedRelation] = useState<{
    side: Side;
    id: string;
  } | null>(null);
  const [composer, setComposer] = useState<ComposerState | null>(null);
  const [composerError, setComposerError] = useState("");
  const [composerBusy, setComposerBusy] = useState(false);
  const [selectionAction, setSelectionAction] =
    useState<SelectionAction | null>(null);
  const [activeNote, setActiveNote] = useState<ActiveNote | null>(null);
  const [draftPreviewOpen, setDraftPreviewOpen] = useState(false);
  const [diffIndex, setDiffIndex] = useState(0);
  const [historyCount, setHistoryCount] = useState(0);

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
  const pendingNoteFocusRef = useRef<{ side: Side; start: number } | null>(
    null,
  );
  const [omitted, setOmitted] = useState<ReadonlySet<string>>(new Set());
  const diffHistoryRef = useRef<
    { doc: ArgumentDocument; omitted: ReadonlySet<string> }[]
  >([]);
  const composerRef = useRef(composer);
  composerRef.current = composer;
  const activeNoteRef = useRef(activeNote);
  activeNoteRef.current = activeNote;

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
    if (isCut && rows.length < 2) return "当前需要至少两份独立的命题划分提交";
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
      return "裁定稿还没有命题划分，请采用提交版本或编辑裁定稿";
    return "";
  })();
  const canConfirm = !readinessReason && !busy;
  canConfirmRef.current = canConfirm;

  const confirmTitle = isCut ? "确认命题划分" : "确认定稿";
  const submitVerb = isCut ? "确认命题划分并进入标注" : "确认定稿";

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

  const pickedRelationInfo = useMemo(() => {
    if (!pickedRelation) return undefined;
    const option = pickedRelation.side === "left" ? leftOption : rightOption;
    const relation = option?.body.relations.find(
      (entry) => entry.id === pickedRelation.id,
    );
    if (!option || !relation) return undefined;
    const span = relationSpan(option.body, relation.id);
    return {
      side: pickedRelation.side,
      option,
      relation,
      text: expression(option.body, relation.id, displayNames(option.body)),
      category: option.body.notation.relations[relation.kind] ?? relation.kind,
      ...(span ? { span } : {}),
    };
  }, [pickedRelation, leftOption, rightOption]);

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
          ? "已划分"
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

  const diffItems = useMemo<DiffItem[]>(() => {
    if (!leftOption || !rightOption) return [];
    if (leftOption.kind !== "row" || rightOption.kind !== "row") return [];
    if (
      !leftOption.rowId ||
      !rightOption.rowId ||
      leftOption.rowId === rightOption.rowId
    )
      return [];
    return buildDiffItems(leftOption.body, rightOption.body, isCut);
  }, [leftOption, rightOption, isCut]);

  useEffect(() => {
    setDiffIndex(0);
    setOmitted(new Set());
    diffHistoryRef.current = [];
    setHistoryCount(0);
  }, [leftKey, rightKey, results?.stage, results?.epoch]);

  useEffect(() => {
    setDiffIndex((value) => Math.min(value, Math.max(0, diffItems.length - 1)));
  }, [diffItems.length]);

  const currentDiff = diffItems[diffIndex];
  const diffChoices = useMemo<DiffChoice[]>(
    () => diffItems.map((item) => diffChoice(item, draft, isCut, omitted)),
    [diffItems, draft, isCut, omitted],
  );
  const diffStats = useMemo(
    () => diffSummary(diffItems, draft, isCut, omitted),
    [diffItems, draft, isCut, omitted],
  );
  const showLoading = useDelayedFlag(busy && !results && !message, 280);

  const notesByRow = useMemo(() => {
    const map = new Map<
      string,
      { note: ReviewNote; span?: [number, number]; element?: string }[]
    >();
    for (const note of results?.notes ?? []) {
      if (!note.current) continue;
      for (const rowId of note.targets ?? []) {
        const anchor = note.anchors.find((entry) => entry.submission === rowId);
        let span: [number, number] | undefined;
        let element: string | undefined;
        if (anchor?.element) {
          element = anchor.element;
          const row = rows.find((entry) => entry.id === rowId);
          if (row) {
            const annotation = row.body.annotations.find(
              (entry) => entry.id === anchor.element,
            );
            span = annotation
              ? [annotation.span[0], annotation.span[1]]
              : relationSpan(row.body, anchor.element);
          }
        } else if (
          anchor &&
          anchor.start !== undefined &&
          anchor.end !== undefined
        ) {
          span = [anchor.start, anchor.end];
        }
        const list = map.get(rowId) ?? [];
        list.push({
          note,
          ...(span ? { span } : {}),
          ...(element ? { element } : {}),
        });
        map.set(rowId, list);
      }
    }
    return map;
  }, [results?.notes, rows]);

  const rowName = useCallback(
    (rowId: string) =>
      rows.find((row) => row.id === rowId)?.display || "提交者",
    [rows],
  );

  function noteQuote(note: ReviewNote) {
    for (const anchor of note.anchors) {
      if (anchor.quote) return anchor.quote;
      const row = rows.find((entry) => entry.id === anchor.submission);
      if (!row) continue;
      if (anchor.element) {
        const annotation = row.body.annotations.find(
          (entry) => entry.id === anchor.element,
        );
        if (annotation) return textAt(row.body.source.text, annotation.span);
        if (row.body.relations.some((entry) => entry.id === anchor.element))
          return expression(row.body, anchor.element, displayNames(row.body));
      } else if (anchor.start !== undefined && anchor.end !== undefined) {
        return textAt(row.body.source.text, [anchor.start, anchor.end]);
      }
    }
    return "";
  }

  function entrySpan(note: ReviewNote, rowId?: string) {
    for (const targetId of rowId ? [rowId] : (note.targets ?? [])) {
      const anchor = note.anchors.find(
        (entry) => entry.submission === targetId,
      );
      if (!anchor) continue;
      const row = rows.find((entry) => entry.id === targetId);
      if (!row) continue;
      if (anchor.element) {
        const annotation = row.body.annotations.find(
          (entry) => entry.id === anchor.element,
        );
        if (annotation)
          return {
            rowId: targetId,
            side: null,
            span: [annotation.span[0], annotation.span[1]] as [number, number],
          };
        const span = relationSpan(row.body, anchor.element);
        if (span) return { rowId: targetId, side: null, span };
      } else if (anchor.start !== undefined && anchor.end !== undefined) {
        return {
          rowId: targetId,
          side: null,
          span: [anchor.start, anchor.end] as [number, number],
        };
      }
    }
    const fallback = rowId ?? note.targets?.[0];
    return fallback ? { rowId: fallback, side: null, span: null } : null;
  }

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
    setPickedRelation(null);
    setComposer(null);
    setComposerError("");
    setComposerBusy(false);
    setSelectionAction(null);
    setActiveNote(null);
    setDraftPreviewOpen(false);
    setDiffIndex(0);
    diffHistoryRef.current = [];
    setHistoryCount(0);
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
    if (window.getSelection()?.toString().trim()) return;
    if (!ids.length) return;
    const option = side === "left" ? leftOption : rightOption;
    if (!option) return;
    const annotation = option.body.annotations.find(
      (item) => item.id === ids[0],
    );
    if (!annotation) return;
    setPickedRelation(null);
    setPickedSpan({
      side,
      start: annotation.span[0],
      end: annotation.span[1],
    });
  };

  const selectRelation = (side: Side, relationId: string) => {
    const option = side === "left" ? leftOption : rightOption;
    if (!option?.body.relations.some((item) => item.id === relationId)) return;
    setPickedSpan(undefined);
    setPickedRelation({ side, id: relationId });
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
      isCut ? "采用局部命题划分" : "采用局部标注",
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
      isCut ? "采用完整命题划分版本" : "采用完整标注版本",
    );
    setOmitted(new Set(diffItems.map((item) => item.id)));
    diffHistoryRef.current = [];
    setHistoryCount(0);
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

  function scrollPaneTo(side: Side, offset: number) {
    const pane = side === "left" ? leftPaneRef.current : rightPaneRef.current;
    if (!pane) return;
    programmaticRef.current = side;
    applyAnchor(pane, offset);
    cancelAnimationFrame(resetFrameRef.current);
    resetFrameRef.current = requestAnimationFrame(() => {
      if (programmaticRef.current === side) programmaticRef.current = null;
    });
  }

  function scrollToDiff(item: DiffItem) {
    if (!item.region) return;
    for (const side of ["left", "right"] as const) {
      const pane = side === "left" ? leftPaneRef.current : rightPaneRef.current;
      if (!pane) continue;
      programmaticRef.current = side;
      applyAnchor(pane, item.region[0]);
      cancelAnimationFrame(resetFrameRef.current);
      resetFrameRef.current = requestAnimationFrame(() => {
        if (programmaticRef.current === side) programmaticRef.current = null;
      });
    }
  }

  useEffect(() => {
    const pending = pendingNoteFocusRef.current;
    if (!pending) return;
    pendingNoteFocusRef.current = null;
    scrollPaneTo(pending.side, pending.start);
  }, [leftKey, rightKey, activeNote?.noteId]);

  useEffect(() => {
    if (!currentDiff) return;
    if (currentDiff.region) scrollToDiff(currentDiff);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentDiff?.id, leftKey, rightKey, results?.stage, results?.epoch]);

  useEffect(() => {
    if (!selectionAction) return;
    function onPointerDown(event: PointerEvent) {
      const target = event.target as HTMLElement | null;
      if (target?.closest(".review-selection-action")) return;
      if (target?.closest(".review-source-pane")) return;
      setSelectionAction(null);
    }
    document.addEventListener("pointerdown", onPointerDown, true);
    return () =>
      document.removeEventListener("pointerdown", onPointerDown, true);
  }, [selectionAction]);

  function sourceOffset(root: HTMLElement, node: Node, offset: number) {
    const element =
      node.nodeType === Node.TEXT_NODE
        ? node.parentElement
        : (node as HTMLElement | null);
    const run = element?.closest<HTMLElement>("[data-from]");
    if (!run || !root.contains(run)) return null;
    const from = Number(run.dataset.from);
    const pre = document.createRange();
    pre.selectNodeContents(run);
    try {
      pre.setEnd(node, offset);
    } catch {
      return null;
    }
    return from + Array.from(pre.toString()).length;
  }

  function handlePaneSelection(side: Side) {
    const option = side === "left" ? leftOption : rightOption;
    if (!option || option.kind !== "row" || !option.rowId) return;
    const pane = side === "left" ? leftPaneRef.current : rightPaneRef.current;
    const root = pane?.querySelector<HTMLElement>(".review-source");
    const selection = window.getSelection();
    if (
      !root ||
      !selection ||
      selection.rangeCount === 0 ||
      selection.isCollapsed
    ) {
      setSelectionAction((current) =>
        current?.side === side ? null : current,
      );
      return;
    }
    const range = selection.getRangeAt(0);
    if (
      !root.contains(range.startContainer) ||
      !root.contains(range.endContainer)
    )
      return;
    const start = sourceOffset(root, range.startContainer, range.startOffset);
    const end = sourceOffset(root, range.endContainer, range.endOffset);
    if (start === null || end === null || end <= start) return;
    const total = Array.from(option.body.source.text).length;
    if (end > total) return;
    const quote = textAt(option.body.source.text, [start, end]);
    if (!quote.trim()) return;
    const rect = range.getBoundingClientRect();
    setSelectionAction({
      side,
      rowId: option.rowId,
      start,
      end,
      quote,
      left: rect.left,
      top: rect.top,
      bottom: rect.bottom,
    });
  }

  function openSelectionComposer() {
    const action = selectionAction;
    if (!action) return;
    const option = action.side === "left" ? leftOption : rightOption;
    if (!option) return;
    const overlapping = option.body.annotations.some(
      (annotation) =>
        annotation.span[0] < action.end && annotation.span[1] > action.start,
    );
    const category: ApiBody<"recordReview">["category"] = isCut
      ? "cut"
      : overlapping
        ? "label"
        : "expert";
    window.getSelection()?.removeAllRanges();
    setSelectionAction(null);
    setComposerError("");
    setComposer({
      mode: "selection",
      rowId: action.rowId,
      targets: [action.rowId],
      category,
      outcome: "comment",
      start: action.start,
      end: action.end,
      quote: action.quote,
      context: `原文选区 · ${rowName(action.rowId)} 的版本`,
      floating: true,
      position: {
        left: Math.min(
          Math.max(8, action.left),
          Math.max(8, window.innerWidth - 332),
        ),
        top: Math.max(8, Math.min(action.bottom + 8, window.innerHeight - 220)),
      },
    });
  }

  function openElementComposer(option: VersionOption, annotation: Annotation) {
    if (!option.rowId) return;
    setComposerError("");
    setPickedRelation(null);
    setComposer({
      mode: "element",
      rowId: option.rowId,
      targets: [option.rowId],
      category: isCut ? "cut" : "label",
      outcome: "comment",
      element: annotation.id,
      quote: textAt(option.body.source.text, annotation.span),
      context: `${isCut ? "命题划分" : "命题"} · ${rowName(option.rowId)} 的版本`,
    });
  }

  function openRelationComposer(option: VersionOption, relation: Relation) {
    if (!option.rowId) return;
    setComposerError("");
    setPickedSpan(undefined);
    setComposer({
      mode: "relation",
      rowId: option.rowId,
      targets: [option.rowId],
      category: "relation",
      outcome: "comment",
      element: relation.id,
      quote: expression(option.body, relation.id, displayNames(option.body)),
      context: `关系 · ${rowName(option.rowId)} 的版本`,
    });
  }

  function openOverallComposer() {
    const first = rows[0];
    if (!first) return;
    setComposerError("");
    setComposer({
      mode: "overall",
      rowId: first.id,
      targets: [first.id],
      category: "expert",
      outcome: "comment",
      context: "不关联具体位置的整体意见",
    });
  }

  function openDisputeComposer(note: ReviewNote) {
    setComposerError("");
    setComposer({
      mode: "dispute",
      rowId: note.targets[0] ?? "",
      targets: [...note.targets],
      category: note.category as ApiBody<"recordReview">["category"],
      outcome: "disputed",
      quote: note.reason,
      context: "针对已有批注提出争议",
    });
  }

  function openResolveComposer(note: ReviewNote) {
    setComposerError("");
    setComposer({
      mode: "resolve",
      rowId: note.targets[0] ?? "",
      targets: [...note.targets],
      category: note.category as ApiBody<"recordReview">["category"],
      outcome: "resolved",
      resolves: note.id,
      quote: note.reason,
      context: "解决已有争议",
    });
  }

  const submitComposer = async (reason: string, feedback: string) => {
    const current = composerRef.current;
    if (!current || composerBusy || !current.targets.length) return;
    if (writeRef.current.needsRead || writeRef.current.uncertain) {
      setComposerError("请先核对任务状态后再添加批注");
      return;
    }
    const body: ApiBody<"recordReview"> = {
      category: current.category,
      reason,
      targets: current.targets as [string, ...string[]],
      anchors: current.element
        ? [{ submission: current.rowId, element: current.element }]
        : current.start !== undefined && current.end !== undefined
          ? [
              {
                submission: current.rowId,
                start: current.start,
                end: current.end,
                ...(current.quote !== undefined
                  ? { quote: current.quote }
                  : {}),
              },
            ]
          : [],
      outcome: current.outcome,
    };
    if (current.resolves) body.resolves = current.resolves;
    if (feedback && current.targets.length === 1) body.feedback = feedback;
    setComposerBusy(true);
    setComposerError("");
    try {
      const accepted = await writeRef.current.send(
        () => api.review(id, body),
        () => "已添加批注",
        "批注",
        "其他窗口已更新裁定，请核对刷新后的提交内容再提交",
      );
      if (!accepted) {
        setComposerError("批注未提交成功，请核对裁定状态后重试");
        return;
      }
      setComposer(null);
      await writeRef.current.read(load);
    } catch (error) {
      setComposerError(
        error instanceof Error ? error.message : "添加批注失败，请重试",
      );
    } finally {
      setComposerBusy(false);
    }
  };

  function locateNote(note: ReviewNote, rowId?: string) {
    const info = entrySpan(note, rowId);
    if (!info) return;
    const rowKey = "row:" + info.rowId;
    const side: Side = leftOption?.key === rowKey ? "left" : "right";
    if (side === "left" && leftKey !== rowKey) {
      leftKeyRef.current = rowKey;
      setLeftKey(rowKey);
    }
    if (side === "right" && rightKey !== rowKey) {
      rightKeyRef.current = rowKey;
      setRightKey(rowKey);
    }
    setRightView("review");
    setPickedSpan(undefined);
    setPickedRelation(null);
    setActiveNote({ noteId: note.id, rowId: info.rowId });
    if (info.span) {
      const pane = side === "left" ? leftPaneRef.current : rightPaneRef.current;
      const visible =
        side === "left" ? leftKey === rowKey : rightKey === rowKey;
      if (pane && visible) {
        programmaticRef.current = side;
        applyAnchor(pane, info.span[0]);
        pendingNoteFocusRef.current = null;
      } else {
        pendingNoteFocusRef.current = { side, start: info.span[0] };
      }
    }
  }

  function applyCurrentDiff(side: "left" | "right") {
    if (!currentDiff || !leftOption || !rightOption) return;
    if (
      propsRef.current.editorBusy ||
      writeRef.current.needsRead ||
      writeRef.current.uncertain
    ) {
      setMessage("请先保存或核对当前裁定状态后再逐处采用");
      return;
    }
    const chosenDoc = side === "left" ? leftOption.body : rightOption.body;
    const result = applyDiffChoice(
      propsRef.current.draft,
      currentDiff,
      side,
      isCut,
      chosenDoc,
    );
    if (!result.ok) {
      setMessage(result.error);
      return;
    }
    diffHistoryRef.current.push({
      doc: clone(propsRef.current.draft),
      omitted,
    });
    const updated = new Set(omitted);
    if (diffChoice(currentDiff, result.doc, isCut) === "pending")
      updated.add(currentDiff.id);
    else updated.delete(currentDiff.id);
    setOmitted(updated);
    setHistoryCount(diffHistoryRef.current.length);
    propsRef.current.onEditDraft?.(
      result.doc,
      side === "left" ? "采用左侧差异" : "采用右侧差异",
    );
    setMessage(
      `已采用${side === "left" ? "左侧" : "右侧"}：${currentDiff.summary}，保存裁定稿后生效`,
    );
  }

  function undoDiff() {
    const previous = diffHistoryRef.current.pop();
    if (!previous) return;
    setHistoryCount(diffHistoryRef.current.length);
    setOmitted(previous.omitted);
    propsRef.current.onEditDraft?.(previous.doc, "撤销差异采用");
    setMessage("已撤销上一步差异采用");
  }

  function editCurrentDiff() {
    if (!currentDiff) {
      propsRef.current.onEditMode?.();
      return;
    }
    const targetId = diffFocusTarget(currentDiff, propsRef.current.draft);
    propsRef.current.onEditMode?.(targetId ? { id: targetId } : undefined);
  }

  function choiceLabel(choice: DiffChoice) {
    if (choice === "left") return "已采用左侧";
    if (choice === "right") return "已采用右侧";
    if (choice === "custom") return "已调整";
    return "待处理";
  }

  const renderPane = (side: Side) => {
    const option = side === "left" ? leftOption : rightOption;
    const detail = side === "left" ? leftDetail : rightDetail;
    const diff = side === "left" ? leftDiff : rightDiff;
    const names = side === "left" ? leftNames : rightNames;
    const tones = side === "left" ? leftTones : rightTones;
    const runs = side === "left" ? sourceRuns.left : sourceRuns.right;
    const key = side === "left" ? leftKey : rightKey;
    const paneLabel = side === "left" ? "左侧" : "右侧";
    const rowNotes =
      option?.kind === "row" && option.rowId
        ? (notesByRow.get(option.rowId) ?? []).filter(
            (
              entry,
            ): entry is {
              note: ReviewNote;
              span: [number, number];
              element?: string;
            } => Boolean(entry.span),
          )
        : [];
    const markerByRun = new Map<number, typeof rowNotes>();
    for (const entry of rowNotes) {
      const targetRun = runs.find(
        (run) => entry.span[0] >= run.from && entry.span[0] < run.to,
      );
      if (!targetRun) continue;
      const list = markerByRun.get(targetRun.from) ?? [];
      list.push(entry);
      markerByRun.set(targetRun.from, list);
    }
    const activeRange =
      activeNote && option?.rowId === activeNote.rowId
        ? rowNotes.find((entry) => entry.note.id === activeNote.noteId)?.span
        : undefined;
    const diffRegion = currentDiff?.region;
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
              <button
                key={relation.id}
                type="button"
                className={`relation-chip${
                  diff.relationDiffs.has(relation.id) ? " is-diff" : ""
                }${
                  pickedRelation?.side === side &&
                  pickedRelation.id === relation.id
                    ? " picked"
                    : ""
                }`}
                aria-pressed={
                  pickedRelation?.side === side &&
                  pickedRelation.id === relation.id
                }
                title={
                  diff.relationDiffs.has(relation.id)
                    ? `${relation.text}（另一侧没有相同关系）`
                    : relation.text
                }
                onClick={() => selectRelation(side, relation.id)}
              >
                {relation.text}
              </button>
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
                <button
                  key={relation.id}
                  type="button"
                  className={`relation-chip${
                    diff.relationDiffs.has(relation.id) ? " is-diff" : ""
                  }`}
                  onClick={() => selectRelation(side, relation.id)}
                >
                  {relation.text}
                </button>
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
            onMouseUp={() => handlePaneSelection(side)}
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
                  const markers = markerByRun.get(run.from) ?? [];
                  const noteCovered = rowNotes.some(
                    (entry) =>
                      entry.span[0] < run.to && entry.span[1] > run.from,
                  );
                  const noteActive =
                    activeRange !== undefined &&
                    activeRange[0] < run.to &&
                    activeRange[1] > run.from;
                  const diffFocused =
                    diffRegion !== undefined &&
                    diffRegion[0] < run.to &&
                    diffRegion[1] > run.from;
                  const classes = [
                    ids.length ? `tone-${toneFor(tones, ids[0])}` : "",
                    ids.length ? "marked" : "",
                    ids.length > 1 ? "overlap" : "",
                    isRunPicked(side, ids) ? "picked" : "",
                    isRunRelated(side, run) ? "corresponding" : "",
                    noteCovered ? "has-note" : "",
                    noteActive ? "note-active" : "",
                    diffFocused ? "diff-focus" : "",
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
                      {markers.map((entry) => {
                        const index =
                          rowNotes.findIndex(
                            (candidate) => candidate.note.id === entry.note.id,
                          ) + 1;
                        return (
                          <button
                            key={entry.note.id}
                            type="button"
                            className={`source-note-marker outcome-${entry.note.outcome}${
                              activeNote?.noteId === entry.note.id
                                ? " active"
                                : ""
                            }`}
                            data-count={index <= 9 ? String(index) : "+"}
                            aria-label={`批注 ${index}：${entry.note.reason}`}
                            title={entry.note.reason}
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={(event) => {
                              event.stopPropagation();
                              if (option.rowId)
                                locateNote(entry.note, option.rowId);
                            }}
                          />
                        );
                      })}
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
                  ? "命题划分裁定"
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
                <p className="action-hint">保存裁定稿不会改动原始提交。</p>
                {results && rows.length > 1 ? (
                  <section
                    className="action-group diff-panel"
                    aria-label="逐处差异裁定"
                  >
                    <div className="diff-head">
                      <strong>逐处差异</strong>
                      <span className="diff-position">
                        {diffItems.length
                          ? `差异 ${diffIndex + 1} / ${diffItems.length}`
                          : "无差异"}
                      </span>
                    </div>
                    {diffItems.length ? (
                      <>
                        <div className="compact-actions diff-nav">
                          <button
                            type="button"
                            className="quiet btn-sm"
                            disabled={!diffIndex}
                            onClick={() =>
                              setDiffIndex((value) => Math.max(0, value - 1))
                            }
                          >
                            上一处
                          </button>
                          <button
                            type="button"
                            className="quiet btn-sm"
                            disabled={diffIndex >= diffItems.length - 1}
                            onClick={() =>
                              setDiffIndex((value) =>
                                Math.min(diffItems.length - 1, value + 1),
                              )
                            }
                          >
                            下一处
                          </button>
                          <button
                            type="button"
                            className="quiet btn-sm"
                            disabled={!currentDiff?.region}
                            onClick={() => {
                              if (currentDiff) scrollToDiff(currentDiff);
                            }}
                          >
                            定位本处
                          </button>
                        </div>
                        <p className="muted small diff-progress">
                          待处理 {diffStats.pending} · 已处理{" "}
                          {diffItems.length - diffStats.pending}
                          {diffStats.left + diffStats.right + diffStats.custom >
                          0
                            ? `（左 ${diffStats.left} · 右 ${diffStats.right} · 调整 ${diffStats.custom}）`
                            : ""}
                        </p>
                        {currentDiff ? (
                          <div className="diff-current">
                            <div className="diff-current-head">
                              <strong>{currentDiff.summary}</strong>
                              <span
                                className={`diff-state state-${diffChoices[diffIndex] ?? "pending"}`}
                              >
                                {choiceLabel(
                                  diffChoices[diffIndex] ?? "pending",
                                )}
                              </span>
                            </div>
                            {leftOption && rightOption ? (
                              <div className="diff-sides">
                                <div className="diff-side">
                                  <small>左侧提交者</small>
                                  <strong>
                                    <UserName>
                                      {leftOption.display || "提交"}
                                    </UserName>
                                  </strong>
                                  <p>{currentDiff.leftText}</p>
                                </div>
                                <div className="diff-side">
                                  <small>右侧提交者</small>
                                  <strong>
                                    <UserName>
                                      {rightOption.display || "提交"}
                                    </UserName>
                                  </strong>
                                  <p>{currentDiff.rightText}</p>
                                </div>
                              </div>
                            ) : null}
                            {currentDiff.region && leftOption ? (
                              <blockquote className="diff-quote">
                                {textAt(
                                  leftOption.body.source.text,
                                  currentDiff.region,
                                )}
                              </blockquote>
                            ) : null}
                            <div className="diff-actions">
                              <button
                                type="button"
                                className="primary btn-sm"
                                disabled={
                                  busy ||
                                  editorBusy ||
                                  write.needsRead ||
                                  write.uncertain
                                }
                                onClick={() => applyCurrentDiff("left")}
                              >
                                采用左侧
                              </button>
                              <button
                                type="button"
                                className="quiet btn-sm"
                                disabled={busy || editorBusy}
                                onClick={editCurrentDiff}
                              >
                                自行调整
                              </button>
                              <button
                                type="button"
                                className="primary btn-sm"
                                disabled={
                                  busy ||
                                  editorBusy ||
                                  write.needsRead ||
                                  write.uncertain
                                }
                                onClick={() => applyCurrentDiff("right")}
                              >
                                采用右侧
                              </button>
                            </div>
                            <div className="compact-actions diff-secondary-actions">
                              <button
                                type="button"
                                className="quiet btn-sm"
                                disabled={!historyCount || busy || editorBusy}
                                onClick={undoDiff}
                              >
                                撤销上一步
                              </button>
                              <button
                                type="button"
                                className="quiet btn-sm"
                                onClick={() => setDraftPreviewOpen(true)}
                              >
                                预览裁定稿
                              </button>
                            </div>
                            <details className="diff-list">
                              <summary>
                                查看全部差异（{diffItems.length}）
                              </summary>
                              <ol>
                                {diffItems.map((item, index) => (
                                  <li key={item.id}>
                                    <button
                                      type="button"
                                      className={
                                        index === diffIndex
                                          ? "active"
                                          : undefined
                                      }
                                      aria-current={
                                        index === diffIndex ? "true" : undefined
                                      }
                                      onClick={() => setDiffIndex(index)}
                                    >
                                      <span>
                                        {index + 1}. {item.summary}
                                      </span>
                                      <em
                                        className={`diff-state state-${diffChoices[index] ?? "pending"}`}
                                      >
                                        {choiceLabel(
                                          diffChoices[index] ?? "pending",
                                        )}
                                      </em>
                                    </button>
                                  </li>
                                ))}
                              </ol>
                            </details>
                          </div>
                        ) : (
                          <p className="muted small">
                            请将左右两侧切换为两位提交者的独立版本以逐处比对。
                          </p>
                        )}
                      </>
                    ) : (
                      <p className="muted small">
                        {leftOption?.kind === "row" &&
                        rightOption?.kind === "row" &&
                        leftOption.rowId !== rightOption.rowId
                          ? "当前两侧提交版本没有差异。"
                          : "将左右两侧切换为两位提交者的独立版本，可逐处比对与裁定。"}
                      </p>
                    )}
                  </section>
                ) : null}
                <details className="review-disclosure whole-adopt">
                  <summary>采用整份版本</summary>
                  <div className="action-group stack">
                    <p className="muted small">
                      将所选提交的命题、标签与关系整体替换为裁定稿基础。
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
                        整份采用左侧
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
                        整份采用右侧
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
                </details>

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
                    {picked.option.kind === "row" ? (
                      <button
                        type="button"
                        className="quiet btn-sm"
                        disabled={busy || editorBusy}
                        onClick={() =>
                          openElementComposer(picked.option, picked.annotation)
                        }
                      >
                        添加批注
                      </button>
                    ) : null}
                  </div>
                )}

                {pickedRelationInfo && (
                  <div className="action-group inset picked-group">
                    <div className="picked-head">
                      <strong>{pickedRelationInfo.text}</strong>
                      <span className="picked-side">
                        {pickedRelationInfo.side === "left" ? "左栏" : "右栏"} ·{" "}
                        {kindLabel(pickedRelationInfo.option.kind)}
                      </span>
                    </div>
                    <small className="muted picked-text">
                      {pickedRelationInfo.category}
                    </small>
                    {pickedRelationInfo.option.kind === "row" ? (
                      <button
                        type="button"
                        className="quiet btn-sm"
                        disabled={busy || editorBusy}
                        onClick={() =>
                          openRelationComposer(
                            pickedRelationInfo.option,
                            pickedRelationInfo.relation,
                          )
                        }
                      >
                        添加批注
                      </button>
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
                          {" · "}命题划分一致率 {agreementText(pair)}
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
                    <p className="muted small">可确认定稿。</p>
                  )}
                  {confirmOpen && (
                    <div className="confirm-box stack">
                      <strong>{confirmTitle}</strong>
                      <p className="muted small">
                        将记录以下你正在确认的当前提交版本作为裁定依据：
                      </p>
                      {isCut ? (
                        <p className="muted small">
                          确认后进入标注阶段，所有成员将按当前命题划分继续标注；此前提前添加的标签与关系不会带入新起点，需要重新补充。
                        </p>
                      ) : null}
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

                <section
                  className="review-notes-panel action-group"
                  aria-label="批注与争议"
                >
                  <div className="notes-head">
                    <strong>批注与争议（{results?.notes.length ?? 0}）</strong>
                    <button
                      type="button"
                      className="quiet btn-sm"
                      disabled={!rows.length}
                      onClick={openOverallComposer}
                    >
                      整体批注
                    </button>
                  </div>
                  {composer && !composer.floating ? (
                    <ReviewNoteComposer
                      title={
                        composer.mode === "overall"
                          ? "整体批注"
                          : composer.mode === "dispute"
                            ? "提出争议"
                            : composer.mode === "resolve"
                              ? "解决争议"
                              : "添加批注"
                      }
                      quote={composer.quote}
                      context={composer.context}
                      allowFeedback={composer.targets.length === 1}
                      feedbackLabel={`同时发送给 ${rowName(composer.rowId)}`}
                      submitLabel={
                        composer.mode === "dispute"
                          ? "提出争议"
                          : composer.mode === "resolve"
                            ? "解决争议"
                            : "添加批注"
                      }
                      showOutcome={
                        composer.mode === "dispute" ||
                        composer.mode === "resolve"
                      }
                      outcome={
                        composer.outcome as "comment" | "disputed" | "resolved"
                      }
                      targets={
                        composer.mode === "overall" && rows.length
                          ? rows.map((row) => ({
                              value: row.id,
                              label: row.display || "提交",
                            }))
                          : undefined
                      }
                      target={
                        composer.mode === "overall" ? composer.rowId : undefined
                      }
                      onTargetChange={
                        composer.mode === "overall"
                          ? (value) =>
                              setComposer((current) =>
                                current
                                  ? {
                                      ...current,
                                      rowId: value,
                                      targets: [value],
                                    }
                                  : current,
                              )
                          : undefined
                      }
                      busy={composerBusy}
                      error={composerError}
                      onSubmit={(reason, feedback) =>
                        void submitComposer(reason, feedback)
                      }
                      onCancel={() => {
                        setComposer(null);
                        setComposerError("");
                      }}
                    />
                  ) : null}
                  {!results?.notes.length ? (
                    <p className="muted small">暂无批注或争议。</p>
                  ) : (
                    <div className="note-list">
                      {(results?.notes ?? []).map((note) => {
                        const quoteText = noteQuote(note);
                        const targetNames = note.targets
                          .map((targetId) => rowName(targetId))
                          .join("、");
                        return (
                          <div
                            key={note.id}
                            className={`note-item outcome-${note.outcome}${
                              activeNote?.noteId === note.id ? " active" : ""
                            }${note.current ? "" : " historical"}`}
                          >
                            <div className="note-item-head">
                              <span
                                className={`note-badge outcome-${note.outcome}`}
                              >
                                {outcomeLabels[note.outcome] ?? "批注"}
                              </span>
                              <span className="note-target">{targetNames}</span>
                              {!note.current ? (
                                <span className="note-history-tag">历史</span>
                              ) : null}
                            </div>
                            <p className="note-reason">{note.reason}</p>
                            {quoteText ? (
                              <blockquote className="note-quote">
                                {quoteText}
                              </blockquote>
                            ) : null}
                            {note.feedback ? (
                              <small className="note-feedback">
                                已发送给提交者：{note.feedback}
                              </small>
                            ) : (
                              <small className="note-feedback muted">
                                内部记录
                              </small>
                            )}
                            <div className="compact-actions note-actions">
                              <button
                                type="button"
                                className="quiet btn-sm"
                                onClick={() => locateNote(note)}
                              >
                                定位
                              </button>
                              {note.current && note.outcome === "comment" ? (
                                <button
                                  type="button"
                                  className="quiet btn-sm"
                                  onClick={() => openDisputeComposer(note)}
                                >
                                  提出争议
                                </button>
                              ) : null}
                              {note.current && note.outcome === "disputed" ? (
                                <button
                                  type="button"
                                  className="quiet btn-sm"
                                  onClick={() => openResolveComposer(note)}
                                >
                                  解决争议
                                </button>
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>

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
      {showLoading && (
        <p role="status" className="review-message">
          正在读取提交与裁定信息…
        </p>
      )}
      {selectionAction
        ? createPortal(
            <div
              className="review-selection-action"
              style={{
                left: Math.min(
                  Math.max(8, selectionAction.left),
                  Math.max(8, window.innerWidth - 120),
                ),
                top: selectionAction.bottom + 6,
              }}
            >
              <button
                type="button"
                className="primary btn-sm"
                onMouseDown={(event) => event.preventDefault()}
                onClick={openSelectionComposer}
              >
                添加批注
              </button>
            </div>,
            document.body,
          )
        : null}
      {composer?.floating
        ? createPortal(
            <ReviewNoteComposer
              floating
              style={{
                left: composer.position?.left ?? 8,
                top: composer.position?.top ?? 8,
              }}
              title={`批注 · ${rowName(composer.rowId)}`}
              quote={composer.quote}
              context={composer.context}
              allowFeedback={composer.targets.length === 1}
              feedbackLabel={`同时发送给 ${rowName(composer.rowId)}`}
              busy={composerBusy}
              error={composerError}
              onSubmit={(reason, feedback) =>
                void submitComposer(reason, feedback)
              }
              onCancel={() => {
                setComposer(null);
                setComposerError("");
              }}
            />,
            document.body,
          )
        : null}
      {draftPreviewOpen ? (
        <Modal
          className="stack review-draft-preview"
          label="处理后的裁定稿"
          onClose={() => setDraftPreviewOpen(false)}
        >
          <h2>处理后的裁定稿</h2>
          <p className="muted small">
            {draftMarks.length} 命题 · {draftRelations.length}{" "}
            关系；未保存的修改需保存后才写入云端。
          </p>
          <div className="review-draft-preview-body">
            {draftMarks.length ? (
              <ul>
                {draftMarks.map((mark) => (
                  <li key={mark.id}>
                    <b>{mark.name}</b> {mark.label} ·「{mark.text}」
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted small">裁定稿还没有命题。</p>
            )}
            {draftRelations.length ? (
              <div className="draft-relations">
                {draftRelations.map((relation) => (
                  <code key={relation.id}>{relation.text}</code>
                ))}
              </div>
            ) : null}
          </div>
          <div className="dialog-actions">
            <button
              type="button"
              className="primary btn-sm"
              onClick={() => setDraftPreviewOpen(false)}
            >
              关闭
            </button>
          </div>
        </Modal>
      ) : null}
    </section>
  );
}

export default ReviewWorkspace;
