import { expect, test } from "vitest";
import { parseRosterCsv, reviewRoster } from "../apps/workbench/src/roster";

test("imports quoted CSV names and preserves leading zeroes in student numbers", () => {
  expect(
    parseRosterCsv('\uFEFF姓名,学号\r\n"赵,明","001"\r\n"王""同学",002\r\n'),
  ).toEqual([
    { name: "赵,明", studentNumber: "001" },
    { name: '王"同学', studentNumber: "002" },
  ]);
  expect(() => parseRosterCsv("姓名,学号\n张三")).toThrow("第 2 行");
  expect(() => parseRosterCsv("姓名,学号\n张三,")).toThrow("第 2 行");
});

test("keeps identity exceptions for review and shows status from evidence", () => {
  const roster = [
    { id: "first", name: "王一", studentNumber: "01" },
    { id: "same-name", name: "王一", studentNumber: "02" },
    { id: "duplicate-number", name: "李一", studentNumber: "02" },
    { id: "unmatched", name: "赵二", studentNumber: "03" },
    { id: "submitted", name: "钱一", studentNumber: "04" },
    { id: "account-conflict", name: "吴一", studentNumber: "05" },
    { id: "invited", name: "郑一", studentNumber: "06" },
  ];
  const evidence = [
    { ...roster[0]!, id: "a", accountId: "account-a", status: "accepted" },
    { ...roster[4]!, id: "b", accountId: "account-b", status: "submitted" },
    { ...roster[5]!, id: "c", accountId: "account-c", status: "accepted" },
    {
      id: "d",
      name: "别名",
      studentNumber: "old",
      accountId: "account-c",
      status: "accepted",
    },
    { ...roster[6]!, id: "e", accountId: "", status: "invited" },
  ] as const;
  const result = reviewRoster(roster, evidence, {});
  expect(result.get("first")).toEqual({ issue: "重名" });
  expect(result.get("duplicate-number")).toEqual({ issue: "重复学号" });
  expect(result.get("unmatched")).toEqual({ issue: "未匹配到参与记录" });
  expect(result.get("account-conflict")).toEqual({
    issue: "账号或身份信息冲突",
  });
  expect(result.get("submitted")).toMatchObject({
    evidence: { status: "submitted" },
  });
  expect(result.get("invited")).toMatchObject({
    evidence: { status: "invited" },
  });
  expect(
    reviewRoster(roster, evidence, { first: "a" }).get("first"),
  ).toMatchObject({
    confirmed: true,
    evidence: { status: "accepted" },
  });
});
