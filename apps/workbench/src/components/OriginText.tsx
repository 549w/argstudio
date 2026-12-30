import { UserName } from "@arg/ui";
import type { ApiResult } from "../api";
import { originSummary } from "../cloudDocuments";
import type { LocalEntry } from "../library";

export function OriginText({
  entry,
  cloudTasks,
}: {
  entry: LocalEntry;
  cloudTasks: ApiResult<"myTasks">;
}) {
  if (entry.assignment) {
    return (
      <>
        来源任务 {entry.assignment.title}
        {entry.assignment.inviter ? (
          <>
            {" · "}分派者{" "}
            <UserName>{entry.assignment.inviter}</UserName>
          </>
        ) : null}
      </>
    );
  }
  if (!entry.cloud) return null;
  const summary = originSummary(entry.cloud.origin, cloudTasks);
  if (!summary) return null;
  return (
    <>
      {summary.taskTitle ? `${summary.label} ${summary.taskTitle}` : summary.label}
      {summary.inviter ? (
        <>
          {" · "}分派者 <UserName>{summary.inviter}</UserName>
        </>
      ) : null}
    </>
  );
}
