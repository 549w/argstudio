export type WorkbenchPage =
  "welcome" | "library" | "tasks" | "notifications" | "me";
export type TaskView = "assigned" | "created";

export type WorkbenchRoute =
  | { name: "welcome" }
  | { name: "library" }
  | { name: "tasks"; view: TaskView; id?: string }
  | { name: "notifications" }
  | { name: "me" }
  | { name: "experience" }
  | { name: "document"; id: string }
  | {
      name: "teaching-review";
      taskId: string;
      itemId: string;
      submission: string;
    }
  | { name: "task-document"; taskId: string; itemId: string }
  | { name: "feedback"; id: string };

const taskViews: TaskView[] = ["assigned", "created"];

function decodeSegment(segment: string) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function parseRoute(hash: string): WorkbenchRoute {
  const raw = hash.replace(/^#/, "").replace(/^\/+/, "");
  const [path] = raw.split("?", 1);
  const [first, second, third, fourth, fifth, sixth] = (path ?? "")
    .split("/")
    .filter(Boolean);
  if (!first) return { name: "welcome" };
  if (first === "library") return { name: "library" };
  if (first === "notifications") return { name: "notifications" };
  if (first === "me") return { name: "me" };
  if (first === "experience") return { name: "experience" };
  if (first === "feedback" && second)
    return { name: "feedback", id: decodeSegment(second) };
  if (first === "tasks") {
    const view = taskViews.find((item) => item === second) ?? "assigned";
    if (view === "created" && third && fourth === "review" && fifth && sixth)
      return {
        name: "teaching-review",
        taskId: decodeSegment(third),
        itemId: decodeSegment(fifth),
        submission: decodeSegment(sixth),
      };
    if (view === "created" && third && fourth === "docs" && fifth)
      return {
        name: "task-document",
        taskId: decodeSegment(third),
        itemId: decodeSegment(fifth),
      };
    return view === "created" && third
      ? { name: "tasks", view, id: decodeSegment(third) }
      : { name: "tasks", view };
  }
  if (first === "documents" && second)
    return { name: "document", id: decodeSegment(second) };
  return { name: "welcome" };
}

export function hashForRoute(route: WorkbenchRoute): string {
  switch (route.name) {
    case "welcome":
      return "#/";
    case "library":
      return "#/library";
    case "notifications":
      return "#/notifications";
    case "me":
      return "#/me";
    case "experience":
      return "#/experience";
    case "tasks":
      if (route.id && route.view === "created")
        return `#/tasks/created/${encodeURIComponent(route.id)}`;
      return route.view === "assigned" ? "#/tasks" : `#/tasks/${route.view}`;
    case "document":
      return `#/documents/${encodeURIComponent(route.id)}`;
    case "teaching-review":
      return `#/tasks/created/${encodeURIComponent(route.taskId)}/review/${encodeURIComponent(route.itemId)}/${encodeURIComponent(route.submission)}`;
    case "task-document":
      return `#/tasks/created/${encodeURIComponent(route.taskId)}/docs/${encodeURIComponent(route.itemId)}`;
    case "feedback":
      return `#/feedback/${encodeURIComponent(route.id)}`;
  }
}
