declare module "*.vue" {
  import type { DefineComponent } from "vue";
  const component: DefineComponent;
  export default component;
}

declare module "mammoth/mammoth.browser" {
  export { extractRawText } from "mammoth";
}

declare module "virtual:arg-document-validator" {
  import type { ArgumentDocument } from "@arg/annotation-engine";
  export default function validate(
    document: unknown,
  ): document is ArgumentDocument;
}
