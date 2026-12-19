export type Role = "annotator" | "student" | "reviewer";
export type Stage = "cut" | "annotation" | "review" | "graph";
export interface TeachingPolicy {
  mode: "demo" | "practice";
  feedback: "live" | "submitted" | "manual";
  grading: "rules" | "ai";
  studentAI: boolean;
  record: boolean;
}
