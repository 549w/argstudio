<script setup lang="ts">
import { vModalFocus } from "./modalFocus";
import { computed, nextTick, ref } from "vue";
import { diagnose, type ArgumentDocument } from "@arg/annotation-engine";
import AppIcon from "./AppIcon.vue";
import ArgumentCanvas from "./ArgumentCanvas.vue";
import { exportName } from "./cloudRules";
import { download, exportSpreadsheet, type SingleExportFormat } from "./files";
import type { LocalEntry } from "./library";

const props = defineProps<{ entry: LocalEntry }>();
const emit = defineEmits<{ close: [] }>();

const formats: {
  value: SingleExportFormat;
  label: string;
  hint: string;
}[] = [
  { value: "json", label: "JSON", hint: "完整保存原文、标注、关系和规范" },
  { value: "xlsx", label: "Excel", hint: "命题、标签与关系表达式表格" },
  { value: "svg", label: "SVG", hint: "论证图矢量图" },
  { value: "png", label: "PNG", hint: "论证图位图" },
  { value: "jpg", label: "JPG", hint: "论证图压缩位图" },
];

const format = ref<SingleExportFormat>("json");
const name = ref(props.entry.title);
const busy = ref(false);
const message = ref("");
const stage = ref<ArgumentDocument>();
const canvas = ref<InstanceType<typeof ArgumentCanvas>>();

const errors = computed(() =>
  diagnose(props.entry.document).filter(({ level }) => level === "error"),
);
const title = computed(() => name.value.trim() || props.entry.title);
const fileStem = computed(() => exportName(title.value));

function close() {
  if (busy.value) return;
  emit("close");
}

async function exportSingle() {
  if (busy.value || !title.value) return;
  if (errors.value.length) {
    message.value = "文书存在结构错误，请先打开文书修复后再导出。";
    return;
  }
  busy.value = true;
  message.value = "";
  try {
    const document = props.entry.document;
    let blob: Blob | undefined;
    if (format.value === "json") {
      blob = new Blob([JSON.stringify(document, null, 2)], {
        type: "application/json",
      });
    } else if (format.value === "xlsx") {
      blob = await exportSpreadsheet(document);
    } else {
      stage.value = document;
      await nextTick();
      await new Promise((resolve) => requestAnimationFrame(resolve));
      if (!canvas.value) throw new Error("论证图尚未准备好，请重试");
      blob = await canvas.value.saveImage(format.value);
    }
    if (!blob) throw new Error("未能生成导出文件");
    download(blob, `${fileStem.value}.${format.value}`);
    message.value = `已导出 ${fileStem.value}.${format.value}`;
  } catch (failure) {
    message.value =
      failure instanceof Error ? failure.message : "导出失败，请重试";
  } finally {
    busy.value = false;
    stage.value = undefined;
  }
}
</script>

<template>
  <div class="dialog-backdrop export-doc-backdrop" @click.self="close">
    <section
      class="dialog stack export-doc-dialog"
      role="dialog"
      v-modal-focus="close"
      aria-modal="true"
      aria-label="导出文书"
    >
      <header class="dialog-head">
        <div>
          <h2>导出文书</h2>
          <p class="muted small">
            {{ entry.title }} · {{ entry.document.annotations.length }} 命题 ·
            {{ entry.document.relations.length }} 关系
          </p>
        </div>
        <button
          class="icon-btn"
          aria-label="关闭"
          title="关闭"
          :disabled="busy"
          @click="close"
        >
          <AppIcon name="x" :size="16" />
        </button>
      </header>
      <div class="export-summary">
        <span
          >适用规范 <strong>{{ entry.document.notation.version }}</strong></span
        >
        <span>导出格式</span>
      </div>
      <div class="export-format-grid" role="radiogroup" aria-label="导出格式">
        <button
          v-for="item in formats"
          :key="item.value"
          type="button"
          class="export-format-option"
          :class="{ chosen: format === item.value }"
          role="radio"
          :aria-checked="format === item.value"
          :disabled="busy"
          @click="format = item.value"
        >
          <span class="export-format-code">{{ item.label }}</span>
          <span class="export-format-hint">{{ item.hint }}</span>
        </button>
      </div>
      <label class="field"
        >文件名
        <input
          v-model="name"
          :disabled="busy"
          maxlength="80"
          placeholder="导出文件名称"
        />
        <small class="muted">将保存为 {{ fileStem }}.{{ format }}</small>
      </label>
      <div v-if="errors.length" class="export-error" role="alert">
        <AppIcon name="alert-triangle" :size="14" />
        <span
          >发现 {{ errors.length }} 个结构错误，需打开文书修复后再导出（{{
            errors[0]?.message
          }}）。</span
        >
      </div>
      <p v-else class="muted small">
        JSON 可重新导入为独立文书；Excel 与图片仅供查阅和展示。
      </p>
      <p v-if="message" role="status" class="export-message">{{ message }}</p>
      <footer class="dialog-actions">
        <button type="button" :disabled="busy" @click="close">关闭</button>
        <button
          type="button"
          class="primary"
          :disabled="busy || !title || !!errors.length"
          @click="exportSingle"
        >
          {{ busy ? "正在生成…" : "导出" }}
        </button>
      </footer>
      <div
        v-if="stage"
        aria-hidden="true"
        inert
        style="
          position: fixed;
          left: -10000px;
          top: 0;
          width: 1024px;
          height: 768px;
        "
      >
        <ArgumentCanvas
          ref="canvas"
          :key="stage.versionId"
          :doc="stage"
          :selected="null"
        />
      </div>
    </section>
  </div>
</template>
