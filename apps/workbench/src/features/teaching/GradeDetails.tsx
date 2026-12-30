import type { components } from "@arg/contracts";
import type { ArgumentDocument } from "@arg/annotation-engine";
import { TeachingFeedback } from "@arg/workbench-ui";
import "../../styles/components/GradeDetails.css";

export type GradeReport = components["schemas"]["GradeReport"];

type GradeDetailsProps = {
  report: GradeReport;
  work?: ArgumentDocument;
};

export function GradeDetails({ report, work }: GradeDetailsProps) {
  return <TeachingFeedback report={report} work={work} />;
}

export default GradeDetails;
