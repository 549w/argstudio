<script setup lang="ts">
import { computed, ref } from "vue";
import {
  parseRosterCsv,
  reviewRoster,
  type ParticipationEvidence,
  type RosterEntry,
} from "./roster";

const props = defineProps<{ owner: string; taskId: string }>();
const rosterKey = `arg.teacher-roster.${props.owner}`;
const reviewKey = `arg.roster-review.${props.owner}.${props.taskId}`;
const roster = ref(
  JSON.parse(localStorage.getItem(rosterKey) ?? "[]") as RosterEntry[],
);
const review = ref(
  JSON.parse(
    localStorage.getItem(reviewKey) ?? '{"evidence":[],"verified":{}}',
  ) as {
    evidence: ParticipationEvidence[];
    verified: Record<string, string>;
  },
);
const csv = ref("");
const message = ref("");
const statusLabels = {
  invited: "未接受",
  accepted: "已接受未提交",
  submitted: "已提交",
};
const results = computed(() =>
  reviewRoster(roster.value, review.value.evidence, review.value.verified),
);

async function readFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  try {
    csv.value = await file.text();
  } catch {
    message.value = "无法读取名单文件";
  }
}

function importRoster() {
  try {
    const imported = parseRosterCsv(csv.value);
    const known = new Set(
      roster.value.map(({ name, studentNumber }) =>
        JSON.stringify([name, studentNumber]),
      ),
    );
    const additions = imported.filter(
      ({ name, studentNumber }) =>
        !known.has(JSON.stringify([name, studentNumber])),
    );
    const next = [
      ...roster.value,
      ...additions.map((row) => ({ ...row, id: crypto.randomUUID() })),
    ];
    localStorage.setItem(rosterKey, JSON.stringify(next));
    roster.value = next;
    csv.value = "";
    message.value = additions.length
      ? `已新增 ${additions.length} 条名单记录`
      : "名单中已有这些记录";
  } catch (failure) {
    message.value = failure instanceof Error ? failure.message : "无法保存名单";
  }
}

function persist(next: typeof review.value) {
  try {
    localStorage.setItem(reviewKey, JSON.stringify(next));
    review.value = next;
    message.value = "";
  } catch {
    message.value = "无法保存本机核对记录";
  }
}

function addEvidence(event: Event) {
  const form = event.currentTarget as HTMLFormElement;
  const data = new FormData(form);
  const name = String(data.get("participant") ?? "").trim();
  const studentNumber = String(data.get("studentNumber") ?? "").trim();
  const accountId = String(data.get("account") ?? "").trim();
  const status = data.get("status") as ParticipationEvidence["status"];
  if (!name || !studentNumber || (status !== "invited" && !accountId)) {
    message.value = "填写姓名、学号，已接受的记录也需要联调账号标识";
    return;
  }
  const previous = review.value.evidence.find(
    (entry) =>
      entry.name === name &&
      entry.studentNumber === studentNumber &&
      (!entry.accountId || entry.accountId === accountId),
  );
  const entry = {
    id: previous?.id ?? crypto.randomUUID(),
    name,
    studentNumber,
    accountId,
    status,
  };
  persist({
    ...review.value,
    evidence: previous
      ? review.value.evidence.map((item) =>
          item.id === previous.id ? entry : item,
        )
      : [...review.value.evidence, entry],
  });
  if (!message.value) form.reset();
}

function verify(rowId: string, evidenceId: string) {
  const chosen = review.value.evidence.find(({ id }) => id === evidenceId);
  const verified = { ...review.value.verified };
  if (!chosen) delete verified[rowId];
  else {
    const used = Object.entries(verified).some(
      ([other, id]) =>
        other !== rowId &&
        (id === chosen.id ||
          (!!chosen.accountId &&
            review.value.evidence.find((entry) => entry.id === id)
              ?.accountId === chosen.accountId)),
    );
    if (used) {
      message.value = "此账号已在另一条记录中核对，请先解除已有匹配";
      return;
    }
    verified[rowId] = chosen.id;
  }
  persist({ ...review.value, verified });
}

function description(result: ReturnType<typeof results.value.get>) {
  if (!result) return "";
  if ("issue" in result) return result.issue;
  return (
    statusLabels[result.evidence.status] +
    (result.confirmed ? " · 已人工核对" : "")
  );
}
</script>

<template>
  <section class="workflow-card stack" aria-label="教师常用名单与参与者核对">
    <h3>教师常用名单</h3>
    <p class="muted">
      同一账号可在不同教学任务复用名单。参与记录来自本机演练数据，核对结果仅用于显示参与进度。
    </p>
    <form class="stack" @submit.prevent="importRoster">
      <label class="field"
        >选择 CSV 名单<input
          type="file"
          accept=".csv,text/csv"
          @change="readFile"
      /></label>
      <label class="field"
        >名单内容（姓名、学号）
        <textarea v-model="csv" rows="3" placeholder="姓名,学号" />
      </label>
      <button class="primary" :disabled="!csv.trim()">导入常用名单</button>
    </form>
    <details>
      <summary>录入本机参与记录</summary>
      <form class="stack roster-evidence" @submit.prevent="addEvidence">
        <label class="field"
          >参与者姓名<input name="participant" required
        /></label>
        <label class="field"
          >参与者学号<input name="studentNumber" required
        /></label>
        <label class="field">联调账号标识<input name="account" /></label>
        <label class="field"
          >参与状态<select name="status">
            <option value="invited">未接受</option>
            <option value="accepted">已接受未提交</option>
            <option value="submitted">已提交</option>
          </select></label
        >
        <button>保存参与记录</button>
      </form>
    </details>
    <p v-if="message" role="status">{{ message }}</p>
    <div v-for="row in roster" :key="row.id" class="definition stack">
      <div>
        <strong>{{ row.name }}</strong> · {{ row.studentNumber }} ·
        {{ description(results.get(row.id)) }}
      </div>
      <label v-if="review.evidence.length" class="field"
        >核对 {{ row.name }} · {{ row.studentNumber }}
        <select
          :value="review.verified[row.id] ?? ''"
          @change="
            verify(row.id, ($event.currentTarget as HTMLSelectElement).value)
          "
        >
          <option value="">按名单信息核对</option>
          <option
            v-for="item in review.evidence"
            :key="item.id"
            :value="item.id"
          >
            {{ item.name }} · {{ item.studentNumber }} ·
            {{ item.accountId || "待接受" }} · {{ statusLabels[item.status] }}
          </option>
        </select>
      </label>
    </div>
  </section>
</template>
