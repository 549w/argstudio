// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TaskInviteDialog } from "../src/features/tasks/TaskInviteDialog";

const { Response } = globalThis;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderDialog(fetchMock: any) {
  vi.stubGlobal("fetch", fetchMock);
  return render(
    <TaskInviteDialog
      token="session"
      task={{ id: "task-1", title: "劳务合同纠纷裁判说理研究" }}
      items={[]}
      roster={[]}
      onClose={() => undefined}
      onUnauthorized={() => undefined}
    />,
  );
}

function inviteFetch(
  options: {
    share?: Record<string, unknown> | { status: number };
    inviteStatus?: number;
  } = {},
) {
  const requests: any[] = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ url, method, body });
    if (url === "/api/tasks/task-1/share-code")
      return "status" in (options.share ?? {})
        ? Response.json(
            { code: "PROVIDER_UNAVAILABLE" },
            { status: (options.share as { status: number }).status },
          )
        : Response.json(
            options.share ?? {
              task: "task-1",
              invitation: null,
              scene: "scene-1",
              qrImage: "data:image/png;base64,AAAA",
              link: null,
              expiresAt: "2099-01-01T00:00:00Z",
            },
          );
    if (url === "/api/me")
      return Response.json({
        id: "teacher",
        displayName: "林老师",
        avatar: null,
      });
    if (url.startsWith("/api/collaborators"))
      return Response.json({
        people: [
          {
            actor: "u1",
            display: "张同学",
            avatar: null,
            lastCollaboratedAt: "2026-01-01T00:00:00Z",
            sharedTaskCount: 1,
          },
        ],
        nextCursor: null,
      });
    if (url === "/api/tasks/task-1/invitations" && method === "POST") {
      if (options.inviteStatus)
        return Response.json(
          { code: "INTERNAL_ERROR" },
          { status: options.inviteStatus },
        );
      return Response.json([
        {
          id: "inv-1",
          actor: "u1",
          item: null,
          role: "annotator",
          restricted: false,
        },
      ]);
    }
    throw new Error(`Unexpected request ${method} ${url}`);
  });
  return { fetchMock, requests };
}

it("keeps the invite dialog focused on sharing and member selection without technical controls", async () => {
  const { fetchMock, requests } = inviteFetch();
  const { container } = renderDialog(fetchMock);
  await waitFor(() => expect(container.textContent).toContain("张同学"));
  expect(container.querySelector('img[alt="ARG 小程序分享码"]')).not.toBeNull();
  for (const removed of [
    "分享限制与分派范围",
    "仅通过微信私密卡片加入",
    "分享设置",
    "重新生成邀请",
    "停止当前分享",
    "稍后邀请",
  ])
    expect(container.textContent).not.toContain(removed);
  expect(
    [...container.querySelectorAll("button")].some(
      (button) => button.textContent?.trim() === "完成",
    ),
  ).toBe(false);
  const send = screen.getByRole("button", {
    name: "发送邀请",
  }) as HTMLButtonElement;
  expect(send.disabled).toBe(true);
  expect(
    requests.filter((row) => row.url === "/api/tasks/task-1/invitations"),
  ).toEqual([]);
  fireEvent.click(screen.getByLabelText("张同学"));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "发送邀请（1）" })).toBeDefined(),
  );
  expect(
    requests.filter((row) => row.url === "/api/tasks/task-1/invitations"),
  ).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "发送邀请（1）" }));
  await waitFor(() =>
    expect(container.textContent).toContain("已向 1 位成员发送邀请。"),
  );
  const posts = requests.filter(
    (row) =>
      row.method === "POST" && row.url === "/api/tasks/task-1/invitations",
  );
  expect(posts).toHaveLength(1);
  expect(posts[0]!.body).toEqual({
    items: [],
    targets: [{ actor: "u1", duty: "annotator" }],
  });
  expect(container.textContent).not.toContain("继续通过微信扫码");
});

it("shows share generation errors only in the share area and keeps member invites usable", async () => {
  const { fetchMock, requests } = inviteFetch({
    share: { status: 503 },
    inviteStatus: 500,
  });
  const { container } = renderDialog(fetchMock);
  await waitFor(() =>
    expect(container.querySelectorAll(".invite-error")).toHaveLength(1),
  );
  const shareSection = container.querySelector(".invite-share")!;
  expect(shareSection.textContent).toContain("小程序分享码暂不可用");
  expect(container.querySelector(".invite-recent")?.textContent).not.toContain(
    "小程序分享码暂不可用",
  );
  await waitFor(() => expect(container.textContent).toContain("张同学"));
  fireEvent.click(screen.getByLabelText("张同学"));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "发送邀请（1）" })).toBeDefined(),
  );
  fireEvent.click(screen.getByRole("button", { name: "发送邀请（1）" }));
  await waitFor(() =>
    expect(
      container.querySelector(".invite-recent .invite-error")?.textContent,
    ).toBeDefined(),
  );
  expect(container.querySelectorAll(".invite-error")).toHaveLength(2);
  expect(
    requests.filter((row) => row.method === "POST").length,
  ).toBeGreaterThanOrEqual(2);
});

it("offers a real manager link when the code is unavailable and explains targeted tasks", async () => {
  const linkFetch = inviteFetch({
    share: {
      task: "task-1",
      scene: "scene-1",
      qrImage: null,
      link: "https://wxaurl.cn/fixture?path=pages/share/index",
      expiresAt: "2099-01-01T00:00:00Z",
    },
  });
  const linkView = renderDialog(linkFetch.fetchMock);
  await waitFor(() =>
    expect(linkView.container.querySelector("a.invite-copy")).not.toBeNull(),
  );
  const anchor = linkView.container.querySelector(
    "a.invite-copy",
  ) as HTMLAnchorElement;
  expect(anchor.getAttribute("href")).toBe(
    "https://wxaurl.cn/fixture?path=pages/share/index",
  );
  expect(anchor.textContent).toContain("在微信中打开分享设置");
  expect(
    linkView.container.querySelector('img[alt="ARG 小程序分享码"]'),
  ).toBeNull();
  cleanup();

  const targetedFetch = vi.fn(async () =>
    Response.json({ code: "FORBIDDEN", issues: ["targeted"] }, { status: 403 }),
  );
  const targetedView = renderDialog(targetedFetch);
  await waitFor(() =>
    expect(targetedView.container.textContent).toContain(
      "针对性任务仅支持定向邀请成员",
    ),
  );
});
