<script setup lang="ts">
import type { ResearchPhaseState } from "@arg/domain";

const props = withDefaults(
  defineProps<{
    phases: ResearchPhaseState[];
    activeKey?: string | null;
    clickable?: boolean;
    empty?: boolean;
    label?: string;
  }>(),
  { clickable: true, empty: false, label: "任务阶段进度" },
);
const emit = defineEmits<{ select: [key: string] }>();

function stateText(state: ResearchPhaseState["state"]) {
  return state === "done" ? "已完成" : state === "active" ? "进行中" : "未开始";
}
function choose(key: string) {
  if (!props.clickable) return;
  emit("select", key);
}
</script>

<template>
  <nav
    class="phase-bar"
    :class="{ empty, filtered: Boolean(activeKey) }"
    :aria-label="label"
  >
    <ol class="phase-steps">
      <li
        v-for="(phase, index) in phases"
        :key="phase.key"
        class="phase-step"
        :class="[`is-${phase.state}`, { chosen: activeKey === phase.key }]"
      >
        <span v-if="index" class="phase-link" aria-hidden="true"></span>
        <component
          :is="clickable ? 'button' : 'div'"
          class="phase-item"
          :type="clickable ? 'button' : undefined"
          :aria-pressed="clickable ? activeKey === phase.key : undefined"
          :aria-label="`${phase.label} · ${stateText(phase.state)} · ${phase.hint}`"
          :disabled="!clickable"
          @click="choose(phase.key)"
        >
          <span class="phase-marker" aria-hidden="true">
            <svg v-if="phase.state === 'done'" viewBox="0 0 16 16">
              <path d="m3.5 8.5 3 3 6-6.5" />
            </svg>
            <i v-else></i>
          </span>
          <span class="phase-copy">
            <strong>{{ phase.label }}</strong>
            <small
              ><span class="phase-state">{{ stateText(phase.state) }}</span>
              <template v-if="phase.hint && phase.hint !== '待开始'">
                · {{ phase.hint }}
              </template>
            </small>
          </span>
        </component>
      </li>
    </ol>
  </nav>
</template>

<style scoped>
.phase-bar {
  padding: 6px 2px 2px;
}
.phase-steps {
  display: flex;
  align-items: stretch;
  gap: 0;
  list-style: none;
  margin: 0;
  padding: 0;
}
.phase-step {
  position: relative;
  flex: 1 1 0;
  min-width: 0;
}
.phase-link {
  position: absolute;
  top: 10px;
  left: calc(-100% + 26px);
  width: calc(100% - 18px);
  height: 1px;
  background: var(--border-soft, #e5e5e5);
  pointer-events: none;
}
.phase-step.is-done .phase-link,
.phase-step.is-active .phase-link {
  background: var(--ink, #1f1f1f);
}
.phase-item {
  display: flex;
  align-items: flex-start;
  justify-content: flex-start;
  gap: 8px;
  width: 100%;
  height: auto;
  padding: 0 8px;
  border: 0;
  background: transparent;
  text-align: left;
  color: inherit;
  font: inherit;
  white-space: normal;
}
button.phase-item {
  cursor: pointer;
  border-radius: 8px;
  padding: 2px 8px 6px;
}
button.phase-item:hover {
  background: var(--surface-muted, #f4f4f4);
}
.phase-item:focus-visible {
  outline: 2px solid var(--focus, #333);
  outline-offset: 2px;
}
.phase-step.chosen .phase-item {
  background: var(--surface-muted, #f1f1f1);
}
.phase-step.is-pending {
  opacity: 0.56;
}
.phase-marker {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  margin-top: 1px;
  border-radius: 999px;
  border: 1.5px solid currentColor;
  color: var(--muted, #8a8a8a);
  background: var(--surface, #fff);
}
.phase-step.is-done .phase-marker {
  color: #fff;
  border-color: var(--ink, #1f1f1f);
  background: var(--ink, #1f1f1f);
}
.phase-step.is-active .phase-marker {
  color: var(--ink, #1f1f1f);
  border-color: var(--ink, #1f1f1f);
}
.phase-step.is-active .phase-marker i {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: currentColor;
}
.phase-step.is-done .phase-marker svg {
  width: 11px;
  height: 11px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.phase-copy {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 1px;
}
.phase-copy strong {
  font-size: 13px;
  font-weight: 650;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.phase-copy small {
  color: var(--muted, #777);
  font-size: 11.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.phase-state {
  display: none;
}
@media (max-width: 720px) {
  .phase-steps {
    flex-wrap: wrap;
    gap: 8px;
  }
  .phase-step {
    flex: 1 1 42%;
  }
  .phase-link {
    display: none;
  }
}
</style>
