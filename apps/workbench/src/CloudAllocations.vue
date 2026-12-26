<script setup lang="ts">
import { ref, computed, onMounted } from "vue";
import { ApiError, workbenchApi, type ApiBody, type ApiResult } from "./api";
import { useCloudWrite } from "./cloudWrite";
import MemberPicker from "./MemberPicker.vue";
import { roleLabel, kindLabels, participantStatuses } from "./taskDisplay";

const props = defineProps<{
  token: string;
  task: ApiResult<"myTasks">[number];
  items: ApiResult<"taskProgress">;
}>();
const emit = defineEmits<{
  unauthorized: [failure: ApiError];
  changed: [];
  readInvitations: [];
}>();
const api = workbenchApi(props.token);
const people = ref<ApiResult<"participants">>();
const inviteItems = ref<string[]>([]);
const allocateItems = ref<string[]>([]);
const selected = ref<ApiBody<"batchAllocate">["participants"]>([]);
const removing = ref("");
const actors = ref<string[]>([]);
const reviewer = ref(false);
const restricted = ref(false);
const busy = ref(false);
const message = ref("");
const write = useCloudWrite();
const { status, needsRead, uncertain } = write;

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
      if (error instanceof ApiError && [403, 404].includes(error.status)) {
        people.value = undefined;
        selected.value = [];
        emit("readInvitations");
      }
      message.value =
        error instanceof Error ? error.message : "无法完成分派操作";
    }
  } finally {
    busy.value = false;
  }
}

async function load() {
  people.value = undefined;
  selected.value = [];
  removing.value = "";
  people.value = await api.participants(props.task.id);
}

function invite() {
  return run(async () => {
    if (needsRead.value || uncertain.value) return;
    const duty: ApiBody<"allocate">["targets"][number]["duty"] = reviewer.value
      ? "reviewer"
      : props.task.teaching
        ? "student"
        : "annotator";
    const ids = [...new Set(actors.value)];
    const targets = ids.length
      ? ids.map((actor) => ({ actor, duty, restricted: restricted.value }))
      : [{ duty, restricted: restricted.value }];
    const created = await write.send(
      () =>
        api.allocateInvitations(props.task.id, {
          items: inviteItems.value,
          targets,
        }),
      (rows) => `已创建 ${rows.length} 条邀请`,
      "邀请创建",
      "分派状态已变化，请重新核对",
    );
    if (created) actors.value = [];
    emit("readInvitations");
    await write.read(load);
  });
}

function remove() {
  return run(async () => {
    const actor = removing.value;
    if (!actor || needsRead.value || uncertain.value) return;
    const result = await write.send(
      () => api.removeParticipant(props.task.id, actor),
      () => "已撤销该参与者的任务权限",
      "撤销权限",
      "参与权限已变化，请重新核对",
    );
    if (result) emit("changed");
    emit("readInvitations");
    await write.read(load);
  });
}

function allocate() {
  return run(async () => {
    if (
      needsRead.value ||
      uncertain.value ||
      !selected.value.length ||
      !allocateItems.value.length
    )
      return;
    const allocated = await write.send(
      () =>
        api.batchAllocate(props.task.id, {
          items: allocateItems.value,
          participants: selected.value,
        }),
      (rows) => `已核对 ${rows.length} 份分派`,
      "补派",
      "分派状态已变化，请重新核对",
    );
    if (allocated) emit("changed");
    await write.read(load);
  });
}
function participantName(actor: string) {
  return (
    people.value?.find((person) => person.actor === actor)?.display || "参与者"
  );
}
const labels = computed(() => kindLabels(props.items));
const members = computed(() =>
  participantStatuses(props.items, people.value ?? []),
);
onMounted(() => run(() => write.read(load)));
</script>

<template>
  <div class="stack">
    <div v-if="members.length">
      <div class="progress-entry" v-for="(member, i) in members" :key="i">
        <strong>{{ member.name }}</strong
        ><span>{{ member.role }}</span
        ><span>{{ member.statusText }} {{ member.statusDetail }}</span>
      </div>
    </div>
    <p class="muted" v-else-if="people">还没有人加入任务</p>
    <button v-else-if="!busy" @click="run(() => write.read(load))">重试</button>
    <details class="task-disclosure">
      <summary>邀请成员</summary>
      <form class="stack" @submit.prevent="invite">
        <MemberPicker
          v-model="actors"
          :token="token"
          @unauthorized="emit('unauthorized', $event)"
        />
        <details class="task-disclosure">
          <summary>角色、分享限制与分派</summary>
          <label class="check"
            ><input v-model="reviewer" type="checkbox" />邀请裁定人</label
          >
          <label class="check"
            ><input
              v-model="restricted"
              type="checkbox"
            />仅通过微信私密卡片加入</label
          >
          <p v-if="!actors.length" class="muted small"></p>
          <fieldset>
            <legend>随邀请分派文书（可稍后分派）</legend>
            <label v-for="(item, index) in items" :key="item.id" class="check"
              ><input
                v-model="inviteItems"
                type="checkbox"
                :value="item.id"
              />{{ labels[index] }}</label
            >
          </fieldset>
        </details>
        <button class="primary" :disabled="busy || needsRead || uncertain">
          {{ actors.length ? "邀请所选成员" : "创建群邀请" }}
        </button>
      </form>
    </details>
    <details class="task-disclosure" v-if="people?.length">
      <summary>分派文书</summary>
      <form v-if="people?.length" class="stack" @submit.prevent="allocate">
        <fieldset>
          <legend>选择参与者</legend>
          <label
            v-for="person in people"
            :key="person.invitation + ':' + person.actor"
            class="check"
          >
            <input
              v-model="selected"
              type="checkbox"
              :value="{ invitation: person.invitation, actor: person.actor }"
            />
            {{ person.display || "参与者" }} · {{ roleLabel(person.role) }} ·
            {{
              person.assignments.length
                ? `已有 ${person.assignments.length} 份`
                : "待分派"
            }}
          </label>
        </fieldset>
        <fieldset>
          <legend>补派文书</legend>
          <label v-for="(item, index) in items" :key="item.id" class="check"
            ><input
              v-model="allocateItems"
              type="checkbox"
              :value="item.id"
            />{{ labels[index] }}</label
          >
        </fieldset>
        <button
          :disabled="
            busy ||
            needsRead ||
            uncertain ||
            !selected.length ||
            !allocateItems.length
          "
        >
          分派所选文书
        </button>
      </form>
    </details>
    <details class="task-disclosure" v-if="people?.length">
      <summary>移除参与者</summary>
      <label
        >撤销任务访问<select
          v-model="removing"
          :disabled="busy || needsRead || uncertain"
        >
          <option value="">选择参与者</option>
          <option
            v-for="actor in [...new Set(people.map((person) => person.actor))]"
            :key="actor"
            :value="actor"
          >
            {{ participantName(actor) }}
          </option>
        </select></label
      >
      <div v-if="removing" class="inset stack">
        <p>确认撤销此账号在当前任务的全部分派访问。</p>
        <button :disabled="busy || needsRead || uncertain" @click="remove">
          确认撤销参与权限
        </button>
      </div>
    </details>
    <p v-if="status" role="status">{{ status }}</p>
    <button
      v-if="uncertain && !needsRead"
      :disabled="busy"
      @click="write.reset()"
    >
      已核对邀请和分派
    </button>
    <p v-if="message" role="status">{{ message }}</p>
  </div>
</template>
