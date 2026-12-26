import {
  displayNames,
  expression,
  diagnose,
  orderedAnnotations,
  propositionRoles,
  reachableAnnotations,
  removeElements,
  textAt,
} from "../../../packages/annotation-engine/src/index.ts";

export {
  displayNames,
  expression,
  diagnose,
  orderedAnnotations,
  propositionRoles,
  reachableAnnotations,
  removeElements,
  textAt,
};

export const RELATION_NAMES = {
  S: "支持",
  A: "反对",
  J: "组合",
  M: "匹配",
  I: "同一",
};

export const FAMILY_NAMES = {
  source: "一般规范",
  norm: "规范判断",
  fact: "事实判断",
  other: "其他",
  unlabeled: "待分类",
};

export function labelFamily(label) {
  if (!label) return "unlabeled";
  if (label.startsWith("GM")) return "source";
  if (label === "SM" || label === "SM-C") return "norm";
  if (label === "SF" || label === "GF") return "fact";
  return "other";
}

export function relationFamily(kind) {
  if (kind === "S") return "support";
  if (kind === "A") return "oppose";
  if (kind === "M") return "match";
  if (kind === "I") return "same";
  return "join";
}

export function familyForElement(doc, id) {
  const annotation = doc.annotations.find((item) => item.id === id);
  if (annotation) return labelFamily(annotation.label);
  const relation = doc.relations.find((item) => item.id === id);
  if (relation) return relationFamily(relation.kind);
  return "unlabeled";
}

export function relationFor(doc, id) {
  return doc.relations.find((item) => item.id === id);
}

// Curated default positions used by the visual prototype. The shared labor.json
// keeps its original stored layout untouched.
export const CURATED_POSITIONS = {
  p122: [8, 0], // P4
  p129: [84, 0], // P5
  p143: [226, 0], // P7
  p164: [310, 0], // P10
  p171: [380, 0], // P11
  r201: [45, 64], // R1 J
  p108: [122, 64], // P2
  r216: [238, 64], // R4 S
  r241: [344, 64], // R9 A
  r206: [45, 128], // R2 M
  p150: [226, 134], // P8
  r236: [322, 124], // R8 S
  r246: [392, 124], // R10 S
  r211: [45, 192], // R3 S
  p178: [310, 194], // P12
  p185: [380, 194], // P13
  p136: [16, 256], // P6
  p115: [226, 274], // P3
  p101: [338, 318], // P1 (not connected)
  r221: [128, 318], // R5 J
  r226: [196, 386], // R6 M
  r231: [196, 450], // R7 S
  p157: [184, 514], // P9
};

export const NODE_SIZE = {
  P: [58, 38],
  R: [34, 34],
};

export function nodeSize(id, doc) {
  return doc.relations.some((item) => item.id === id)
    ? NODE_SIZE.R
    : NODE_SIZE.P;
}

export function parseParagraphs(text) {
  const paragraphs = [];
  let cursor = 0;
  for (const line of text.split("\n")) {
    const length = Array.from(line).length;
    paragraphs.push({ start: cursor, end: cursor + length, text: line });
    cursor += length + 1;
  }
  return paragraphs;
}

export function formatTime(date) {
  return new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

export function formatVersionTime(date, now = new Date()) {
  const value = new Date(date);
  const time = new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
    hourCycle: "h23",
  }).format(value);
  const dayStart = (input) =>
    new Date(input.getFullYear(), input.getMonth(), input.getDate()).getTime();
  const diffDays = Math.round((dayStart(now) - dayStart(value)) / 86400000);
  if (diffDays <= 0) return `今天 ${time}`;
  if (diffDays === 1) return `昨天 ${time}`;
  return `${value.getMonth() + 1}月${value.getDate()}日 ${time}`;
}

export function truncateText(text, max = 16) {
  const chars = Array.from(String(text ?? ""));
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : chars.join("");
}
