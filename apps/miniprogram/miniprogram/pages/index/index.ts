import {
  listAssignments,
  listMyTasks,
  listNotifications,
  listPendingInvitations,
  listTaskParticipants,
  listTaskProgress,
  markNoticeRead,
  openNotice,
  previewInvitation,
  type Invitation,
  type PendingInvitation,
  type TaskParticipation,
} from "../../services/api";
import { loginWithWechat, requiresWechatLogin } from "../../services/auth";
import { ApiError } from "../../services/client";
import { client } from "../../services/env";
import { clearToken } from "../../services/session";
import { navigateToPage, setUnreadBadge, switchToTab } from "../../services/ui";
import {
  describeCreatorTask,
  describeError,
  describeLoginError,
  describeNoticeError,
  describePendingInvitation,
  failedCreatorTask,
  groupParticipatingTasks,
  loadingCreatorTask,
  type CreatorTaskView,
  type PendingInvitationCardView,
  type TaskGroupView,
  unreadCount,
} from "../../services/view";

type State = "loading" | "login" | "ready" | "failed";
type Segment = "joined" | "created";

let requestSeq = 0;
let noticeSeq = 0;

Page({
  data: {
    state: "loading" as State,
    activeSegment: "joined" as Segment,
    refreshing: false,
    refreshFailed: "",
    loginBusy: false,
    errorText: "",
    noticeHint: "",
    noticeId: "",
    pending: [] as PendingInvitationCardView[],
    joinedActive: [] as TaskGroupView[],
    joinedEnded: [] as TaskGroupView[],
    createdTasks: [] as CreatorTaskView[],
    joinedCount: 0,
    createdCount: 0,
    joinedEmpty: false,
    createdEmpty: false,
  },
  onLoad(query: Record<string, string | undefined>) {
    if (query.notice) this.setData({ noticeId: query.notice });
  },
  onShow() {
    if (this.data.loginBusy) return;
    if (this.data.state === "login" && !client.getToken()) return;
    void this.refresh();
  },
  onUnload() {
    requestSeq += 1;
    noticeSeq += 1;
  },
  onPullDownRefresh() {
    return this.refresh().finally(() => {
      wx.stopPullDownRefresh();
    });
  },
  switchSegment(event: WechatMiniprogram.BaseEvent) {
    const segment = event.currentTarget.dataset.segment;
    if (segment === "joined" || segment === "created") {
      this.setData({ activeSegment: segment });
    }
  },
  enterLogin() {
    requestSeq += 1;
    noticeSeq += 1;
    clearToken();
    this.setData({
      state: "login",
      refreshing: false,
      refreshFailed: "",
      errorText: "",
      noticeHint: "",
      pending: [],
      joinedActive: [],
      joinedEnded: [],
      createdTasks: [],
      joinedCount: 0,
      createdCount: 0,
      joinedEmpty: false,
      createdEmpty: false,
    });
    setUnreadBadge(0);
  },
  async refresh() {
    if (this.data.loginBusy) return;
    const seq = ++requestSeq;
    const token = client.getToken();
    if (!token) {
      this.enterLogin();
      return;
    }
    const hasData = this.data.state === "ready";
    if (hasData) {
      this.setData({ refreshing: true, refreshFailed: "" });
    } else {
      this.setData({
        state: "loading",
        errorText: "",
        refreshFailed: "",
        noticeHint: "",
        pending: [],
        joinedActive: [],
        joinedEnded: [],
        createdTasks: [],
      });
    }
    try {
      const [entries, tasks, assignments] = await Promise.all([
        listPendingInvitations(client),
        listMyTasks(client),
        listAssignments(client),
      ]);
      if (seq !== requestSeq || client.getToken() !== token) return;
      void this.loadUnread(seq, token);
      const preview = await this.loadPending(seq, token, entries);
      if (preview === null) return;
      const pending = preview;
      const groups = groupParticipatingTasks(tasks, assignments);
      const created = tasks.filter((task) => task.created || task.canManage);
      this.setData({
        state: "ready",
        refreshing: false,
        refreshFailed: "",
        pending,
        joinedActive: groups.active,
        joinedEnded: groups.ended,
        createdTasks: created.map(loadingCreatorTask),
        joinedCount:
          pending.length + groups.active.length + groups.ended.length,
        createdCount: created.length,
        joinedEmpty:
          pending.length === 0 &&
          groups.active.length === 0 &&
          groups.ended.length === 0,
        createdEmpty: created.length === 0,
      });
      await this.loadCreated(seq, token, created);
      if (seq !== requestSeq || client.getToken() !== token) return;
      await this.handleNotice(seq, token);
    } catch (error) {
      if (seq !== requestSeq || client.getToken() !== token) return;
      if (requiresWechatLogin(error)) {
        this.enterLogin();
        return;
      }
      const message = describeError(error);
      if (hasData) {
        this.setData({ refreshing: false, refreshFailed: message });
      } else {
        this.setData({ state: "failed", errorText: message });
      }
    }
  },
  async loadPending(
    seq: number,
    token: string,
    entries: PendingInvitation[],
  ): Promise<PendingInvitationCardView[] | null> {
    let authLost = false;
    const results = await Promise.all(
      entries.map(async (entry) => {
        try {
          const invitation = await previewInvitation(client, entry.id);
          return { entry, invitation };
        } catch (error) {
          if (requiresWechatLogin(error)) authLost = true;
          if (
            error instanceof ApiError &&
            (error.code === "UNAVAILABLE" ||
              error.code === "NOT_FOUND" ||
              error.code === "CLOSED")
          ) {
            return null;
          }
          return { entry, invitation: null as Invitation | null };
        }
      }),
    );
    if (seq !== requestSeq || client.getToken() !== token) return null;
    if (authLost) {
      this.enterLogin();
      return null;
    }
    return results
      .filter(
        (
          item,
        ): item is {
          entry: PendingInvitation;
          invitation: Invitation | null;
        } => Boolean(item),
      )
      .filter((item) => item.invitation?.status !== "accepted")
      .map((item) => describePendingInvitation(item.entry, item.invitation));
  },
  async loadUnread(seq: number, token: string) {
    try {
      const notices = await listNotifications(client);
      if (seq !== requestSeq || client.getToken() !== token) return;
      setUnreadBadge(unreadCount(notices));
    } catch (error) {
      if (seq !== requestSeq || client.getToken() !== token) return;
      if (requiresWechatLogin(error)) this.enterLogin();
    }
  },
  async loadCreated(seq: number, token: string, tasks: TaskParticipation[]) {
    let authLost = false;
    await Promise.all(
      tasks.map(async (task) => {
        try {
          const [progressResult, participantsResult] = await Promise.allSettled(
            [
              listTaskProgress(client, task.id),
              listTaskParticipants(client, task.id),
            ],
          );
          if (seq !== requestSeq || client.getToken() !== token) return;
          for (const result of [progressResult, participantsResult]) {
            if (
              result.status === "rejected" &&
              requiresWechatLogin(result.reason)
            ) {
              authLost = true;
            }
          }
          if (progressResult.status === "rejected") {
            const error = progressResult.reason;
            const message = requiresWechatLogin(error)
              ? ""
              : error instanceof ApiError && error.code === "FORBIDDEN"
                ? "当前账号已无权查看这个任务。"
                : "提交状态暂时无法读取，请稍后重试。";
            if (message)
              this.setCreated(task.id, failedCreatorTask(task, message));
            return;
          }
          let participants: Awaited<ReturnType<typeof listTaskParticipants>> =
            [];
          let participantsError = "";
          if (participantsResult.status === "fulfilled") {
            participants = participantsResult.value;
          } else if (requiresWechatLogin(participantsResult.reason)) {
            participantsError = "";
          } else if (
            participantsResult.reason instanceof ApiError &&
            participantsResult.reason.code === "FORBIDDEN"
          ) {
            participantsError = "当前账号已无权查看这个任务。";
          } else {
            participantsError = "参与者名单暂时无法读取，请稍后重试。";
          }
          this.setCreated(
            task.id,
            describeCreatorTask(
              task,
              progressResult.value,
              participants,
              Date.now(),
              participantsError,
            ),
          );
        } catch {
          if (seq !== requestSeq || client.getToken() !== token) return;
          this.setCreated(
            task.id,
            failedCreatorTask(task, "提交状态暂时无法读取，请稍后重试。"),
          );
        }
      }),
    );
    if (seq !== requestSeq || client.getToken() !== token) return;
    if (authLost) this.enterLogin();
  },
  setCreated(taskId: string, view: CreatorTaskView) {
    if (this.data.state !== "ready") return;
    this.setData({
      createdTasks: (this.data.createdTasks as CreatorTaskView[]).map((item) =>
        item.id === taskId ? view : item,
      ),
    });
  },
  async handleNotice(seq: number, token: string) {
    const id = this.data.noticeId;
    if (!id) return;
    const noticeToken = ++noticeSeq;
    this.setData({ noticeId: "" });
    try {
      const notice = await openNotice(client, id);
      if (
        seq !== requestSeq ||
        noticeToken !== noticeSeq ||
        client.getToken() !== token
      )
        return;
      if (!notice.read) {
        try {
          await markNoticeRead(client, id);
          if (
            seq !== requestSeq ||
            noticeToken !== noticeSeq ||
            client.getToken() !== token
          )
            return;
        } catch (error) {
          if (requiresWechatLogin(error)) {
            this.setData({ noticeId: id });
            this.enterLogin();
            return;
          }
          // 标记失败不拦截跳转；目标页会重新校验权限。
        }
      }
      this.setData({ noticeHint: "" });
      if (notice.invitationId) {
        navigateToPage(
          "/pages/invitation/index?id=" +
            encodeURIComponent(notice.invitationId),
        );
      } else if (notice.assignmentId) {
        navigateToPage(
          "/pages/task/index?task=" +
            encodeURIComponent(notice.taskId) +
            "&assignment=" +
            encodeURIComponent(notice.assignmentId),
        );
      } else {
        navigateToPage(
          "/pages/task/index?task=" + encodeURIComponent(notice.taskId),
        );
      }
    } catch (error) {
      if (
        seq !== requestSeq ||
        noticeToken !== noticeSeq ||
        client.getToken() !== token
      )
        return;
      if (requiresWechatLogin(error)) {
        this.setData({ noticeId: id });
        this.enterLogin();
        return;
      }
      this.setData({ noticeHint: describeNoticeError(error) });
    }
  },
  async login() {
    if (this.data.loginBusy) return;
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
    await this.refresh();
  },
  retry() {
    void this.refresh();
  },
  openTasks() {
    switchToTab("/pages/index/index");
  },
  openInvitation(event: WechatMiniprogram.BaseEvent) {
    const id = event.currentTarget.dataset.id;
    if (typeof id === "string" && id) {
      navigateToPage("/pages/invitation/index?id=" + encodeURIComponent(id));
    }
  },
  openTask(event: WechatMiniprogram.BaseEvent) {
    const id = event.currentTarget.dataset.id;
    if (typeof id === "string" && id) {
      navigateToPage("/pages/task/index?task=" + encodeURIComponent(id));
    }
  },
  openShare(event: WechatMiniprogram.BaseEvent) {
    const id = event.currentTarget.dataset.id;
    const title = event.currentTarget.dataset.title;
    if (typeof id === "string" && id) {
      navigateToPage(
        "/pages/share/index?task=" +
          encodeURIComponent(id) +
          (typeof title === "string" && title
            ? "&title=" + encodeURIComponent(title)
            : ""),
      );
    }
  },
});
