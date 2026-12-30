import { useEffect, useState, type ReactNode } from "react";
import { Icon, Modal } from "@arg/ui";

type ClientId =
  | "claude-code"
  | "cursor"
  | "vscode"
  | "codex"
  | "claude-desktop"
  | "qoder"
  | "generic";

type ClientGuide = {
  id: ClientId;
  name: string;
  summary: string;
  format: "command" | "json";
  file?: string;
  build: (endpoint: string) => string;
  note?: string;
};

function serverEndpoint() {
  const raw = import.meta.env.VITE_ARG_API_BASE_URL as string | undefined;
  let origin = "";
  if (raw && /^https?:\/\//.test(raw)) {
    try {
      origin = new URL(raw).origin;
    } catch {
      origin = "";
    }
  }
  if (!origin && /^https?:$/.test(window.location.protocol)) {
    origin = window.location.origin;
  }
  return origin
    ? `${origin.replace(/\/+$/, "")}/mcp`
    : "https://<ARG 域名>/mcp";
}

function guidesFor(endpoint: string): ClientGuide[] {
  const json = JSON.stringify(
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
      id: "codex",
      name: "Codex CLI",
      summary: "添加后执行登录命令，在浏览器完成微信授权。",
      format: "command",
      build: () => `codex mcp add arg --url ${endpoint}\ncodex mcp login arg`,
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
      summary: "在 MCP 设置中添加远程 HTTP 服务器并填写地址。",
      format: "command",
      build: () => endpoint,
      note: "保存后按 Qoder 提示在浏览器完成微信授权。",
    },
    {
      id: "generic",
      name: "其他 MCP 客户端",
      summary:
        "任何支持 Streamable HTTP 与 OAuth 2.1 动态客户端注册的客户端都可接入。",
      format: "command",
      build: () => endpoint,
      note: "只需填写该地址，无需本地安装服务、CLI 或配置密钥。",
    },
  ];
}

export function McpGuide({
  onClose,
  onManageConnections,
}: {
  token: string;
  onClose: () => void;
  onManageConnections: () => void;
}): ReactNode {
  const endpoint = serverEndpoint();
  const guides = guidesFor(endpoint);
  const [selected, setSelected] = useState<ClientId>("claude-code");
  const [copied, setCopied] = useState("");
  const [check, setCheck] = useState<
    { state: "checking" } | { state: "ok" } | { state: "unavailable" }
  >({ state: "checking" });
  const current = guides.find((guide) => guide.id === selected) ?? guides[0]!;

  useEffect(() => {
    let cancelled = false;
    const raw =
      (import.meta.env.VITE_ARG_API_BASE_URL as string | undefined) || "";
    const absolute = /^https?:\/\//.test(raw);
    const prefix = absolute ? new URL(raw).origin : "";
    fetch(prefix + "/.well-known/oauth-protected-resource", {
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("unavailable");
        const data = (await response.json()) as Record<string, unknown>;
        if (!cancelled)
          setCheck(
            typeof data.resource === "string"
              ? { state: "ok" }
              : { state: "unavailable" },
          );
      })
      .catch(() => {
        if (!cancelled) setCheck({ state: "unavailable" });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function copy(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(id);
      window.setTimeout(() => setCopied(""), 1800);
    } catch {
      setCopied("");
    }
  }

  const content = current.build(endpoint);

  return (
    <Modal className="dialog-mid mcp-guide" label="接入 MCP" onClose={onClose}>
      <header className="dialog-head">
        <h2>接入 MCP</h2>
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
        <div className="mcp-guide-status" role="status">
          <span
            className={
              check.state === "ok"
                ? "mcp-status-dot ok"
                : check.state === "checking"
                  ? "mcp-status-dot checking"
                  : "mcp-status-dot unavailable"
            }
            aria-hidden="true"
          />
          {check.state === "ok"
            ? "ARG MCP 服务可用"
            : check.state === "checking"
              ? "正在检查 MCP 服务…"
              : "当前地址未确认可用，请确认已部署并开放 /mcp"}
        </div>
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
