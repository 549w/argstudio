export type RosterIdentity = { name: string; studentNumber: string };
export type RosterEntry = RosterIdentity & { id: string };
export type ParticipationEvidence = RosterIdentity & {
  id: string;
  accountId: string;
  status: "invited" | "accepted" | "submitted";
};
export type RosterReview =
  { issue: string } | { evidence: ParticipationEvidence; confirmed: boolean };

export function parseRosterCsv(text: string): RosterIdentity[] {
  const rows: RosterIdentity[] = [];
  for (const [index, line] of text
    .replace(/^\uFEFF/, "")
    .split(/\r\n|\n|\r/)
    .entries()) {
    if (!line.trim()) continue;
    const columns =
      /^\s*("(?:[^"]|"")*"|[^",]*)\s*,\s*("(?:[^"]|"")*"|[^",]*)\s*$/.exec(
        line,
      );
    if (!columns) throw new Error(`第 ${index + 1} 行需包含姓名、学号两列`);
    const [name, studentNumber] = columns.slice(1).map((field) => {
      const value = field.trim();
      return value.startsWith('"')
        ? value.slice(1, -1).replaceAll('""', '"').trim()
        : value;
    });
    if (!rows.length && name === "姓名" && studentNumber === "学号") continue;
    if (!name || !studentNumber)
      throw new Error(`第 ${index + 1} 行的姓名和学号都需要填写`);
    rows.push({ name, studentNumber });
  }
  if (!rows.length) throw new Error("名单没有可导入的记录");
  return rows;
}

export function reviewRoster(
  roster: readonly RosterEntry[],
  evidence: readonly ParticipationEvidence[],
  verified: Readonly<Record<string, string>>,
) {
  const results = new Map<string, RosterReview>();
  const confirmedAccounts = new Map<string, number>();
  for (const row of roster) {
    const chosen = evidence.find(({ id }) => id === verified[row.id]);
    if (!chosen) continue;
    const key = chosen.accountId || chosen.id;
    confirmedAccounts.set(key, (confirmedAccounts.get(key) ?? 0) + 1);
  }
  for (const row of roster) {
    const chosen = evidence.find(({ id }) => id === verified[row.id]);
    if (chosen) {
      results.set(
        row.id,
        confirmedAccounts.get(chosen.accountId || chosen.id) === 1
          ? { evidence: chosen, confirmed: true }
          : { issue: "账号已用于另一条核对记录" },
      );
      continue;
    }
    const related = evidence.filter(
      ({ name, studentNumber }) =>
        name === row.name || studentNumber === row.studentNumber,
    );
    const matches = related.filter(
      ({ name, studentNumber }) =>
        name === row.name && studentNumber === row.studentNumber,
    );
    const match = matches[0];
    const duplicateNumber = roster.some(
      (other) =>
        other.id !== row.id && other.studentNumber === row.studentNumber,
    );
    const sameName = roster.some(
      (other) => other.id !== row.id && other.name === row.name,
    );
    const accountConflict =
      match &&
      match.accountId &&
      evidence.some(
        (other) => other.id !== match.id && other.accountId === match.accountId,
      );
    let issue = "";
    if (duplicateNumber) issue = "重复学号";
    else if (sameName) issue = "重名";
    else if (related.length > 1 || accountConflict)
      issue = "账号或身份信息冲突";
    else if (!match)
      issue = related.length ? "姓名与学号未同时匹配" : "未匹配到参与记录";
    else if (confirmedAccounts.has(match.accountId || match.id))
      issue = "账号已用于另一条核对记录";
    results.set(
      row.id,
      match && !issue ? { evidence: match, confirmed: false } : { issue },
    );
  }
  return results;
}
