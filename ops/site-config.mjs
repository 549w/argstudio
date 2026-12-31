#!/usr/bin/env node
import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
} from "node:fs";
import {
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const SITE_FILING_PATTERN =
  /(?:京|沪|津|渝|冀|豫|云|辽|黑|湘|皖|鲁|新|苏|浙|赣|鄂|桂|甘|晋|蒙|陕|吉|闽|贵|粤|青|藏|川|宁|琼)ICP备\d{4,12}号(?:-\d{1,4})?/g;

const SINGLE_FILING_PATTERN =
  /^(?:京|沪|津|渝|冀|豫|云|辽|黑|湘|皖|鲁|新|苏|浙|赣|鄂|桂|甘|晋|蒙|陕|吉|闽|贵|粤|青|藏|川|宁|琼)ICP备\d{4,12}号(?:-\d{1,4})?$/;

const MAX_ASSET_BYTES = 20 * 1024 * 1024;
const TEXT_ASSET = /\.(?:js|mjs|cjs|html|css)$/i;

export function validateFiling(raw) {
  if (typeof raw !== "string") {
    throw new Error("site config: icp must be a string");
  }
  const value = raw.trim();
  if (!value) {
    throw new Error("site config: icp is required and cannot be blank");
  }
  if (!SINGLE_FILING_PATTERN.test(value)) {
    throw new Error(
      "site config: icp is not a valid mainland ICP filing number",
    );
  }
  const digits = value.replace(/^.*?ICP备/, "").replace(/号.*$/, "");
  if (/^0+$/.test(digits)) {
    throw new Error("site config: icp is a placeholder value");
  }
  return value;
}

export function loadSiteConfig(file) {
  let raw;
  try {
    raw = readFileSync(file, "utf8");
  } catch {
    throw new Error("site config: cannot read configured site file");
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("site config: file is not valid JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("site config: expected a JSON object");
  }
  const keys = Object.keys(parsed);
  if (keys.length !== 1 || keys[0] !== "icp") {
    throw new Error("site config: only the public icp field is allowed");
  }
  return validateFiling(parsed.icp);
}

function stripHtmlComments(text) {
  return text.replace(/<!--[\s\S]*?-->/g, "");
}

function stripCssComments(text) {
  let out = "";
  let index = 0;
  let quote = null;
  while (index < text.length) {
    const char = text[index];
    if (quote) {
      out += char;
      if (char === "\\" && index + 1 < text.length) {
        out += text[index + 1];
        index += 2;
        continue;
      }
      if (char === quote) quote = null;
      index += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      out += char;
      index += 1;
      continue;
    }
    if (char === "/" && text[index + 1] === "*") {
      const end = text.indexOf("*/", index + 2);
      index = end < 0 ? text.length : end + 2;
      continue;
    }
    out += char;
    index += 1;
  }
  return out;
}

const REGEX_PREFIX_KEYWORDS = new Set([
  "return",
  "throw",
  "case",
  "delete",
  "void",
  "typeof",
  "instanceof",
  "in",
  "of",
  "new",
  "yield",
  "await",
  "else",
  "do",
  "try",
  "finally",
]);

function isIdentifierStart(char) {
  return /[A-Za-z_$]/.test(char ?? "");
}

function isIdentifierPart(char) {
  return /[A-Za-z0-9_$]/.test(char ?? "");
}

function skipJsString(text, index) {
  const quote = text[index];
  let cursor = index + 1;
  while (cursor < text.length) {
    if (text[cursor] === "\\") {
      cursor += 2;
      continue;
    }
    if (text[cursor] === quote) return cursor + 1;
    cursor += 1;
  }
  return cursor;
}

function skipJsRegex(text, index) {
  let cursor = index + 1;
  let inClass = false;
  while (cursor < text.length) {
    const char = text[cursor];
    if (char === "\\") {
      cursor += 2;
      continue;
    }
    if (char === "\n" || char === "\r") return cursor;
    if (char === "[") inClass = true;
    else if (char === "]") inClass = false;
    else if (char === "/" && !inClass) {
      cursor += 1;
      while (cursor < text.length && /[A-Za-z]/.test(text[cursor])) cursor += 1;
      return cursor;
    }
    cursor += 1;
  }
  return cursor;
}

function skipBracedExpression(text, index) {
  let cursor = index;
  let depth = 1;
  let canRegex = true;
  while (cursor < text.length) {
    const char = text[cursor];
    if (char === "/" && text[cursor + 1] === "/") {
      const end = text.indexOf("\n", cursor + 2);
      cursor = end < 0 ? text.length : end;
      continue;
    }
    if (char === "/" && text[cursor + 1] === "*") {
      const end = text.indexOf("*/", cursor + 2);
      cursor = end < 0 ? text.length : end + 2;
      continue;
    }
    if (char === '"' || char === "'") {
      cursor = skipJsString(text, cursor);
      canRegex = false;
      continue;
    }
    if (char === "`") {
      cursor = skipJsTemplate(text, cursor);
      canRegex = false;
      continue;
    }
    if (char === "/" && canRegex) {
      cursor = skipJsRegex(text, cursor);
      canRegex = false;
      continue;
    }
    if (isIdentifierStart(char)) {
      let end = cursor + 1;
      while (end < text.length && isIdentifierPart(text[end])) end += 1;
      canRegex = REGEX_PREFIX_KEYWORDS.has(text.slice(cursor, end));
      cursor = end;
      continue;
    }
    if (/[0-9]/.test(char)) {
      let end = cursor + 1;
      while (end < text.length && /[0-9A-Za-z_.]/.test(text[end])) end += 1;
      cursor = end;
      canRegex = false;
      continue;
    }
    if (char === "{") {
      depth += 1;
      cursor += 1;
      canRegex = true;
      continue;
    }
    if (char === "}") {
      depth -= 1;
      cursor += 1;
      if (depth === 0) return cursor;
      canRegex = true;
      continue;
    }
    if (char === ")" || char === "]") {
      cursor += 1;
      canRegex = false;
      continue;
    }
    if (/\s/.test(char)) {
      cursor += 1;
      continue;
    }
    cursor += 1;
    canRegex = char !== ".";
  }
  return cursor;
}

function skipJsTemplate(text, index) {
  let cursor = index + 1;
  while (cursor < text.length) {
    const char = text[cursor];
    if (char === "\\") {
      cursor += 2;
      continue;
    }
    if (char === "`") return cursor + 1;
    if (char === "$" && text[cursor + 1] === "{") {
      cursor = skipBracedExpression(text, cursor + 2);
      continue;
    }
    cursor += 1;
  }
  return cursor;
}

function stripJsComments(text) {
  let out = "";
  let index = 0;
  let canRegex = true;
  while (index < text.length) {
    const char = text[index];
    if (char === "/" && text[index + 1] === "/") {
      const end = text.indexOf("\n", index + 2);
      index = end < 0 ? text.length : end;
      continue;
    }
    if (char === "/" && text[index + 1] === "*") {
      const end = text.indexOf("*/", index + 2);
      index = end < 0 ? text.length : end + 2;
      continue;
    }
    if (char === '"' || char === "'") {
      const end = skipJsString(text, index);
      out += text.slice(index, end);
      index = end;
      canRegex = false;
      continue;
    }
    if (char === "`") {
      const end = skipJsTemplate(text, index);
      out += text.slice(index, end);
      index = end;
      canRegex = false;
      continue;
    }
    if (char === "/" && canRegex) {
      const end = skipJsRegex(text, index);
      out += text.slice(index, end);
      index = end;
      canRegex = false;
      continue;
    }
    if (isIdentifierStart(char)) {
      let end = index + 1;
      while (end < text.length && isIdentifierPart(text[end])) end += 1;
      const word = text.slice(index, end);
      out += word;
      canRegex = REGEX_PREFIX_KEYWORDS.has(word);
      index = end;
      continue;
    }
    if (/[0-9]/.test(char)) {
      let end = index + 1;
      while (end < text.length && /[0-9A-Za-z_.]/.test(text[end])) end += 1;
      out += text.slice(index, end);
      index = end;
      canRegex = false;
      continue;
    }
    if (
      (char === "+" || char === "-") &&
      text[index + 1] === char
    ) {
      out += char + char;
      index += 2;
      canRegex = false;
      continue;
    }
    out += char;
    index += 1;
    if (/\s/.test(char)) continue;
    if (char === ")" || char === "]" || char === "}" || char === ".")
      canRegex = false;
    else canRegex = true;
  }
  return out;
}

function parseAttributes(source) {
  const attrs = {};
  const re = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let match;
  while ((match = re.exec(source)) !== null) {
    attrs[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? "";
  }
  return attrs;
}

function parseHtml(text) {
  const html = stripHtmlComments(text);
  if (!/<html[\s>]/i.test(html) || !/<body[\s>]/i.test(html)) {
    throw new Error("site config: index.html is not a complete HTML document");
  }
  if (
    !/<(?:div|main|section)[^>]*\bid\s*=\s*["'](?:app|root)["'][^>]*>/i.test(
      html,
    )
  ) {
    throw new Error("site config: index.html has no application mount root");
  }
  const entries = [];
  let hasEntryScript = false;
  const tagRe = /<([a-zA-Z][\w:-]*)(\s[^>]*)?>/g;
  let tag;
  while ((tag = tagRe.exec(html)) !== null) {
    const name = tag[1].toLowerCase();
    const attrs = parseAttributes(tag[2] ?? "");
    if (name === "script") {
      if (attrs.src) {
        hasEntryScript = true;
        entries.push({ type: "js", ref: attrs.src });
      } else if (attrs.type && attrs.type.toLowerCase() !== "module") {
        throw new Error("site config: unexpected inline executable script");
      } else if ((tag[2] ?? "").trim() && !attrs.src) {
        throw new Error("site config: unexpected inline script in index.html");
      }
    } else if (name === "link") {
      const rel = (attrs.rel ?? "").toLowerCase().split(/\s+/);
      if (rel.includes("stylesheet") && attrs.href)
        entries.push({ type: "css", ref: attrs.href });
      if (rel.includes("modulepreload") && attrs.href)
        entries.push({ type: "js", ref: attrs.href });
    } else if (name === "style") {
      throw new Error("site config: unexpected inline style in index.html");
    }
  }
  if (!hasEntryScript) {
    throw new Error("site config: index.html has no executable entry script");
  }
  return { html: stripHtmlComments(text), entries, executableHtml: html };
}

function resolveLocalAsset(distRoot, baseDir, ref) {
  if (
    !ref ||
    /^[a-z][a-z0-9+.-]*:/i.test(ref) ||
    ref.startsWith("//") ||
    ref.startsWith("\\") ||
    ref.includes("\0")
  ) {
    throw new Error(
      "site config: asset reference is not a local relative path",
    );
  }
  const clean = ref.split(/[?#]/, 1)[0];
  if (!clean) throw new Error("site config: empty asset reference");
  const candidate = clean.startsWith("/")
    ? resolve(distRoot, `.${clean}`)
    : resolve(baseDir, clean);
  const rel = relative(distRoot, candidate);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error("site config: asset escapes the build directory");
  }
  let stat;
  try {
    stat = lstatSync(candidate);
  } catch {
    throw new Error("site config: referenced asset is missing");
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error("site config: referenced asset is not a regular file");
  }
  const realRoot = realpathSync(distRoot);
  const realFile = realpathSync(candidate);
  if (realFile !== realRoot && !realFile.startsWith(realRoot + "/")) {
    throw new Error(
      "site config: referenced asset resolves outside the build directory",
    );
  }
  if (stat.size > MAX_ASSET_BYTES) {
    throw new Error("site config: referenced asset is too large");
  }
  return candidate;
}

function extractJsImports(text) {
  const imports = new Set();
  const patterns = [
    /\b(?:import|export)\s+(?:[^"'()]*?\s+from\s+)?["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\bnew\s+URL\s*\(\s*["']([^"']+)["']\s*,\s*import\.meta\.url\s*\)/g,
  ];
  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(text)) !== null) {
      const ref = match[1];
      if (/\.(?:js|mjs|cjs)$/i.test(ref.split(/[?#]/, 1)[0])) imports.add(ref);
    }
  }
  return [...imports];
}

function extractCssImports(text) {
  const imports = new Set();
  const pattern = /@import\s+(?:url\(\s*)?["']([^"']+)["']/g;
  let match;
  while ((match = pattern.exec(text)) !== null) imports.add(match[1]);
  return [...imports];
}

function collectTextFiles(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) collectTextFiles(path, out);
    else if (
      stat.isFile() &&
      TEXT_ASSET.test(path) &&
      stat.size <= MAX_ASSET_BYTES
    )
      out.push(path);
  }
  return out;
}

function resolveDistAndIndex(dir) {
  if (!dir || !existsSync(dir))
    throw new Error("site config: build directory is missing");
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new Error("site config: build directory is not a regular directory");
  const distRoot = realpathSync(dir);
  const indexPath = join(distRoot, "index.html");
  if (!existsSync(indexPath))
    throw new Error("site config: build has no index.html");
  const indexStat = lstatSync(indexPath);
  if (
    !indexStat.isFile() ||
    indexStat.isSymbolicLink() ||
    indexStat.size > MAX_ASSET_BYTES
  )
    throw new Error("site config: build index.html is invalid");
  return { distRoot, indexPath };
}

function traverseBuild(distRoot, indexPath, htmlText) {
  const parsed = parseHtml(htmlText);
  const reachable = new Map();
  const queue = [];
  for (const entry of parsed.entries) {
    const file = resolveLocalAsset(distRoot, dirname(indexPath), entry.ref);
    queue.push({ type: entry.type, file });
  }
  while (queue.length > 0) {
    const current = queue.shift();
    if (reachable.has(current.file)) continue;
    const raw = readFileSync(current.file, "utf8");
    const executable =
      current.type === "js" ? stripJsComments(raw) : stripCssComments(raw);
    reachable.set(current.file, { type: current.type, raw, executable });
    const imports =
      current.type === "js"
        ? extractJsImports(executable)
        : extractCssImports(executable);
    for (const ref of imports) {
      const child = resolveLocalAsset(distRoot, dirname(current.file), ref);
      const ext = extname(child).toLowerCase();
      queue.push({ type: ext === ".css" ? "css" : "js", file: child });
    }
  }
  return { parsed, reachable };
}

function allFilingMatches(text) {
  return text.match(new RegExp(SITE_FILING_PATTERN.source, "g")) ?? [];
}

export function verifyDist(dir, expected) {
  const filing = validateFiling(expected);
  const { distRoot, indexPath } = resolveDistAndIndex(dir);
  const htmlText = readFileSync(indexPath, "utf8");
  const { parsed, reachable } = traverseBuild(distRoot, indexPath, htmlText);

  if (allFilingMatches(parsed.executableHtml).length > 0) {
    throw new Error("site config: index.html must not contain a static icp");
  }

  let executableOccurrences = 0;
  for (const [file, asset] of reachable) {
    const matches = allFilingMatches(asset.executable);
    if (asset.type === "js") {
      const unexpected = matches.filter((value) => value !== filing);
      if (unexpected.length > 0) {
        throw new Error(
          "site config: executable web assets contain an unexpected icp value",
        );
      }
      executableOccurrences += matches.length;
    } else if (matches.length > 0) {
      throw new Error("site config: stylesheets must not contain an icp value");
    }
    void file;
  }
  if (executableOccurrences === 0) {
    throw new Error(
      "site config: linked executable scripts do not contain the configured icp",
    );
  }

  for (const file of collectTextFiles(distRoot)) {
    const text = readFileSync(file, "utf8");
    const matches = allFilingMatches(text);
    if (matches.some((value) => value !== filing)) {
      throw new Error(
        "site config: built web assets contain an unexpected icp value",
      );
    }
    if (matches.length > 0 && !reachable.has(file)) {
      throw new Error(
        "site config: unreferenced build assets contain an icp value",
      );
    }
  }
  return true;
}

export function verifyAbsent(dir) {
  const { distRoot, indexPath } = resolveDistAndIndex(dir);
  const htmlText = readFileSync(indexPath, "utf8");
  traverseBuild(distRoot, indexPath, htmlText);
  for (const file of collectTextFiles(distRoot)) {
    const text = readFileSync(file, "utf8");
    if (new RegExp(SITE_FILING_PATTERN.source).test(text)) {
      throw new Error(
        "site config: default build unexpectedly contains an icp filing",
      );
    }
  }
  return true;
}

function main(argv) {
  if (argv[0] === "--verify-dist" && argv.length === 3) {
    verifyDist(argv[1], argv[2]);
    return;
  }
  if (argv[0] === "--verify-absent" && argv.length === 2) {
    verifyAbsent(argv[1]);
    return;
  }
  if (argv.length !== 1) {
    throw new Error(
      "usage: site-config.mjs <config.json> | --verify-dist <dir> <icp> | --verify-absent <dir>",
    );
  }
  process.stdout.write(loadSiteConfig(argv[0]));
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(
      (error instanceof Error ? error.message : "site config failed") + "\n",
    );
    process.exit(1);
  }
}
