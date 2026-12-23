<script setup lang="ts">
import { ref } from "vue";
import type { components } from "@arg/contracts";
import type { ArgumentDocument } from "@arg/annotation-engine";
import GradeDetails from "./GradeDetails.vue";

defineProps<{
  grade: components["schemas"]["Grade"];
  work: ArgumentDocument;
}>();
const opened = ref(false);
</script>

<template>
  <details
    class="inset"
    @toggle="opened = ($event.currentTarget as HTMLDetailsElement).open"
  >
    <summary>
      {{ grade.id }} · {{ new Date(grade.created).toLocaleString() }} ·
      {{ grade.report.method === "ai" ? "AI" : "规则" }} · 答案版本
      {{ grade.report.answerVersion }} · 答案引用
      {{ grade.report.answerRef ?? "历史记录未提供" }}
    </summary>
    <GradeDetails v-if="opened" :report="grade.report" :work="work" />
  </details>
</template>
