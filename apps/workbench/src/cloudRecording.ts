import type { ApiBody, workbenchApi } from "./api";

type Event = ApiBody<"captureEvents">["events"][number];
type Queue = { next: number; pending: Event[]; last?: string };

export async function recordCheckpoint(
  api: ReturnType<typeof workbenchApi>,
  owner: string,
  assignment: string,
  isCurrent: () => boolean,
  version?: string,
) {
  if (
    typeof localStorage === "undefined" ||
    typeof navigator === "undefined" ||
    !navigator.locks
  )
    return;
  const key = `arg.cloud-replay:${JSON.stringify([owner, assignment])}`;
  await navigator.locks.request(key, async () => {
    if (!isCurrent()) return;
    const raw = localStorage.getItem(key);
    const queue: Queue = raw
      ? (JSON.parse(raw) as Queue)
      : { next: 1, pending: [] };
    if (!version && !queue.pending.length) return;
    const { policy } = await api.lessonPolicy(assignment);
    if (!isCurrent()) return;
    if (!policy.record) {
      if (queue.pending.length) {
        // Keep the next sequence because a request might have committed before recording was turned off.
        queue.pending = [];
        localStorage.setItem(key, JSON.stringify(queue));
      }
      return;
    }
    if (version && queue.last !== version) {
      queue.pending.push({
        seq: queue.next++,
        atMs: Date.now(),
        action: { kind: "checkpoint", version, changes: {} },
      });
      queue.last = version;
      localStorage.setItem(key, JSON.stringify(queue));
    }
    while (queue.pending.length && isCurrent()) {
      const events = queue.pending.slice(0, 200);
      const result = await api.captureEvents(assignment, { events });
      if (result.accepted !== events.length)
        throw new Error("服务端未确认全部录制事件");
      queue.pending.splice(0, events.length);
      localStorage.setItem(key, JSON.stringify(queue));
    }
  });
}
