import { ApiError, type ApiBody, type workbenchApi } from "./api";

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
    if (!raw) {
      const progress = await api.assignmentEvents(assignment);
      if (!isCurrent()) return;
      queue.next = Math.max(queue.next, progress.nextSeq);
      queue.last = progress.events
        .filter(({ action }) => action.kind === "checkpoint")
        .at(-1)?.action.version;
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
    let conflicts = 0;
    while (queue.pending.length && isCurrent()) {
      const events = queue.pending.slice(0, 200);
      let result;
      try {
        result = await api.captureEvents(assignment, { events });
      } catch (failure) {
        if (
          !(failure instanceof ApiError) ||
          failure.status !== 409 ||
          conflicts >= 2
        )
          throw failure;
        conflicts++;
        const progress = await api.assignmentEvents(assignment);
        if (!isCurrent()) return;
        let next = progress.nextSeq;
        for (const event of queue.pending) event.seq = next++;
        queue.next = next;
        localStorage.setItem(key, JSON.stringify(queue));
        continue;
      }
      if (result.accepted !== events.length)
        throw new Error("服务端未确认全部录制事件");
      queue.pending.splice(0, events.length);
      localStorage.setItem(key, JSON.stringify(queue));
    }
  });
}
