import {
  acceptWithRecheck,
  previewInvitation,
  type Invitation,
} from "../../services/api";
import { client } from "../../services/env";
import { describeError, invitationText } from "../../services/view";

type State =
  "loading" | "ready" | "accepting" | "rechecking" | "accepted" | "failed";

Page({
  data: {
    id: "",
    state: "loading" as State,
    invitation: null as Invitation | null,
    assignmentId: "",
    statusText: "",
    errorText: "",
  },
  onLoad(query: Record<string, string | undefined>) {
    const id = query.id;
    if (!id) {
      this.setData({
        state: "failed",
        errorText: "链接不完整，无法打开邀请。",
      });
      return;
    }
    this.setData({ id });
  },
  onShow() {
    if (this.data.id && this.data.state !== "accepting") void this.load();
  },
  async load() {
    this.setData({ state: "loading", errorText: "" });
    try {
      const invitation = await previewInvitation(client, this.data.id);
      this.setData({
        invitation,
        statusText: invitationText(invitation),
        state: invitation.status === "accepted" ? "accepted" : "ready",
      });
    } catch (error) {
      this.setData({ state: "failed", errorText: describeError(error) });
    }
  },
  async accept() {
    if (this.data.state !== "ready") return;
    this.setData({ state: "accepting", errorText: "" });
    const result = await acceptWithRecheck(client, this.data.id, () =>
      this.setData({ state: "rechecking" }),
    );
    if (result.kind === "rejected") {
      this.setData({ state: "failed", errorText: describeError(result.error) });
      return;
    }
    const { taskId, title, space } = result.assignment;
    this.setData({
      state: "accepted",
      assignmentId: result.assignment.id,
      invitation: { taskId, title, space, status: "accepted" },
      statusText: invitationText({ taskId, title, space, status: "accepted" }),
    });
  },
  openAssignment() {
    if (!this.data.invitation) return;
    wx.navigateTo({
      url: this.data.assignmentId
        ? "/pages/assignment/index?id=" + this.data.assignmentId
        : "/pages/assignments/index",
    });
  },
  onShareAppMessage() {
    return {
      title: "ARG 任务邀请",
      path: "/pages/invitation/index?id=" + this.data.id,
      imageUrl: "/assets/share-cover.png",
    };
  },
});
