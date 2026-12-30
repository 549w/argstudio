<script setup lang="ts">
import { computed, ref } from "vue";
import { BalancedAllocationError, planBalancedAllocation } from "@arg/domain";
import { vModalFocus } from "./modalFocus";
import { ApiError, workbenchApi, type ApiResult } from "./api";
import TeamAvatar from "./TeamAvatar.vue";
import type { TaskProgressItem } from "./taskDisplay";

type TaskRow = ApiResult<"myTasks">[number];
type RosterPerson = {
  actor: string;
  display: string;
  avatar?: string | null;
};

const props = defineProps<{
  token: string;
  task: TaskRow;
  selectedItems: TaskProgressItem[];
  allItems: TaskProgressItem[];
  roster: RosterPerson[];
}>();
const emit = defineEmits<{
  close: [];
  done: [result: ApiResult<"balancedAllocation"> | null];
  unauthorized: [failure: ApiError];
}>();
const api = workbenchApi(props.token);
const eligible = computed(() =>
  props.selectedItems.filter((item) => !item.closed && !item.final),
);
const closedSelected = computed(
  () => props.selectedItems.length - eligible.value.length,
);
const actors = ref<string[]>([]);
const mode = ref<"all" | "balanced">("all");
const perItem = ref(props.roster.length >= 2 ? 2 : 1);
const busy = ref(false);
const message = ref("");
const allPicked = computed(
  () =>
    props.roster.length > 0 &&
    props.roster.every((person) => actors.value.includes(person.actor)),
);
function existingActors(item: TaskProgressItem) {
  return [
    ...new Set(
      item.participants
        .filter((entry) => entry.role === "annotator")
        .map((entry) => entry.actor),
    ),
  ];
}
function taskLoads(actor: string) {
  return props.allItems.filter((item) => existingActors(item).includes(actor))
    .length;
}
function toggleAll() {
  actors.value = allPicked.value
    ? []
    : props.roster.map((person) => person.actor);
}
function displayName(actor: string) {
  return (
    props.roster.find((person) => person.actor === actor)?.display || actor
  );
}
const plan = computed(() => {
  if (!actors.value.length || !eligible.value.length) return undefined;
  if (mode.value === "balanced") {
    try {
      return {
        result: planBalancedAllocation({
          actors: actors.value,
          items: eligible.value.map((item) => ({
            id: item.id,
            annotators: existingActors(item),
          })),
          perItem: perItem.value,
          loads: Object.fromEntries(
            actors.value.map((actor) => [actor, taskLoads(actor)]),
          ),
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
  const additions = eligible.value.flatMap((item) =>
    actors.value
      .filter((actor) => !existingActors(item).includes(actor))
      .map((actor) => ({ actor, item: item.id })),
  );
  const counts = actors.value.map((actor) => {
    const added = additions.filter((pair) => pair.actor === actor).length;
    return {
      actor,
      before: taskLoads(actor),
      added,
      total: taskLoads(actor) + added,
    };
  });
  return {
    result: {
      additions,
      skipped: eligible.value
        .filter((item) =>
          actors.value.every((actor) => existingActors(item).includes(actor)),
        )
        .map((item) => item.id),
      counts,
      totals: {
        items: eligible.value.length,
        slots: actors.value.length,
        additions: additions.length,
      },
    },
    error: "",
  };
});
const balancedUniform = computed(() => {
  const counts = plan.value?.result?.counts ?? [];
  if (!counts.length) return 0;
  const totals = new Set(counts.map((entry) => entry.total));
  return totals.size === 1 ? counts[0]!.total : 0;
});
const noAdditions = computed(
  () =>
    Boolean(plan.value?.result) && plan.value!.result!.additions.length === 0,
);

async function submit() {
  if (busy.value) return;
  const current = plan.value;
  if (
    !actors.value.length ||
    !eligible.value.length ||
    !current?.result ||
    current.error
  )
    return;
  busy.value = true;
  message.value = "";
  try {
    if (mode.value === "balanced") {
      const result = await api.balancedAllocation(props.task.id, {
        actors: actors.value,
        items: eligible.value.map((item) => item.id),
        perItem: perItem.value,
      });
      emit("done", result);
    } else {
      await api.assignAnnotators(props.task.id, {
        actors: actors.value,
        items: eligible.value.map((item) => item.id),
      });
      emit("done", null);
    }
    emit("close");
  } catch (error) {
    if (error instanceof ApiError && error.status === 401)
      emit("unauthorized", error);
    else
      message.value =
        error instanceof Error ? error.message : "分配未能完成，请重试";
  } finally {
    busy.value = false;
  }
}
function changeCount(delta: number) {
  perItem.value = Math.max(1, Math.min(100, perItem.value + delta));
}
</script>

<template>
  <div class="dialog-backdrop" @click.self="!busy && emit('close')">
    <section
      class="dialog stack task-assign-dialog"
      role="dialog"
      v-modal-focus="() => !busy && emit('close')"
      aria-modal="true"
      aria-label="分配标注"
    >
      <header class="dialog-head">
        <h2>分配标注</h2>
        <button
          class="icon-btn"
          aria-label="关闭"
          title="关闭"
          :disabled="busy"
          @click="emit('close')"
        >
          ×
        </button>
      </header>
      <p class="assign-summary">
        已选择 <strong>{{ selectedItems.length }}</strong> 份文书
      </p>
      <p v-if="closedSelected" class="muted small">
        其中 {{ closedSelected }} 份已关闭，不参与本次分配。
      </p>
      <p v-if="!eligible.length" class="empty-message">
        所选文书均已关闭，无法追加标注人员。
      </p>
      <template v-else>
        <div class="assign-people-head">
          <strong>选择人员</strong>
          <button
            type="button"
            class="quiet btn-sm"
            :disabled="busy || !roster.length"
            @click="toggleAll"
          >
            {{ allPicked ? "取消全选" : "全选" }}
          </button>
        </div>
        <p v-if="!roster.length" class="muted small">
          还没有可分配的参与者，请先邀请成员。
        </p>
        <div v-else class="assign-people">
          <label
            v-for="person in roster"
            :key="person.actor"
            class="check assign-person"
          >
            <input
              v-model="actors"
              type="checkbox"
              :value="person.actor"
              :disabled="busy"
            />
            <TeamAvatar :person="person" />
            <span>{{ person.display || "参与者" }}</span>
          </label>
        </div>
        <div class="assign-mode">
          <strong>分配方式</strong>
          <div class="segmented" role="tablist" aria-label="分配方式">
            <button
              type="button"
              role="tab"
              :aria-selected="mode === 'all'"
              :class="{ active: mode === 'all' }"
              :disabled="busy"
              @click="mode = 'all'"
            >
              全部分配
            </button>
            <button
              type="button"
              role="tab"
              :aria-selected="mode === 'balanced'"
              :class="{ active: mode === 'balanced' }"
              :disabled="busy"
              @click="mode = 'balanced'"
            >
              均衡分配
            </button>
          </div>
        </div>
        <p v-if="mode === 'all'" class="muted small">
          将所选文书交给所选的每位人员；已分配的不会重复。
        </p>
        <template v-else>
          <div class="assign-count-row">
            <span>每份文书的标注人数</span>
            <div class="stepper">
              <button
                type="button"
                aria-label="减少每份文书标注人数"
                :disabled="busy || perItem <= 1"
                @click="changeCount(-1)"
              >
                −
              </button>
              <output aria-label="每份文书标注人数">{{ perItem }}</output>
              <button
                type="button"
                aria-label="增加每份文书标注人数"
                :disabled="busy || perItem >= 50"
                @click="changeCount(1)"
              >
                ＋
              </button>
            </div>
          </div>
          <p v-if="!actors.length" class="muted small">
            请先选择参与标注的人员。
          </p>
          <p v-else-if="plan?.error" class="form-error" role="status">
            {{ plan.error }}
          </p>
          <template v-else-if="plan?.result">
            <p v-if="noAdditions" class="muted small" role="status">
              所选文书均已有足够的标注人员，无需追加，也不会撤销已有分工。
            </p>
            <p v-else-if="balancedUniform" class="assign-estimate">
              预计每人标注 {{ balancedUniform }} 份
            </p>
            <div v-else class="assign-estimate-list">
              <p class="muted small">
                预计各人实际标注量（含任务内已有分工）：
              </p>
              <p
                v-for="entry in plan.result.counts"
                :key="entry.actor"
                class="assign-estimate"
              >
                {{ displayName(entry.actor) }} · 共
                {{ entry.total }} 份<template v-if="entry.added">
                  （本次 +{{ entry.added }}）</template
                >
              </p>
            </div>
            <p class="muted small">
              本次新增
              {{ plan.result.totals.additions }} 个标注分配<template
                v-if="plan.result.skipped.length"
              >
                · {{ plan.result.skipped.length }} 份已达目标人数</template
              >；默认保留已有分工并按目标人数补足。
            </p>
          </template>
        </template>
        <p v-if="message" class="form-error" role="status">{{ message }}</p>
        <div class="dialog-actions">
          <span class="detail-actions-spacer"></span>
          <button type="button" :disabled="busy" @click="emit('close')">
            取消
          </button>
          <button
            type="button"
            class="primary"
            :disabled="
              busy ||
              !actors.length ||
              !eligible.length ||
              !plan?.result ||
              Boolean(plan?.error)
            "
            @click="submit"
          >
            {{ busy ? "正在分配…" : "确认分配" }}
          </button>
        </div>
      </template>
    </section>
  </div>
</template>

<style scoped>
.task-assign-dialog {
  max-width: 560px;
}
.assign-summary {
  margin: 0;
}
.assign-people-head,
.assign-count-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.assign-people {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
  gap: 8px;
  max-height: 240px;
  overflow: auto;
}
.assign-person {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 40px;
  padding: 6px 10px;
  border: 1px solid var(--border-soft, #e5e5e5);
  border-radius: 10px;
}
.assign-mode {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.stepper {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.stepper button {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  border: 1px solid var(--border-soft, #ddd);
  background: #fff;
  font-size: 16px;
  line-height: 1;
}
.stepper output {
  min-width: 24px;
  text-align: center;
  font-weight: 600;
}
.assign-estimate {
  margin: 0;
  font-weight: 600;
}
.assign-estimate-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.assign-estimate-list p {
  margin: 0;
}
</style>
