<script setup lang="ts">
import { computed } from "vue";
import { researchDocumentProgress, type ProgressStep } from "@arg/domain";
import type { Assignment } from "./taskParticipation";

const props = defineProps<{ assignment: Assignment }>();
const progress = computed(() =>
  researchDocumentProgress({
    teaching: false,
    workflow: Boolean(props.assignment.workflow),
    stage: props.assignment.stage ?? "annotation",
    closed: Boolean(props.assignment.closed),
    final: props.assignment.finalized ? "final" : null,
    assigned: props.assignment.assignedCount ?? 0,
    submitted: props.assignment.submittedCount ?? 0,
    effectiveSubmitted: props.assignment.effectiveSubmittedCount ?? 0,
    exported: Boolean(props.assignment.exported),
  }),
);
const countsText = computed(() => {
  const assigned = props.assignment.assignedCount ?? 0;
  if (!assigned) return "尚未分配标注人员";
  return `应提交 ${assigned} 人 · 已提交 ${
    props.assignment.submittedCount ?? 0
  } 人 · 有效提交 ${props.assignment.effectiveSubmittedCount ?? 0} 人`;
});
function stateClass(step: ProgressStep) {
  return `is-${step.state}`;
}
</script>

<template>
  <section class="doc-phase-bar" aria-label="文书阶段进度">
    <ol class="doc-phase-steps">
      <li
        v-for="(step, index) in progress.steps"
        :key="step.key"
        class="doc-phase-step"
        :class="[stateClass(step), { current: index === progress.activeStep }]"
      >
        <span class="doc-phase-marker" aria-hidden="true">
          <svg v-if="step.state === 'done'" viewBox="0 0 16 16">
            <path d="m3.5 8.5 3 3 6-6.5" />
          </svg>
          <i v-else></i>
        </span>
        <span class="doc-phase-name">{{ step.label }}</span>
        <span v-if="index" class="doc-phase-link" aria-hidden="true"></span>
      </li>
    </ol>
    <div class="doc-phase-meta">
      <strong>{{ progress.statusText }}</strong>
      <small>{{ countsText }}</small>
    </div>
  </section>
</template>

<style scoped>
.doc-phase-bar {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  flex-wrap: wrap;
  padding: 6px 16px;
  border-bottom: 1px solid var(--border);
  background: #fcfcfc;
  font-size: 12px;
}
.doc-phase-steps {
  display: flex;
  align-items: center;
  gap: 0;
  list-style: none;
  margin: 0;
  padding: 0;
  flex-wrap: wrap;
}
.doc-phase-step {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-right: 28px;
  color: var(--text-3);
  white-space: nowrap;
}
.doc-phase-step:last-child {
  margin-right: 0;
}
.doc-phase-step.is-done,
.doc-phase-step.is-active {
  color: var(--text);
}
.doc-phase-step.is-active .doc-phase-name {
  font-weight: 650;
}
.doc-phase-step.is-pending {
  opacity: 0.5;
}
.doc-phase-marker {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  border-radius: 999px;
  border: 1.5px solid currentColor;
  background: #fff;
}
.doc-phase-step.is-done .doc-phase-marker {
  background: #1f1f1f;
  border-color: #1f1f1f;
  color: #fff;
}
.doc-phase-step.is-active .doc-phase-marker i {
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: currentColor;
}
.doc-phase-marker svg {
  width: 9px;
  height: 9px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2.2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.doc-phase-link {
  position: absolute;
  left: calc(100% + 3px);
  top: 50%;
  width: 22px;
  height: 1px;
  background: var(--border);
}
.doc-phase-step.is-done + .doc-phase-step .doc-phase-link,
.doc-phase-step.is-done .doc-phase-link {
  background: #9a9a9a;
}
.doc-phase-meta {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  min-width: 0;
}
.doc-phase-meta strong {
  font-size: 12px;
  font-weight: 600;
}
.doc-phase-meta small {
  color: var(--text-3);
  font-size: 11.5px;
}
@media (max-width: 760px) {
  .doc-phase-bar {
    padding: 6px 10px;
  }
  .doc-phase-step {
    margin-right: 18px;
  }
  .doc-phase-link {
    width: 12px;
  }
}
</style>
