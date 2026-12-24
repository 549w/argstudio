// @vitest-environment happy-dom
import { createApp, h, nextTick, reactive } from "vue";
import { afterEach, expect, it, vi } from "vitest";
import CloudReview from "../src/CloudReview.vue";
import CloudTaskManagement from "../src/CloudTaskManagement.vue";
import CloudTeaching from "../src/CloudTeaching.vue";
import CloudPersonalLibrary from "../src/CloudPersonalLibrary.vue";
import DeviceLogin from "../src/DeviceLogin.vue";
import labor from "../../../packages/contracts/examples/labor.json";

const { document, DOMException, Event, Headers, Response } = globalThis;
let app;
let root;
afterEach(() => {
  app?.unmount();
  root?.remove();
  app = root = undefined;
  vi.unstubAllGlobals();
});

function mount(component, attrs) {
  app?.unmount();
  root?.remove();
  root = document.createElement("div");
  document.body.append(root);
  const props = reactive(attrs);
  app = createApp({ render: () => h(component, { ...props }) });
  app.mount(root);
  return props;
}

const findButton = (label) =>
  [...root.querySelectorAll("button")].find(
    (el) => el.textContent.trim() === label,
  );
function button(label) {
  const el = findButton(label);
  expect(el, label).toBeDefined();
  return el;
}
const textShown = (text) =>
  vi.waitFor(() => expect(root.textContent).toContain(text));
const ready = (label) =>
  vi.waitFor(() => expect(button(label).disabled).toBe(false));

function response(body, status = 200) {
  return Response.json(body, { status });
}

function reviewScenario(stage = "annotation", head = "V1") {
  const v1 = {
    ...labor,
    versionId: "V1",
    annotations: labor.annotations.slice(0, 1),
    relations: [],
  };
  const v2 = {
    ...labor,
    versionId: "V2",
    annotations: labor.annotations.slice(0, 2),
    relations: [],
  };
  const actions = { compare: true, decide: true, save: true, submit: false };
  const assignment = { id: "a1", taskDocumentId: "item", stage, actions };
  const comparison = {
    stage,
    epoch: 4,
    current: null,
    closed: true,
    notes: [],
    decisions: [],
    agreement:
      stage === "cut" ? [{ actors: ["A", "B"], ratio: 0.8, warn: true }] : [],
    rows: [{ id: "evidence-1", actor: "另一作者", version: "submitted-1" }],
  };
  const requests = [];
  const confirmed = vi.fn();
  const controls = {
    head,
    readStatus: 200,
    decisionStatus: 200,
    reload: vi.fn(),
  };
  vi.stubGlobal("fetch", async (url, init) => {
    if (url.endsWith("/decisions")) {
      requests.push(JSON.parse(init.body));
      if (controls.decisionStatus === "lost") {
        comparison.current = "written";
        comparison.decisions = [
          {
            id: "written",
            stage,
            reason: "首次确认的裁定",
            result: v1,
            reviewer: "reviewer",
            reviewed: ["evidence-1"],
            created: "2026-01-01",
          },
        ];
        throw new TypeError("connection lost");
      }
      if (controls.decisionStatus === 409)
        return response({ code: "VERSION_CONFLICT" }, 409);
      return response({ id: "written", result: v1, epoch: 5 });
    }
    if (url.endsWith("/comparison")) {
      if (controls.readStatus !== 200)
        return response({ code: "PROVIDER_UNAVAILABLE" }, controls.readStatus);
      return response(comparison);
    }
    if (url.endsWith("/assignments/a1"))
      return response({
        assignment: { ...assignment, versionId: controls.head },
        document: controls.head === "V1" ? v1 : v2,
      });
    throw new Error(`Unexpected URL ${url}`);
  });
  const reopen = (document, dirty = false) =>
    mount(CloudReview, {
      token: "test-user",
      assignment,
      dirty,
      displayedVersion: document.versionId,
      onConfirmed: confirmed,
      onReloadDraft: () => controls.reload(),
    });
  const props = reopen(v1);
  return { v1, v2, requests, confirmed, controls, props, comparison, reopen };
}

async function chooseEvidence(reason) {
  const target = root.querySelector('input[type="checkbox"]');
  expect(target).not.toBeNull();
  target.checked = true;
  target.dispatchEvent(new Event("change"));
  const field = [...root.querySelectorAll("textarea")].at(-1);
  field.value = reason;
  field.dispatchEvent(new Event("input"));
  await nextTick();
}

it("does not let new evidence select a cloud version the editor has not shown after a 409", async () => {
  const { comparison, controls, props, requests, v1, v2, reopen } =
    reviewScenario();
  expect(v2.annotations).not.toEqual(v1.annotations);
  await textShown("采用已保存的裁定草稿 V1");
  await chooseEvidence("已核对 V1");
  controls.head = "V2";
  controls.decisionStatus = 409;
  button("提交定稿").click();
  await textShown("裁定依据已更新");
  expect(root.querySelector('input[type="checkbox"]').checked).toBe(false);
  expect([...root.querySelectorAll("textarea")].at(-1).value).toBe("");
  await chooseEvidence("仍只看过 V1");
  button("提交定稿").click();
  await nextTick();
  expect(requests.map(({ version }) => version)).toEqual(["V1"]);
  expect(props.displayedVersion).toBe("V1");
  button("载入云端裁定稿").click();
  expect(controls.reload).toHaveBeenCalledOnce();
  props.displayedVersion = v2.versionId;
  await nextTick();
  expect(button("提交定稿").disabled).toBe(true);
  reopen(v2);
  await textShown("采用已保存的裁定草稿 V2");
  expect(button("提交定稿").disabled).toBe(true);
  controls.decisionStatus = 200;
  await chooseEvidence("已核对 V2 原文与标注");
  button("提交定稿").click();
  await textShown("已记录裁定 written");
  expect(requests).toEqual([
    {
      epoch: comparison.epoch,
      expectedFinal: null,
      version: "V1",
      targets: ["evidence-1"],
      reason: "已核对 V1",
    },
    {
      epoch: comparison.epoch,
      expectedFinal: null,
      version: "V2",
      targets: ["evidence-1"],
      reason: "已核对 V2 原文与标注",
    },
  ]);
});

it("blocks first-open stale drafts and dirty drafts, but allows same-version cut with a warning", async () => {
  const { props, requests, controls, reopen, v2 } = reviewScenario("cut", "V2");
  await textShown("云端裁定稿为 V2");
  await chooseEvidence("仍在看 V1");
  expect(button("提交统一切割").disabled).toBe(true);
  props.dirty = true;
  await nextTick();
  expect(button("载入云端裁定稿").disabled).toBe(true);
  expect(controls.reload).not.toHaveBeenCalled();
  expect(requests).toEqual([]);
  const loaded = reopen(v2, true);
  await textShown("采用已保存的裁定草稿 V2");
  await chooseEvidence("本机仍有修改");
  expect(button("提交统一切割").disabled).toBe(true);
  loaded.dirty = false;
  await nextTick();
  await textShown("80.0%");
  await chooseEvidence("人工核对一致率提醒");
  button("提交统一切割").click();
  await textShown("已记录裁定 written");
  expect(requests).toEqual([
    {
      epoch: 4,
      expectedFinal: null,
      version: "V2",
      targets: ["evidence-1"],
      reason: "人工核对一致率提醒",
    },
  ]);
});

it("retains the decision ID and signals the parent when subsequent comparison fails", async () => {
  const { controls, confirmed, requests, comparison } = reviewScenario();
  await textShown("采用已保存的裁定草稿 V1");
  await chooseEvidence("本次定稿");
  controls.readStatus = 503;
  button("提交定稿").click();
  await textShown("已记录裁定 written");
  await textShown("最新状态加载失败");
  expect(root.querySelectorAll('[role="status"]')).toHaveLength(1);
  expect(confirmed).toHaveBeenCalledOnce();
  expect(findButton("提交定稿")?.disabled ?? true).toBe(true);
  controls.readStatus = 200;
  comparison.current = "written";
  comparison.decisions = [{ id: "written" }];
  button("刷新工作流").click();
  await textShown("裁定记录 written");
  expect(root.textContent).not.toContain("最新状态加载失败");
  expect(requests).toHaveLength(1);
});

it("blocks another write of the version already published when its response was lost", async () => {
  const { controls, requests, confirmed } = reviewScenario();
  await textShown("采用已保存的裁定草稿 V1");
  controls.decisionStatus = "lost";
  await chooseEvidence("首次确认的裁定");
  button("提交定稿").click();
  await textShown("此版本已发布");
  button("已核对记录，开始新的确认").click();
  await chooseEvidence("重复确认");
  expect(button("提交定稿").disabled).toBe(true);
  expect(requests).toHaveLength(1);
  expect(confirmed).not.toHaveBeenCalled();
});

const task = { id: "t1", title: "审查任务", canManage: true, teaching: true };
function selectTask() {
  const select = root.querySelector("select");
  select.value = task.id;
  select.dispatchEvent(new Event("change"));
}

it("lets a manager switch tasks during persistent read failure without losing the first result", async () => {
  const other = { ...task, id: "other-task", title: "另一任务" };
  let failed = false;
  const write = vi.fn();
  vi.stubGlobal("fetch", async (url) => {
    if (url.endsWith("/schedule")) {
      write();
      failed = true;
      return response({ epoch: 8 });
    }
    if (failed && url.includes("/tasks/t1/"))
      return response({ code: "PROVIDER_UNAVAILABLE" }, 503);
    if (url.endsWith("/invitations")) return response([]);
    return response([
      {
        id: url.includes("other-task") ? "other-item" : "item",
        stage: "cut",
        epoch: 7,
        closed: false,
      },
    ]);
  });
  mount(CloudTaskManagement, { token: "teacher", tasks: [task, other] });
  selectTask();
  await ready("关闭提交");
  button("关闭提交").click();
  await nextTick();
  button("确认更新阶段").click();
  await textShown("阶段已更新 · item · 阶段编号 8，最新状态加载失败");
  expect(root.querySelectorAll('[role="status"]')).toHaveLength(1);
  const select = root.querySelector("select");
  expect(select.disabled).toBe(false);
  select.value = other.id;
  select.dispatchEvent(new Event("change"));
  await textShown("other-item");
  selectTask();
  await textShown("阶段已更新 · item · 阶段编号 8，最新状态加载失败");
  expect(findButton("关闭提交")).toBeUndefined();
  expect(write).toHaveBeenCalledOnce();
});

it.each(["success", "conflict", "lost"])(
  "handles stage write %s and reloads without submitting again",
  async (outcome) => {
    const reads = { fail: false, denied: false };
    const changed = vi.fn();
    const writes = [];
    const invitation = {
      id: "private-invitation",
      expiresAt: "2099-01-01",
      role: "annotator",
    };
    const starting = {
      id: "item",
      stage: "cut",
      closed: false,
      epoch: 7,
      submitted: 1,
      assigned: 2,
    };
    let row = starting;
    vi.stubGlobal("fetch", async (url, init) => {
      if (url.endsWith("/schedule")) {
        writes.push(JSON.parse(init.body));
        reads.fail = true;
        if (outcome === "conflict")
          return response({ code: "VERSION_CONFLICT" }, 409);
        row = { ...starting, closed: true, epoch: 8 };
        if (outcome === "lost") throw new TypeError("connection lost");
        return response({ epoch: 8 });
      }
      if (reads.denied) return response({ code: "FORBIDDEN" }, 403);
      if (reads.fail) return response({ code: "PROVIDER_UNAVAILABLE" }, 503);
      return response(url.endsWith("/invitations") ? [invitation] : [row]);
    });
    mount(CloudTaskManagement, {
      token: "teacher",
      tasks: [task],
      onChanged: changed,
    });
    selectTask();
    await ready("关闭提交");
    button("关闭提交").click();
    await nextTick();
    button("确认更新阶段").click();
    await textShown("最新状态加载失败");
    const expected = {
      success: "阶段已更新 · item · 阶段编号 8",
      conflict: "阶段已由其他人更新",
      lost: "阶段更新结果未确认",
    };
    await textShown(expected[outcome]);
    expect(changed).toHaveBeenCalledTimes(outcome === "success" ? 1 : 0);
    expect(findButton("确认更新阶段")).toBeUndefined();
    reads.fail = false;
    button("刷新邀请与阶段").click();
    await textShown(invitation.id);
    expect(
      findButton(outcome === "conflict" ? "关闭提交" : "重开提交").disabled,
    ).toBe(outcome === "lost");
    expect(writes).toEqual([{ action: "close", epoch: 7 }]);
    reads.denied = true;
    button("刷新邀请与阶段").click();
    await textShown("当前用户无权操作");
    expect(root.textContent).not.toContain(invitation.id);
    expect(findButton("关闭提交")).toBeUndefined();
    expect(findButton("重开提交")).toBeUndefined();
  },
);

it.each(["success", "lost"])(
  "handles regrade write %s and only reads on refresh",
  async (outcome) => {
    const graded = vi.fn();
    const writes = [];
    const work = { ...labor, versionId: "work-8" };
    const newGrade = {
      id: "grade-2",
      created: "2026-01-01",
      report: {
        method: "ai",
        workVersion: "work-8",
        answerVersion: "answer-2",
        answerRef: "ref-2",
      },
    };
    const history = {
      work,
      answer: { ...labor, versionId: "answer-2" },
      grades: [],
    };
    let failRead = false;
    vi.stubGlobal("fetch", async (url, init) => {
      if (url.endsWith("/learning/query"))
        return response([
          {
            item: "item",
            metadata: {},
            students: [{ actor: "learner", submission: "submitted-8" }],
          },
        ]);
      if (url.endsWith("/grades/submitted-8")) {
        if (failRead) throw new DOMException("read timed out", "TimeoutError");
        return response(history);
      }
      if (url.endsWith("/grade")) {
        writes.push(JSON.parse(init.body));
        history.grades.push(newGrade);
        failRead = true;
        if (outcome === "lost") throw new TypeError("connection lost");
        return response(newGrade);
      }
      return response([]);
    });
    mount(CloudTeaching, {
      token: "teacher",
      tasks: [task],
      documents: [],
      onGraded: graded,
    });
    selectTask();
    await ready("筛选当前阶段学情");
    button("筛选当前阶段学情").click();
    await ready("评价历史与重批");
    button("评价历史与重批").click();
    await ready("使用当前答案重批此提交");
    button("使用当前答案重批此提交").click();
    await textShown(
      outcome === "success"
        ? "已重批 grade-2 · 作答版本 work-8"
        : "重批结果未确认",
    );
    await textShown("最新状态加载失败");
    expect(graded.mock.calls).toEqual(
      outcome === "success" ? [["grade-2"]] : [],
    );
    expect(button("使用当前答案重批此提交").disabled).toBe(true);
    failRead = false;
    button("刷新评价历史").click();
    await textShown("ref-2");
    expect(writes).toEqual([{ submission: "submitted-8" }]);
    expect(button("使用当前答案重批此提交").disabled).toBe(outcome === "lost");
  },
);

it("does not connect a late approval after cancellation and revokes its session", async () => {
  const connect = vi.fn();
  const cancel = vi.fn();
  const logout = vi.fn();
  let approve;
  const proof = { requestId: "synthetic-request", pollToken: "poll-proof" };
  vi.stubGlobal("fetch", async (url, init) => {
    if (url.endsWith("/sessions/device"))
      return response({
        ...proof,
        code: "123456",
        expiresAt: "2099-01-01",
        qrImage: "data:image/png;base64,AAAA",
      });
    if (url.endsWith("/device/poll"))
      return new Promise((resolve) => {
        approve = resolve;
      });
    if (url.endsWith("/device/cancel")) cancel(JSON.parse(init.body));
    if (url.endsWith("/sessions/logout"))
      logout(new Headers(init.headers).get("Authorization"));
    return response({ ok: true });
  });
  mount(DeviceLogin, { client: "electron", busy: false, connect });
  button("发起微信确认").click();
  await vi.waitFor(
    () =>
      expect(
        root.querySelector('img[alt="ARG 登录小程序码"]')?.getAttribute("src"),
      ).toBe("data:image/png;base64,AAAA"),
    { timeout: 2500 },
  );
  await vi.waitFor(() => expect(approve).toBeTypeOf("function"), {
    timeout: 2500,
  });
  button("取消本次登录").click();
  await textShown("本次登录已取消");
  approve(
    response({
      status: "approved",
      session: { id: "student", token: "late-desktop" },
    }),
  );
  await vi.waitFor(() =>
    expect(logout).toHaveBeenCalledExactlyOnceWith("Bearer late-desktop"),
  );
  expect(cancel).toHaveBeenCalledExactlyOnceWith(proof);
  expect(connect).not.toHaveBeenCalled();
});

const storedPolicy = {
  mode: "practice",
  feedback: "manual",
  grading: "rules",
  studentAI: false,
  record: true,
};

it("reads and updates the policy of an existing lesson item", async () => {
  const writes = [];
  vi.stubGlobal("fetch", async (url, init) => {
    if (url.endsWith("/learning/query"))
      return response([
        {
          item: "item",
          metadata: { title: "劳务练习" },
          students: [],
          submitted: 0,
          graded: 0,
        },
      ]);
    if (url.endsWith("/items/item/policy")) {
      if (init.method === "POST") {
        const body = JSON.parse(init.body);
        writes.push(body);
        return response(body);
      }
      return response({ policy: storedPolicy, released: true });
    }
    return response([]);
  });
  mount(CloudTeaching, {
    token: "teacher",
    tasks: [task],
    documents: [],
  });
  selectTask();
  await ready("筛选当前阶段学情");
  button("筛选当前阶段学情").click();
  await ready("查看教学策略");
  button("查看教学策略").click();
  await textShown("当前状态：反馈已发布");
  const feedback = root.querySelector('select[aria-label="既有题目反馈时机"]');
  expect(feedback.value).toBe("manual");
  feedback.value = "submitted";
  feedback.dispatchEvent(new Event("change"));
  await nextTick();
  await textShown("修改反馈时机将重置已发布状态");
  button("保存教学策略").click();
  await textShown("已保存策略");
  expect(writes).toEqual([{ ...storedPolicy, feedback: "submitted" }]);
});

it("reuses one upload operation id after a lost response", async () => {
  const store = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  });
  const uploads = [];
  let lost = true;
  const created = { ...labor, documentId: "cloud-1", versionId: "cloud-v1" };
  vi.stubGlobal("fetch", async (url, init) => {
    if (url.endsWith("/documents") && init.method === "GET")
      return response([
        { id: "cloud-1", head: "cloud-v1", origin: null, metadata: {} },
      ]);
    if (url.endsWith("/documents") && init.method === "POST") {
      uploads.push(JSON.parse(init.body));
      if (lost) {
        lost = false;
        throw new TypeError("connection lost");
      }
      return response(created);
    }
    return response([]);
  });
  mount(CloudPersonalLibrary, {
    token: "student",
    owner: "student",
    documents: [
      { id: "local-1", title: "劳务案", document: labor, updated: 1 },
    ],
  });
  button("读取个人云端文书").click();
  await vi.waitFor(() =>
    expect(root.querySelectorAll("form select option").length).toBe(2),
  );
  const select = root.querySelector("form select");
  expect(select).not.toBeNull();
  select.value = "local-1";
  select.dispatchEvent(new Event("change"));
  await nextTick();
  await ready("上传所选文书");
  button("上传所选文书").click();
  await textShown("上传结果未确认");
  await vi.waitFor(() =>
    expect(findButton("已核对云端文书列表")).toBeDefined(),
  );
  button("已核对云端文书列表").click();
  await nextTick();
  expect(select.value).toBe("local-1");
  await ready("上传所选文书");
  button("上传所选文书").click();
  await textShown("已创建独立云端副本 cloud-1");
  expect(uploads).toHaveLength(2);
  expect(uploads[0].operationId).toEqual(uploads[1].operationId);
  expect(uploads[1].document.documentId).toBe(labor.documentId);
  expect(store.size).toBe(0);
});
