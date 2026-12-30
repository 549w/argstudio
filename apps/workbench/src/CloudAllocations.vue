<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { ApiError, workbenchApi, type ApiResult } from "./api";
import AppIcon from "./AppIcon.vue";
import MemberPicker from "./MemberPicker.vue";
import TaskAssignDialog from "./TaskAssignDialog.vue";
import TeamAvatar from "./TeamAvatar.vue";
import { vModalFocus } from "./modalFocus";
import {
  documentProgress,
  kindLabels,
  stageLabel,
  type TaskProgressItem,
} from "./taskDisplay";

function stageLabelText(item: TaskProgressItem) {
  return item.closed ? "已结束" : stageLabel(item.stage);
}
function docStatusText(item: TaskProgressItem) {
  if (item.final) return "已定稿";
  if (item.closed) return "已关闭";
  if (!item.assigned) return "尚未分配";
  return `已提交 ${item.submitted}/${item.assigned}`;
}

type TaskRow = ApiResult<"myTasks">[number];
type AcceptedRow = ApiResult<"participants">[number];
type ManagerRow = ApiResult<"listManagers">[number];
type RosterPerson = {
  actor: string;
  display: string;
  avatar?: string | null;
  taskReviewer?: boolean;
  role?: string;
  creator?: boolean;
  manager?: ManagerRow;
};

const props = defineProps<{
  peopleTab?: boolean;
  inviteOpen?: boolean;
  token: string;
  task: TaskRow;
  items: ApiResult<"taskProgress">;
  stageFilter?: string | null;
}>();
const emit = defineEmits<{
  unauthorized: [failure: ApiError];
  changed: [];
  readInvitations: [];
  dismiss: [];
  rosterCount: [count: number];
  export: [ids: string[]];
}>();
const api = workbenchApi(props.token);
const busy = ref(false);
const message = ref("");
const status = ref("");
const people = ref<AcceptedRow[]>([]);
const managers = ref<ManagerRow[]>([]);

async function run(action: () => Promise<unknown>) {
  if (busy.value) return;
  busy.value = true;
  message.value = "";
  try {
    await action();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401)
      emit("unauthorized", error);
    else {
      if (error instanceof ApiError && [403, 404].includes(error.status))
        people.value = [];
      message.value =
        error instanceof Error ? error.message : "无法完成分派操作";
    }
  } finally {
    busy.value = false;
  }
}

async function load() {
  const [accepted, current] = await Promise.all([
    api.participants(props.task.id),
    api.listManagers(props.task.id),
  ]);
  people.value = accepted;
  managers.value = current;
}

const roster = computed<RosterPerson[]>(() => {
  const merged = new Map<string, RosterPerson>();
  for (const person of people.value) merged.set(person.actor, { ...person });
  for (const manager of managers.value) {
    const prior = merged.get(manager.actor);
    merged.set(manager.actor, {
      ...(prior ?? {}),
      actor: manager.actor,
      display: manager.display,
      avatar: manager.avatar,
      taskReviewer:
        manager.taskReviewer || prior?.taskReviewer || manager.taskReviewer,
      creator: manager.creator,
    });
  }
  return [...merged.values()];
});

function participantsOf(item: TaskProgressItem) {
  return Array.isArray(item.participants) ? item.participants : [];
}
function annotatorRows(actor: string) {
  return props.items.filter((item) =>
    participantsOf(item).some(
      (entry) => entry.actor === actor && entry.role === "annotator",
    ),
  );
}
function reviewerRows(actor: string) {
  return props.items.filter((item) =>
    participantsOf(item).some(
      (entry) => entry.actor === actor && entry.role === "reviewer",
    ),
  );
}
const statusList = computed(() =>
  roster.value
    .map((person) => {
      const manager = managers.value.find((m) => m.actor === person.actor);
      const annotated = annotatorRows(person.actor);
      const reviewAssigned = reviewerRows(person.actor);
      const review =
        person.taskReviewer ||
        Boolean(manager?.taskReviewer) ||
        reviewAssigned.length > 0;
      const annotatedDone = annotated.filter((item) =>
        participantsOf(item).some(
          (entry) =>
            entry.actor === person.actor &&
            entry.role === "annotator" &&
            entry.submittedVersionId !== null,
        ),
      ).length;
      const reviewedDone = reviewAssigned.filter(
        (item) => item.final !== null,
      ).length;
      return {
        ...person,
        manager,
        review,
        annotatedCount: annotated.length,
        annotatedDone,
        reviewCount: reviewAssigned.length,
        reviewedDone,
        rank:
          (manager?.creator ? 5 : manager ? 4 : 0) +
          (review ? 2 : 0) +
          (annotated.length ? 1 : 0),
      };
    })
    .sort(
      (a, b) => b.rank - a.rank || a.display.localeCompare(b.display, "zh-CN"),
    ),
);
watch(
  () => statusList.value.length,
  (count) => emit("rosterCount", count),
  { immediate: true },
);
function personByActor(actor: string) {
  return roster.value.find((person) => person.actor === actor);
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
  const item = props.items.find((entry) => entry.id === itemId);
  return item
    ? participantsOf(item).some(
        (entry) => entry.actor === actor && entry.role === duty,
      )
    : false;
}

function setDuty(
  actor: string,
  duty: "annotator" | "reviewer",
  enabled: boolean,
  item?: string,
) {
  return run(async () => {
    await api.assignMemberRole(props.task.id, {
      actor,
      duty,
      enabled,
      ...(item ? { item } : {}),
    });
    status.value =
      duty === "reviewer"
        ? enabled
          ? "已设为裁定者，可审核该任务全部文书"
          : "已取消裁定者权限"
        : enabled
          ? "已添加标注分工"
          : "已取消该文书标注分工，历史提交仍保留";
    await load();
    emit("changed");
    emit("readInvitations");
  });
}
function changeManager(actor: string, enabled: boolean) {
  return run(async () => {
    await api.setManager(props.task.id, { actor, enabled });
    status.value = enabled ? "已设为管理者" : "已取消管理者权限";
    await load();
    emit("changed");
    emit("readInvitations");
  });
}
const pendingRemove = ref<{ actor: string; item?: string; name: string }>();
function askRemoveAnnotator(actor: string, item: string) {
  pendingRemove.value = {
    actor,
    item,
    name: personByActor(actor)?.display || actor,
  };
}
function askRemoveParticipant(actor: string) {
  const person = statusList.value.find((entry) => entry.actor === actor);
  pendingRemove.value = {
    actor,
    name: person?.display || actor,
  };
}
function confirmPendingRemove() {
  const pending = pendingRemove.value;
  if (!pending) return;
  return run(async () => {
    pendingRemove.value = undefined;
    if (pending.item) {
      await api.assignMemberRole(props.task.id, {
        actor: pending.actor,
        item: pending.item,
        duty: "annotator",
        enabled: false,
      });
      status.value = "已移除标注分工，历史提交仍保留";
      await load();
      emit("changed");
      return;
    }
    await api.removeParticipant(props.task.id, pending.actor);
    status.value = "已从任务中移除，历史记录仍保留";
    menuActor.value = "";
    await load();
    emit("changed");
    emit("readInvitations");
  });
}

// Member row more menu
const menuActor = ref("");
function toggleMenu(actor: string) {
  menuActor.value = menuActor.value === actor ? "" : actor;
}
function closeMenuFromOutside(event: Event) {
  const target = event.target as HTMLElement | null;
  if (!target?.closest(".member-more")) menuActor.value = "";
}
onMounted(() =>
  window.addEventListener("pointerdown", closeMenuFromOutside, true),
);
onUnmounted(() =>
  window.removeEventListener("pointerdown", closeMenuFromOutside, true),
);

// Member assignment dialog (from participant row)
const memberDialog = ref<HTMLDialogElement>();
const memberActor = ref("");
const memberPerson = computed(() =>
  statusList.value.find((entry) => entry.actor === memberActor.value),
);
function openMemberPanel(actor: string) {
  menuActor.value = "";
  memberActor.value = actor;
  memberDialog.value?.showModal();
}
function closeMemberPanel() {
  memberDialog.value?.close();
}

// Document annotator dialog
const docDialog = ref<HTMLDialogElement>();
const docId = ref("");
const docAdding = ref(false);
const docQuery = ref("");
const docPicked = ref<string[]>([]);
const docItem = computed(() =>
  props.items.find((item) => item.id === docId.value),
);
const docCandidates = computed(() =>
  roster.value.filter(
    (person) =>
      person.display.includes(docQuery.value.trim()) &&
      !hasDuty(docId.value, person.actor, "annotator"),
  ),
);
function openDocPanel(itemId: string) {
  docId.value = itemId;
  docAdding.value = false;
  docQuery.value = "";
  docPicked.value = [];
  docDialog.value?.showModal();
}
function addDocAnnotators() {
  const item = docItem.value;
  if (!item || !docPicked.value.length) return;
  return run(async () => {
    await api.assignAnnotators(props.task.id, {
      actors: docPicked.value,
      items: [item.id],
    });
    status.value = `已添加 ${docPicked.value.length} 位标注人员`;
    docAdding.value = false;
    docPicked.value = [];
    await load();
    emit("changed");
  });
}

// Metadata + selection + batch
const kindFilter = ref("");
const categoryFilter = ref("");
const causeFilter = ref("");
const allocationFilter = ref<"" | "unassigned" | "assigned">("");
const detailFilter = ref("");
function metaValue(item: TaskProgressItem, key: string) {
  const meta = item.metadata ?? {};
  const value = meta[key];
  return typeof value === "string" ? value.trim() : "";
}
const docLabels = computed(() => {
  const fallback = kindLabels(props.items);
  return props.items.map((item, index) => {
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
});
function docLabel(item: TaskProgressItem) {
  const index = props.items.findIndex((entry) => entry.id === item.id);
  return docLabels.value[index] ?? item.kind ?? `文书 ${index + 1}`;
}
function docMetaLine(item: TaskProgressItem) {
  return [
    metaValue(item, "kind") || item.kind,
    metaValue(item, "category"),
    metaValue(item, "cause"),
  ].filter(Boolean);
}
const filterOptions = computed(() => {
  const collect = (key: string) =>
    [
      ...new Set(
        props.items.map((item) => metaValue(item, key)).filter(Boolean),
      ),
    ].sort((a, b) => a.localeCompare(b, "zh-CN"));
  return {
    kinds: collect("kind"),
    categories: collect("category"),
    causes: collect("cause"),
  };
});
const anyFilter = computed(
  () =>
    Boolean(props.stageFilter) ||
    Boolean(kindFilter.value) ||
    Boolean(categoryFilter.value) ||
    Boolean(causeFilter.value) ||
    Boolean(allocationFilter.value) ||
    Boolean(detailFilter.value),
);
function clearFilters() {
  kindFilter.value = "";
  categoryFilter.value = "";
  causeFilter.value = "";
  allocationFilter.value = "";
  detailFilter.value = "";
}
function detailOf(item: TaskProgressItem) {
  if (props.task.teaching) return "teaching";
  return documentProgress(item, Boolean(props.task.workflow)).detail;
}
function detailStatusGroup(item: TaskProgressItem) {
  const detail = detailOf(item);
  if (detail === "unassigned") return "unassigned";
  if (detail === "reviewing") return "reviewing";
  if (detail === "finalized") return "finalized";
  if (detail === "exported") return "exported";
  return "working";
}
const filteredItems = computed(() =>
  props.items.filter((item) => {
    if (props.stageFilter && !props.task.teaching) {
      const progress = documentProgress(item, Boolean(props.task.workflow));
      if (progress.phase !== props.stageFilter) return false;
    }
    if (
      kindFilter.value &&
      (metaValue(item, "kind") || item.kind) !== kindFilter.value
    )
      return false;
    if (
      categoryFilter.value &&
      metaValue(item, "category") !== categoryFilter.value
    )
      return false;
    if (causeFilter.value && metaValue(item, "cause") !== causeFilter.value)
      return false;
    if (allocationFilter.value === "unassigned" && (item.assigned ?? 0) > 0)
      return false;
    if (allocationFilter.value === "assigned" && (item.assigned ?? 0) === 0)
      return false;
    if (detailFilter.value && detailStatusGroup(item) !== detailFilter.value)
      return false;
    return true;
  }),
);
const selectedDocs = ref<string[]>([]);
const selectedItems = computed(() =>
  props.items.filter((item) => selectedDocs.value.includes(item.id)),
);
const selectedAssignable = computed(() =>
  selectedItems.value.filter((item) => !item.closed && !item.final),
);
const allFilteredSelected = computed(
  () =>
    filteredItems.value.length > 0 &&
    filteredItems.value.every((item) => selectedDocs.value.includes(item.id)),
);
const someFilteredSelected = computed(
  () =>
    filteredItems.value.some((item) => selectedDocs.value.includes(item.id)) &&
    !allFilteredSelected.value,
);
function toggleDoc(id: string) {
  selectedDocs.value = selectedDocs.value.includes(id)
    ? selectedDocs.value.filter((entry) => entry !== id)
    : [...selectedDocs.value, id];
}
function toggleAllFiltered() {
  if (allFilteredSelected.value) {
    const visible = new Set(filteredItems.value.map((item) => item.id));
    selectedDocs.value = selectedDocs.value.filter((id) => !visible.has(id));
  } else {
    selectedDocs.value = [
      ...new Set([
        ...selectedDocs.value,
        ...filteredItems.value.map((item) => item.id),
      ]),
    ];
  }
}
watch(
  [
    () => props.stageFilter,
    kindFilter,
    categoryFilter,
    causeFilter,
    allocationFilter,
    detailFilter,
  ],
  () => {
    selectedDocs.value = [];
  },
);
watch(
  () => props.items,
  () => {
    const existing = new Set(props.items.map((item) => item.id));
    selectedDocs.value = selectedDocs.value.filter((id) => existing.has(id));
  },
);

const assignOpen = ref(false);
function openAssign() {
  if (!selectedAssignable.value.length) return;
  assignOpen.value = true;
}
function assignDone() {
  assignOpen.value = false;
  selectedDocs.value = [];
  status.value = "已完成分配标注";
  void run(async () => {
    await load();
    emit("changed");
  });
}

// Invite dialog
const invitation = ref<HTMLDialogElement>();
const inviteActors = ref<string[]>([]);
const restricted = ref(false);
const inviteItems = ref<string[]>([]);
watch(
  () => props.inviteOpen,
  (open) => {
    if (open && !invitation.value?.open) invitation.value?.showModal();
    else if (!open && invitation.value?.open) invitation.value?.close();
  },
);
function invite() {
  return run(async () => {
    const ids = [...new Set(inviteActors.value)];
    const targets = ids.length
      ? ids.map((actor) => ({
          actor,
          duty: "annotator" as const,
          restricted: restricted.value,
        }))
      : [{ duty: "annotator" as const, restricted: restricted.value }];
    const created = await api.allocateInvitations(props.task.id, {
      items: inviteItems.value,
      targets,
    });
    status.value = `已创建 ${created.length} 条邀请`;
    inviteActors.value = [];
    inviteItems.value = [];
    restricted.value = false;
    invitation.value?.close();
    emit("readInvitations");
    await load();
    emit("changed");
  });
}

onMounted(() => {
  void run(load);
  if (props.inviteOpen) invitation.value?.showModal();
});
</script>

<template>
  <section v-if="peopleTab" class="member-list" aria-label="参与者列表">
    <p v-if="!statusList.length && !busy" class="empty-message">
      还没有参与者，点击「邀请成员」添加。
    </p>
    <div v-for="p in statusList" :key="p.actor" class="member-row">
      <TeamAvatar :person="p" />
      <div class="member-main">
        <div class="member-name-line">
          <strong>{{ p.display || "参与者" }}</strong>
          <span v-if="p.manager?.creator" class="role-chip">创建者</span>
          <span v-if="p.manager && !p.manager.creator" class="role-chip"
            >管理者</span
          >
          <span v-if="p.review" class="role-chip">裁定者</span>
        </div>
        <small class="muted member-progress">
          <template v-if="p.annotatedCount">
            标注 {{ p.annotatedDone }}/{{ p.annotatedCount }}
          </template>
          <template v-if="p.annotatedCount && p.reviewCount"> · </template>
          <template v-if="p.reviewCount">
            {{ task.teaching ? "批阅" : "裁定" }} {{ p.reviewedDone }}/{{
              p.reviewCount
            }}
          </template>
          <template v-if="!p.annotatedCount && !p.reviewCount">
            尚未分配
          </template>
        </small>
      </div>
      <div class="member-actions">
        <button
          class="role-icon has-tip"
          :class="{ selected: Boolean(p.manager) }"
          :data-tip="
            p.manager?.creator
              ? '创建者'
              : p.manager && !task.created
                ? '仅创建者可取消管理者'
                : p.manager
                  ? '取消管理者'
                  : '设为管理者'
          "
          :aria-label="p.manager ? '取消管理者' : '设为管理者'"
          :aria-pressed="Boolean(p.manager)"
          :disabled="
            busy ||
            (p.manager !== undefined &&
              (!task.created || Boolean(p.manager?.creator)))
          "
          @click="changeManager(p.actor, !p.manager)"
        >
          <AppIcon name="shield" :size="16" />
        </button>
        <button
          class="role-icon has-tip"
          :class="{ selected: p.review }"
          :data-tip="p.review ? '取消裁定者' : '设为裁定者'"
          :aria-label="p.review ? '取消裁定者' : '设为裁定者'"
          :aria-pressed="p.review"
          :disabled="busy"
          @click="setDuty(p.actor, 'reviewer', !p.review)"
        >
          <AppIcon name="gavel" :size="16" />
        </button>
        <div class="member-more">
          <button
            class="icon-btn"
            :aria-label="`${p.display || '参与者'}的更多操作`"
            :aria-expanded="menuActor === p.actor"
            title="更多操作"
            @click="toggleMenu(p.actor)"
          >
            <AppIcon name="more-horizontal" :size="16" />
          </button>
          <div
            v-if="menuActor === p.actor"
            class="member-menu"
            role="menu"
            :aria-label="`${p.display || '参与者'}的操作`"
          >
            <button role="menuitem" @click="openMemberPanel(p.actor)">
              分配文书
            </button>
            <button
              v-if="!p.manager"
              role="menuitem"
              class="danger"
              @click="askRemoveParticipant(p.actor)"
            >
              从任务中移除
            </button>
          </div>
        </div>
      </div>
    </div>
  </section>
  <template v-else>
    <p v-if="!items.length" class="empty-message doc-empty">
      尚未添加文书，点击「添加文书」从我的文书选择。
    </p>
    <template v-else>
      <div class="doc-filter-bar">
        <label class="compact-field"
          ><span>类型</span>
          <select v-model="kindFilter" aria-label="按文书类型筛选">
            <option value="">全部类型</option>
            <option v-for="value in filterOptions.kinds" :key="value">
              {{ value }}
            </option>
          </select>
        </label>
        <label class="compact-field"
          ><span>案件性质</span>
          <select v-model="categoryFilter" aria-label="按案件性质筛选">
            <option value="">全部</option>
            <option v-for="value in filterOptions.categories" :key="value">
              {{ value }}
            </option>
          </select>
        </label>
        <label class="compact-field"
          ><span>案由</span>
          <select v-model="causeFilter" aria-label="按案由筛选">
            <option value="">全部</option>
            <option v-for="value in filterOptions.causes" :key="value">
              {{ value }}
            </option>
          </select>
        </label>
        <label class="compact-field"
          ><span>分配</span>
          <select v-model="allocationFilter" aria-label="按分配状态筛选">
            <option value="">全部</option>
            <option value="unassigned">未分配</option>
            <option value="assigned">已分配</option>
          </select>
        </label>
        <label class="compact-field"
          ><span>状态</span>
          <select v-model="detailFilter" aria-label="按完成状态筛选">
            <option value="">全部</option>
            <option value="unassigned">尚未分配</option>
            <option value="working">进行中</option>
            <option value="reviewing">待审核定稿</option>
            <option value="finalized">已定稿待导出</option>
            <option value="exported">已导出</option>
          </select>
        </label>
        <button v-if="anyFilter" class="quiet btn-sm" @click="clearFilters">
          清除筛选
        </button>
      </div>
      <div class="doc-list-toolbar">
        <label class="doc-select-all">
          <input
            type="checkbox"
            :checked="allFilteredSelected"
            :indeterminate="someFilteredSelected"
            :disabled="!filteredItems.length"
            aria-label="全选筛选结果"
            @change="toggleAllFiltered"
          />
          <span v-if="filteredItems.length !== items.length"
            >筛选结果 {{ filteredItems.length }} / {{ items.length }} 份</span
          >
          <span v-else>全部 {{ items.length }} 份</span>
        </label>
        <div
          v-if="selectedDocs.length"
          class="batch-bar"
          role="toolbar"
          aria-label="批量操作"
        >
          <span class="batch-count"
            >已选 {{ selectedDocs.length }} 份<template
              v-if="selectedAssignable.length !== selectedDocs.length"
            >
              · 可分配 {{ selectedAssignable.length }} 份</template
            ></span
          >
          <button
            class="primary btn-sm"
            :disabled="busy || !selectedAssignable.length"
            @click="openAssign"
          >
            分配标注
          </button>
          <button
            class="quiet btn-sm"
            :disabled="busy"
            @click="emit('export', [...selectedDocs])"
          >
            批量导出
          </button>
          <button class="quiet btn-sm" @click="selectedDocs = []">
            取消选择
          </button>
        </div>
      </div>
      <p v-if="!filteredItems.length && !busy" class="empty-message">
        没有符合筛选条件的文书
      </p>
      <div v-else class="doc-rows">
        <div
          v-for="item in filteredItems"
          :key="item.id"
          class="doc-row-item progress-entry"
          :class="{ selected: selectedDocs.includes(item.id) }"
        >
          <label class="doc-check">
            <input
              type="checkbox"
              :checked="selectedDocs.includes(item.id)"
              :aria-label="`选择 ${docLabel(item)}`"
              @change="toggleDoc(item.id)"
            />
          </label>
          <div class="doc-main">
            <strong class="doc-name">{{ docLabel(item) }}</strong>
            <small class="doc-sub">
              <template v-for="(part, idx) in docMetaLine(item)" :key="idx"
                >{{ idx ? " · " : "" }}{{ part }}</template
              >
            </small>
          </div>
          <div class="doc-status">
            <template v-if="task.teaching">
              <span class="mini-steps" aria-hidden="true"
                ><i
                  v-for="n in 2"
                  :key="n"
                  :class="
                    n === 1
                      ? item.assigned
                        ? 'done'
                        : 'pending'
                      : item.submitted &&
                          item.assigned &&
                          item.submitted >= item.assigned
                        ? 'done'
                        : item.assigned
                          ? 'active'
                          : 'pending'
                  "
                ></i
              ></span>
              <span
                >{{ stageLabelText(item) }} {{ item.submitted ?? 0 }}/{{
                  item.assigned ?? 0
                }}</span
              >
            </template>
            <template v-else>
              <span class="mini-steps" aria-hidden="true">
                <i
                  v-for="(step, index) in documentProgress(
                    item,
                    Boolean(task.workflow),
                  ).steps"
                  :key="step.key"
                  :class="[step.state, { current: index === 0 }]"
                  :title="step.label"
                ></i>
              </span>
              <span>{{
                documentProgress(item, Boolean(task.workflow)).statusText
              }}</span>
              <small v-if="item.final" class="doc-final-tag">{{
                item.exported ? "已导出" : "已定稿"
              }}</small>
            </template>
          </div>
          <button
            class="quiet face-stack doc-faces"
            title="标注人员"
            :aria-label="`${docLabel(item)}标注人员`"
            @click="openDocPanel(item.id)"
          >
            <TeamAvatar
              v-for="person in assignedAnnotators(item).slice(0, 3)"
              :person="person"
              :key="person.actor"
            />
            <span
              v-if="assignedAnnotators(item).length > 3"
              class="team-avatar more"
              >+{{ assignedAnnotators(item).length - 3 }}</span
            >
            <span
              v-if="!assignedAnnotators(item).length"
              class="doc-unassigned-face"
              >＋</span
            >
          </button>
        </div>
      </div>
    </template>
  </template>
  <p
    v-if="message || status"
    role="status"
    class="task-message"
    :class="{ 'form-error': message }"
  >
    {{ message || status }}
  </p>

  <dialog ref="memberDialog" class="team-dialog">
    <header>
      <strong>{{ memberPerson?.display || "成员" }} · 标注分工</strong>
      <button class="quiet" aria-label="关闭" @click="closeMemberPanel">
        ×
      </button>
    </header>
    <p v-if="!items.length" class="muted small">尚未添加文书</p>
    <p class="muted small">取消分工只停止继续编辑，历史提交仍保留。</p>
    <label v-for="item in items" :key="item.id" class="check member-doc-option">
      <input
        type="checkbox"
        :disabled="
          busy || (item.closed && !hasDuty(item.id, memberActor, 'annotator'))
        "
        :checked="hasDuty(item.id, memberActor, 'annotator')"
        @change="
          setDuty(
            memberActor,
            'annotator',
            !hasDuty(item.id, memberActor, 'annotator'),
            item.id,
          )
        "
      />
      <span>{{ docLabel(item) }}</span>
      <small class="muted">{{ docStatusText(item) }}</small>
    </label>
  </dialog>

  <dialog ref="docDialog" class="team-dialog">
    <header>
      <strong>{{ docItem ? docLabel(docItem) : "文书" }} · 标注人员</strong>
      <button class="quiet" aria-label="关闭" @click="docDialog?.close()">
        ×
      </button>
    </header>
    <template v-if="docItem">
      <p v-if="!assignedAnnotators(docItem).length" class="muted small">
        尚未分配标注人员
      </p>
      <div
        class="team-line"
        v-for="person in assignedAnnotators(docItem)"
        :key="person.actor"
      >
        <TeamAvatar :person="person" />
        <strong>{{ person.display }}</strong>
        <button
          class="quiet btn-sm"
          :disabled="busy"
          @click="askRemoveAnnotator(person.actor, docItem.id)"
        >
          移除
        </button>
      </div>
      <p v-if="docItem.closed" class="muted small">
        提交已关闭，历史提交保留。
      </p>
      <button
        v-if="!docItem.closed && !docAdding"
        class="quiet btn-sm"
        @click="docAdding = true"
      >
        ＋ 添加标注人员
      </button>
      <template v-if="docAdding">
        <input
          v-model="docQuery"
          type="search"
          aria-label="搜索成员"
          placeholder="搜索任务参与者"
        />
        <p v-if="!docCandidates.length" class="muted small">
          没有可添加的参与者
        </p>
        <label
          class="check team-line"
          v-for="person in docCandidates"
          :key="person.actor"
        >
          <input
            v-model="docPicked"
            type="checkbox"
            :value="person.actor"
          /><TeamAvatar :person="person" /><strong>{{
            person.display || "参与者"
          }}</strong>
        </label>
        <div class="compact-actions">
          <button class="quiet" @click="docAdding = false">取消</button>
          <button
            class="primary btn-sm"
            :disabled="!docPicked.length || busy"
            @click="addDocAnnotators"
          >
            添加（{{ docPicked.length }}）
          </button>
        </div>
      </template>
    </template>
  </dialog>

  <dialog
    ref="invitation"
    class="team-dialog invite-dialog"
    @close="emit('dismiss')"
  >
    <header>
      <strong>邀请成员</strong>
      <button class="quiet" aria-label="关闭" @click="invitation?.close()">
        ×
      </button>
    </header>
    <form v-if="inviteOpen" class="stack" @submit.prevent="invite">
      <MemberPicker
        v-model="inviteActors"
        :token="token"
        @unauthorized="emit('unauthorized', $event)"
      />
      <details class="task-disclosure">
        <summary>分享限制与分派范围</summary>
        <label class="check"
          ><input
            v-model="restricted"
            type="checkbox"
          />仅通过微信私密卡片加入</label
        >
        <fieldset>
          <legend>随邀请分派文书（可稍后分派）</legend>
          <label v-for="item in items" :key="item.id" class="check">
            <input v-model="inviteItems" type="checkbox" :value="item.id" />{{
              docLabel(item)
            }}
          </label>
          <p v-if="!items.length" class="muted small">
            暂未添加文书，加入后按任务级邀请处理。
          </p>
        </fieldset>
      </details>
      <button class="primary" :disabled="busy">
        {{ inviteActors.length ? "邀请所选成员" : "创建群邀请" }}
      </button>
    </form>
    <slot />
    <p v-if="message || status" role="status">{{ message || status }}</p>
  </dialog>

  <TaskAssignDialog
    v-if="assignOpen"
    :token="token"
    :task="task"
    :selected-items="selectedItems"
    :all-items="items"
    :roster="roster"
    @close="assignOpen = false"
    @done="assignDone"
    @unauthorized="emit('unauthorized', $event)"
  />

  <div
    v-if="pendingRemove"
    class="dialog-backdrop"
    @click.self="!busy && (pendingRemove = undefined)"
  >
    <section
      class="dialog stack"
      role="dialog"
      v-modal-focus="() => !busy && (pendingRemove = undefined)"
      aria-modal="true"
      aria-label="确认移除"
    >
      <h2>
        {{
          pendingRemove.item
            ? `移除 ${pendingRemove.name} 的标注分工？`
            : `从任务中移除 ${pendingRemove.name}？`
        }}
      </h2>
      <p>
        {{
          pendingRemove.item
            ? "移除后该成员不能继续编辑此文书，已提交的历史版本仍然保留。"
            : "移除后该成员失去此任务的访问权限；其历史提交、裁定和版本记录仍然保留。"
        }}
      </p>
      <div class="dialog-actions">
        <button :disabled="busy" @click="pendingRemove = undefined">
          取消
        </button>
        <button class="danger" :disabled="busy" @click="confirmPendingRemove">
          确认移除
        </button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.member-list {
  display: flex;
  flex-direction: column;
}
.member-row {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 58px;
  padding: 8px 4px;
  border-bottom: 1px solid var(--border-soft, #ececec);
}
.member-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.member-name-line {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.role-chip {
  font-size: 11px;
  color: var(--muted, #666);
  border: 1px solid var(--border-soft, #e3e3e3);
  border-radius: 999px;
  padding: 1px 7px;
  line-height: 1.5;
}
.member-progress {
  font-size: 12px;
}
.member-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: none;
}
.role-icon {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 9px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--muted, #777);
  cursor: pointer;
}
.role-icon:hover,
.role-icon:focus-visible {
  background: var(--surface-muted, #f2f2f2);
  color: var(--ink, #1f1f1f);
}
.role-icon.selected {
  background: var(--ink, #141414);
  color: #fff;
  border-color: var(--ink, #141414);
}
.role-icon:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
.role-icon.selected:disabled {
  opacity: 0.62;
}
.role-icon.has-tip::after {
  content: attr(data-tip);
  position: absolute;
  bottom: calc(100% + 6px);
  left: 50%;
  transform: translateX(-50%);
  white-space: nowrap;
  background: #1f1f1f;
  color: #fff;
  font-size: 11px;
  padding: 4px 8px;
  border-radius: 6px;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.12s ease;
  z-index: 5;
}
.role-icon.has-tip:hover::after,
.role-icon.has-tip:focus-visible::after {
  opacity: 1;
}
.member-more {
  position: relative;
}
.member-menu {
  position: absolute;
  right: 0;
  top: calc(100% + 4px);
  min-width: 148px;
  background: var(--surface, #fff);
  border: 1px solid var(--border-soft, #e2e2e2);
  border-radius: 10px;
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.12);
  padding: 4px;
  display: flex;
  flex-direction: column;
  z-index: 10;
}
.member-menu button {
  border: 0;
  background: transparent;
  text-align: left;
  padding: 8px 10px;
  border-radius: 7px;
  font: inherit;
  font-size: 13px;
  color: var(--ink, #1f1f1f);
}
.member-menu button:hover,
.member-menu button:focus-visible {
  background: var(--surface-muted, #f2f2f2);
}
.member-menu button.danger {
  color: #a13024;
}
.doc-filter-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 8px 10px;
  padding: 8px 0 10px;
}
.compact-field {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--muted, #666);
}
.compact-field select {
  height: 32px;
  min-width: 88px;
  border-radius: 8px;
  border: 1px solid var(--border-soft, #ddd);
  background: var(--surface, #fff);
  padding: 0 8px;
  font-size: 12.5px;
  color: var(--ink, #1f1f1f);
}
.doc-list-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  min-height: 38px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--border-soft, #e8e8e8);
}
.doc-select-all {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  color: var(--muted, #666);
}
.batch-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.batch-count {
  font-size: 12.5px;
  color: var(--ink, #333);
}
.doc-rows {
  display: flex;
  flex-direction: column;
}
.doc-row-item {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 62px;
  padding: 8px 6px;
  border-bottom: 1px solid var(--border-soft, #efefef);
}
.doc-row-item.selected {
  background: var(--surface-muted, #f7f7f7);
}
.doc-check {
  flex: none;
  display: inline-flex;
  align-items: center;
  padding: 4px;
}
.doc-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.doc-name {
  font-size: 14px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.doc-sub {
  font-size: 11.5px;
  color: var(--muted, #777);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.doc-sub:empty {
  display: none;
}
.doc-status {
  flex: 0 1 190px;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  color: var(--muted, #555);
  min-width: 0;
}
.doc-status > span:not(.mini-steps) {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.doc-final-tag {
  flex: none;
  font-size: 10.5px;
  border: 1px solid var(--border-soft, #ddd);
  border-radius: 999px;
  padding: 1px 6px;
  color: var(--muted, #666);
}
.mini-steps {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
.mini-steps i {
  display: block;
  width: 7px;
  height: 7px;
  border-radius: 999px;
  border: 1px solid #c9c9c9;
  background: transparent;
}
.mini-steps i.done {
  background: #1f1f1f;
  border-color: #1f1f1f;
}
.mini-steps i.active {
  border-color: #1f1f1f;
  background: #fff;
  box-shadow: inset 0 0 0 2px #1f1f1f;
}
.face-stack {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex: none;
  border: 0;
  background: transparent;
  padding: 2px 4px;
  border-radius: 8px;
  cursor: pointer;
}
.face-stack:hover,
.face-stack:focus-visible {
  background: var(--surface-muted, #f2f2f2);
}
.team-avatar.more,
.doc-unassigned-face {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 999px;
  border: 1px dashed #cfcfcf;
  background: #fff;
  font-size: 11px;
  color: #666;
}
.task-message {
  padding: 6px 2px;
}
.member-doc-option {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 0;
}
.member-doc-option small {
  margin-left: auto;
  white-space: nowrap;
}
.team-line {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 0;
}
</style>
