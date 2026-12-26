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
      {{ new Date(grade.created).toLocaleString() }} ·
      {{ grade.report.method === "ai" ? "AI 批改" : "规则批改" }}
    </summary>
    <GradeDetails v-if="opened" :report="grade.report" :work="work" />
  </details>
</template>
