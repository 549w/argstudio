<script setup lang="ts">
import { computed, ref } from "vue";
import {
  displayNames,
  expression,
  textAt,
  type ArgumentDocument,
} from "@arg/annotation-engine";

const props = defineProps<{ title: string; document: ArgumentDocument }>();
const opened = ref(false);
const names = computed(() => displayNames(props.document));
</script>

<template>
  <details
    class="inset"
    @toggle="opened = ($event.currentTarget as HTMLDetailsElement).open"
  >
    <summary>{{ title }} · {{ document.versionId }}</summary>
    <div v-if="opened" class="stack">
      <p class="snapshot-text">{{ document.source.text }}</p>
      <p v-if="!document.annotations.length && !document.relations.length">
        此版本没有标注或关系。
      </p>
      <ul v-if="document.annotations.length" aria-label="标注">
        <li v-for="mark in document.annotations" :key="mark.id">
          {{ names.get(mark.id) ?? mark.id }} · {{ mark.label ?? "待分类" }} ·
          {{ textAt(document.source.text, mark.span) }}
        </li>
      </ul>
      <ul v-if="document.relations.length" aria-label="关系">
        <li v-for="edge in document.relations" :key="edge.id">
          {{ names.get(edge.id) ?? edge.id }} ·
          {{ expression(document, edge.id) }}
        </li>
      </ul>
    </div>
  </details>
</template>

<style scoped>
.snapshot-text {
  max-height: 16rem;
  overflow: auto;
  padding: 10px 12px;
  border: 1px solid var(--border-soft);
  border-radius: 6px;
  background: #fff;
  font-family: var(--font-serif);
  line-height: 1.8;
  white-space: pre-wrap;
}
</style>
