import type { ArgumentDocument } from "@arg/annotation-engine";
import validate from "virtual:arg-document-validator";
import laborJson from "../../../packages/contracts/examples/labor.json";
import type { LocalEntry } from "./library";

export type BuiltinSample = {
  id: string;
  title: string;
  description: string;
  document: ArgumentDocument;
};

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value as Record<string, unknown>))
      deepFreeze(item);
  }
  return value;
}

const example: unknown = laborJson;
if (!validate(example)) throw new Error("劳务案样例与文书契约不兼容");

export const builtinSamples: readonly BuiltinSample[] = deepFreeze([
  {
    id: "sample-labor",
    title: "劳务合同纠纷案",
    description:
      "劳务合同纠纷一审判决书，含裁判理由部分的命题标注与嵌套论证关系。",
    document: example,
  },
]);

export function findSample(id: string) {
  return builtinSamples.find((sample) => sample.id === id);
}

export function cloneSampleDocument(document: ArgumentDocument) {
  return JSON.parse(JSON.stringify(document)) as ArgumentDocument;
}

export function sampleEntry(sample: BuiltinSample): LocalEntry {
  return {
    id: sample.id,
    title: sample.title,
    document: cloneSampleDocument(sample.document),
    updated: 0,
    sample: true,
  };
}
