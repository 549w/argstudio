import { test, expect } from "vitest";
import { cutAgreement } from "../packages/domain/index.ts";
import sample from "../packages/contracts/examples/labor.json";

test("pairwise cut agreement counts each exact span once and warns at 80 percent", () => {
  const a = sample.annotations.slice(0, 5);
  const b = [...a.slice(0, 4), sample.annotations[5]!];
  expect(cutAgreement(a, b)).toEqual({ ratio: 0.8, warn: true });
  expect(cutAgreement(b, a)).toEqual(cutAgreement(a, b));
  expect(cutAgreement(a, [...a, ...a])).toEqual({ ratio: 1, warn: false });
  expect(cutAgreement(a, b.slice(0, 4))).toEqual({ ratio: 8 / 9, warn: false });
  expect(cutAgreement([], [])).toEqual({ ratio: null, warn: true });
  expect(cutAgreement([], a)).toEqual({ ratio: 0, warn: true });
});
