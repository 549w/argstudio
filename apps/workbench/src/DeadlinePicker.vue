<script setup lang="ts">
import { computed, ref, nextTick } from "vue";
const value = defineModel<string>({ required: true });
defineProps<{ disabled?: boolean }>();
const expanded = ref(false);
const calendar = ref<HTMLElement>();
const pad = (n: number) => String(n).padStart(2, "0");
function dateKey(d: Date) {
  return [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join("-");
}
const today = dateKey(new Date());
const month = ref(new Date());
const days = computed(() => {
  const y = month.value.getFullYear(),
    m = month.value.getMonth();
  const offset = (new Date(y, m, 1).getDay() + 6) % 7;
  return Array.from(
    { length: offset + new Date(y, m + 1, 0).getDate() },
    (_, i) => (i < offset ? null : new Date(y, m, i - offset + 1)),
  );
});
function move(n: number) {
  month.value = new Date(
    month.value.getFullYear(),
    month.value.getMonth() + n,
    1,
  );
}
function toggle() {
  month.value = value.value ? new Date(value.value) : new Date();
  expanded.value = !expanded.value;
  if (expanded.value)
    void nextTick(() => calendar.value?.scrollIntoView?.({ block: "nearest" }));
}
function choose(day: string) {
  value.value = day + "T" + (value.value.slice(11) || "23:59");
}
function setTime(e: Event, hour: boolean) {
  const part = (e.target as HTMLSelectElement).value;
  value.value = hour
    ? value.value.slice(0, 11) + part + value.value.slice(13)
    : value.value.slice(0, 14) + part;
}
</script>
<template>
  <fieldset class="deadline-picker" :disabled="disabled">
    <legend>截止时间</legend>
    <div class="options">
      <button
        type="button"
        :aria-expanded="expanded"
        :class="{ active: value }"
        @click="toggle"
      >
        {{ value ? value.replace("T", " ") : "选择日期与时间" }}
      </button>
      <button
        type="button"
        :aria-pressed="!value"
        :class="{ active: !value }"
        @click="
          value = '';
          expanded = false;
        "
      >
        不限
      </button>
    </div>
    <div v-if="expanded" ref="calendar" class="calendar">
      <div class="options">
        <button type="button" aria-label="上个月" @click="move(-1)">‹</button
        ><strong
          >{{ month.getFullYear() }} 年 {{ month.getMonth() + 1 }} 月</strong
        ><button type="button" aria-label="下个月" @click="move(1)">›</button>
      </div>
      <div class="grid">
        <small v-for="name in '一二三四五六日'" :key="name">{{ name }}</small>
        <template v-for="(day, i) in days" :key="i">
          <button
            v-if="day"
            type="button"
            :class="{ active: value.startsWith(dateKey(day)) }"
            :aria-pressed="value.startsWith(dateKey(day))"
            :aria-label="dateKey(day)"
            :disabled="dateKey(day) < today"
            @click="choose(dateKey(day))"
          >
            {{ day.getDate() }}
          </button>
          <span v-else></span
        ></template>
      </div>
      <div v-if="value" class="options">
        <select
          aria-label="截止小时"
          :value="value.slice(11, 13)"
          @change="setTime($event, true)"
        >
          <option v-for="i in 24" :key="i">{{ pad(i - 1) }}</option></select
        >:
        <select
          aria-label="截止分钟"
          :value="value.slice(14)"
          @change="setTime($event, false)"
        >
          <option v-for="i in 60" :key="i">{{ pad(i - 1) }}</option>
        </select>
        <button class="primary" type="button" @click="expanded = false">
          完成
        </button>
      </div>
    </div>
  </fieldset>
</template>
<style scoped>
.deadline-picker {
  border: none;
  padding: 0;
  margin: 0;
  min-width: 0;
}
legend {
  font-size: 13px;
  font-weight: 550;
  color: var(--text-2);
  margin-bottom: 6px;
}
.options {
  display: flex;
  align-items: center;
  gap: 8px;
  justify-content: space-between;
}
.options button {
  border-radius: 11px;
  min-height: 40px;
  min-width: 42px;
}
.deadline-picker > .options {
  max-width: 344px;
}
.deadline-picker > .options button.active {
  color: var(--accent);
  background: #f2f2f2;
  border-color: #bbbbbb;
}
.deadline-picker > .options button:last-child {
  min-width: 72px;
}
.deadline-picker > .options button:first-child {
  flex: 1;
}
.calendar {
  width: min(344px, 100%);
  padding: 14px;
  margin-top: 8px;
  border: 1px solid var(--border-soft);
  border-radius: 18px;
  background: white;
  box-shadow: 0 5px 18px #3131310d;
}
.grid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 3px;
  text-align: center;
  margin: 12px 0;
}
.grid small {
  padding: 6px 0;
  color: var(--text-3);
}
.grid button {
  aspect-ratio: 1;
  padding: 0;
  border: none;
  box-shadow: none;
  border-radius: 50%;
  height: auto;
  min-width: 0;
}
button.active {
  color: white;
  background: var(--accent);
  border-color: var(--accent);
}
.calendar select {
  width: 74px;
}
</style>
