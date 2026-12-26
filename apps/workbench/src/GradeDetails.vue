<script setup lang="ts">
import { computed } from "vue";
import type { components } from "@arg/contracts";
import {
  displayNames,
  expression,
  textAt,
  type ArgumentDocument,
} from "@arg/annotation-engine";
import DocumentSnapshot from "./DocumentSnapshot.vue";
import { describeDifferences } from "./feedbackMetrics";

const props = defineProps<{
  report: components["schemas"]["GradeReport"];
  work?: ArgumentDocument;
}>();
const work = computed(() =>
  props.work?.versionId === props.report.workVersion ? props.work : undefined,
);
const reference = computed(() =>
  props.report.reference?.versionId === props.report.answerVersion
    ? props.report.reference
    : undefined,
);
const metrics = computed(() => describeDifferences(props.report.differences));

function describe(document: ArgumentDocument | undefined, id: string) {
  if (!document) return "未匹配的标注对象";
  const mark = document.annotations.find((entry) => entry.id === id);
  const name = displayNames(document).get(id) ?? "标注对象";
  if (mark)
    return `${name} · ${mark.label ?? "待分类"} · ${textAt(document.source.text, mark.span)}`;
  if (document.relations.some((entry) => entry.id === id))
    return `${name} · ${expression(document, id)}`;
  return "标注对象";
}
</script>

<template>
  <section class="stack" aria-label="评价内容">
    <DocumentSnapshot v-if="work" title="对应作答" :document="work" />
    <p v-else>当前未取得对应的作答快照。</p>
    <DocumentSnapshot
      v-if="reference"
      title="当次参考答案"
      :document="reference"
    />
    <p v-else>该评价未提供可核对的参考答案快照。</p>
    <template v-if="report.differences">
      <template v-if="metrics">
        <h4>分项匹配率</h4>
        <p v-if="!metrics.comparable" class="muted">暂无可比项</p>
        <ul class="metric-list">
          <li v-if="metrics.boundaries">
            命题边界 {{ metrics.boundaries.rateText }} ·
            {{ metrics.boundaries.detail }}
            <small class="muted">依据：{{ metrics.boundaries.basis }}</small>
          </li>
          <li v-if="metrics.labels">
            标签 {{ metrics.labels.rateText }} · {{ metrics.labels.detail }}
            <small class="muted">依据：{{ metrics.labels.basis }}</small>
          </li>
          <li v-if="metrics.relations">
            关系 {{ metrics.relations.rateText }} ·
            {{ metrics.relations.detail }}
            <small class="muted">依据：{{ metrics.relations.basis }}</small>
          </li>
        </ul>
        <details v-if="metrics.assumptions.length" class="muted">
          <summary>计算口径与临时假设</summary>
          <ul>
            <li v-for="(line, index) in metrics.assumptions" :key="index">
              {{ line }}
            </li>
          </ul>
        </details>
      </template>
      <h4>边界差异</h4>
      <p>
        匹配 {{ report.differences.boundaries.matched.length }} · 缺少
        {{ report.differences.boundaries.missing.length }} · 额外
        {{ report.differences.boundaries.extra.length }} · 待核对
        {{ report.differences.boundaries.review.length }}
      </p>
      <ul
        v-if="
          report.differences.boundaries.missing.length ||
          report.differences.boundaries.extra.length ||
          report.differences.boundaries.review.length
        "
      >
        <li
          v-for="id in report.differences.boundaries.missing"
          :key="'missing:' + id"
        >
          答案中有 {{ describe(reference, id) }}
        </li>
        <li
          v-for="id in report.differences.boundaries.extra"
          :key="'extra:' + id"
        >
          作答新增 {{ describe(work, id) }}
        </li>
        <li
          v-for="id in report.differences.boundaries.review"
          :key="'review:' + id"
        >
          待核对项
        </li>
      </ul>
      <h4>标签差异</h4>
      <p>
        匹配 {{ report.differences.labels.matched }} · 不同
        {{ report.differences.labels.different.length }}
      </p>
      <ul v-if="report.differences.labels.different.length">
        <li
          v-for="pair in report.differences.labels.different"
          :key="pair.answer + ':' + pair.work"
        >
          答案 {{ describe(reference, pair.answer) }}；作答
          {{ describe(work, pair.work) }}
        </li>
      </ul>
      <h4>关系差异</h4>
      <p>
        匹配 {{ report.differences.relations.matched.length }} · 缺少
        {{ report.differences.relations.missing.length }} · 额外
        {{ report.differences.relations.extra.length }} · 待核对
        {{ report.differences.relations.unresolved.length }}
      </p>
      <ul
        v-if="
          report.differences.relations.missing.length ||
          report.differences.relations.extra.length ||
          report.differences.relations.unresolved.length
        "
      >
        <li
          v-for="id in report.differences.relations.missing"
          :key="'missing:' + id"
        >
          答案中有 {{ describe(reference, id) }}
        </li>
        <li
          v-for="id in report.differences.relations.extra"
          :key="'extra:' + id"
        >
          作答新增 {{ describe(work, id) }}
        </li>
        <li
          v-for="id in report.differences.relations.unresolved"
          :key="'unresolved:' + id"
        >
          待核对 {{ describe(work, id) }}
        </li>
      </ul>
    </template>
    <template v-if="report.review">
      <h4>人工复核</h4>
      <p>{{ report.review }}</p>
    </template>
  </section>
</template>
