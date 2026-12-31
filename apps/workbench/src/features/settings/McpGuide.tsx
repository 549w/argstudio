import { useEffect, useState, type ReactNode } from "react";
import { Icon, Modal } from "@arg/ui";
import { workbenchApi } from "../../api";

type ClientId =
  | "codex"
  | "workbuddy"
  | "doubao"
  | "claude-code"
  | "cursor"
  | "vscode"
  | "claude-desktop"
  | "qoder"
  | "generic";

const EXAMPLE_PROMPTS = [
  "帮我查看最近的科研任务",
  "帮我创建一份裁判文书",
  "分析这份文书的裁判理由，标注其中的命题",
  "根据这些命题构造论证关系",
  "检查当前论证图中的问题",
  "帮我创建一个教学任务，查看哪些学生尚未提交",
  "对比不同标注者的提交版本",
  "导出研究成果",
];

type ClientGuide = {
  id: ClientId;
  name: string;
  summary: string;
  format: "command" | "json";
  file?: string;
  build: (endpoint: string) => string;
  note?: string;
};

type EndpointState =
  | { state: "resolving" }
  | { state: "ready"; origin: string; endpoint: string }
  | { state: "unavailable"; reason: string };

type Probe = { state: "checking" | "ok" | "error"; detail: string };

function guidesFor(endpoint: string): ClientGuide[] {
  const json = JSON.stringify(
    { mcpServers: { arg: { url: endpoint } } },
    null,
    2,
  );
  const workbuddy = JSON.stringify(
    { mcpServers: { arg: { url: endpoint } } },
    null,
    2,
  );
  const vsCode = JSON.stringify(
    { servers: { arg: { type: "http", url: endpoint } } },
    null,
    2,
  );
  return [
    {
      id: "codex",
      name: "Codex",
      summary: "在终端添加远程服务器并登录，浏览器完成微信授权后可对话使用。",
      format: "command",
      build: () => `codex mcp add arg --url ${endpoint}\ncodex mcp login arg`,
      note: "已核对 Codex 官方 MCP 命令与配置格式（~/.codex/config.toml）；本机已用隔离配置验证配置写入，真实账号授权需你本人扫码完成。",
    },
    {
      id: "workbuddy",
      name: "WorkBuddy",
      summary:
        "在“插件 → MCP 服务器 → 配置 MCP”或 ~/.workbuddy/mcp.json 添加远程 MCP，保存后信任并授权。",
      format: "json",
      file: "~/.workbuddy/mcp.json",
      build: () => workbuddy,
      note: "适用条件：客户端需支持自定义远程 HTTP MCP 与 OAuth 授权；本机未在 WorkBuddy 内完成真实账号验证，若当前版本不支持远程 OAuth，请改用 Codex 等支持 OAuth 的客户端。",
    },
    {
      id: "doubao",
      name: "豆包",
      summary:
        "在豆包工作/电脑版的“连接器”或“MCP 服务”中添加自定义远程 MCP，填写地址并按提示完成微信授权。",
      format: "command",
      build: () => endpoint,
      note: "豆包仅支持远程 MCP；本机未在豆包内完成真实账号验证。豆包自定义接入需要客户端支持远程 HTTP MCP 与 OAuth 动态客户端注册（ARG 已支持），若当前版本不满足请使用 Codex。",
    },
    {
      id: "claude-code",
      name: "Claude Code",
      summary: "在终端执行命令，首次连接时在浏览器完成微信授权。",
      format: "command",
      build: () => `claude mcp add --transport http arg ${endpoint}`,
      note: "添加后在 Claude Code 中执行 /mcp 完成授权并确认 arg 已连接。",
    },
    {
      id: "cursor",
      name: "Cursor",
      summary: "在 MCP 设置中启用后，按提示在浏览器完成微信授权。",
      format: "json",
      file: "~/.cursor/mcp.json",
      build: () => json,
    },
    {
      id: "vscode",
      name: "VS Code",
      summary: "写入工作区或用户配置，在 MCP 面板启动服务器并登录。",
      format: "json",
      file: ".vscode/mcp.json",
      build: () => vsCode,
      note: "需要 VS Code 1.101 或更新版本以支持远程 HTTP MCP。",
    },
    {
      id: "claude-desktop",
      name: "Claude Desktop",
      summary: "在设置 → Connectors 中添加自定义连接器并填写地址。",
      format: "command",
      build: () => endpoint,
      note: "自定义远程连接器需要支持该功能的付费套餐；如不可用，可使用 Claude Code 接入同一地址。",
    },
    {
      id: "qoder",
      name: "Qoder",
      summary: "在 MCP 设置的“我的服务”中添加远程 HTTP 服务器。",
      format: "json",
      file: "~/.qoder/settings.json（mcpServers 字段）",
      build: () => json,
      note: "Qoder 会自动识别 Streamable HTTP；保存后按提示在浏览器完成微信授权。",
    },
    {
      id: "generic",
      name: "其他 MCP 客户端",
      summary:
        "任何支持 Streamable HTTP 与 OAuth 2.1 动态客户端注册的客户端都可接入。",
      format: "command",
      build: () => endpoint,
      note: "只需填写该地址，无需本地安装服务、CLI 或配置密钥；若客户端不支持远程 OAuth，则无法完成登录授权。",
    },
  ];
}

async function copyText(text: string) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  const copied = document.execCommand("copy");
  area.remove();
  if (!copied) throw new Error("copy unavailable");
}

async function resolveEndpoint(): Promise<EndpointState> {
  let origin = "";
  try {
    const base = await window.argDesktop?.apiBase?.();
    if (base && /^https?:\/\//.test(base)) origin = new URL(base).origin;
  } catch {
    origin = "";
  }
  if (!origin) {
    const raw = import.meta.env.VITE_ARG_API_BASE_URL as string | undefined;
    if (raw && /^https?:\/\//.test(raw)) origin = new URL(raw).origin;
  }
  if (!origin && /^https?:$/.test(window.location.protocol))
    origin = window.location.origin;
  if (!origin)
    return {
      state: "unavailable",
      reason:
        "当前环境无法确定 ARG 服务地址。请从已部署的 Web 地址打开，或确认桌面端已连接服务。",
    };
  return {
    state: "ready",
    origin,
    endpoint: origin.replace(/\/+$/, "") + "/mcp",
  };
}

export function McpGuide({
  token,
  onClose,
  onManageConnections,
}: {
  token: string;
  onClose: () => void;
  onManageConnections: () => void;
}): ReactNode {
  const [endpointState, setEndpointState] = useState<EndpointState>({
    state: "resolving",
  });
  const [metadata, setMetadata] = useState<Probe>({
    state: "checking",
    detail: "",
  });
  const [protocol, setProtocol] = useState<Probe>({
    state: "checking",
    detail: "",
  });
  const [connections, setConnections] = useState<number | null>(null);
  const [selected, setSelected] = useState<ClientId>("codex");
  const [copied, setCopied] = useState("");
  const [configCopied, setConfigCopied] = useState(false);
  const endpoint =
    endpointState.state === "ready" ? endpointState.endpoint : "";
  const guides = guidesFor(endpoint);
  const current = guides.find((guide) => guide.id === selected) ?? guides[0]!;

  useEffect(() => {
    let cancelled = false;
    void resolveEndpoint().then((resolved) => {
      if (!cancelled) setEndpointState(resolved);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void workbenchApi(token)
      .connectedApps()
      .then((rows) => {
        if (!cancelled) setConnections(rows.length);
      })
      .catch(() => {
        if (!cancelled) setConnections(null);
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  useEffect(() => {
    if (endpointState.state !== "ready") return;
    let cancelled = false;
    const { origin, endpoint: mcpEndpoint } = endpointState;
    setMetadata({ state: "checking", detail: "" });
    setProtocol({ state: "checking", detail: "" });
    const metadataCheck = async () => {
      try {
        const response = await fetch(
          origin + "/.well-known/oauth-protected-resource",
          { cache: "no-store", signal: AbortSignal.timeout(8000) },
        );
        if (!response.ok) throw new Error("unavailable");
        const data = (await response.json()) as Record<string, unknown>;
        const valid =
          typeof data.resource === "string" &&
          Array.isArray(data.authorization_servers) &&
          data.authorization_servers.length > 0;
        if (!cancelled)
          setMetadata(
            valid
              ? {
                  state: "ok",
                  detail: "OAuth 保护资源元数据可访问",
                }
              : { state: "error", detail: "元数据缺少必要字段" },
          );
      } catch {
        if (!cancelled)
          setMetadata({
            state: "error",
            detail: "无法访问 OAuth 保护资源元数据，请确认服务已部署",
          });
      }
    };
    const protocolCheck = async () => {
      try {
        const response = await fetch(mcpEndpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
            "MCP-Protocol-Version": "2026-07-28",
            "Mcp-Method": "server/discover",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: "arg-guide-probe",
            method: "server/discover",
            params: {
              _meta: {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientCapabilities": {},
              },
            },
          }),
          cache: "no-store",
          signal: AbortSignal.timeout(8000),
        });
        const challenge = response.headers.get("www-authenticate") ?? "";
        if (
          response.status === 401 &&
          challenge.includes('resource_metadata="' + origin)
        ) {
          if (!cancelled)
            setProtocol({
              state: "ok",
              detail: "MCP 端点已响应标准 OAuth 挑战（尚未代表账号授权）",
            });
          return;
        }
        if (response.ok) {
          const data = (await response.json().catch(() => null)) as {
            jsonrpc?: string;
          } | null;
          if (!cancelled)
            setProtocol(
              data?.jsonrpc === "2.0"
                ? { state: "ok", detail: "MCP 协议端点已返回 JSON-RPC 响应" }
                : { state: "error", detail: "MCP 端点返回了非协议响应" },
            );
          return;
        }
        if (!cancelled)
          setProtocol({
            state: "error",
            detail: "MCP 端点返回 HTTP " + response.status,
          });
      } catch {
        if (!cancelled)
          setProtocol({
            state: "error",
            detail: "无法连接 MCP 端点，请确认服务已开放 /mcp",
          });
      }
    };
    void Promise.all([metadataCheck(), protocolCheck()]);
    return () => {
      cancelled = true;
    };
  }, [endpointState]);

  async function copy(id: string, text: string) {
    try {
      await copyText(text);
      setCopied(id);
      if (id !== "endpoint") setConfigCopied(true);
      window.setTimeout(() => setCopied(""), 1800);
    } catch {
      setCopied("");
    }
  }

  const content = endpoint ? current.build(endpoint) : "";
  const pi = (probe: Probe) =>
    probe.state === "ok"
      ? "ok"
      : probe.state === "checking"
        ? "checking"
        : "error";

  return (
    <Modal
      className="dialog-mid mcp-guide"
      label="连接智能体（MCP）"
      onClose={onClose}
    >
      <header className="dialog-head">
        <h2>连接智能体（MCP）</h2>
        <button
          type="button"
          className="icon-btn"
          aria-label="关闭"
          title="关闭"
          onClick={onClose}
        >
          <Icon name="x" size={16} />
        </button>
      </header>
      <div className="mcp-guide-body">
        {endpointState.state === "ready" ? (
          <>
            <div className="mcp-endpoint">
              <code>{endpoint}</code>
              <button
                type="button"
                className="quiet btn-sm"
                onClick={() => void copy("endpoint", endpoint)}
              >
                {copied === "endpoint" ? "已复制" : "复制地址"}
              </button>
            </div>
            <ul className="mcp-checks" aria-label="接入检查">
              <li data-state={pi(metadata)}>
                <span className="mcp-check-label">服务端可达</span>
                <span className="mcp-check-detail">
                  {metadata.state === "checking"
                    ? "正在检查…"
                    : metadata.detail}
                </span>
              </li>
              <li data-state={pi(protocol)}>
                <span className="mcp-check-label">MCP 协议端点</span>
                <span className="mcp-check-detail">
                  {protocol.state === "checking"
                    ? "正在检查…"
                    : protocol.detail}
                </span>
              </li>
              <li data-state={configCopied ? "ok" : "checking"}>
                <span className="mcp-check-label">客户端配置</span>
                <span className="mcp-check-detail">
                  {configCopied
                    ? "配置已复制，请在客户端中确认连接；尚未检测到客户端已连接"
                    : "尚未复制配置，选择客户端后复制到对应设置"}
                </span>
              </li>
              <li data-state={connections ? "ok" : "checking"}>
                <span className="mcp-check-label">账号授权</span>
                <span className="mcp-check-detail">
                  {connections === null
                    ? "暂时无法读取已连接应用，可在“管理已连接的应用”查看"
                    : connections > 0
                      ? `已有 ${connections} 个已授权应用，可随时撤销`
                      : "尚未授权应用；请在客户端连接时于浏览器完成微信授权"}
                </span>
              </li>
              <li data-state="checking">
                <span className="mcp-check-label">工具列表与调用</span>
                <span className="mcp-check-detail">
                  需授权后在客户端中查看工具并试调用
                  get_account，本页不伪造客户端结果
                </span>
              </li>
            </ul>
          </>
        ) : endpointState.state === "resolving" ? (
          <p className="muted small">正在确定 ARG 服务地址…</p>
        ) : (
          <div className="mcp-guide-status" role="status">
            <span className="mcp-status-dot unavailable" aria-hidden="true" />
            {endpointState.reason}
          </div>
        )}
        {endpointState.state === "ready" ? (
          <>
            <div className="mcp-clients" role="tablist" aria-label="选择客户端">
              {guides.map((guide) => (
                <button
                  key={guide.id}
                  type="button"
                  role="tab"
                  aria-selected={guide.id === selected}
                  className={guide.id === selected ? "active" : undefined}
                  onClick={() => setSelected(guide.id)}
                >
                  {guide.name}
                </button>
              ))}
            </div>
            <p className="muted small">{current.summary}</p>
            {current.file ? (
              <p className="muted small">
                配置文件：<code>{current.file}</code>
              </p>
            ) : null}
            <pre className="mcp-config" aria-label={`${current.name} 配置`}>
              <code>{content}</code>
            </pre>
            <div className="dialog-actions">
              <span className="detail-actions-spacer" />
              <button
                type="button"
                className="primary btn-sm"
                onClick={() => void copy(current.id, content)}
              >
                {copied === current.id ? "已复制" : "复制配置"}
              </button>
            </div>
            {current.note ? (
              <p className="muted small mcp-note">{current.note}</p>
            ) : null}
          </>
        ) : null}
        <div className="mcp-examples">
          <div className="mcp-examples-head">
            <strong>可以这样对智能体说</strong>
            <button
              type="button"
              className="quiet btn-sm"
              onClick={() => void copy("examples", EXAMPLE_PROMPTS.join("\n"))}
            >
              {copied === "examples" ? "已复制示例" : "复制示例"}
            </button>
          </div>
          <ul>
            {EXAMPLE_PROMPTS.map((example) => (
              <li key={example}>{example}</li>
            ))}
          </ul>
        </div>
        <div className="mcp-guide-footer">
          <span className="muted small">
            连接时会在浏览器打开授权页，请用微信扫码并确认授权。
          </span>
          <button
            type="button"
            className="link-action"
            onClick={onManageConnections}
          >
            管理已连接的应用
          </button>
        </div>
      </div>
    </Modal>
  );
}
