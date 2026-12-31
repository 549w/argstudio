import { useState } from "react";
import {
  ArgumentDiagram,
  BrandMark,
  BrandWordmark,
  DocumentProgress,
  DocumentReader,
  Icon,
  PropositionList,
  RelationList,
  Sidebar,
  TaskCard,
  TaskProgress,
  TeachingFeedback,
  type DocumentStep,
  type PhaseStep,
  type SidebarPage,
  type SidebarUser,
  type TaskCardModel,
} from "./galleryExports";
import { builtinSamples } from "../samples";

function Section({
  id,
  title,
  hint,
  children,
}: {
  id: string;
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="gallery-section" id={id}>
      <header className="gallery-section-head">
        <h2>{title}</h2>
        {hint ? <p>{hint}</p> : null}
      </header>
      <div className="gallery-section-body">{children}</div>
    </section>
  );
}

const sampleUser: SidebarUser = {
  displayName: "林老师",
  avatar: null,
};

export function GalleryApp() {
  const [page, setPage] = useState<SidebarPage>("library");
  const [selected, setSelected] = useState<string | null>(null);
  const [fullText, setFullText] = useState(false);
  const document = builtinSamples[0]!.document;
  const [continued, setContinued] = useState("");

  const [workDocument] = useState(() => {
    const copy = structuredClone(document);
    copy.annotations = copy.annotations
      .slice(0, 4)
      .map((annotation, index) =>
        index === 0 ? { ...annotation, label: "SF" } : annotation,
      );
    return copy;
  });
  const phaseSteps: PhaseStep[] = [
    {
      key: "prepare",
      label: "任务准备",
      count: 0,
      state: "done",
      hint: "已完成",
    },
    {
      key: "annotate",
      label: "独立标注",
      count: 32,
      state: "active",
      hint: "32 份",
    },
    {
      key: "review",
      label: "审核裁定",
      count: 12,
      state: "pending",
      hint: "待开始",
    },
    {
      key: "output",
      label: "成果输出",
      count: 6,
      state: "pending",
      hint: "待开始",
    },
  ];
  const docSteps: DocumentStep[] = [
    { key: "cut", label: "文本切割", state: "done" },
    { key: "unified-cut", label: "统一切割", state: "done" },
    { key: "annotate", label: "结构化标注", state: "active" },
    { key: "review", label: "审核定稿", state: "pending" },
    { key: "output", label: "成果输出", state: "pending" },
  ];
  const taskCards: TaskCardModel[] = [
    {
      id: "demo-1",
      title: "劳务合同纠纷裁判说理研究",
      statusText: "进行中",
      statusTone: "success",
      creator: { display: "林老师", avatar: null },
      deadlineText: "1月15日 23:59 截止",
      workText: "你还有 12 份文书需要标注",
      continueLabel: "继续标注",
      onContinue: () => setContinued("已进入下一份待标注文书（示意）"),
      manageLabel: "管理任务",
      onManage: () => setContinued("已打开任务管理（示意）"),
    },
    {
      id: "demo-2",
      title: "民事裁判中的证据推理",
      statusText: "进行中",
      statusTone: "success",
      creator: { display: "张老师", avatar: null },
      deadlineText: "不限期",
      workText: "有 3 份文书等待你裁定",
      continueLabel: "继续裁定",
      onContinue: () => setContinued("已进入下一份待裁定文书（示意）"),
    },
    {
      id: "demo-3",
      title: "法律论证方法 · 第三次课后练习",
      statusText: "等待反馈",
      statusTone: "warning",
      creator: { display: "王老师", avatar: null },
      deadlineText: "1月18日 23:59 截止",
      workText: "已完成全部练习",
      workTone: "success",
      hint: "等待教师发布反馈",
    },
  ];

  return (
    <div className="gallery-shell">
      <header className="gallery-top">
        <div className="gallery-top-brand">
          <BrandMark size={26} />
          <BrandWordmark />
          <span className="brand-caption">组件展示 · 固定样例数据</span>
        </div>
        <p>
          使用正式产品组件与共享模型；无需登录、不请求后端，不连接生产数据。
        </p>
      </header>
      <main className="gallery-main">
        <Section
          id="brand-sidebar"
          title="品牌与侧边栏"
          hint="展开时仅显示纯文字 ARG 字标；收起时使用项目既有字形（主体黑色，外围透明）。"
        >
          <div className="gallery-sidebar-demo">
            <div className="gallery-sidebar-frame">
              <div className="shell" style={{ height: 420, width: 216 }}>
                <Sidebar
                  collapsed={false}
                  active={page}
                  user={sampleUser}
                  onBrand={() => setPage("welcome")}
                  onNavigate={setPage}
                  onCreateDocument={() => undefined}
                  onCreateTask={() => undefined}
                  onProfile={() => undefined}
                  onLogin={() => undefined}
                />
              </div>
              <small>展开（216px）</small>
            </div>
            <div className="gallery-sidebar-frame narrow">
              <div
                className="shell sidebar-collapsed"
                style={{ height: 420, width: 56 }}
              >
                <Sidebar
                  collapsed
                  active={page}
                  user={sampleUser}
                  onBrand={() => setPage("welcome")}
                  onNavigate={setPage}
                  onCreateDocument={() => undefined}
                  onCreateTask={() => undefined}
                  onProfile={() => undefined}
                  onLogin={() => undefined}
                />
              </div>
              <small>收起（56px）</small>
            </div>
            <div className="gallery-brand-tokens">
              <BrandWordmark />
              <BrandMark size={36} />
              <div className="gallery-new-button-demo">
                <button type="button" className="fab" style={{ width: 160 }}>
                  <Icon name="plus" size={18} />
                  <span>新建</span>
                </button>
              </div>
            </div>
          </div>
        </Section>

        <Section
          id="task-cards"
          title="任务卡片"
          hint="正式任务卡片组件：创建者头像与紫色昵称、状态、待办摘要与继续标注/裁定入口。"
        >
          <div className="gallery-task-grid">
            {taskCards.map((task) => (
              <TaskCard key={task.id} task={task} />
            ))}
          </div>
          {continued ? (
            <p className="gallery-note" role="status">
              {continued}
            </p>
          ) : null}
        </Section>

        <Section
          id="task-progress"
          title="任务阶段进度"
          hint="只读宏观四阶段进度：节点不可点击，连接线仅在节点之间，不划过文字。"
        >
          <TaskProgress phases={phaseSteps} />
        </Section>

        <Section
          id="document-progress"
          title="文书阶段进度"
          hint="文书工作区使用的五阶段（或三步）紧凑进度。"
        >
          <DocumentProgress steps={docSteps} statusText="结构化标注 1/2" />
        </Section>

        <Section
          id="annotated-text"
          title="彩色标注原文"
          hint="保留原有彩色标注配色；裁判原文使用宋体；选区与命题联动由正式文档组件处理。"
        >
          <div className="gallery-reader-grid">
            <DocumentReader
              document={document}
              title="劳务合同纠纷案"
              fullText={fullText}
              onFullTextChange={setFullText}
              selected={selected}
              onSelect={setSelected}
            />
          </div>
        </Section>

        <Section
          id="propositions"
          title="命题列表"
          hint="自动编号与动态顺序，引用原文使用宋体。"
        >
          <div className="gallery-two-col">
            <PropositionList
              document={document}
              selected={selected}
              onSelect={setSelected}
            />
            <RelationList
              document={document}
              selected={selected}
              onSelect={setSelected}
            />
          </div>
        </Section>

        <Section
          id="review-panes"
          title="双栏裁定界面示意"
          hint="使用正式原文标注、命题与关系组件构成的双栏对照界面；真实裁定流程由裁定工作区承载。"
        >
          <div className="gallery-review-demo">
            <div className="gallery-review-pane">
              <header>
                <strong>小陈的独立提交</strong>
                <span className="arg-task-badge tone-brand">
                  独立提交 · 只读参考
                </span>
              </header>
              <DocumentReader
                document={document}
                title="劳务合同纠纷案"
                fullText={false}
                selected={selected}
                onSelect={setSelected}
              />
              <PropositionList
                document={document}
                selected={selected}
                onSelect={setSelected}
              />
            </div>
            <div className="gallery-review-pane">
              <header>
                <strong>当前裁定稿</strong>
                <span className="arg-task-badge tone-success">可编辑</span>
              </header>
              <DocumentReader
                document={workDocument}
                title="劳务合同纠纷案"
                fullText={false}
                selected={selected}
                onSelect={setSelected}
              />
              <PropositionList
                document={workDocument}
                selected={selected}
                onSelect={setSelected}
              />
            </div>
          </div>
        </Section>

        <Section
          id="teaching-feedback"
          title="教学反馈"
          hint="参考作答与命题/关系差异、分项匹配率与人工复核，全部由传入数据驱动。"
        >
          <TeachingFeedback
            report={{
              method: "rules",
              reference: document,
              answerVersion: document.versionId,
              workVersion: workDocument.versionId,
              differences: {
                assumptions: ["固定样例数据用于组件展示。"],
                boundaries: {
                  matched: document.annotations
                    .slice(0, 4)
                    .map((annotation, index) => ({
                      answer: annotation.id,
                      work: workDocument.annotations[index]!.id,
                      label: index !== 0,
                    })),
                  missing: document.annotations.slice(4).map(({ id }) => id),
                  review: [],
                  extra: [],
                },
                labels: {
                  matched: 3,
                  different: [
                    {
                      answer: document.annotations[0]!.id,
                      work: workDocument.annotations[0]!.id,
                      label: true,
                    },
                  ],
                },
                relations: {
                  matched: [],
                  missing: document.relations.map(({ id }) => id),
                  extra: [],
                  unresolved: [],
                },
                metrics: {
                  boundaries: {
                    rate: 0.73,
                    matched: 4,
                    answerCount: 6,
                    workCount: 5,
                    sampleSize: 11,
                    missing: 2,
                    extra: 1,
                    review: 0,
                    basis: "按文本区间匹配",
                  },
                  labels: {
                    rate: 0.9,
                    matched: 9,
                    different: 1,
                    sampleSize: 10,
                    basis: "按命题标签比对",
                  },
                  relations: {
                    rate: 0.5,
                    matched: 1,
                    answerCount: 2,
                    workCount: 2,
                    sampleSize: 4,
                    missing: 1,
                    extra: 0,
                    unresolved: 0,
                    basis: "按关系引用比对",
                  },
                  assumptions: ["本页为固定样例数据，仅用于组件展示。"],
                },
              },
              review:
                "命题切分基本准确，注意第 1 个命题的标签与上一讲要求一致。",
            }}
            work={workDocument}
          />
        </Section>

        <Section
          id="diagram"
          title="论证图展示"
          hint="与正式 X6 画布共用图形数据和布局模型的静态 SVG 表现层，可用于受控渲染与未来宣传片。"
        >
          <ArgumentDiagram
            document={document}
            selected={selected}
            onSelect={setSelected}
          />
        </Section>
      </main>
    </div>
  );
}
