import { notices } from "./notices";
import { currentBuild, readRelease } from "../../services/release";
import { setNavigationTitle } from "../../services/ui";

type Section = "licenses" | "about" | "privacy" | "terms";

interface Block {
  heading: string;
  paragraphs: string[];
}

const PAGES: Record<
  Section,
  { title: string; eyebrow: string; intro: string; blocks: Block[] }
> = {
  about: {
    title: "关于 ARG",
    eyebrow: "ARG · 论证标注",
    intro:
      "ARG（Argument Studio）是一套面向裁判文书法律论证标注、论证结构图示与教学支持的工具。",
    blocks: [
      {
        heading: "小程序能做什么",
        paragraphs: [
          "微信小程序是轻量协作入口：接收任务邀请并确认是否参与，查看我参与和管理的任务、截止时间与提交状态，查看通知，并确认电脑端登录。",
          "文书标注、编辑、提交与裁定在电脑端工作台完成。手机上不提供文书编辑与成果提交。",
        ],
      },
      {
        heading: "协作从微信开始",
        paragraphs: [
          "好友与微信群是协作通道。群成员身份不直接代表任务参与权限，参与仍以任务邀请、接受和任务授权为准。",
          "ARG 不维护好友、群组或组织通讯录，也不要求你在 ARG 中维护成员关系。",
        ],
      },
      {
        heading: "账号",
        paragraphs: [
          "ARG 使用微信登录，无需注册独立账号。手机和电脑使用同一个微信账号登录后，看到的是同一份任务与进度。",
        ],
      },
    ],
  },
  licenses: {
    title: "开源许可",
    eyebrow: "ARG",
    intro: "Apache License 2.0",
    blocks: [{ heading: "ARG 与第三方组件", paragraphs: [notices] }],
  },
  privacy: {
    title: "隐私政策",
    eyebrow: "ARG · 隐私政策",
    intro: "本说明介绍 ARG 微信小程序在提供协作功能时如何处理你的信息。",
    blocks: [
      {
        heading: "我们使用哪些信息",
        paragraphs: [
          "登录与身份：微信登录标识，用于识别你的 ARG 账号。",
          "头像与显示名称：可在首次确认时选择提供，用于在任务协作中辨认参与者；显示名称不用于登录鉴权。",
          "协作记录：任务邀请、参与关系、分派、提交状态与通知记录，用于展示进度和发送提醒。",
          "任务内容：任务名称、任务文书的基本信息及截止安排，仅用于任务协作与进度展示。",
        ],
      },
      {
        heading: "我们如何使用",
        paragraphs: [
          "向你展示任务邀请、任务进度与通知；确认电脑端登录；在服务端校验你对任务和文书的访问与操作权限。",
        ],
      },
      {
        heading: "谁可以看到",
        paragraphs: [
          "任务信息仅对你有权访问的任务创建者、参与者及按权限授权的人员可见。",
          "分享的邀请卡片只定位任务邀请，不公开文书正文、他人提交或参考答案；接受邀请后仍需登录并由服务端校验权限。",
        ],
      },
      {
        heading: "退出与保存",
        paragraphs: [
          "退出登录会清除本机登录状态。服务端数据按任务协作与成果留存需要保存。",
          "ARG 不建立好友、群组或组织通讯录关系。",
        ],
      },
      {
        heading: "联系我们",
        paragraphs: [
          "如对本说明或你在任务中的数据有疑问，请联系任务创建者或项目维护者。",
        ],
      },
    ],
  },
  terms: {
    title: "用户协议",
    eyebrow: "ARG · 用户协议",
    intro: "使用 ARG 微信小程序即表示你了解并遵守以下约定。",
    blocks: [
      {
        heading: "服务用途",
        paragraphs: [
          "ARG 微信小程序提供任务邀请接收、任务与进度查看、通知及电脑登录确认等轻量协作入口。",
          "文书标注、编辑、提交与裁定在电脑端工作台完成。",
        ],
      },
      {
        heading: "账号与身份",
        paragraphs: [
          "使用微信登录，无需另行注册。请妥善保管你的设备与微信账号。",
          "任务是正式协作功能，需要登录后使用。",
        ],
      },
      {
        heading: "任务与权限",
        paragraphs: [
          "任务邀请、接受与参与权限由任务创建者和 ARG 服务端授权决定。",
          "收到分享卡片、转发邀请或身处某个微信群，不等于自动获得任务参与权限。",
        ],
      },
      {
        heading: "内容与成果",
        paragraphs: [
          "请仅在与任务相关的范围内使用任务文书与成果，尊重任务创建者及其他参与者的权利。",
        ],
      },
      {
        heading: "更新",
        paragraphs: ["功能或约定发生变化时，以页面最新内容为准。"],
      },
    ],
  },
};

function resolveSection(value: string | undefined): Section {
  return value === "licenses" || value === "privacy" || value === "terms"
    ? value
    : "about";
}

Page({
  data: {
    buildLabel: "",
    releasedAt: "",
    section: "about" as Section,
    title: "",
    eyebrow: "",
    intro: "",
    blocks: [] as Block[],
  },
  onLoad(query: Record<string, string | undefined>) {
    const build = currentBuild();
    this.setData({ buildLabel: build.label });
    if (build.version)
      void readRelease(build.version)
        .then((releasedAt) => this.setData({ releasedAt }))
        .catch(() => {
          /* Keep the version visible offline. */
        });
    const section = resolveSection(query.section);
    const page = PAGES[section];
    setNavigationTitle(page.title);
    this.setData({
      section,
      title: page.title,
      eyebrow: page.eyebrow,
      intro: page.intro,
      blocks: page.blocks,
    });
  },
  switchDoc(event: WechatMiniprogram.BaseEvent) {
    const section = event.currentTarget.dataset.section as Section | undefined;
    if (
      section !== "licenses" &&
      section !== "about" &&
      section !== "privacy" &&
      section !== "terms"
    )
      return;
    const page = PAGES[section];
    setNavigationTitle(page.title);
    this.setData({
      section,
      title: page.title,
      eyebrow: page.eyebrow,
      intro: page.intro,
      blocks: page.blocks,
    });
  },
});
