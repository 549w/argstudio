<script setup lang="ts">
import { computed, ref } from "vue";
import { compareMarks } from "./reviewComparison";
import type { ArgumentDocument } from "@arg/annotation-engine";
import type { ApiResult } from "./api";
const props = defineProps<{
  data: ApiResult<"compareSubmissions">;
  draft?: ArgumentDocument;
  disabled?: boolean;
}>();
const marks = computed(() =>
  compareMarks(props.data.rows, props.data.stage === "cut"),
);
const differences = computed(() => marks.value.filter((m) => m.different));
const cursor = ref(0);
const current = computed(() => differences.value[cursor.value]);
const all = ref(false);
const emit = defineEmits<{ adopt: [document: ArgumentDocument] }>();
const local = computed(() => {
  const m = current.value,
    draft = props.draft;
  if (!draft || !m || m.relation) return;
  const end = m.start + Array.from(m.text).length;
  const hit = draft.annotations.find(
    (a) => a.span[0] === m.start && a.span[1] === end,
  );
  const overlap = draft.annotations.some(
    (a) => a !== hit && a.span[0] < end && a.span[1] > m.start,
  );
  return { hit, overlap, end };
});
function apply(i: number) {
  const m = current.value,
    draft = props.draft,
    loc = local.value,
    row = props.data.rows[i];
  if (!draft || !m || !loc || !row || props.disabled || loc.overlap) return;
  const next = row.body.annotations.find(
    (a) => a.span[0] === m.start && a.span[1] === loc.end,
  );
  const annotations = draft.annotations.filter((a) => a !== loc.hit);
  if (next)
    annotations.push({ ...next, id: loc.hit?.id ?? crypto.randomUUID() });
  annotations.sort((a, b) => a.span[0] - b.span[0]);
  emit("adopt", { ...draft, annotations });
}
</script>
<template>
  <section class="compare-sheet">
    <header class="compact-actions">
      <strong
        >{{ data.stage === "cut" ? "切割" : "标注" }}比对 ·
        {{ data.rows.length }} 人提交</strong
      >
      <span v-if="data.rows.length > 1">{{ differences.length }} 处差异</span>
      <button v-if="differences.length" class="quiet" @click="all = !all">
        {{ all ? "只看差异" : "查看全部" }}
      </button>
    </header>
    <div v-if="!all && current" class="compare-focus">
      <div class="compact-actions">
        <span>差异 {{ cursor + 1 }} / {{ differences.length }}</span
        ><button class="quiet" :disabled="!cursor" @click="cursor--">
          上一处</button
        ><button
          class="quiet"
          :disabled="cursor + 1 === differences.length"
          @click="cursor++"
        >
          下一处
        </button>
      </div>
      <blockquote>
        <mark>{{ current.text }}</mark>
      </blockquote>
      <p v-if="local">
        当前草稿 ·
        {{
          local.hit
            ? data.stage === "cut"
              ? "已切割"
              : local.hit.label
                ? draft?.notation.labels[local.hit.label]
                : "待分类"
            : local.overlap
              ? "边界不同，请在裁定稿调整"
              : "未切割"
        }}
      </p>
      <div class="compare-columns">
        <div v-for="(row, i) in data.rows" :key="row.id">
          <small>{{ row.display }}</small><strong>{{
            current.values[i]
          }}</strong>
          <button
            v-if="
              local &&
              !local.overlap &&
              (data.stage === 'cut'
                ? !draft?.relations.length
                : local.hit &&
                  row.body.annotations.some(
                    (a) =>
                      a.span[0] === current?.start && a.span[1] === local?.end,
                  ))
            "
            :disabled="disabled"
            @click="apply(i)"
          >
            采用此处
          </button>
        </div>
      </div>
    </div>
    <div v-else class="compare-table">
      <table>
        <thead>
          <tr>
            <th>原文与关系</th>
            <th v-for="r in data.rows" :key="r.id">{{ r.display }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(m, i) in marks" :key="i" :class="{ diff: m.different }">
            <td>{{ m.text }}</td>
            <td v-for="(v, j) in m.values" :key="j">{{ v }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
<style scoped>
.compare-focus {
  padding: 16px 0;
}
.compare-focus span {
  color: #9a4c10;
  font-weight: 600;
}
blockquote {
  font: 21px/1.9 var(--font-serif);
  margin: 18px 0;
}
mark,
.diff {
  background: #fff1cc;
  color: #59310d;
}
mark {
  padding: 4px 2px;
  border-bottom: 2px solid #db9934;
}
.compare-columns {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 10px;
}
.compare-columns div {
  background: #f6f6f6;
  padding: 16px;
  border-radius: 12px;
}
strong {
  display: block;
}
.compare-table {
  overflow: auto;
  max-height: 47vh;
}
table {
  border-collapse: collapse;
  width: 100%;
}
th,
td {
  padding: 12px;
  text-align: left;
  min-width: 100px;
  border-bottom: 1px solid #eee;
}
th {
  position: sticky;
  top: 0;
  background: white;
}
</style>
