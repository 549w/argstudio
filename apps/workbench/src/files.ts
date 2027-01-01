import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import {
  defaultNotation,
  displayNames,
  expression,
  type ArgumentDocument,
  type Notation,
} from "@arg/annotation-engine";
import validate from "virtual:arg-document-validator";
import { localCopy } from "./library";

const MAX_FILE_SIZE = 25 * 1024 * 1024;

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export const metadataFields: Record<string, Record<string, string>> = {
  原始判决书: {
    caseNumber: "案号",
    court: "裁判法院",
    courtLevel: "法院层级",
    trial: "审级",
    date: "裁判日期",
    category: "案件性质",
    cause: "案由",
    outcome: "裁判结果类型",
  },
  指导性案例: {
    caseType: "案例类型",
    caseName: "案件名称",
    category: "案件类型",
    statutes: "相关法条",
    publicationDate: "发布时间",
    keyPoints: "裁判要点",
  },
  参考案例: {
    caseType: "案例类型",
    caseName: "案件名称",
    category: "案件类型",
    statutes: "相关法条",
    entryNumber: "入库编号",
    summary: "裁判要旨",
  },
};

export type DocumentHints = {
  title: string;
  metadata: Record<string, string>;
};

// Derive a provisional title and only high-confidence metadata from pasted
// text. The original text is never rewritten by extraction.
export function extractDocumentHints(input: string): DocumentHints {
  const lines = input
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const raw = lines.join("\n");
  const caseNumberMatch = raw.match(
    /[（(]\s*\d{4}\s*[）)][^\s，。,;；]{2,28}?号/,
  );
  const caseNumber = caseNumberMatch
    ? caseNumberMatch[0].replace(/\s+/g, "")
    : "";
  const courtMatch = raw.match(/[\u4e00-\u9fa5]{2,24}(?:人民法院|法院)/);
  const court = courtMatch ? courtMatch[0] : "";
  const typeMatch = raw.match(
    /(?:民事|刑事|行政|执行)?(?:判决书|裁定书|调解书)/,
  );
  const docType = typeMatch ? typeMatch[0] : "";
  let title = "";
  if (court && docType) title = court + docType;
  if (!title) {
    const headline = lines.find(
      (line) =>
        line.length <= 48 &&
        /(?:判决书|裁定书|调解书)$/.test(line) &&
        !/[。；;]/.test(line),
    );
    if (headline) title = headline;
  }
  if (!title && court) title = court + (docType || "裁判文书");
  if (!title && docType) title = docType;
  if (!title && lines[0]) {
    const first = Array.from(lines[0]);
    title = first.length > 30 ? first.slice(0, 30).join("") + "…" : lines[0];
  }
  if (!title) title = "未命名文书";
  const metadata: Record<string, string> = { kind: "原始判决书" };
  if (caseNumber) metadata.caseNumber = caseNumber;
  if (court) metadata.court = court;
  return { title: title.slice(0, 60), metadata };
}

export function textDocument(
  input: string,
  notation: Notation = defaultNotation,
): ArgumentDocument {
  const text = input.replace(/\r\n?/g, "\n").trim();
  if (!text) throw new Error("没有可导入的文本");
  const start = text.indexOf("本院认为");
  const end = start < 0 ? -1 : text.indexOf("判决如下", start);
  return {
    formatVersion: "draft-02",
    documentId: crypto.randomUUID(),
    versionId: crypto.randomUUID(),
    source: {
      revisionId: crypto.randomUUID(),
      text,
      reasoningSpan: [
        Array.from(text.slice(0, Math.max(start, 0))).length,
        Array.from(end < 0 ? text : text.slice(0, end)).length,
      ],
    },
    metadata: { kind: "原始判决书" },
    notation: clone(notation),
    annotations: [],
    relations: [],
    layout: {},
  };
}

export async function readFile(
  file: File,
): Promise<{ title: string; document: ArgumentDocument }[]> {
  if (file.size > MAX_FILE_SIZE) throw new Error("文件超过 25 MB");
  const extension = file.name.split(".").at(-1)?.toLowerCase();
  const title = file.name.replace(/\.[^.]+$/, "");
  function fromJson(raw: string, name: string) {
    const parsed: unknown = JSON.parse(raw);
    if (!validate(parsed)) throw new Error(`“${name}”不是当前文书成果格式`);
    const ids = parsed.annotations
      .map(({ id }) => id)
      .concat(parsed.relations.map(({ id }) => id));
    const elements = new Set(ids);
    const count = Array.from(parsed.source.text).length;
    const spans = [
      parsed.source.reasoningSpan,
      ...parsed.annotations.map(({ span }) => span),
    ];
    if (
      elements.size !== ids.length ||
      spans.some(([from, to]) => from >= to || to > count) ||
      parsed.relations.some(({ args }) =>
        args.some((id) => id !== null && !elements.has(id)),
      )
    ) {
      throw new Error(`“${name}”包含失效引用或文字范围`);
    }
    return { title: name, document: localCopy(parsed) };
  }
  if (extension === "json") return [fromJson(await file.text(), title)];
  if (extension === "zip") {
    let total = 0;
    let count = 0;
    const entries = unzipSync(new Uint8Array(await file.arrayBuffer()), {
      filter(entry) {
        if (
          !entry.name.toLowerCase().endsWith(".json") ||
          entry.name.endsWith("/manifest.json") ||
          entry.name === "manifest.json"
        )
          return false;
        total += entry.originalSize;
        count++;
        if (total > MAX_FILE_SIZE || count > 100)
          throw new Error("ZIP 内文书数量或体积超过限制");
        return true;
      },
    });
    const docs = Object.entries(entries).map(([name, data]) =>
      fromJson(strFromU8(data), name.split("/").at(-1)!.slice(0, -5)),
    );
    if (!docs.length) throw new Error("ZIP 中没有可恢复的 JSON 文书");
    return docs;
  }
  let text: string;
  if (extension === "docx") {
    const { extractRawText } = await import("mammoth/mammoth.browser");
    text = (await extractRawText({ arrayBuffer: await file.arrayBuffer() }))
      .value;
  } else if (extension === "pdf") {
    const { getDocument, GlobalWorkerOptions } = await import("pdfjs-dist");
    const { default: worker } =
      await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
    GlobalWorkerOptions.workerSrc = worker;
    const loading = getDocument({ data: await file.arrayBuffer() });
    try {
      const pdf = await loading.promise;
      const pages = [];
      for (let i = 1; i <= pdf.numPages; i++) {
        const content = await (await pdf.getPage(i)).getTextContent();
        pages.push(
          content.items
            .map((item) =>
              "str" in item ? item.str + (item.hasEOL ? "\n" : "") : "",
            )
            .join(""),
        );
      }
      text = pages.join("\n\n");
    } finally {
      await loading.destroy();
    }
  } else if (extension === "txt") text = await file.text();
  else throw new Error("请选择 PDF、DOCX、TXT、JSON 或 ZIP");
  return [{ title, document: textDocument(text) }];
}

export function download(data: Blob, name: string) {
  const url = URL.createObjectURL(data);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export type ArchiveFormat = "json" | "xlsx";
export type SingleExportFormat = "json" | "xlsx" | "svg" | "png" | "jpg";

export async function exportArchive(
  entries: { title: string; document: ArgumentDocument }[],
  formats: ArchiveFormat[],
  progress: (done: number) => void,
) {
  const files: Record<string, Uint8Array> = {};
  const manifest = [];
  for (const [i, entry] of entries.entries()) {
    const name = entry.title.replace(/[^\p{L}\p{N}_. -]/gu, "_");
    const directory = `documents/${i + 1}-${name}`;
    const paths = [];
    if (formats.includes("json")) {
      const path = `${directory}/${name}.json`;
      files[path] = strToU8(JSON.stringify(entry.document, null, 2));
      paths.push(path);
    }
    if (formats.includes("xlsx")) {
      const path = `${directory}/${name}.xlsx`;
      files[path] = new Uint8Array(
        await (await exportSpreadsheet(entry.document)).arrayBuffer(),
      );
      paths.push(path);
    }
    manifest.push({
      path: paths.find((path) => path.endsWith(".json")),
      paths,
      title: entry.title,
      notationVersion: entry.document.notation.version,
    });
    progress(i + 1);
  }
  const listing = await writeWorkbook(
    "成果清单",
    [
      ["文书", "规范版本", "文件"],
      ...manifest.map(({ title, notationVersion, paths }) => [
        title,
        notationVersion,
        paths.join("\n"),
      ]),
    ],
    [30, 16, 85],
  );
  files["成果清单.xlsx"] = new Uint8Array(await listing.arrayBuffer());
  const versions = new Map(
    entries.map(({ document }) => [
      document.notation.version,
      document.notation,
    ]),
  );
  files["manifest.json"] = strToU8(
    JSON.stringify(
      {
        documents: manifest,
        notations: [...versions.values()],
        guide: "正式指南由项目负责人提供获准版本",
      },
      null,
      2,
    ),
  );
  return new Blob([zipSync(files).slice().buffer], { type: "application/zip" });
}

export async function exportSpreadsheet(doc: ArgumentDocument) {
  const names = displayNames(doc);
  const points = Array.from(doc.source.text);
  const rows = [
    ["编号", "类型", "原文或表达式"],
    ...doc.annotations.map(({ id, label, span }) => [
      names.get(id)!,
      label ?? "",
      points.slice(...span).join(""),
    ]),
    ...doc.relations.map(({ id, kind }) => [
      names.get(id)!,
      kind,
      expression(doc, id, names),
    ]),
  ];
  return writeWorkbook("论证标注", rows, [12, 15, 95]);
}

async function writeWorkbook(
  sheet: string,
  rows: string[][],
  widths: number[],
) {
  const { default: writeXlsxFile } = await import("write-excel-file");
  return writeXlsxFile(
    rows.map((row) => row.map((value) => ({ value, type: String }))),
    {
      sheet,
      columns: widths.map((width) => ({ width })),
    },
  );
}
