export const SITE_FILING_URL = "https://beian.miit.gov.cn/";

const FILING_PATTERN =
  /^(?:京|沪|津|渝|冀|豫|云|辽|黑|湘|皖|鲁|新|苏|浙|赣|鄂|桂|甘|晋|蒙|陕|吉|闽|贵|粤|青|藏|川|宁|琼)ICP备\d{4,12}号(?:-\d{1,4})?$/;

export function normalizeSiteFiling(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const filing = value.trim();
  if (!FILING_PATTERN.test(filing)) return null;
  const digits = filing.replace(/^.*?ICP备/, "").replace(/号.*$/, "");
  if (/^0+$/.test(digits)) return null;
  return filing;
}

declare const __ARG_SITE_FILING__: string | undefined;

export function configuredSiteFiling(): string | null {
  return normalizeSiteFiling(
    typeof __ARG_SITE_FILING__ === "string" ? __ARG_SITE_FILING__ : "",
  );
}
