<script setup lang="ts">
import { vModalFocus } from "./modalFocus";
import { computed, ref, watch } from "vue";
import {
  notationVersionLabel,
  type ArgumentDocument,
} from "@arg/annotation-engine";
import { ApiError, workbenchApi, type ApiBody, type ApiResult } from "./api";
import AppIcon from "./AppIcon.vue";
import { readFile, textDocument } from "./files";
import type { LocalEntry } from "./library";
import MemberPicker from "./MemberPicker.vue";

const props = defineProps<{
  token: string;
  documents: LocalEntry[];
  createDocument: (
    title: string,
    document: ArgumentDocument,
  ) => Promise<LocalEntry>;
  preset?: {
    type?: "research" | "teaching";
    title?: string;
    learners?: string[];
    material?: string;
  } | null;
}>();
const emit = defineEmits<{
  close: [];
  created: [
    task: Awaited<ReturnType<ReturnType<typeof workbenchApi>["publishTask"]>>,
  ];
  refreshed: [];
  unauthorized: [failure: ApiError];
  documentsChanged: [];
  openDocument: [id: string];
}>();
const api = workbenchApi(props.token);
const type = ref<"research" | "teaching">(props.preset?.type ?? "research");
const title = ref(props.preset?.title ?? "");
const selected = ref<string[]>(
  props.preset?.material ? [props.preset.material] : [],
);
const deadlineEnabled = ref(false);
const deadline = ref("");
const advancedOpen = ref(false);
const workflow = ref(false);
const feedback = ref<"live" | "submitted" | "manual">("submitted");
const record = ref(true);
const busy = ref(false);
const notice = ref("");
const unknown = ref(false);
const importing = ref(false);
const pasteOpen = ref(false);
const pasteTitle = ref("");
const pasteText = ref("");
const fileInput = ref<HTMLInputElement>();
const previewing = ref(false);
const createdTask = ref<ApiResult<"publishTask"> | null>(null);
const shareCode = ref<ApiResult<"taskShareCode"> | null>(null);
const shareBusy = ref(false);
const shareMessage = ref("");
const shareError = ref("");
const copyFailed = ref(false);
const inviteActors = ref<string[]>([...(props.preset?.learners ?? [])]);
const inviting = ref(false);
const targetedPreset = computed(() => Boolean(props.preset?.learners?.length));
const targetedInvitesSent = ref(false);

watch(
  () => props.preset,
  (preset) => {
    if (!preset) return;
    if (preset.type) type.value = preset.type;
    if (preset.title !== undefined) title.value = preset.title;
    if (preset.material) {
      selected.value = [...new Set([...selected.value, preset.material])];
    }
    if (preset.learners?.length) inviteActors.value = [...preset.learners];
  },
  { immediate: true },
);

const chosen = computed(() =>
  selected.value
    .map((id) => props.documents.find((entry) => entry.id === id))
    .filter((entry): entry is LocalEntry => Boolean(entry)),
);

const missingAnnotation = computed(
  () =>
    type.value === "teaching" &&
    chosen.value.some((entry) => entry.document.annotations.length === 0),
);

const canCreate = computed(
  () =>
    Boolean(title.value.trim()) &&
    chosen.value.length > 0 &&
    chosen.value.every((entry) => Boolean(entry.cloud)) &&
    !missingAnnotation.value,
);

const deadlineIso = computed(() => {
  if (!deadlineEnabled.value || !deadline.value) return undefined;
  const date = new Date(deadline.value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
});

function documentLine(entry: LocalEntry) {
  return `规范 ${notationVersionLabel(entry.document.notation.version)} · ${entry.document.annotations.length} 命题 · ${entry.document.relations.length} 关系`;
}

function toggleDocument(entry: LocalEntry) {
  const index = selected.value.indexOf(entry.id);
  if (index >= 0) selected.value.splice(index, 1);
  else selected.value.push(entry.id);
}

async function addCreated(entry: LocalEntry) {
  emit("documentsChanged");
  if (!selected.value.includes(entry.id)) selected.value.push(entry.id);
}

async function importFiles(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = "";
  if (!files.length) return;
  importing.value = true;
  notice.value = "";
  const failures: string[] = [];
  let count = 0;
  for (const file of files) {
    try {
      const entries = await readFile(file);
      for (const entry of entries) {
        const created = await props.createDocument(entry.title, entry.document);
        await addCreated(created);
        count += 1;
      }
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) {
        importing.value = false;
        emit("unauthorized", failure);
        return;
      }
      failures.push(
        `${file.name}：${failure instanceof Error ? failure.message : "导入失败"}`,
      );
    }
  }
  importing.value = false;
  notice.value = [count ? `已添加 ${count} 份文书` : "", ...failures]
    .filter(Boolean)
    .join(" · ");
}

async function addPasted() {
  if (!pasteText.value.trim()) return;
  try {
    const document = textDocument(pasteText.value);
    const created = await props.createDocument(
      pasteTitle.value.trim() || "未命名文书",
      document,
    );
    await addCreated(created);
    pasteTitle.value = "";
    pasteText.value = "";
    pasteOpen.value = false;
    notice.value = "已添加粘贴的文书";
  } catch (failure) {
    if (failure instanceof ApiError && failure.status === 401) {
      emit("unauthorized", failure);
      return;
    }
    notice.value = failure instanceof Error ? failure.message : "无法创建文书";
  }
}

function openPreview() {
  if (busy.value || unknown.value || !canCreate.value) return;
  notice.value = "";
  previewing.value = true;
}

function publish() {
  if (busy.value || unknown.value) return;
  void (async () => {
    if (!canCreate.value) return;
    busy.value = true;
    notice.value = "";
    const iso = deadlineIso.value;
    if (deadlineEnabled.value && !iso) {
      busy.value = false;
      notice.value = "请填写有效的截止时间";
      return;
    }
    if (iso && Date.parse(iso) <= Date.now()) {
      busy.value = false;
      notice.value = "截止时间需要晚于现在";
      return;
    }
    const body: ApiBody<"publishTask"> = {
      title: title.value.trim(),
      ...(type.value === "research"
        ? { workflow: workflow.value }
        : { teaching: { feedback: feedback.value, record: record.value } }),
      ...(iso ? { deadline: iso } : {}),
      materials: chosen.value.map((entry) => ({
        from: {
          library: entry.cloud!.id,
          version: entry.cloud!.head,
        },
      })),
    };
    try {
      const task = await api.publishTask(body);
      previewing.value = false;
      createdTask.value = task;
      shareCode.value = null;
      shareError.value = "";
      shareMessage.value = "";
      targetedInvitesSent.value = false;
      emit("created", task);
      if (!targetedPreset.value) void loadShareCode();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) {
        emit("unauthorized", failure);
        return;
      }
      if (
        failure instanceof ApiError &&
        failure.status >= 400 &&
        failure.status < 500 &&
        failure.status !== 408
      ) {
        notice.value = failure.message;
        return;
      }
      unknown.value = true;
      emit("refreshed");
      notice.value =
        "创建结果未确认。请先刷新任务列表核对，再决定是否继续创建。";
    } finally {
      busy.value = false;
    }
  })();
}

async function loadShareCode(open = false) {
  if (!createdTask.value || shareBusy.value) return null;
  shareBusy.value = true;
  shareError.value = "";
  shareMessage.value = "";
  copyFailed.value = false;
  try {
    const result = await api.taskShareCode(createdTask.value.id, { open });
    if (!result.qrImage && shareCode.value?.qrImage)
      result.qrImage = shareCode.value.qrImage;
    shareCode.value = result;
    return result;
  } catch (failure) {
    if (failure instanceof ApiError && failure.status === 401) {
      emit("unauthorized", failure);
      return null;
    }
    if (failure instanceof ApiError && failure.status === 503)
      shareError.value = open
        ? "暂时无法生成邀请链接，请稍后重试"
        : "小程序分享码暂不可用，请稍后重试";
    else if (failure instanceof ApiError && failure.status === 409)
      shareError.value = "任务当前已结束或已关闭，无法继续生成分享邀请";
    else if (failure instanceof ApiError && failure.status === 403)
      shareError.value = "当前账号已无权管理这个任务的邀请";
    else
      shareError.value =
        failure instanceof Error ? failure.message : "无法生成分享码";
    return null;
  } finally {
    shareBusy.value = false;
  }
}

async function copyShareLink() {
  const link = shareCode.value?.link;
  if (!link) return;
  try {
    await navigator.clipboard.writeText(link);
    copyFailed.value = false;
    shareMessage.value = "已复制分享链接";
  } catch {
    copyFailed.value = true;
    shareMessage.value = "无法自动复制，请手动复制链接";
  }
}

async function enableOpenLink() {
  const result = await loadShareCode(true);
  if (result?.link) await copyShareLink();
  else if (result && !result.link)
    shareError.value = "暂时无法生成邀请链接，请稍后重试";
}

function selectInviteLink(event: Event) {
  (event.target as HTMLInputElement).select();
}

async function sendInvites() {
  const task = createdTask.value;
  if (!task || !inviteActors.value.length || inviting.value) return;
  inviting.value = true;
  shareMessage.value = "";
  shareError.value = "";
  const duty = type.value === "teaching" ? "student" : "annotator";
  try {
    await api.allocateInvitations(task.id, {
      items: task.items,
      targets: inviteActors.value.map((actor) => ({ actor, duty })),
    });
    shareMessage.value = `已向 ${inviteActors.value.length} 位成员发送邀请`;
    inviteActors.value = [];
    targetedInvitesSent.value = true;
    if (targetedPreset.value && !shareCode.value) void loadShareCode(false);
  } catch (failure) {
    if (failure instanceof ApiError && failure.status === 401) {
      emit("unauthorized", failure);
      return;
    }
    shareError.value =
      failure instanceof Error ? failure.message : "邀请发送失败，请重试";
  } finally {
    inviting.value = false;
  }
}

function close() {
  if (busy.value || inviting.value) return;
  emit("close");
}

function summaryLabel() {
  return type.value === "teaching" ? "教学" : "科研";
}
</script>

<template>
  <div class="dialog-backdrop" @click.self="close">
    <section
      class="dialog dialog-wide stack task-create-dialog"
      role="dialog"
      v-modal-focus="close"
      aria-modal="true"
      aria-label="新建任务"
    >
      <template v-if="createdTask">
        <header class="dialog-head">
          <div>
            <h2>任务已创建</h2>
            <p class="muted small">{{ title.trim() }}</p>
          </div>
          <button
            class="icon-btn"
            aria-label="关闭"
            title="关闭"
            @click="close"
          >
            <AppIcon name="x" :size="16" />
          </button>
        </header>
        <div class="stack task-share-step">
          <section class="inset stack">
            <h3>微信扫码分享</h3>
            <p v-if="shareBusy" class="muted small">正在生成分享码…</p>
            <template v-else>
              <div v-if="shareCode && shareCode.qrImage" class="share-qr">
                <img
                  :src="shareCode.qrImage"
                  alt="ARG 小程序分享码"
                  width="168"
                  height="168"
                />
                <div>
                  <p>用微信扫码打开 ARG 小程序分享页，转发给参与者。</p>
                  <p
                    v-if="targetedPreset && !shareCode.link"
                    class="muted small"
                  >
                    当前任务仅向指定成员发出邀请，未创建开放链接。
                  </p>
                  <button
                    v-if="shareCode.link"
                    type="button"
                    class="quiet btn-sm"
                    @click="copyShareLink"
                  >
                    <AppIcon name="copy" :size="14" />复制分享链接
                  </button>
                  <button
                    v-else
                    type="button"
                    class="quiet btn-sm"
                    :disabled="shareBusy"
                    @click="enableOpenLink"
                  >
                    {{
                      targetedPreset ? "允许通过链接邀请并复制" : "复制邀请链接"
                    }}
                  </button>
                </div>
              </div>
              <div
                v-else-if="shareCode && shareCode.link"
                class="inset stack share-link-only"
              >
                <p>已生成邀请链接，可复制后发送给参与者。</p>
                <button
                  type="button"
                  class="quiet btn-sm"
                  @click="copyShareLink"
                >
                  <AppIcon name="copy" :size="14" />复制分享链接
                </button>
              </div>
              <p
                v-else-if="targetedPreset && !targetedInvitesSent"
                class="muted small"
              >
                请先向下方选定的成员发送邀请，再生成分享码。
              </p>
              <div v-else class="compact-actions">
                <button
                  type="button"
                  class="quiet btn-sm"
                  :disabled="shareBusy"
                  @click="loadShareCode()"
                >
                  生成分享码
                </button>
                <button
                  type="button"
                  class="quiet btn-sm"
                  :disabled="shareBusy"
                  @click="enableOpenLink"
                >
                  {{
                    targetedPreset ? "允许通过链接邀请并复制" : "复制邀请链接"
                  }}
                </button>
              </div>
              <p v-if="shareError" class="form-error" role="status">
                {{ shareError }}
              </p>
              <p v-if="shareMessage" role="status">{{ shareMessage }}</p>
              <p
                v-if="copyFailed && shareCode?.link"
                class="share-link-text"
                role="status"
              >
                <input
                  readonly
                  :value="shareCode.link"
                  aria-label="邀请链接"
                  @focus="selectInviteLink"
                />
              </p>
            </template>
          </section>
          <section class="inset stack">
            <h3>从历史任务成员邀请</h3>
            <MemberPicker
              v-model="inviteActors"
              :token="token"
              @unauthorized="emit('unauthorized', $event)"
            />
            <div class="compact-actions">
              <button
                type="button"
                class="primary btn-sm"
                :disabled="!inviteActors.length || inviting"
                @click="sendInvites"
              >
                {{
                  inviting
                    ? "正在发送…"
                    : `发送邀请${inviteActors.length ? `（${inviteActors.length}）` : ""}`
                }}
              </button>
            </div>
            <p v-if="shareMessage" role="status">{{ shareMessage }}</p>
            <p v-if="shareError" class="form-error" role="status">
              {{ shareError }}
            </p>
          </section>
        </div>
        <div class="dialog-actions">
          <span class="detail-actions-spacer"></span>
          <button type="button" :disabled="inviting" @click="close">
            稍后邀请
          </button>
          <button
            type="button"
            class="primary"
            :disabled="inviting"
            @click="close"
          >
            完成
          </button>
        </div>
      </template>

      <template v-else-if="previewing">
        <header class="dialog-head">
          <h2>确认创建任务</h2>
          <button
            class="icon-btn"
            aria-label="关闭"
            title="关闭"
            @click="close"
          >
            <AppIcon name="x" :size="16" />
          </button>
        </header>
        <dl class="task-preview">
          <div>
            <dt>类型</dt>
            <dd>{{ summaryLabel }}</dd>
          </div>
          <div>
            <dt>名称</dt>
            <dd>{{ title.trim() }}</dd>
          </div>
          <div>
            <dt>文书</dt>
            <dd>
              <span v-for="entry in chosen" :key="entry.id" class="preview-doc">
                {{ entry.title }}
              </span>
            </dd>
          </div>
          <div>
            <dt>截止时间</dt>
            <dd>
              {{
                deadlineEnabled && deadline
                  ? new Date(deadline).toLocaleString()
                  : "不限"
              }}
            </dd>
          </div>
          <div v-if="type === 'research'">
            <dt>阶段工作流</dt>
            <dd>{{ workflow ? "使用切割、标注与裁定阶段" : "不使用" }}</dd>
          </div>
          <div v-else>
            <dt>反馈时机</dt>
            <dd>
              {{
                feedback === "live"
                  ? "实时反馈"
                  : feedback === "manual"
                    ? "教师手动发布反馈"
                    : "提交后立即反馈"
              }}
              · {{ record ? "记录编辑过程" : "不记录编辑过程" }}
            </dd>
          </div>
        </dl>
        <p class="muted small">创建后可发送小程序卡片邀请参与者。</p>
        <div class="dialog-actions">
          <button type="button" :disabled="busy" @click="previewing = false">
            返回修改
          </button>
          <span class="detail-actions-spacer"></span>
          <button
            type="button"
            class="primary"
            :disabled="busy || !canCreate"
            @click="publish"
          >
            {{ busy ? "正在创建…" : "确认创建" }}
          </button>
        </div>
      </template>

      <template v-else>
        <header class="dialog-head">
          <h2>新建任务</h2>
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
        <form class="stack task-form" @submit.prevent="openPreview">
          <div class="task-form-scroll">
            <div
              class="task-type-picker"
              role="radiogroup"
              aria-label="任务类型"
            >
              <label class="check"
                ><input
                  v-model="type"
                  type="radio"
                  value="research"
                  :disabled="busy"
                />科研</label
              >
              <label class="check"
                ><input
                  v-model="type"
                  type="radio"
                  value="teaching"
                  :disabled="busy"
                />教学</label
              >
            </div>
            <label class="field"
              >任务名称
              <input
                v-model="title"
                maxlength="200"
                placeholder="任务名称"
                required
                :disabled="busy"
              />
            </label>
            <div class="field task-documents">
              <div class="task-documents-head">
                <span>文书</span>
                <div class="compact-actions">
                  <button
                    type="button"
                    class="quiet btn-sm"
                    :disabled="busy || importing"
                    @click="fileInput?.click()"
                  >
                    <AppIcon name="upload" :size="14" />
                    {{ importing ? "正在导入…" : "导入文件" }}
                  </button>
                  <button
                    type="button"
                    class="quiet btn-sm"
                    :disabled="busy"
                    @click="pasteOpen = !pasteOpen"
                  >
                    <AppIcon name="file-text" :size="14" />粘贴原文
                  </button>
                </div>
              </div>
              <input
                ref="fileInput"
                type="file"
                accept=".pdf,.docx,.txt,.json,.zip"
                multiple
                hidden
                @change="importFiles"
              />
              <div v-if="pasteOpen" class="inset stack task-material-paste">
                <label
                  >文书名称
                  <input
                    v-model="pasteTitle"
                    maxlength="200"
                    placeholder="文书标题"
                  />
                </label>
                <label
                  >裁判文书原文
                  <textarea v-model="pasteText" rows="4" required />
                </label>
                <div class="compact-actions">
                  <button
                    type="button"
                    class="primary btn-sm"
                    :disabled="!pasteText.trim() || busy"
                    @click="addPasted"
                  >
                    添加
                  </button>
                  <button
                    type="button"
                    class="quiet btn-sm"
                    @click="pasteOpen = false"
                  >
                    取消
                  </button>
                </div>
              </div>
              <p v-if="!documents.length && !busy" class="muted small">
                还没有文书
              </p>
              <div v-if="documents.length" class="task-doc-options">
                <div
                  v-for="entry in documents"
                  :key="entry.id"
                  class="task-doc-option"
                >
                  <label class="check material-option">
                    <input
                      type="checkbox"
                      :checked="selected.includes(entry.id)"
                      :disabled="busy"
                      @change="toggleDocument(entry)"
                    />
                    <span>
                      {{ entry.title }}
                      <small class="muted">{{ documentLine(entry) }}</small>
                    </span>
                  </label>
                  <div
                    v-if="
                      type === 'teaching' &&
                      selected.includes(entry.id) &&
                      entry.document.annotations.length === 0
                    "
                    class="task-doc-warning"
                    role="status"
                  >
                    <span>需先完成标注才能作为参考发布。</span>
                    <button
                      type="button"
                      class="quiet btn-sm"
                      @click="emit('openDocument', entry.id)"
                    >
                      去标注
                    </button>
                  </div>
                </div>
              </div>
            </div>
            <div class="field task-deadline">
              <label class="check">
                <input
                  v-model="deadlineEnabled"
                  type="checkbox"
                  :disabled="busy"
                />设置截止时间
              </label>
              <input
                v-if="deadlineEnabled"
                v-model="deadline"
                type="datetime-local"
                aria-label="截止时间"
                :disabled="busy"
              />
              <span v-if="!deadlineEnabled" class="muted small">不限</span>
            </div>
            <div class="task-more">
              <button
                type="button"
                class="quiet btn-sm task-more-toggle"
                :aria-expanded="advancedOpen"
                @click="advancedOpen = !advancedOpen"
              >
                更多设置
                <AppIcon
                  :name="advancedOpen ? 'chevron-down' : 'chevron-right'"
                  :size="14"
                />
              </button>
              <div v-if="advancedOpen" class="inset stack task-advanced">
                <template v-if="type === 'research'">
                  <label class="check">
                    <input
                      v-model="workflow"
                      type="checkbox"
                      :disabled="busy"
                    />使用切割、标注与裁定阶段
                  </label>
                </template>
                <template v-else>
                  <label class="field"
                    >反馈时机
                    <select
                      v-model="feedback"
                      aria-label="反馈时机"
                      :disabled="busy"
                    >
                      <option value="submitted">提交后立即反馈</option>
                      <option value="live">实时反馈</option>
                      <option value="manual">教师手动发布反馈</option>
                    </select>
                  </label>
                  <p v-if="feedback === 'live'" class="muted small">
                    实时反馈允许学生在提交前查看完整参考答案与差异，可能影响独立判断。
                  </p>
                  <label class="check">
                    <input
                      v-model="record"
                      type="checkbox"
                      :disabled="busy"
                    />记录编辑过程供回放
                  </label>
                </template>
              </div>
            </div>
          </div>
          <p v-if="notice" role="status" class="task-create-notice">
            {{ notice }}
          </p>
          <p v-if="unknown" class="muted small">
            如果尚未在任务列表中看到新任务，可刷新列表核对后再尝试。
          </p>
          <p class="muted small task-create-hint">
            创建后可发送小程序卡片邀请参与者。
          </p>
          <div class="dialog-actions">
            <button
              v-if="unknown"
              type="button"
              :disabled="busy"
              @click="unknown = false"
            >
              已核对任务列表
            </button>
            <span class="detail-actions-spacer"></span>
            <button type="button" :disabled="busy" @click="close">取消</button>
            <button class="primary" :disabled="busy || unknown || !canCreate">
              创建任务
            </button>
          </div>
        </form>
      </template>
    </section>
  </div>
</template>
