export type WorkbenchPage = "welcome" | "library" | "tasks" | "notifications";
export type TaskView = "assigned" | "created" | "local";

export type WorkbenchRoute =
  | { name: "welcome" }
  | { name: "library" }
  | { name: "tasks"; view: TaskView }
  | { name: "notifications" }
  | { name: "document"; id: string };

const taskViews: TaskView[] = ["assigned", "created", "local"];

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
  const [first, second] = (path ?? "").split("/").filter(Boolean);
  if (!first) return { name: "welcome" };
  if (first === "library") return { name: "library" };
  if (first === "notifications") return { name: "notifications" };
  if (first === "tasks") {
    const view = taskViews.find((item) => item === second) ?? "assigned";
    return { name: "tasks", view };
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
    case "tasks":
      return route.view === "assigned" ? "#/tasks" : `#/tasks/${route.view}`;
    case "document":
      return `#/documents/${encodeURIComponent(route.id)}`;
  }
}
