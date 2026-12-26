<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from "vue";
import { readReplay, type Replay } from "./teachingReplay";
import DocumentSnapshot from "./DocumentSnapshot.vue";

const props = defineProps<{
  owner?: string;
  documentId?: string;
  cloud?: Replay;
}>();
const replay = computed(
  () => props.cloud ?? readReplay(props.owner ?? "", props.documentId ?? ""),
);
const index = ref(0);
const playing = ref(false);
const speed = ref(1);
const skip = ref(true);
const event = computed(() => replay.value.events[index.value]);
let timer: number | undefined;
function schedule() {
  window.clearTimeout(timer);
  const next = replay.value.events[index.value + 1];
  if (!playing.value || !event.value || !next) {
    playing.value = false;
    return;
  }
  const interval = next.at - event.value.at;
  timer = window.setTimeout(
    () => {
      index.value++;
    },
    Math.max(
      80,
      (skip.value ? Math.min(interval, 2400) : interval) / speed.value,
    ),
  );
}
function timeRange(span: { from: number; to: number }) {
  const format = (ms: number) =>
    new Date(ms).toLocaleString([], {
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  return `${format(span.from)} 至 ${format(span.to)}`;
}
function toggle() {
  if (playing.value) {
    playing.value = false;
    return;
  }
  if (index.value >= replay.value.events.length - 1) index.value = 0;
  playing.value = true;
}
watch([index, playing, speed, skip], schedule);
onUnmounted(() => window.clearTimeout(timer));
</script>

<template>
  <section class="workflow-card stack" aria-label="教学操作回放">
    <h3>教学操作回放</h3>
    <p v-if="!event">此练习尚无可播放的编辑事件。</p>
    <p v-if="replay.gap" class="banner">
      {{
        cloud
          ? `录制存在缺口${replay.missing ? "，缺少操作 " + replay.missing : ""}。以下只显示已收到的事件。`
          : "较早的操作超过留存上限，回放从现有第一项开始。"
      }}
    </p>
    <p v-if="replay.paused?.length" class="banner">
      以下时段未开启过程记录，未采集对应操作：{{
        replay.paused.map(timeRange).join("；")
      }}
    </p>
    <template v-if="event">
      <div class="compact-actions">
        <button :disabled="replay.events.length < 2" @click="toggle">
          {{ playing ? "暂停" : "播放" }}
        </button>
        <select v-model.number="speed" aria-label="播放倍速">
          <option :value="1">1 倍速</option>
          <option :value="2">2 倍速</option>
          <option :value="4">4 倍速</option>
        </select>
        <label class="check"
          ><input v-model="skip" type="checkbox" /> 跳过空闲</label
        >
      </div>
      <input
        v-model.number="index"
        aria-label="回放时间轴"
        type="range"
        min="0"
        :max="replay.events.length - 1"
      />
      <p>
        {{ index + 1 }} / {{ replay.events.length }} ·
        {{ new Date(event.at).toLocaleTimeString() }}
      </p>
      <p>{{ event.description }}</p>
      <p v-for="(fragment, i) in event.fragments" :key="i" class="definition">
        {{ fragment }}
      </p>
      <DocumentSnapshot
        v-if="event.document"
        :key="event.document.versionId"
        title="事件关联的已保存版本"
        :document="event.document"
      />
    </template>
  </section>
</template>
