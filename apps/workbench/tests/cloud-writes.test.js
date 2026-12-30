// @vitest-environment happy-dom
import { createApp, h, nextTick, reactive } from "vue";
import { afterEach, expect, it, vi } from "vitest";
import CloudTaskManagement from "../src/CloudTaskManagement.vue";
import CloudTeaching from "../src/CloudTeaching.vue";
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
    if (url.endsWith("/participants") || url.endsWith("/managers"))
      return response([]);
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
  await ready("结束任务提交");
  button("结束任务提交").click();
  await nextTick();
  button("确认").click();
  await textShown("提交安排已更新，最新状态加载失败");
  expect(root.querySelectorAll('[role="status"]')).toHaveLength(1);
  const select = root.querySelector("select");
  expect(select.disabled).toBe(false);
  select.value = other.id;
  select.dispatchEvent(new Event("change"));
  await ready("结束任务提交");
  selectTask();
  await textShown("提交安排已更新，最新状态加载失败");
  expect(findButton("结束任务提交")).toBeUndefined();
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
      if (url.endsWith("/participants") || url.endsWith("/managers"))
        return response([]);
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
    await ready("结束任务提交");
    button("结束任务提交").click();
    await nextTick();
    button("确认").click();
    await textShown("最新状态加载失败");
    const expected = {
      success: "提交安排已更新",
      conflict: "阶段已由其他人更新",
      lost: "阶段更新结果未确认",
    };
    await textShown(expected[outcome]);
    expect(changed).toHaveBeenCalledTimes(outcome === "success" ? 1 : 0);
    expect(findButton("确认")).toBeUndefined();
    reads.fail = false;
    selectTask();
    await vi.waitFor(() =>
      expect(
        findButton(outcome === "conflict" ? "结束任务提交" : "重开任务提交"),
      ).toBeDefined(),
    );
    expect(
      findButton(outcome === "conflict" ? "结束任务提交" : "重开任务提交")
        .disabled,
    ).toBe(outcome === "lost");
    expect(writes).toEqual([{ action: "close", epoch: 7 }]);
    reads.denied = true;
    selectTask();
    await textShown("当前用户无权操作");
    expect(root.textContent).not.toContain(invitation.id);
    expect(findButton("结束任务提交")).toBeUndefined();
    expect(findButton("重开任务提交")).toBeUndefined();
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
    await ready("差异与评价");
    button("差异与评价").click();
    await ready("使用当前参考版本重批此提交");
    button("使用当前参考版本重批此提交").click();
    await textShown(outcome === "success" ? "已重批" : "重批结果未确认");
    await textShown("最新状态加载失败");
    expect(graded.mock.calls).toEqual(
      outcome === "success" ? [["grade-2"]] : [],
    );
    expect(button("使用当前参考版本重批此提交").disabled).toBe(true);
    failRead = false;
    button("刷新评价历史").click();
    await textShown("规则批改");
    expect(root.textContent).not.toContain("ref-2");
    expect(writes).toEqual([{ submission: "submitted-8" }]);
    expect(button("使用当前参考版本重批此提交").disabled).toBe(
      outcome === "lost",
    );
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
  app.unmount();
  app = undefined;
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
  feedback: "manual",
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
  await ready("反馈设置");
  button("反馈设置").click();
  await textShown("当前状态：反馈已发布");
  const feedback = root.querySelector('select[aria-label="既有题目反馈时机"]');
  expect(feedback.value).toBe("manual");
  feedback.value = "submitted";
  feedback.dispatchEvent(new Event("change"));
  await nextTick();
  await textShown("修改反馈时机将重置已发布状态");
  button("保存设置").click();
  await textShown("已保存设置");
  expect(writes).toEqual([{ ...storedPolicy, feedback: "submitted" }]);
});
