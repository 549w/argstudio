import {
  createOpenInvitation,
  listAssignments,
  listDocuments,
  listMyTasks,
  listTaskParticipants,
  listTaskProgress,
  openAssignment,
  readSubscriptionConfig,
  retainCopy,
  updateSubscription,
  type AcceptedParticipant,
  type Assignment,
  type TaskParticipation,
  type Workspace,
} from "../../services/api";
import { loginWithWechat, requiresWechatLogin } from "../../services/auth";
import { ApiError } from "../../services/client";
import { client } from "../../services/env";
import { clearToken } from "../../services/session";
import { navigateToPage, switchToTab, showToast } from "../../services/ui";
import { requestReminder } from "../../services/wechat";
import {
  buildShareCover,
  SHARE_COVER_FALLBACK,
} from "../../services/shareCover";
import {
  describeCreatorTask,
  describeLibraryError,
  describeLoginError,
  describeMyAssignment,
  describeTaskError,
  failedCreatorTask,
  libraryAssignmentIds,
  roleText,
  stageText,
  summarizeDeadlines,
  type CreatorTaskView,
  type MyAssignmentItemView,
} from "../../services/view";

type State = "loading" | "login" | "ready" | "failed";

interface ParticipantView {
  title: string;
  creator: string;
  inviter: string;
  role: string;
  stage: string;
  statusText: string;
  statusTone: "success" | "warning" | "muted" | "default";
  deadlineText: string;
  deadlineRelative: string;
  deadlineTone:
    "default" | "success" | "warning" | "danger" | "brand" | "muted";
  waiting: boolean;
  items: MyAssignmentItemView[];
}

let requestSeq = 0;
let coverSeq = 0;

const uniqueJoin = (values: string[]) =>
  [...new Set(values.filter(Boolean))].join(" · ");

Page({
  data: {
    queryTask: "",
    queryAssignment: "",
    state: "loading" as State,
    refreshing: false,
    refreshFailed: "",
    pageHint: "",
    loginBusy: false,
    canRetry: true,
    failedTitle: "无法查看任务",
    errorText: "",
    viewRole: "" as "" | "creator" | "participant",
    taskIdInternal: "",
    taskTitle: "",
    taskCreator: "",
    shareCover: SHARE_COVER_FALLBACK,
    creatorView: null as CreatorTaskView | null,
    participantView: null as ParticipantView | null,
    myItems: [] as MyAssignmentItemView[],
    templateId: "",
  },
  onLoad(query: Record<string, string | undefined>) {
    const task = typeof query.task === "string" ? query.task : "";
    const assignment =
      typeof query.assignment === "string" ? query.assignment : "";
    if (!task && !assignment) {
      this.setData({
        state: "failed",
        canRetry: false,
        failedTitle: "无法打开任务",
        errorText: "链接不完整，请从任务列表重新进入。",
      });
      return;
    }
    this.setData({ queryTask: task, queryAssignment: assignment });
  },
  onShow() {
    if (this.data.loginBusy) return;
    if (this.data.state === "login" && !client.getToken()) return;
    if (!this.data.queryTask && !this.data.queryAssignment) return;
    void this.load();
  },
  onUnload() {
    requestSeq += 1;
  },
  onPullDownRefresh() {
    return this.load().finally(() => {
      wx.stopPullDownRefresh();
    });
  },
  enterLogin() {
    requestSeq += 1;
    clearToken();
    this.setData({
      state: "login",
      refreshing: false,
      refreshFailed: "",
      pageHint: "",
      errorText: "",
      failedTitle: "无法查看任务",
      canRetry: true,
      viewRole: "",
      taskIdInternal: "",
      taskTitle: "",
      taskCreator: "",
      creatorView: null,
      participantView: null,
      myItems: [],
      templateId: "",
    });
  },
  clearToFailed(title: string, text: string) {
    this.setData({
      state: "failed",
      refreshing: false,
      refreshFailed: "",
      pageHint: "",
      failedTitle: title,
      errorText: text,
      canRetry: true,
      viewRole: "",
      taskIdInternal: "",
      taskTitle: "",
      taskCreator: "",
      creatorView: null,
      participantView: null,
      myItems: [],
    });
  },
  async load() {
    if (this.data.loginBusy) return;
    if (!this.data.queryTask && !this.data.queryAssignment) return;
    const seq = ++requestSeq;
    const token = client.getToken();
    if (!token) {
      this.enterLogin();
      return;
    }
    const hasData = this.data.state === "ready";
    if (hasData) {
      this.setData({ refreshing: true, refreshFailed: "", pageHint: "" });
    } else {
      this.setData({
        state: "loading",
        errorText: "",
        refreshFailed: "",
        pageHint: "",
        creatorView: null,
        participantView: null,
        myItems: [],
      });
    }
    try {
      const [tasks, assignments] = await Promise.all([
        listMyTasks(client),
        listAssignments(client),
      ]);
      if (seq !== requestSeq || client.getToken() !== token) return;
      let taskId = this.data.queryTask;
      let myAssignments: Assignment[] = [];
      if (!taskId) {
        const match = assignments.find(
          (item) => item.id === this.data.queryAssignment,
        );
        if (match) {
          taskId = match.taskId;
        } else {
          try {
            const workspace = await openAssignment(
              client,
              this.data.queryAssignment,
            );
            if (seq !== requestSeq || client.getToken() !== token) return;
            taskId = workspace.assignment.taskId;
            myAssignments = [workspace.assignment];
          } catch (error) {
            if (seq !== requestSeq || client.getToken() !== token) return;
            if (requiresWechatLogin(error)) {
              this.enterLogin();
              return;
            }
            this.clearToFailed("无法查看任务", describeTaskError(error));
            return;
          }
        }
      }
      if (myAssignments.length === 0) {
        myAssignments = assignments.filter((item) => item.taskId === taskId);
      }
      const task = tasks.find((item) => item.id === taskId) ?? null;
      if (!task && myAssignments.length === 0) {
        this.clearToFailed(
          "无法查看任务",
          "没有找到这个任务，可能已被撤回，或当前账号没有访问权限。",
        );
        return;
      }
      if (task && (task.created || task.canManage)) {
        await this.renderCreator(seq, token, task, myAssignments);
      } else {
        const meta: TaskParticipation =
          task ??
          ({
            id: taskId,
            title: myAssignments[0]?.title || "任务",
            creatorAvatar: null,
            creatorId: myAssignments[0]?.creatorId || "",
            creator: myAssignments[0]?.creator || "创建者",
            participating: true,
            canManage: false,
            created: false,
            teaching: false,
            workflow: false,
          } as TaskParticipation);
        await this.renderParticipant(seq, token, meta, myAssignments);
      }
    } catch (error) {
      if (seq !== requestSeq || client.getToken() !== token) return;
      if (requiresWechatLogin(error)) {
        this.enterLogin();
        return;
      }
      const message = describeTaskError(error);
      if (
        hasData &&
        !(
          error instanceof ApiError &&
          (error.code === "FORBIDDEN" ||
            error.code === "NOT_FOUND" ||
            error.code === "UNAVAILABLE" ||
            error.code === "CLOSED")
        )
      ) {
        this.setData({ refreshing: false, refreshFailed: message });
      } else {
        this.clearToFailed("无法读取任务", message);
      }
    }
  },
  async renderCreator(
    seq: number,
    token: string,
    task: TaskParticipation,
    myAssignments: Assignment[],
  ) {
    const [progressResult, participantsResult] = await Promise.allSettled([
      listTaskProgress(client, task.id),
      listTaskParticipants(client, task.id),
    ]);
    if (seq !== requestSeq || client.getToken() !== token) return;
    for (const result of [progressResult, participantsResult]) {
      if (result.status === "rejected" && requiresWechatLogin(result.reason)) {
        this.enterLogin();
        return;
      }
    }
    if (progressResult.status === "rejected") {
      const error = progressResult.reason;
      if (
        error instanceof ApiError &&
        (error.code === "FORBIDDEN" ||
          error.code === "NOT_FOUND" ||
          error.code === "UNAVAILABLE")
      ) {
        if (myAssignments.length > 0) {
          const meta: TaskParticipation = {
            id: task.id,
            title: task.title,
            creatorAvatar: task.creatorAvatar ?? null,
            creatorId: task.creatorId,
            creator: task.creator,
            participating: true,
            canManage: false,
            created: false,
            teaching: task.teaching,
            workflow: task.workflow,
            targeted: task.targeted ?? false,
            deadline: task.deadline ?? null,
            submissionClosed: task.submissionClosed ?? false,
            expired: task.expired ?? false,
            capabilities: task.capabilities ?? {
              isCreator: false,
              manage: false,
              manageManagers: false,
              invite: false,
              addDocuments: false,
              allocate: false,
              manageReviewers: false,
              manageSchedule: false,
              manageSubmissions: false,
              removeParticipants: false,
              review: false,
            },
          };
          await this.renderParticipant(seq, token, meta, myAssignments);
          return;
        }
        this.clearToFailed("无法查看任务", describeTaskError(error));
        return;
      }
    }
    let participants: AcceptedParticipant[] = [];
    let participantsError = "";
    if (participantsResult.status === "fulfilled") {
      participants = participantsResult.value;
    } else if (
      participantsResult.reason instanceof ApiError &&
      participantsResult.reason.code === "FORBIDDEN"
    ) {
      participantsError = "当前账号已无权查看参与者信息。";
    } else {
      participantsError = "参与者名单暂时无法读取，请稍后重试。";
    }
    let creatorView: CreatorTaskView;
    if (progressResult.status === "fulfilled") {
      creatorView = describeCreatorTask(
        task,
        progressResult.value,
        participants,
        Date.now(),
        participantsError,
      );
    } else {
      creatorView = failedCreatorTask(
        task,
        "提交状态暂时无法读取，请稍后重试。",
      );
    }
    this.setData({
      state: "ready",
      refreshing: false,
      refreshFailed: "",
      pageHint: "",
      errorText: "",
      viewRole: "creator",
      taskIdInternal: task.id,
      taskTitle: task.title,
      taskCreator: task.creator,
      shareCover: SHARE_COVER_FALLBACK,
      creatorView,
      participantView: null,
      myItems: [],
    });
    const coverRequest = ++coverSeq;
    void buildShareCover({
      title: task.title,
      teaching: Boolean(task.teaching),
      creator: task.creator,
      deadlineText:
        task.deadline && creatorView.deadlineText !== "未设截止时间"
          ? creatorView.deadlineText
          : "",
    }).then((imageUrl) => {
      if (coverRequest !== coverSeq || this.data.taskIdInternal !== task.id)
        return;
      this.setData({ shareCover: imageUrl });
    });
    if (myAssignments.length > 0) {
      const built = await this.buildMyItems(seq, token, myAssignments);
      if (!built) return;
      if (seq !== requestSeq || client.getToken() !== token) return;
      this.setData({ myItems: built.items, templateId: built.templateId });
    }
  },
  async renderParticipant(
    seq: number,
    token: string,
    task: TaskParticipation,
    myAssignments: Assignment[],
  ) {
    if (myAssignments.length === 0) {
      this.setData({
        state: "ready",
        refreshing: false,
        refreshFailed: "",
        pageHint: "",
        errorText: "",
        viewRole: "participant",
        taskIdInternal: task.id,
        taskTitle: task.title,
        taskCreator: task.creator,
        creatorView: null,
        myItems: [],
        participantView: {
          title: task.title,
          creator: task.creator,
          inviter: task.creator,
          role: "",
          stage: "",
          statusText: "已接受 · 待分派",
          statusTone: "warning",
          deadlineText: "",
          deadlineRelative: "",
          deadlineTone: "muted",
          waiting: true,
          items: [],
        },
      });
      return;
    }
    const built = await this.buildMyItems(seq, token, myAssignments);
    if (!built) return;
    if (seq !== requestSeq || client.getToken() !== token) return;
    const closed = myAssignments.every((item) => item.closed);
    const summary = summarizeDeadlines(myAssignments, Date.now());
    const roles = uniqueJoin(myAssignments.map((item) => roleText(item.role)));
    const stages = new Set(
      myAssignments.map((item) => stageText(item.stage)).filter(Boolean),
    );
    this.setData({
      state: "ready",
      refreshing: false,
      refreshFailed: "",
      pageHint: "",
      errorText: "",
      viewRole: "participant",
      taskIdInternal: task.id,
      taskTitle: task.title,
      taskCreator: task.creator,
      creatorView: null,
      participantView: {
        title: task.title,
        creator: task.creator,
        inviter: myAssignments[0]?.inviter || task.creator,
        role: roles,
        stage: stages.size === 1 ? [...stages][0]! : "多阶段",
        statusText: closed ? "已结束" : "进行中",
        statusTone: closed ? "muted" : "success",
        deadlineText: summary.text,
        deadlineRelative: summary.relative,
        deadlineTone: summary.tone,
        waiting: false,
        items: built.items,
      },
      templateId: built.templateId,
      myItems: [],
    });
  },
  async buildMyItems(
    seq: number,
    token: string,
    assignments: Assignment[],
  ): Promise<{ items: MyAssignmentItemView[]; templateId: string } | null> {
    const [workspaceResults, configResult, documentsResult] = await Promise.all(
      [
        Promise.allSettled(
          assignments.map((item) => openAssignment(client, item.id)),
        ),
        readSubscriptionConfig(client)
          .then((value) => ({ ok: true as const, value }))
          .catch((error) => ({ ok: false as const, error })),
        listDocuments(client)
          .then((value) => ({ ok: true as const, value }))
          .catch((error) => ({ ok: false as const, error })),
      ],
    );
    if (seq !== requestSeq || client.getToken() !== token) return null;
    const failures = [
      ...workspaceResults
        .filter((result) => result.status === "rejected")
        .map((result) => (result as PromiseRejectedResult).reason),
      ...(configResult.ok ? [] : [configResult.error]),
      ...(documentsResult.ok ? [] : [documentsResult.error]),
    ];
    if (failures.some((error) => requiresWechatLogin(error))) {
      this.enterLogin();
      return null;
    }
    let templateId = "";
    if (
      configResult.ok &&
      configResult.value.templateId &&
      configResult.value.field
    ) {
      templateId = configResult.value.templateId;
    }
    const libraryIds = documentsResult.ok
      ? libraryAssignmentIds(documentsResult.value)
      : null;
    const now = Date.now();
    const items = assignments.map((assignment, index) => {
      const result = workspaceResults[index];
      const workspace: Workspace | null =
        result && result.status === "fulfilled" ? result.value : null;
      const item = describeMyAssignment(assignment, workspace, index + 1, now);
      item.canRemind = item.canRemind && Boolean(templateId);
      if (libraryIds?.has(assignment.id)) {
        item.libraryState = "already";
        item.libraryHint = "已在你的文书库中。";
      }
      return item;
    });
    return { items, templateId };
  },
  findItem(assignmentId: string): MyAssignmentItemView | null {
    const fromParticipant = this.data.participantView
      ? (this.data.participantView as ParticipantView).items.find(
          (item) => item.assignmentId === assignmentId,
        )
      : undefined;
    if (fromParticipant) return fromParticipant;
    return (
      (this.data.myItems as MyAssignmentItemView[]).find(
        (item) => item.assignmentId === assignmentId,
      ) ?? null
    );
  },
  updateItem(assignmentId: string, patch: Partial<MyAssignmentItemView>) {
    const apply = (items: MyAssignmentItemView[]) =>
      items.map((item) =>
        item.assignmentId === assignmentId ? { ...item, ...patch } : item,
      );
    const next: Record<string, unknown> = {};
    if (this.data.participantView) {
      next.participantView = {
        ...(this.data.participantView as ParticipantView),
        items: apply((this.data.participantView as ParticipantView).items),
      };
    }
    if ((this.data.myItems as MyAssignmentItemView[]).length > 0) {
      next.myItems = apply(this.data.myItems as MyAssignmentItemView[]);
    }
    if (Object.keys(next).length > 0) this.setData(next);
  },
  async putLibrary(event: WechatMiniprogram.BaseEvent) {
    const id = event.currentTarget.dataset.id;
    if (typeof id !== "string" || !id) return;
    const item = this.findItem(id);
    if (
      !item ||
      item.libraryState === "adding" ||
      item.libraryState === "added" ||
      item.libraryState === "already"
    )
      return;
    const seq = requestSeq;
    const token = client.getToken();
    this.updateItem(id, { libraryState: "adding", libraryHint: "" });
    try {
      const documents = await listDocuments(client);
      if (seq !== requestSeq || client.getToken() !== token) return;
      if (libraryAssignmentIds(documents).has(id)) {
        this.updateItem(id, {
          libraryState: "already",
          libraryHint: "已在你的文书库中。",
        });
        return;
      }
      await retainCopy(client, id, item.versionId);
      if (seq !== requestSeq || client.getToken() !== token) return;
      this.updateItem(id, {
        libraryState: "added",
        libraryHint: "已放入我的文书库，可在电脑端「我的文书」查看。",
      });
      showToast("已放入我的文书库");
    } catch (error) {
      if (seq !== requestSeq || client.getToken() !== token) return;
      if (requiresWechatLogin(error)) {
        this.enterLogin();
        return;
      }
      this.updateItem(id, {
        libraryState: "error",
        libraryHint: describeLibraryError(error),
      });
    }
  },
  async subscribeReminder(event: WechatMiniprogram.BaseEvent) {
    const id = event.currentTarget.dataset.id;
    if (typeof id !== "string" || !id) return;
    const item = this.findItem(id);
    const templateId = this.data.templateId as string;
    if (
      !item ||
      !templateId ||
      !item.canRemind ||
      item.reminderState === "subscribing" ||
      item.reminderState === "subscribed"
    )
      return;
    const seq = requestSeq;
    const token = client.getToken();
    this.updateItem(id, { reminderState: "subscribing", reminderHint: "" });
    let allowed: boolean;
    try {
      allowed = await requestReminder(templateId);
    } catch {
      if (seq !== requestSeq || client.getToken() !== token) return;
      this.updateItem(id, {
        reminderState: "error",
        reminderHint: "未开启本次截止提醒；站内通知仍可查看。",
      });
      return;
    }
    if (seq !== requestSeq || client.getToken() !== token) return;
    if (!allowed) {
      this.updateItem(id, {
        reminderState: "error",
        reminderHint: "未允许本次截止提醒，本次未登记；站内通知仍可查看。",
      });
      return;
    }
    try {
      const result = await updateSubscription(client, true, {
        assignmentId: id,
        epoch: item.epoch,
        templateId,
      });
      if (seq !== requestSeq || client.getToken() !== token) return;
      if (result.allowed) {
        this.updateItem(id, {
          reminderState: "subscribed",
          reminderHint:
            "已开启本次截止提醒。任务改期或重新开放后需要重新开启。",
        });
      } else {
        this.updateItem(id, {
          reminderState: "error",
          reminderHint: "提醒登记失败，请稍后重试；站内通知仍可查看。",
        });
      }
    } catch (error) {
      if (seq !== requestSeq || client.getToken() !== token) return;
      if (requiresWechatLogin(error)) {
        this.enterLogin();
        return;
      }
      if (error instanceof ApiError && error.code === "FORBIDDEN") {
        this.clearToFailed("无法查看任务", "当前账号已无权访问这个任务。");
        return;
      }
      if (error instanceof ApiError && error.code === "VERSION_CONFLICT") {
        await this.load();
        if (client.getToken() !== token) return;
        if (this.data.state === "ready") {
          this.setData({
            pageHint: "任务安排已更新，请按最新状态重新开启提醒。",
          });
        }
        return;
      }
      this.updateItem(id, {
        reminderState: "error",
        reminderHint: "提醒登记失败，请稍后重试；站内通知仍可查看。",
      });
    }
  },
  async loginAndReload() {
    if (this.data.state !== "login" || this.data.loginBusy) return;
    const seq = ++requestSeq;
    this.setData({ loginBusy: true, errorText: "" });
    try {
      await loginWithWechat(client);
    } catch (error) {
      if (seq !== requestSeq) return;
      this.setData({
        loginBusy: false,
        errorText: describeLoginError(error),
      });
      return;
    }
    if (seq !== requestSeq) return;
    this.setData({ loginBusy: false });
    await this.load();
  },
  retry() {
    void this.load();
  },
  onShareAppMessage(event?: {
    from?: string;
    target?: { dataset?: { kind?: string } };
  }) {
    const fallback = {
      title: "ARG",
      path: "/pages/index/index",
      imageUrl: SHARE_COVER_FALLBACK,
    };
    const cover = this.data.shareCover || SHARE_COVER_FALLBACK;
    const task = this.data.taskIdInternal,
      token = client.getToken();
    const active = () =>
      this.data.state === "ready" &&
      this.data.viewRole === "creator" &&
      task === this.data.taskIdInternal &&
      token === client.getToken();
    if (
      event?.from !== "button" ||
      event.target?.dataset?.kind !== "invite" ||
      !token ||
      !task ||
      !active()
    )
      return fallback;
    const promise = createOpenInvitation(client, task)
      .then((i) => {
        if (
          !active() ||
          !i.id ||
          i.task !== task ||
          i.actor ||
          i.item ||
          i.restricted ||
          i.role !== "annotator"
        )
          return fallback;
        return {
          ...fallback,
          title: `邀请加入「${this.data.taskTitle || "任务"}」`,
          path: "/pages/invitation/index?id=" + encodeURIComponent(i.id),
          imageUrl: cover,
        };
      })
      .catch(() => {
        if (active()) showToast("邀请生成失败，请重试");
        return fallback;
      });
    return { ...fallback, promise };
  },
  openPrivateShare() {
    const id = this.data.taskIdInternal as string;
    if (!id) return;
    navigateToPage(
      "/pages/share/index?task=" +
        encodeURIComponent(id) +
        "&title=" +
        encodeURIComponent((this.data.taskTitle as string) || ""),
    );
  },
  openTasks() {
    switchToTab("/pages/index/index");
  },
});
