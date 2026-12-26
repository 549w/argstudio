import { ApiError, type ApiBody, type workbenchApi } from "./api";

type Event = ApiBody<"captureEvents">["events"][number];
type Queue = {
  next: number;
  pending: Event[];
  last?: string;
  paused?: boolean;
};

const localQueues = new Map<string, Promise<void>>();

async function withLock<T>(key: string, run: () => Promise<T>): Promise<T> {
  if (typeof navigator !== "undefined" && navigator.locks) {
    return navigator.locks.request(key, run) as Promise<T>;
  }
  const previous = localQueues.get(key) ?? Promise.resolve();
  const task = previous.then(run, run);
  const settled = task.then(
    () => undefined,
    () => undefined,
  );
  localQueues.set(key, settled);
  try {
    return await task;
  } finally {
    if (localQueues.get(key) === settled) localQueues.delete(key);
  }
}

function save(key: string, queue: Queue) {
  localStorage.setItem(key, JSON.stringify(queue));
}

export async function recordCheckpoint(
  api: ReturnType<typeof workbenchApi>,
  owner: string,
  assignment: string,
  isCurrent: () => boolean,
  version?: string,
) {
  if (typeof localStorage === "undefined") return;
  const key = `arg.cloud-replay:${JSON.stringify([owner, assignment])}`;
  await withLock(key, async () => {
    if (!isCurrent()) return;
    const raw = localStorage.getItem(key);
    const queue: Queue = raw
      ? (JSON.parse(raw) as Queue)
      : { next: 1, pending: [] };
    if (!version && !queue.pending.length) return;
    const { policy } = await api.lessonPolicy(assignment);
    if (!isCurrent()) return;
    if (!policy.record) {
      const hadProgress = queue.next > 1 || queue.last !== undefined;
      const hadPending = queue.pending.length > 0;
      queue.pending = [];
      // Leave one sequence gap so a closed interval never looks continuous.
      if (hadProgress && !queue.paused) {
        queue.next += 1;
        queue.paused = true;
      }
      if (hadPending || (hadProgress && queue.paused)) save(key, queue);
      return;
    }
    if (queue.paused) queue.paused = false;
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
      save(key, queue);
    }
    let conflicts = 0;
    while (queue.pending.length && isCurrent()) {
      const events = queue.pending.slice(0, 200);
      let result;
      try {
        result = await api.captureEvents(assignment, { events });
      } catch (failure) {
        if (
          failure instanceof ApiError &&
          failure.status === 403 &&
          queue.pending.length
        ) {
          // The assignment is no longer recordable (recording off or access
          // revoked). Drop the blocked events instead of retrying forever.
          queue.pending = [];
          save(key, queue);
        }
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
        save(key, queue);
        continue;
      }
      const processed = result.accepted + (result.discarded ?? 0);
      if (processed !== events.length)
        throw new Error("服务端未确认全部录制事件");
      queue.pending.splice(0, events.length);
      save(key, queue);
    }
  });
}
