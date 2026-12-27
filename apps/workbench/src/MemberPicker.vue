<script setup lang="ts">
import { clearSearch } from "./searchKeys";
import { computed, onMounted, ref, watch } from "vue";
import { ApiError, workbenchApi, type ApiResult } from "./api";

const props = defineProps<{
  token: string;
  modelValue: string[];
  onUnauthorized?: (failure: ApiError) => void;
}>();
const emit = defineEmits<{
  "update:modelValue": [value: string[]];
  unauthorized: [failure: ApiError];
}>();

const data = ref<ApiResult<"historyMembers"> | null>(null);
const loading = ref(false);
const error = ref("");
const query = ref("");

const local = ref<string[]>([...props.modelValue]);
watch(
  () => props.modelValue,
  (value) => {
    if (JSON.stringify(value) !== JSON.stringify(local.value))
      local.value = [...value];
  },
);
const selected = computed(() => new Set(local.value));

const filtered = computed(() => {
  const keyword = query.value.trim().toLocaleLowerCase();
  const tasks = Array.isArray(data.value?.tasks) ? data.value!.tasks : [];
  if (!keyword) return tasks;
  return tasks
    .map((task) => ({
      ...task,
      members: (task.members ?? []).filter((member) =>
        String(member.display ?? "")
          .toLocaleLowerCase()
          .includes(keyword),
      ),
    }))
    .filter((task) => task.members.length > 0);
});

const visiblePeople = computed(() => {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const task of filtered.value)
    for (const member of task.members ?? [])
      if (!seen.has(member.actor)) {
        seen.add(member.actor);
        list.push(member.actor);
      }
  return list;
});

const hiddenSelected = computed(() => {
  if (!query.value.trim()) return 0;
  const visible = new Set(visiblePeople.value.map((entry) => entry));
  return local.value.filter((id) => !visible.has(id)).length;
});
const allVisibleSelected = computed(
  () =>
    visiblePeople.value.length > 0 &&
    visiblePeople.value.every((actor) => selected.value.has(actor)),
);

function initial(name: string) {
  const text = name.trim();
  return text ? Array.from(text)[0]!.toUpperCase() : "·";
}

function update(next: Set<string>) {
  local.value = [...next];
  emit("update:modelValue", local.value);
}

function toggle(actor: string) {
  const next = new Set(local.value);
  if (next.has(actor)) next.delete(actor);
  else next.add(actor);
  update(next);
}

function toggleAll() {
  const next = new Set(local.value);
  if (allVisibleSelected.value) {
    for (const actor of visiblePeople.value) next.delete(actor);
  } else {
    for (const actor of visiblePeople.value) next.add(actor);
  }
  update(next);
}

async function load() {
  if (loading.value) return;
  loading.value = true;
  error.value = "";
  try {
    const result = await workbenchApi(props.token).historyMembers();
    data.value =
      result && Array.isArray(result.tasks)
        ? result
        : { tasks: [], people: [] };
  } catch (failure) {
    if (failure instanceof ApiError && failure.status === 401)
      emit("unauthorized", failure);
    else error.value = "暂时无法读取历史成员";
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void load();
});
</script>

<template>
  <div class="member-picker">
    <div class="member-picker-bar">
      <input
        v-model="query"
        type="search"
        @keydown.esc="clearSearch"
        class="member-search"
        aria-label="搜索成员名称"
        placeholder="按名称搜索"
      />
      <button
        type="button"
        class="quiet btn-sm"
        :disabled="!visiblePeople.length"
        @click="toggleAll"
      >
        {{
          query.trim()
            ? allVisibleSelected
              ? "取消选择搜索结果"
              : "全选搜索结果"
            : allVisibleSelected
              ? "取消全选"
              : "全选"
        }}
      </button>
    </div>
    <p v-if="error" class="form-error" role="status">
      {{ error }}
      <button type="button" class="quiet btn-sm" @click="load">重试</button>
    </p>
    <p v-else-if="loading && !data" class="muted small">正在读取…</p>
    <p v-else-if="data && !data.tasks.length" class="muted small">
      暂无可选成员
    </p>
    <p v-else-if="data && !filtered.length" class="muted small">
      没有匹配名称的成员
    </p>
    <div v-if="filtered.length" class="member-groups">
      <section
        v-for="task in filtered"
        :key="task.id"
        class="member-group"
        :aria-label="task.title"
      >
        <h4 class="member-group-title">{{ task.title }}</h4>
        <label
          v-for="member in task.members"
          :key="task.id + ':' + member.actor"
          class="member-row"
        >
          <input
            type="checkbox"
            :checked="selected.has(member.actor)"
            :aria-label="member.display"
            @change="toggle(member.actor)"
          />
          <img
            v-if="member.avatar"
            :src="member.avatar"
            alt=""
            class="member-avatar"
          />
          <span v-else class="member-avatar member-avatar-initial">{{
            initial(member.display)
          }}</span>
          <span class="member-name">{{ member.display }}</span>
        </label>
      </section>
    </div>
    <p v-if="local.length" class="muted small">
      已选 {{ local.length }} 位成员<small v-if="hiddenSelected"
        >（其中 {{ hiddenSelected }} 位不在搜索结果中）</small
      >
    </p>
  </div>
</template>
