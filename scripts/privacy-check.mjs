#!/usr/bin/env node
import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
} from "node:fs";
import { basename, extname, join, resolve, sep } from "node:path";
import process from "node:process";
import { gunzipSync, inflateRawSync, inflateSync } from "node:zlib";

const PROVINCES =
  "京|沪|津|渝|冀|豫|云|辽|黑|湘|皖|鲁|新|苏|浙|赣|鄂|桂|甘|晋|蒙|陕|吉|闽|贵|粤|青|藏|川|宁|琼";
const ICP = `(?:${PROVINCES})ICP备\\d{4,12}号(?:-\\d{1,4})?`;

const LIMITS = {
  fileBytes: 256 * 1024 * 1024,
  archiveDepth: 3,
  archiveEntries: 30000,
  archiveBytes: 256 * 1024 * 1024,
  archiveFileBytes: 32 * 1024 * 1024,
  decodedBytes: 2 * 1024 * 1024,
  pdfStreams: 256,
  pdfStreamBytes: 16 * 1024 * 1024,
};

const GENERIC_RULES = [
  {
    id: "icp-filing",
    re: new RegExp(ICP, "g"),
    risk: "源码或构建输入包含 ICP 备案号",
    action: "仅允许部署侧私有配置注入；从公开源码移除并评估历史",
  },
  {
    id: "private-key",
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g,
    risk: "疑似私钥或密钥文件内容",
    action: "立即移除、轮换并评估历史暴露",
  },
  {
    id: "github-token",
    re: /(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g,
    risk: "疑似 GitHub 访问令牌",
    action: "移除并撤销令牌，检查历史",
  },
  {
    id: "aws-key",
    re: /\bAKIA[0-9A-Z]{16}\b/g,
    risk: "疑似云访问密钥",
    action: "移除并轮换密钥",
  },
  {
    id: "openai-key",
    re: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g,
    risk: "疑似 API 密钥",
    action: "移除并轮换密钥",
  },
  {
    id: "google-key",
    re: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    risk: "疑似 Google API 密钥",
    action: "移除并轮换密钥",
  },
  {
    id: "slack-token",
    re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
    risk: "疑似 Slack 令牌",
    action: "移除并撤销令牌",
  },
  {
    id: "jwt",
    re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,}\b/g,
    risk: "疑似会话或签名令牌",
    action: "确认非合成数据后移除并轮换",
  },
  {
    id: "auth-url",
    re: /\b(?:postgres(?:ql)?|mysql|redis|mongodb(?:\+srv)?|https?|ftp):\/\/[^\s"'<>:@/]+:[^\s"'<>@/]+@[^\s"'<>]+/g,
    risk: "URL 中包含凭据",
    action: "移除凭据并轮换",
  },
  {
    id: "personal-path",
    re: /(?:\/Users\/[A-Za-z0-9_.-]+|\/home\/(?!web_user\b)[A-Za-z0-9_.-]+)/g,
    risk: "包含本机用户绝对路径",
    action: "改为相对路径或环境配置",
  },
];

const REVIEW_RULES = [
  {
    id: "phone-cn",
    re: /(?<!\d)1[3-9]\d{9}(?!\d)/g,
    risk: "疑似中国大陆手机号，需确认是否合成数据",
    action: "仅保留明确虚构或已授权的数据",
  },
  {
    id: "wechat-appid",
    re: /\bwx[0-9a-f]{16}\b/g,
    risk: "WeChat AppID 属于公开标识，需确认是否允许出现",
    action: "确认配置来源与授权，不将其单独视为秘密",
  },
  {
    id: "public-ssh-key",
    re: /\bssh-(?:ed25519|rsa|dss)\s+AAAA[A-Za-z0-9+/=]{20,}/g,
    risk: "公钥属于公开信息，但需确认部署主机信息是否允许公开",
    action: "由负责人确认部署信息是否保留",
  },
];

const WORKFLOW_RULES = [
  {
    id: "workflow-secrets",
    re: /\bsecrets\s*\./g,
    risk: "公开 CI 引用了仓库 Secret",
    action: "公开 CI 不得接触私密凭据",
  },
  {
    id: "workflow-pull-request-target",
    re: /\bpull_request_target\b/g,
    risk: "不可信 PR 可触发高权限工作流",
    action: "改用 pull_request 与只读权限",
  },
  {
    id: "workflow-write-token",
    re: /\b(?:contents|packages|id-token|actions|checks|deployments|security-events|statuses)\s*:\s*write\b/g,
    risk: "公开 CI 申请了写权限",
    action: "改为最小只读权限",
  },
  {
    id: "workflow-ssh",
    re: /\b(?:ssh-\w+|known_hosts|appleboy|arg-upload|scp|rsync)\b/g,
    risk: "公开 CI 包含部署或 SSH 步骤",
    action: "生产发布移入受控私有流程",
  },
];

const FORBIDDEN_PATHS = [
  [/(^|\/)\.env(?:\.|$)/i, "forbidden-env"],
  [/(^|\/)(?:site-config|release-config)\.json$/i, "forbidden-release-config"],
  [/(^|\/)project\.private\.config\.json$/i, "forbidden-user-config"],
  [
    /\.(?:pem|key|p12|pfx|crt|cer|der|db|sqlite3?|log|bak|backup|swp|swo|secret)$/i,
    "forbidden-secret-file",
  ],
  [
    /(^|\/)(?:id_rsa|id_ed25519|known_hosts|\.npmrc|\.netrc|\.pypirc|credentials(?:\.json)?|upload-key[^/]*|deploy-key[^/]*)$/i,
    "forbidden-credential-file",
  ],
  [
    /(^|\/)(?:secrets?|credentials?|backups?|logs?|runtime|uploads?|\.task-records|\.codex-attachments|docs\/generated|references)(\/|$)/i,
    "forbidden-path",
  ],
];

const TEXT_EXTENSIONS = new Set([
  ".c",
  ".cc",
  ".cfg",
  ".conf",
  ".cpp",
  ".cs",
  ".css",
  ".csv",
  ".env",
  ".example",
  ".go",
  ".gql",
  ".graphql",
  ".h",
  ".hpp",
  ".htm",
  ".html",
  ".ini",
  ".java",
  ".js",
  ".json",
  ".json5",
  ".jsonc",
  ".jsx",
  ".kt",
  ".less",
  ".lock",
  ".md",
  ".mjs",
  ".mts",
  ".php",
  ".properties",
  ".py",
  ".rb",
  ".rs",
  ".sass",
  ".scss",
  ".sh",
  ".sql",
  ".svelte",
  ".svg",
  ".swift",
  ".toml",
  ".ts",
  ".tsx",
  ".txt",
  ".vue",
  ".wxml",
  ".wxss",
  ".xml",
  ".yaml",
  ".yml",
]);

const IMAGE_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".bmp",
  ".ico",
  ".tif",
  ".tiff",
  ".avif",
  ".heic",
]);
const OFFICE_EXTENSIONS = new Set([
  ".docx",
  ".xlsx",
  ".pptx",
  ".odt",
  ".ods",
  ".odp",
]);
const ARCHIVE_EXTENSIONS = new Set([
  ".zip",
  ".jar",
  ".war",
  ".tar",
  ".tgz",
  ".gz",
  ".bz2",
  ".xz",
  ".7z",
  ".rar",
  ".asar",
]);
const VIDEO_EXTENSIONS = new Set([
  ".mp4",
  ".webm",
  ".mov",
  ".m4v",
  ".mkv",
  ".avi",
]);

function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

function rulePath(path) {
  const isHistory = path.startsWith("history:");
  let normalized = path.replaceAll("\\", "/");
  normalized = normalized.replace(
    /^(?:head|index|worktree|untracked|archive|history):/,
    "",
  );
  if (normalized.includes("!"))
    normalized = normalized.split("!").slice(1).join("/");
  if (isHistory) normalized = normalized.replace(/@[0-9a-f]{12}$/, "");
  return normalized;
}

function isAllowedEnvExample(path) {
  return /(^|\/)\.env(?:\.[^/]*)?\.example$/i.test(path);
}

function forbiddenPathRule(path) {
  const normalized = rulePath(path);
  if (isAllowedEnvExample(normalized)) return null;
  const inVendor = /(^|\/)node_modules(\/|$)/.test(normalized);
  for (const [pattern, rule] of FORBIDDEN_PATHS) {
    if (inVendor && rule === "forbidden-path") continue;
    if (pattern.test(normalized)) return rule;
  }
  return null;
}

function executableRuleSource(rule) {
  const flags = rule.re.flags.includes("g")
    ? rule.re.flags
    : rule.re.flags + "g";
  return new RegExp(rule.re.source, flags);
}

function printableDecoded(text) {
  if (text.length < 6) return false;
  let control = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 0xfffd) return false;
    if (code < 32 && code !== 9 && code !== 10 && code !== 13) control += 1;
  }
  return control / text.length < 0.05;
}

function decodeBase64Token(token) {
  if (token.length % 4 === 1) return "";
  try {
    const normalized = token.replaceAll("-", "+").replaceAll("_", "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
    return Buffer.from(padded, "base64").toString("utf8");
  } catch {
    return "";
  }
}

function decodeHexToken(token) {
  if (token.length % 2 !== 0) return "";
  try {
    return Buffer.from(token, "hex").toString("utf8");
  } catch {
    return "";
  }
}

function computeLine(text, index) {
  let line = 1;
  const end = Math.min(index, text.length);
  for (let cursor = 0; cursor < end; cursor += 1) {
    if (text.charCodeAt(cursor) === 10) line += 1;
  }
  return line;
}

function createContext(options) {
  return {
    ...options,
    deadline:
      options.timeoutMs === undefined
        ? Infinity
        : options.timeoutMs <= 0
          ? Date.now() - 1
          : Date.now() + options.timeoutMs,
    findings: [],
    reviewNotes: [],
    seenFindings: new Set(),
    seenReview: new Set(),
    summary: {
      candidates: 0,
      versionsScanned: 0,
      excluded: 0,
      failed: 0,
      blocking: 0,
      reviewNotes: 0,
      manualReviewed: 0,
      categories: {},
      untrackedIncluded: [],
      untrackedExcluded: [],
    },
    blobCache: new Map(),
    localRuleCount: 0,
  };
}

function checkDeadline(ctx) {
  if (Date.now() > ctx.deadline) throw new Error("scan-timeout");
}

function categoryOf(kind) {
  if (
    kind === "text" ||
    kind === "svg" ||
    kind === "sourcemap" ||
    kind === "workflow"
  )
    return "text";
  if (kind.startsWith("image")) return "image";
  if (kind === "pdf") return "pdf";
  if (kind === "office") return "office";
  if (kind === "archive") return "archive";
  if (kind === "video") return "video";
  if (kind === "binary") return "binary";
  return "other";
}

function countCategory(ctx, key, delta = 1) {
  ctx.summary.categories[key] = (ctx.summary.categories[key] ?? 0) + delta;
}

function addFinding(ctx, finding) {
  const severity = finding.severity ?? "block";
  const key = `${finding.path}|${finding.line}|${finding.rule}|${severity}`;
  const seen = severity === "review" ? ctx.seenReview : ctx.seenFindings;
  if (seen.has(key)) return;
  seen.add(key);
  const sanitized = {
    rule: finding.rule,
    path: finding.path,
    line: finding.line,
    risk: finding.risk ?? "",
    action: finding.action ?? "",
    severity,
  };
  if (finding.hash) sanitized.hash = finding.hash;
  if (finding.kind) sanitized.kind = finding.kind;
  if (severity === "review") {
    ctx.reviewNotes.push(sanitized);
    ctx.summary.reviewNotes += 1;
  } else {
    ctx.findings.push(sanitized);
    ctx.summary.blocking += 1;
    if (finding.failed) ctx.summary.failed += 1;
  }
}

// Only a filing already present at this exact base path can be inherited.
// Current files, new values, full history and other rules always retain their severity.
function inheritedFiling(ctx, path, value) {
  if (
    !ctx.since ||
    !path.startsWith("history:") ||
    !/@[a-f0-9]{12}$/.test(path) ||
    path.includes("!")
  )
    return false;
  const file = rulePath(path);
  const before = git(ctx.root, ["cat-file", "blob", ctx.since + ":" + file], {
    optional: true,
  });
  return before?.match(new RegExp(ICP, "g"))?.includes(value) ?? false;
}

function scanTextRules(text, path, ctx, variant = "") {
  checkDeadline(ctx);
  const isWorkflow = /^\.github\/workflows\/[^/]+\.ya?ml$/.test(rulePath(path));
  const rules = [
    ...GENERIC_RULES,
    ...ctx.localRules,
    ...(isWorkflow ? WORKFLOW_RULES : []),
  ];
  for (const rule of rules) {
    if (variant === "normalized" && rule.id === "auth-url") continue;
    const re = executableRuleSource(rule);
    let count = 0;
    let match;
    while ((match = re.exec(text)) !== null) {
      count += 1;
      if (count > 1000) break;
      if (match[0].length === 0) re.lastIndex += 1;
      addFinding(ctx, {
        rule: rule.id,
        severity:
          rule.id === "icp-filing" && inheritedFiling(ctx, path, match[0])
            ? "review"
            : "block",
        path,
        line: variant ? 1 : computeLine(text, match.index),
        risk: rule.risk ?? "命中私有本地规则",
        action: rule.action ?? "按维护者本地规则处置",
      });
    }
  }
  for (const rule of REVIEW_RULES) {
    const re = executableRuleSource(rule);
    let count = 0;
    let match;
    while ((match = re.exec(text)) !== null) {
      count += 1;
      if (count > 100) break;
      if (match[0].length === 0) re.lastIndex += 1;
      addFinding(ctx, {
        rule: rule.id,
        path,
        line: variant ? 1 : computeLine(text, match.index),
        risk: rule.risk,
        action: rule.action,
        severity: "review",
      });
    }
  }
}

function decodeVariants(text) {
  const variants = new Set();
  const compact = text.replace(/\s+/g, "");
  if (compact !== text) variants.add(compact);
  const unicode = text
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    )
    .replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
  if (unicode !== text) variants.add(unicode);
  if (/%[0-9a-fA-F]{2}/.test(text)) {
    try {
      const decoded = decodeURIComponent(text);
      if (decoded !== text) variants.add(decoded);
    } catch {
      /* Malformed percent escapes are still scanned in raw form. */
    }
  }
  return [...variants];
}

function scanEncodedTokens(text, path, ctx, depth, budget) {
  if (depth >= 1) return;
  const tokens = text.match(/[A-Za-z0-9+/_-]{16,}={0,2}/g) ?? [];
  let decodedBytes = 0;
  let seenTokens = 0;
  for (const token of tokens) {
    if (seenTokens++ > 4000) break;
    if (decodedBytes >= LIMITS.decodedBytes) break;
    if (token.length > 65536) continue;
    const decoded = decodeBase64Token(token);
    if (!decoded || !printableDecoded(decoded)) continue;
    decodedBytes += decoded.length;
    budget.bytes += decoded.length;
    if (budget.bytes > LIMITS.decodedBytes) break;
    scanTextRules(decoded, path, ctx, "encoded", depth + 1);
    for (const variant of decodeVariants(decoded))
      scanTextRules(variant, path, ctx, "encoded", depth + 1);
  }
  const hexTokens = text.match(/(?:[0-9a-fA-F]{2}){8,}/g) ?? [];
  let seenHex = 0;
  for (const token of hexTokens) {
    if (seenHex++ > 2000) break;
    if (token.length > 65536) continue;
    const decoded = decodeHexToken(token);
    if (!decoded || !printableDecoded(decoded)) continue;
    scanTextRules(decoded, path, ctx, "encoded", depth + 1);
  }
}

function scanText(text, path, ctx, depth = 0, budget = { bytes: 0 }) {
  scanTextRules(text, path, ctx);
  if (depth >= 2) return;
  for (const variant of decodeVariants(text)) {
    budget.bytes += variant.length;
    if (budget.bytes > LIMITS.decodedBytes) break;
    scanTextRules(variant, path, ctx, "normalized", depth + 1);
  }
  scanEncodedTokens(text, path, ctx, depth, budget);
}

function looksLikeTarHeader(buffer) {
  if (buffer.length < 512) return false;
  if (buffer.subarray(257, 262).toString("latin1") !== "ustar") return false;
  const field = buffer
    .subarray(148, 156)
    .toString("ascii")
    .replace(/\0.*$/s, "")
    .trim();
  if (!/^[0-7]+$/.test(field)) return false;
  const expected = Number.parseInt(field, 8);
  let sum = 0;
  for (let index = 0; index < 512; index += 1)
    sum += index >= 148 && index < 156 ? 32 : buffer[index];
  return sum === expected;
}

function classifyKind(path, buffer) {
  const lower = path.toLowerCase();
  const ext = extname(lower);
  const base = basename(lower);
  if (
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    return "image:png";
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8)
    return "image:jpeg";
  if (buffer.length >= 6 && buffer.subarray(0, 4).toString("latin1") === "GIF8")
    return "image:gif";
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString("latin1") === "RIFF" &&
    buffer.subarray(8, 12).toString("latin1") === "WEBP"
  )
    return "image:webp";
  if (
    buffer.length >= 5 &&
    buffer.subarray(0, 5).toString("latin1") === "%PDF-"
  )
    return "pdf";
  if (
    buffer.length >= 4 &&
    buffer.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))
  ) {
    if (OFFICE_EXTENSIONS.has(ext) || base.includes("office")) return "office";
    return "archive:zip";
  }
  if (buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b)
    return "archive:gzip";
  if (ext === ".tar" || looksLikeTarHeader(buffer)) return "archive:tar";
  if (
    (ext === ".mp4" || ext === ".m4v" || ext === ".mov") &&
    buffer.length >= 12 &&
    buffer.subarray(4, 8).toString("latin1") === "ftyp"
  )
    return "video";
  if (
    buffer.length >= 4 &&
    buffer.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
  )
    return "video";
  if (VIDEO_EXTENSIONS.has(ext)) return "video";
  if (OFFICE_EXTENSIONS.has(ext)) return "office";
  if (IMAGE_EXTENSIONS.has(ext)) return "image:other";
  if (archivesExt(ext)) return "archive:other";
  if (ext === ".map") return "sourcemap";
  if (ext === ".svg") return "svg";
  if (ext === ".asar") return "binary";
  if (TEXT_EXTENSIONS.has(ext) || base.endsWith(".env.example") || !ext) {
    if (!looksBinary(buffer)) return "text";
  }
  if (!looksBinary(buffer)) return "text";
  return "binary";
}

function archivesExt(ext) {
  return ARCHIVE_EXTENSIONS.has(ext);
}

function looksBinary(buffer) {
  const sample = buffer.subarray(0, Math.min(buffer.length, 8192));
  if (sample.includes(0)) return true;
  return false;
}

function scanUtf16(buffer, path, ctx, depth, budget) {
  if (!buffer.includes(0)) return;
  const decoded = buffer.toString("utf16le");
  if (printableDecoded(decoded.slice(0, 4096)))
    scanText(decoded, path, ctx, depth, budget);
}

function scanPngMetadata(buffer, path, ctx) {
  if (buffer.length < 12) return;
  let offset = 8;
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    if (length > LIMITS.fileBytes || offset + 12 + length > buffer.length)
      break;
    const type = buffer.subarray(offset + 4, offset + 8).toString("latin1");
    const body = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === "tEXt" || type === "iTXt") {
      scanText(body.toString("utf8"), `${path}#png-metadata`, ctx);
    } else if (type === "zTXt") {
      const zero = body.indexOf(0);
      if (zero >= 0 && zero + 2 < body.length) {
        try {
          const inflated = inflateSync(body.subarray(zero + 2), {
            maxOutputLength: LIMITS.decodedBytes,
          });
          scanText(inflated.toString("utf8"), `${path}#png-metadata`, ctx);
        } catch {
          addFinding(ctx, {
            rule: "image-metadata-unreadable",
            path,
            line: 1,
            risk: "PNG 压缩元数据无法安全解析",
            action: "人工复核对象后移除或登记",
            failed: true,
          });
        }
      }
    } else if (type === "eXIf") {
      scanText(body.toString("latin1"), `${path}#png-exif`, ctx);
    }
    offset += 12 + length;
  }
}

function printableStrings(buffer, minimum = 6) {
  return (buffer.toString("latin1").match(/[ -~]{4,}/g) ?? [])
    .filter((value) => value.length >= minimum)
    .join("\n");
}

function scanJpegMetadata(buffer, path, ctx) {
  let offset = 2;
  while (offset + 4 <= buffer.length) {
    if (buffer[offset] !== 0xff) break;
    const marker = buffer[offset + 1];
    if (marker === 0xd8 || marker === 0xd9) {
      offset += 2;
      continue;
    }
    const length = buffer.readUInt16BE(offset + 2);
    if (length < 2 || offset + 2 + length > buffer.length) break;
    const segment = buffer.subarray(offset + 4, offset + 2 + length);
    if (
      marker === 0xe1 ||
      marker === 0xe2 ||
      marker === 0xed ||
      marker === 0xfe
    ) {
      scanText(printableStrings(segment), `${path}#jpeg-metadata`, ctx);
    }
    offset += 2 + length;
  }
}

function scanPdf(buffer, path, ctx) {
  const raw = buffer.toString("latin1");
  scanText(raw, path, ctx);
  const metadata = [];
  for (const key of [
    "/Author",
    "/Creator",
    "/Producer",
    "/Title",
    "/Subject",
    "/Keywords",
  ]) {
    let index = raw.indexOf(key);
    while (index >= 0) {
      metadata.push(raw.slice(index, index + 300));
      index = raw.indexOf(key, index + key.length);
    }
  }
  if (metadata.length > 0)
    scanText(metadata.join("\n"), `${path}#pdf-metadata`, ctx);
  let offset = 0;
  let streams = 0;
  let expanded = 0;
  while (streams < LIMITS.pdfStreams) {
    const start = raw.indexOf("stream", offset);
    if (start < 0) break;
    let dataStart = start + 6;
    if (raw[dataStart] === "\r" && raw[dataStart + 1] === "\n") dataStart += 2;
    else if (raw[dataStart] === "\n") dataStart += 1;
    const end = raw.indexOf("endstream", dataStart);
    if (end < 0) break;
    const stream = buffer.subarray(dataStart, end);
    streams += 1;
    offset = end + 9;
    if (stream.length > LIMITS.pdfStreamBytes) continue;
    try {
      const inflated = inflateSync(stream, {
        maxOutputLength: LIMITS.pdfStreamBytes,
      });
      expanded += inflated.length;
      if (expanded > LIMITS.archiveBytes) {
        addFinding(ctx, {
          rule: "pdf-limit",
          path,
          line: 1,
          risk: "PDF 解压内容超过扫描上限",
          action: "人工审核该文件或拆分后重试",
          failed: true,
        });
        break;
      }
      scanText(inflated.toString("utf8"), `${path}#pdf-stream`, ctx);
    } catch {
      /* Uncompressed or non-Flate stream: raw bytes were already scanned. */
    }
  }
}

function validateArchivePath(name) {
  if (
    !name ||
    name.includes("\0") ||
    name.startsWith("/") ||
    name.startsWith("\\") ||
    /^[A-Za-z]:/.test(name) ||
    name.includes("\\")
  )
    return false;
  const parts = name.split("/");
  if (parts.some((part) => part === ".." || part === ".")) return false;
  if (parts[0] === ".git") return false;
  return true;
}

function inspectZip(buffer, path, ctx, depth, onEntry) {
  if (buffer.length < 22) throw new Error("invalid zip");
  let eocd = -1;
  const minimum = Math.max(0, buffer.length - 65557);
  for (let index = buffer.length - 22; index >= minimum; index -= 1) {
    if (buffer.readUInt32LE(index) === 0x06054b50) {
      eocd = index;
      break;
    }
  }
  if (eocd < 0) throw new Error("invalid zip");
  const totalEntries = buffer.readUInt16LE(eocd + 10);
  const centralSize = buffer.readUInt32LE(eocd + 12);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  if (
    totalEntries > LIMITS.archiveEntries ||
    centralOffset + centralSize > buffer.length
  )
    throw new Error("archive limit");
  let cursor = centralOffset;
  for (let index = 0; index < totalEntries; index += 1) {
    checkDeadline(ctx);
    if (
      cursor + 46 > buffer.length ||
      buffer.readUInt32LE(cursor) !== 0x02014b50
    )
      throw new Error("invalid zip central directory");
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const compressed = buffer.readUInt32LE(cursor + 20);
    const uncompressed = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const external = buffer.readUInt32LE(cursor + 38);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    if (cursor + 46 + nameLength > buffer.length)
      throw new Error("invalid zip entry");
    const name = buffer
      .subarray(cursor + 46, cursor + 46 + nameLength)
      .toString("utf8");
    cursor += 46 + nameLength + extraLength + commentLength;
    if (flags & 1) throw new Error("encrypted zip");
    if (((external >>> 16) & 0o170000) === 0o120000)
      throw new Error("archive symlink");
    if (name.endsWith("/")) continue;
    if (!validateArchivePath(name)) throw new Error("bad archive path");
    if (method !== 0 && method !== 8)
      throw new Error("unsupported zip compression");
    if (uncompressed > LIMITS.archiveFileBytes)
      throw new Error("archive entry too large");
    if (
      localOffset + 30 > buffer.length ||
      buffer.readUInt32LE(localOffset) !== 0x04034b50
    )
      throw new Error("invalid zip local header");
    const localName = buffer.readUInt16LE(localOffset + 26);
    const localExtra = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localName + localExtra;
    if (dataStart + compressed > buffer.length)
      throw new Error("invalid zip data");
    const compressedData = buffer.subarray(dataStart, dataStart + compressed);
    let data;
    if (method === 0) data = compressedData;
    else
      data = inflateRawSync(compressedData, {
        maxOutputLength: Math.min(LIMITS.archiveFileBytes, uncompressed + 1),
      });
    if (data.length > LIMITS.archiveFileBytes)
      throw new Error("archive entry too large");
    onEntry(name, data);
  }
}

function parseTarOctal(field) {
  const text = field.toString("ascii").replace(/\0.*$/s, "").trim();
  if (!text) return 0;
  if (!/^[0-7]+$/.test(text)) throw new Error("invalid tar size");
  const value = Number.parseInt(text, 8);
  if (!Number.isSafeInteger(value) || value < 0)
    throw new Error("invalid tar size");
  return value;
}

function validateArchiveLink(name, link, symlink) {
  if (
    !link ||
    link.includes("\0") ||
    link.startsWith("/") ||
    /^[A-Za-z]:/.test(link) ||
    link.includes("\\")
  )
    throw new Error("bad archive link");
  const parts = symlink ? name.split("/").slice(0, -1) : [];
  for (const part of link.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) throw new Error("bad archive link");
      parts.pop();
    } else parts.push(part);
  }
  if (parts.length === 0) throw new Error("bad archive link");
}

function inspectTar(buffer, path, ctx, depth, onEntry) {
  let cursor = 0;
  let longName = null;
  let paxPath = null;
  let longLink = null;
  let paxLink = null;
  let entries = 0;
  while (cursor + 512 <= buffer.length) {
    checkDeadline(ctx);
    const header = buffer.subarray(cursor, cursor + 512);
    if (header.every((byte) => byte === 0)) break;
    const name = header.subarray(0, 100).toString("utf8").replace(/\0.*$/s, "");
    const size = parseTarOctal(header.subarray(124, 136));
    const type = String.fromCharCode(header[156] || 48);
    const prefix = header
      .subarray(345, 500)
      .toString("utf8")
      .replace(/\0.*$/s, "");
    if (!Number.isSafeInteger(size) || size > LIMITS.archiveFileBytes)
      throw new Error("archive entry too large");
    const dataStart = cursor + 512;
    const dataEnd = dataStart + size;
    if (dataEnd > buffer.length) throw new Error("invalid tar data");
    const data = buffer.subarray(dataStart, dataEnd);
    cursor = dataStart + Math.ceil(size / 512) * 512;
    if (type === "g") continue;
    if (type === "L") {
      longName = data.toString("utf8").replace(/\0.*$/s, "");
      continue;
    }
    if (type === "K") {
      longLink = data.toString("utf8").replace(/\0.*$/s, "");
      continue;
    }
    if (type === "x" || type === "X") {
      const text = data.toString("utf8");
      const match = /(?:^|\n)\d+ path=([^\n]+)\n/.exec(text);
      if (match) paxPath = match[1];
      const linkMatch = /(?:^|\n)\d+ linkpath=([^\n]+)\n/.exec(text);
      if (linkMatch) paxLink = linkMatch[1];
      continue;
    }
    const fullName =
      longName ?? paxPath ?? (prefix ? `${prefix}/${name}` : name);
    if (type === "5") {
      longName = null;
      paxPath = null;
      continue;
    }
    if (type === "1" || type === "2") {
      const link =
        longLink ??
        paxLink ??
        header.subarray(157, 257).toString("utf8").replace(/\0.*$/s, "");
      validateArchiveLink(fullName, link, type === "2");
      longName = null;
      longLink = null;
      paxPath = null;
      paxLink = null;
      continue;
    }
    longName = null;
    longLink = null;
    paxPath = null;
    paxLink = null;
    if (type !== "0" && type !== "\0") throw new Error("unsupported tar entry");
    if (entries++ > LIMITS.archiveEntries) throw new Error("archive limit");
    if (!validateArchivePath(fullName)) throw new Error("bad archive path");
    onEntry(fullName, data);
  }
}

function scanArchiveBuffer(buffer, path, ctx, depth, onEntry) {
  if (depth > LIMITS.archiveDepth) {
    addFinding(ctx, {
      rule: "archive-depth",
      path,
      line: 1,
      risk: "嵌套压缩包超过安全解包深度",
      action: "人工拆分审核或移除",
      failed: true,
    });
    return;
  }
  const kind = classifyKind(path, buffer);
  let handled = false;
  try {
    if (kind === "archive:zip" || kind === "office") {
      inspectZip(buffer, path, ctx, depth, onEntry);
      handled = true;
    } else if (kind === "archive:tar") {
      inspectTar(buffer, path, ctx, depth, onEntry);
      handled = true;
    } else if (kind === "archive:gzip") {
      if (buffer.length > LIMITS.archiveFileBytes * 2)
        throw new Error("archive too large");
      const inflated = gunzipSync(buffer, {
        maxOutputLength: LIMITS.archiveBytes,
      });
      handled = true;
      const nestedName = path.replace(/\.(?:tgz|gz)$/i, "") || `${path}.tar`;
      if (looksLikeTarHeader(inflated) || /\.tar$/i.test(nestedName)) {
        inspectTar(inflated, path, ctx, depth + 1, onEntry);
      } else {
        scanBuffer(inflated, nestedName, ctx, {
          depth: depth + 1,
          entry: true,
        });
      }
    }
  } catch (error) {
    addFinding(ctx, {
      rule: "archive-invalid",
      path,
      line: 1,
      risk: `压缩包无法安全解析（${error instanceof Error ? error.name : "error"}）`,
      action: "人工检查路径、链接、加密或压缩格式",
      failed: true,
    });
    return;
  }
  if (!handled && kind !== "archive:gzip") {
    addFinding(ctx, {
      rule: "unsupported-archive",
      path,
      line: 1,
      risk: "压缩格式不受支持，无法自动核对内容",
      action: "人工解包审核或改为受支持格式",
      failed: true,
    });
  }
}

function requireManualReview(kind, hash, path, ctx) {
  const entry = ctx.manifest?.get(hash);
  if (
    entry &&
    entry.status === "reviewed" &&
    typeof entry.reason === "string" &&
    entry.reason.trim().length > 0 &&
    (!entry.kind || entry.kind === kind)
  ) {
    ctx.summary.manualReviewed += 1;
    return;
  }
  addFinding(ctx, {
    rule: "manual-review-required",
    path,
    line: 1,
    risk: `${kind} 类对象需要人工核对内容、元数据或画面`,
    action: "核对后在评审清单登记对象哈希、理由与 reviewed 状态",
    hash,
    kind,
    failed: true,
  });
}

function scanBuffer(buffer, path, ctx, options = {}) {
  checkDeadline(ctx);
  const depth = options.depth ?? 0;
  if (options.countVersion !== false) ctx.summary.versionsScanned += 1;
  if (buffer.length > LIMITS.fileBytes) {
    addFinding(ctx, {
      rule: "file-too-large",
      path,
      line: 1,
      risk: "文件超过自动扫描上限",
      action: "人工拆分审核",
      failed: true,
    });
    return;
  }
  const forbidden = forbiddenPathRule(path);
  if (forbidden) {
    addFinding(ctx, {
      rule: forbidden,
      path,
      line: 1,
      risk: "路径类型属于禁止发布的配置、密钥、数据或日志",
      action: "移出候选集合并检查历史",
    });
  }
  const hash = sha256(buffer);
  const kind = classifyKind(path, buffer);
  const category = categoryOf(kind);
  countCategory(ctx, category);
  if (kind === "text" || kind === "svg" || kind === "sourcemap") {
    const text = buffer.toString("utf8").replace(/^\uFEFF/, "");
    scanText(text, path, ctx, depth);
    scanUtf16(buffer, path, ctx, depth, { bytes: 0 });
    if (kind === "sourcemap") {
      try {
        const map = JSON.parse(text);
        if (Array.isArray(map.sources)) {
          for (const source of map.sources) {
            if (typeof source === "string")
              scanTextRules(source, `${path}#sources`, ctx);
          }
        }
        if (Array.isArray(map.sourcesContent)) {
          for (const content of map.sourcesContent) {
            if (typeof content === "string")
              scanText(content, `${path}#sourcesContent`, ctx, depth + 1);
          }
        }
      } catch {
        addFinding(ctx, {
          rule: "sourcemap-invalid",
          path,
          line: 1,
          risk: "source map 无法解析，内容可能未完全覆盖",
          action: "人工检查或重新生成",
          failed: true,
        });
      }
    }
    return;
  }
  if (kind.startsWith("image:")) {
    const rawText = printableStrings(buffer);
    if (rawText) scanText(rawText, path, ctx, depth);
    if (kind === "image:png") scanPngMetadata(buffer, path, ctx);
    if (kind === "image:jpeg") scanJpegMetadata(buffer, path, ctx);
    if (kind !== "image:other") requireManualReview(category, hash, path, ctx);
    return;
  }
  if (kind === "pdf") {
    scanPdf(buffer, path, ctx);
    requireManualReview(kind, hash, path, ctx);
    return;
  }
  if (kind === "office") {
    try {
      let entries = 0;
      let total = 0;
      inspectZip(buffer, path, ctx, depth, (name, data) => {
        entries += 1;
        total += data.length;
        if (entries > LIMITS.archiveEntries || total > LIMITS.archiveBytes)
          throw new Error("archive limit");
        scanBuffer(data, `${path}!${name}`, ctx, {
          depth: depth + 1,
          entry: true,
          countVersion: false,
        });
      });
    } catch (error) {
      addFinding(ctx, {
        rule: "office-invalid",
        path,
        line: 1,
        risk: `Office 文档无法安全解析（${error instanceof Error ? error.name : "error"}）`,
        action: "人工复核文档及元数据",
        failed: true,
      });
    }
    requireManualReview(kind, hash, path, ctx);
    return;
  }
  if (kind.startsWith("archive:")) {
    let entries = 0;
    let totalBytes = 0;
    scanArchiveBuffer(buffer, path, ctx, depth, (name, data) => {
      entries += 1;
      totalBytes += data.length;
      if (entries > LIMITS.archiveEntries || totalBytes > LIMITS.archiveBytes) {
        throw new Error("archive limit");
      }
      scanBuffer(data, `${path}!${name}`, ctx, {
        depth: depth + 1,
        entry: true,
        countVersion: false,
      });
    });
    return;
  }
  if (kind === "video") {
    const strings = printableStrings(buffer);
    if (strings) scanText(strings, path, ctx, depth);
    requireManualReview(kind, hash, path, ctx);
    return;
  }
  const raw = buffer.toString("latin1");
  scanText(raw, path, ctx, depth);
  scanUtf16(buffer, path, ctx, depth, { bytes: 0 });
  requireManualReview("binary", hash, path, ctx);
}

function walkDirectory(root, sourceOnly) {
  const out = [];
  const skipped = [];
  const visit = (dir, rel) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (
        entry.name === ".git" ||
        entry.name === ".hg" ||
        (sourceOnly && entry.isDirectory() && entry.name === "node_modules")
      ) {
        skipped.push(rel ? `${rel}/${entry.name}` : entry.name);
        continue;
      }
      const full = join(dir, entry.name);
      const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink())
        out.push({ path: nextRel, full, symlink: true });
      else if (entry.isDirectory()) visit(full, nextRel);
      else if (entry.isFile()) out.push({ path: nextRel, full });
    }
  };
  visit(root, "");
  return { files: out, skipped };
}

function scanFootprint(root, ctx, labelPrefix = "") {
  const realRoot = realpathSync(root);
  const { files, skipped } = walkDirectory(
    realRoot,
    !labelPrefix && ctx.mode === "repo",
  );
  ctx.summary.excluded += skipped.length;
  ctx.summary.untrackedExcluded.push(...skipped);
  ctx.summary.candidates = files.length;
  for (const file of files) {
    checkDeadline(ctx);
    const path = `${labelPrefix}${file.path}`;
    let buffer;
    try {
      if (file.symlink) {
        addFinding(ctx, {
          rule: "symlink-in-release",
          path,
          line: 1,
          risk: "发布候选包含符号链接",
          action: "改用普通文件并核对目标",
        });
        continue;
      }
      const stat = statSync(file.full);
      if (!stat.isFile()) continue;
      buffer = readFileSync(file.full);
    } catch (error) {
      addFinding(ctx, {
        rule: "scan-error",
        path,
        line: 0,
        risk: `无法读取文件（${error instanceof Error ? error.name : "error"}）`,
        action: "修复权限或路径后重试",
        failed: true,
      });
      continue;
    }
    scanBuffer(buffer, path, ctx);
  }
}

function git(root, args, options = {}) {
  const result = spawnSync("git", ["-C", root, ...args], {
    encoding: options.encoding ?? "utf8",
    maxBuffer: options.maxBuffer ?? 512 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (result.status !== 0) {
    if (options.optional && !result.error) return null;
    throw new Error("git-read-failed");
  }
  return result.stdout;
}

function gitTopLevel(root) {
  const top = git(root, ["rev-parse", "--show-toplevel"], { optional: true });
  if (!top) return null;
  try {
    return realpathSync(top.trim());
  } catch {
    return null;
  }
}

function gitBlob(root, spec, ctx) {
  if (ctx.blobCache.has(spec)) return ctx.blobCache.get(spec);
  const result = spawnSync("git", ["-C", root, "cat-file", "blob", spec], {
    maxBuffer: LIMITS.fileBytes + 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (result.status !== 0) {
    throw new Error("git-blob-unreadable");
  }
  ctx.blobCache.set(spec, result.stdout);
  return result.stdout;
}

function parseNulList(output) {
  return (output ?? "").split("\0").filter(Boolean);
}

function scanHistory(root, ctx) {
  if (git(root, ["rev-parse", "--is-shallow-repository"]).trim() !== "false")
    throw new Error("history-shallow");
  const revisions = ctx.since ? ctx.since + "..HEAD" : "--all";
  const objects = git(root, ["rev-list", "--objects", revisions]);
  if (!objects.trim() && !ctx.since) throw new Error("history-empty");
  const blobs = new Map();
  for (const line of objects.split("\n")) {
    const match = /^([0-9a-f]{40,64})(?: (.+))?$/.exec(line.trim());
    if (!match || !match[2]) continue;
    const [, sha, path] = match;
    if (!blobs.has(sha)) blobs.set(sha, path);
  }
  for (const [sha, path] of blobs) {
    checkDeadline(ctx);
    const result = spawnSync("git", ["-C", root, "cat-file", "-t", sha], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    if (result.status !== 0) throw new Error("history-object-unreadable");
    if (result.stdout.trim() !== "blob") continue;
    const buffer = gitBlob(root, sha, ctx);
    if (!buffer) continue;
    scanBuffer(buffer, `history:${path}@${sha.slice(0, 12)}`, ctx, {
      countVersion: true,
    });
  }
  const commits = git(root, [
    "log",
    revisions,
    "--format=%H%x00%B%x00%an <%ae>%x00%cn <%ce>%x00",
  ]);
  if (commits) {
    let index = 0;
    const parts = commits.split("\0");
    while (index + 3 < parts.length) {
      const sha = parts[index++]?.trim();
      const message = parts[index++] ?? "";
      const author = parts[index++] ?? "";
      const committer = parts[index++] ?? "";
      if (!sha) break;
      if (
        /(?:^|[^0-9])1[3-9]\d{9}@/.test([message, author, committer].join("\n"))
      ) {
        addFinding(ctx, {
          rule: "phone-email",
          path: "history:commit:" + sha.slice(0, 12),
          line: 1,
          risk: "提交信息含手机号格式邮箱",
          action: "请改用隐私邮箱",
        });
      }
      scanText(
        `${message}\n${author}\n${committer}`,
        `history:commit:${sha.slice(0, 12)}`,
        ctx,
      );
    }
  }
  if (ctx.since) return;
  const tags = git(root, [
    "for-each-ref",
    "refs/tags",
    "--format=%(refname)%00%(objectname)%00%(contents)",
  ]);
  if (tags) {
    for (const line of tags.split("\n")) {
      if (!line) continue;
      const [ref, sha, contents] = line.split("\0");
      scanText(
        contents ?? "",
        `history:tag:${ref}:${(sha ?? "").slice(0, 12)}`,
        ctx,
      );
    }
  }
}

function scanRepo(root, ctx) {
  const realRoot = realpathSync(root);
  const packagePath = join(realRoot, "package.json");
  if (existsSync(packagePath) && !lstatSync(packagePath).isSymbolicLink()) {
    try {
      const pkg = JSON.parse(readFileSync(packagePath, "utf8"));
      if (pkg.private !== true) {
        addFinding(ctx, {
          rule: "package-not-private",
          path: "package.json",
          line: 1,
          risk: "根包未标记 private，存在误发布风险",
          action: "保持 private 直至授权完成",
        });
      }
    } catch {
      addFinding(ctx, {
        rule: "package-json-invalid",
        path: "package.json",
        line: 1,
        risk: "package.json 无法解析",
        action: "修复后重试",
        failed: true,
      });
    }
  }
  const top = gitTopLevel(realRoot);
  if (!top || top !== realRoot) {
    if (ctx.history || existsSync(join(realRoot, ".git")))
      throw new Error("repository-unreadable");
    scanFootprint(realRoot, ctx);
    return;
  }

  const rejectLink = (path) =>
    addFinding(ctx, {
      rule: "symlink-in-release",
      path,
      line: 1,
      risk: "发布候选包含符号链接",
      action: "核对目标并改用普通文件",
      failed: true,
    });
  const scannedVersions = new Set();
  const readAndScan = (spec, label, hash, options = {}) => {
    checkDeadline(ctx);
    const key = `${label}|${hash}`;
    if (scannedVersions.has(key)) return;
    const buffer = gitBlob(realRoot, spec, ctx);
    if (!buffer) return;
    scannedVersions.add(key);
    scanBuffer(buffer, label, ctx, options);
  };

  const headOutput = git(realRoot, ["rev-parse", "--verify", "HEAD"], {
    optional: true,
  })
    ? git(realRoot, ["ls-tree", "-r", "-z", "HEAD"])
    : "";
  const headBlobs = new Map();
  for (const entry of parseNulList(headOutput)) {
    const tab = entry.indexOf("\t");
    if (tab < 0) continue;
    const [mode, type, sha] = entry.slice(0, tab).split(" ");
    const path = entry.slice(tab + 1);
    if (mode === "120000") rejectLink("head:" + path);
    if (type !== "blob") continue;
    headBlobs.set(path, sha);
    readAndScan(sha, `head:${path}`, sha);
  }

  const indexOutput = git(realRoot, ["ls-files", "-s", "-z"]) ?? "";
  const indexBlobs = new Map();
  for (const entry of parseNulList(indexOutput)) {
    const tab = entry.indexOf("\t");
    if (tab < 0) continue;
    const [mode, sha, stage] = entry.slice(0, tab).split(" ");
    const path = entry.slice(tab + 1);
    if (mode === "120000") rejectLink("index:" + path);
    if (stage !== "0") throw new Error("index-unmerged");
    indexBlobs.set(path, sha);
    if (headBlobs.get(path) !== sha) readAndScan(sha, `index:${path}`, sha);
  }

  for (const [path, sha] of indexBlobs) {
    const full = join(realRoot, path);
    let stat;
    try {
      if (realpathSync(join(full, "..")) !== join(full, "..")) {
        rejectLink("worktree:" + path);
        continue;
      }
      stat = lstatSync(full);
    } catch (error) {
      if (error.code !== "ENOENT")
        throw new Error("worktree-unreadable", { cause: error });
      continue;
    }
    let buffer;

    try {
      if (stat.isSymbolicLink()) {
        rejectLink("worktree:" + path);
        continue;
      } else if (stat.isFile()) {
        buffer = readFileSync(full);
      } else {
        continue;
      }
    } catch (error) {
      addFinding(ctx, {
        rule: "scan-error",
        path: `worktree:${path}`,
        line: 0,
        risk: `无法读取工作树文件（${error instanceof Error ? error.name : "error"}）`,
        action: "修复权限后重试",
        failed: true,
      });
      continue;
    }
    const hash = sha256(buffer);
    if (hash === sha || hash === headBlobs.get(path)) continue;
    scannedVersions.add(`worktree:${path}|${hash}`);
    scanBuffer(buffer, `worktree:${path}`, ctx);
  }

  const untracked = parseNulList(
    git(realRoot, ["ls-files", "--others", "--exclude-standard", "-z"]) ?? "",
  );
  const ignored = parseNulList(
    git(realRoot, [
      "ls-files",
      "--others",
      "--ignored",
      "--exclude-standard",
      "--directory",
      "-z",
    ]) ?? "",
  );
  ctx.summary.candidates = new Set([
    ...headBlobs.keys(),
    ...indexBlobs.keys(),
    ...untracked,
  ]).size;
  ctx.summary.untrackedIncluded = untracked;
  ctx.summary.untrackedExcluded = ignored;
  ctx.summary.excluded = ignored.length;

  for (const path of untracked) {
    checkDeadline(ctx);
    const full = join(realRoot, path);
    try {
      const stat = lstatSync(full);
      if (stat.isSymbolicLink()) {
        addFinding(ctx, {
          rule: "symlink-in-release",
          path: `untracked:${path}`,
          line: 1,
          risk: "未跟踪文件是符号链接",
          action: "改为普通文件并核对目标",
        });
        continue;
      }
      if (!stat.isFile()) continue;
      scanBuffer(readFileSync(full), `untracked:${path}`, ctx);
    } catch (error) {
      addFinding(ctx, {
        rule: "scan-error",
        path: `untracked:${path}`,
        line: 0,
        risk: `无法读取未跟踪文件（${error instanceof Error ? error.name : "error"}）`,
        action: "修复权限后重试",
        failed: true,
      });
    }
  }

  if (ctx.history) scanHistory(realRoot, ctx);
}

function scanGitArchive(root, ctx) {
  const realRoot = realpathSync(root);
  const result = spawnSync(
    "git",
    ["-C", realRoot, "archive", "--format=tar", "HEAD"],
    {
      maxBuffer: Math.max(LIMITS.fileBytes, 512 * 1024 * 1024),
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
  if (result.status !== 0) throw new Error("git-archive-failed");
  scanBuffer(result.stdout, "git-archive:HEAD.tar", ctx);
}

function loadLocalRules(path, required, root) {
  if (!path) {
    if (required) throw new Error("local-rules-missing");
    return [];
  }
  if (!existsSync(path)) throw new Error("local-rules-missing");
  const realRoot = root && existsSync(root) ? realpathSync(root) : null;
  if (lstatSync(path).isSymbolicLink())
    throw new Error("local-rules-not-regular");
  const realPath = realpathSync(path);
  if (
    realRoot &&
    (realPath === realRoot || realPath.startsWith(realRoot + sep))
  )
    throw new Error("local-rules-inside-repository");
  let stat;
  try {
    stat = lstatSync(realPath);
  } catch {
    throw new Error("local-rules-missing");
  }
  if (!stat.isFile() || stat.isSymbolicLink())
    throw new Error("local-rules-not-regular");
  if ((stat.mode & 0o077) !== 0)
    throw new Error("local-rules-permissions-too-open");
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(realPath, "utf8"));
  } catch {
    throw new Error("local-rules-invalid-json");
  }
  if (
    !parsed ||
    parsed.version !== 1 ||
    !Array.isArray(parsed.rules) ||
    parsed.rules.length === 0 ||
    parsed.rules.length > 200
  )
    throw new Error("local-rules-invalid-schema");
  const rules = [];
  for (const item of parsed.rules) {
    if (
      !item ||
      typeof item.id !== "string" ||
      !/^[a-z][a-z0-9_-]{1,48}$/i.test(item.id) ||
      typeof item.pattern !== "string" ||
      item.pattern.length === 0 ||
      item.pattern.length > 500
    )
      throw new Error("local-rules-invalid-rule");
    const flags = typeof item.flags === "string" ? item.flags : "";
    if (/[^gimsuy]/.test(flags)) throw new Error("local-rules-invalid-flags");
    try {
      rules.push({
        id: `local:${item.id}`,
        re: new RegExp(item.pattern, flags.includes("g") ? flags : flags + "g"),
      });
    } catch {
      throw new Error("local-rules-invalid-pattern");
    }
  }
  return rules;
}

function loadManifest(path, root) {
  const manifest = new Map();
  if (!path) {
    const fallback = root ? join(root, ".github/privacy-review.json") : null;
    if (!fallback || !existsSync(fallback)) return manifest;
    path = fallback;
  }
  if (!existsSync(path)) throw new Error("review-manifest-missing");
  if (lstatSync(path).isSymbolicLink())
    throw new Error("review-manifest-symlink");
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error("review-manifest-invalid");
  }
  if (
    !parsed ||
    parsed.version !== 1 ||
    !parsed.items ||
    typeof parsed.items !== "object"
  )
    throw new Error("review-manifest-invalid");
  for (const [hash, entry] of Object.entries(parsed.items)) {
    if (!/^[0-9a-f]{64}$/.test(hash) || !entry || typeof entry !== "object")
      throw new Error("review-manifest-invalid-entry");
    manifest.set(hash, entry);
  }
  return manifest;
}

function parseArgs(argv) {
  const options = {
    mode: "repo",
    root: process.cwd(),
    history: false,
    localRules: null,
    requireLocalRules: false,
    manifest: null,
    json: false,
    timeoutMs: undefined,
  };
  const args = [...argv];
  while (args.length > 0) {
    const arg = args.shift();
    if (arg === "--repo") {
      options.mode = "repo";
      const next = args[0];
      if (next !== undefined && !next.startsWith("--"))
        options.root = resolve(args.shift());
    } else if (arg === "--all") {
      options.mode = "all";
      const next = args.shift();
      options.root = resolve(next ?? ".");
    } else if (arg === "--archive") {
      options.mode = "archive";
      options.root = resolve(args.shift() ?? ".");
    } else if (arg === "--git-archive") {
      options.mode = "git-archive";
      const next = args[0];
      if (next !== undefined && !next.startsWith("--"))
        options.root = resolve(args.shift());
    } else if (arg === "--since") {
      options.since = args.shift();
      if (options.history || !/^[a-f0-9]{40}$/.test(options.since ?? ""))
        throw new Error("invalid-history-base");
      options.history = true;
    } else if (arg === "--history") {
      if (options.since) throw new Error("conflicting-history-options");
      options.history = true;
    } else if (arg === "--local-rules") {
      options.localRules = resolve(args.shift() ?? "");
    } else if (arg === "--require-local-rules") {
      options.requireLocalRules = true;
    } else if (arg === "--review-manifest") {
      options.manifest = resolve(args.shift() ?? "");
    } else if (arg === "--json") {
      options.json = true;
    } else if (arg === "--timeout-ms") {
      options.timeoutMs = Number.parseInt(args.shift() ?? "", 10);
      if (!Number.isFinite(options.timeoutMs))
        throw new Error("invalid-timeout");
    } else if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else {
      throw new Error("invalid-argument");
    }
  }
  return options;
}

function usage() {
  return [
    "usage: privacy-check.mjs [--repo [dir] | --all <dir> | --archive <file|dir> | --git-archive [dir]]",
    "       [--history | --since <base-sha>] [--local-rules <file>] [--require-local-rules]",
    "       [--review-manifest <file>] [--timeout-ms <n>] [--json]",
  ].join("\n");
}

function main(argv) {
  const options = parseArgs(argv);
  if (options.help) {
    process.stdout.write(usage() + "\n");
    return;
  }
  if (options.history && options.mode !== "repo")
    throw new Error("history-requires-repo");
  const ctx = createContext(options);
  const root =
    options.mode === "archive"
      ? options.root
      : existsSync(options.root)
        ? realpathSync(options.root)
        : options.root;
  if (options.mode !== "archive" && !existsSync(root))
    throw new Error("root-not-found");
  ctx.localRules = loadLocalRules(
    options.localRules ??
      (options.requireLocalRules
        ? (process.env.ARG_PRIVACY_LOCAL_RULES ?? null)
        : null),
    options.requireLocalRules,
    options.mode === "repo" || options.mode === "all" ? root : null,
  );
  ctx.localRuleCount = ctx.localRules.length;
  ctx.summary.localRules = ctx.localRuleCount;
  ctx.manifest = loadManifest(
    options.manifest,
    options.mode === "repo" ? root : null,
  );

  if (options.mode === "repo") scanRepo(root, ctx);
  else if (options.mode === "all") scanFootprint(root, ctx);
  else if (options.mode === "archive") {
    if (!existsSync(options.root)) throw new Error("archive-not-found");
    if (lstatSync(options.root).isSymbolicLink())
      throw new Error("archive-symlink");
    if (statSync(options.root).isDirectory())
      scanFootprint(options.root, ctx, "archive:");
    else {
      ctx.summary.candidates = 1;
      scanBuffer(
        readFileSync(options.root),
        `archive:${basename(options.root)}`,
        ctx,
      );
    }
  } else scanGitArchive(root, ctx);

  const output = {
    ok: ctx.findings.length === 0,
    summary: ctx.summary,
    findings: ctx.findings,
    reviewNotes: ctx.reviewNotes,
  };
  if (options.json) {
    process.stdout.write(JSON.stringify(output, null, 2) + "\n");
  } else {
    for (const item of ctx.findings) {
      process.stdout.write(
        `${item.path}:${item.line} [${item.rule}] ${item.risk}${item.action ? `；建议：${item.action}` : ""}\n`,
      );
    }
    for (const item of ctx.reviewNotes) {
      process.stdout.write(
        `review:${item.path}:${item.line} [${item.rule}] ${item.risk}${item.action ? `；建议：${item.action}` : ""}\n`,
      );
    }
    const categories = Object.entries(ctx.summary.categories)
      .filter(([, value]) => value > 0)
      .map(([key, value]) => `${key}=${value}`)
      .join(",");
    process.stdout.write(
      `privacy check ${output.ok ? "passed" : "failed"}: candidates=${ctx.summary.candidates} scanned=${ctx.summary.versionsScanned} excluded=${ctx.summary.excluded} failed=${ctx.summary.failed} findings=${ctx.summary.blocking} reviewNotes=${ctx.summary.reviewNotes} manualReviewed=${ctx.summary.manualReviewed} localRules=${ctx.localRuleCount}${categories ? ` categories=${categories}` : ""}\n`,
    );
    if (ctx.summary.untrackedIncluded.length > 0)
      process.stdout.write(
        `untracked-included (${ctx.summary.untrackedIncluded.length}): ${ctx.summary.untrackedIncluded.slice(0, 100).join(", ")}${ctx.summary.untrackedIncluded.length > 100 ? ", ..." : ""}\n`,
      );
    if (ctx.summary.untrackedExcluded.length > 0)
      process.stdout.write(
        `untracked-excluded (${ctx.summary.untrackedExcluded.length}): ${ctx.summary.untrackedExcluded.slice(0, 100).join(", ")}${ctx.summary.untrackedExcluded.length > 100 ? ", ..." : ""}\n`,
      );
  }
  if (ctx.findings.length > 0) process.exitCode = 1;
}

try {
  main(process.argv.slice(2));
} catch (error) {
  const message = error instanceof Error ? error.message : "error";
  if (!/^[a-z][a-z0-9-]*$/.test(message))
    process.stderr.write(`privacy check failed: unexpected scanner error\n`);
  else process.stderr.write(`privacy check failed: ${message}\n`);
  process.exit(1);
}
