import { useState } from "react";
import type { components } from "@arg/contracts";
import type { ArgumentDocument } from "@arg/annotation-engine";
import { GradeDetails } from "./GradeDetails";

type GradeEntryProps = {
  grade: components["schemas"]["Grade"];
  work: ArgumentDocument;
};

export function GradeEntry({ grade, work }: GradeEntryProps) {
  const [opened, setOpened] = useState(false);

  return (
    <details
      className="inset"
      onToggle={(event) => setOpened(event.currentTarget.open)}
    >
      <summary>{new Date(grade.created).toLocaleString()} · 规则批改</summary>
      {opened ? <GradeDetails report={grade.report} work={work} /> : null}
    </details>
  );
}

export default GradeEntry;
