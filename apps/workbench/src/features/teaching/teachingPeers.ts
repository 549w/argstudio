import {
  buildLearningModel,
  filterLearningStudents,
  learningItemTitle,
  type LearningRow,
  type StudentStatusFilter,
} from "./learningModel";

export type TeachingPeer = {
  itemId: string;
  itemTitle: string;
  actor: string;
  name: string;
  copy: string;
  submission: string;
  version: string;
};

function peerFromStudent(
  row: Pick<LearningRow, "item" | "metadata">,
  student: LearningRow["students"][number],
  itemTitle: string,
  name: string,
): TeachingPeer | null {
  if (!student.submission || !student.version) return null;
  return {
    itemId: row.item,
    itemTitle,
    actor: student.actor,
    name,
    copy: student.copy,
    submission: student.submission,
    version: student.version,
  };
}

export function normalizeScope(rows: LearningRow[], stored?: string) {
  if (rows.length === 1) return rows[0]!.item;
  if (stored && rows.some((row) => row.item === stored)) return stored;
  return "__all__";
}

// Every submitted exercise for one student inside a task, in exercise order.
// Excludes rows without a current submission from the effective progress view.
export function peerEntriesForStudent(
  rows: LearningRow[],
  actor: string,
  names: ReadonlyMap<string, string>,
): TeachingPeer[] {
  const result: TeachingPeer[] = [];
  rows.forEach((row, index) => {
    const itemTitle = learningItemTitle(row, index);
    const name = names.get(actor) ?? actor;
    for (const student of row.students) {
      if (student.actor !== actor) continue;
      const peer = peerFromStudent(row, student, itemTitle, name);
      if (peer) result.push(peer);
    }
  });
  return result;
}

function defaultPeerForActor(
  rows: LearningRow[],
  row: LearningRow,
  itemTitle: string,
  actor: string,
  name: string,
  names: ReadonlyMap<string, string>,
  scopeItem: string,
): TeachingPeer | null {
  if (scopeItem === "__all__") {
    // In the all-exercises view, open the latest submitted exercise for the
    // student and offer the exercise selector for the others.
    const entries = peerEntriesForStudent(
      rows,
      actor,
      new Map([...names, [actor, name]]),
    );
    return entries.at(-1) ?? null;
  }
  const student = row.students.find((entry) => entry.actor === actor);
  return student ? peerFromStudent(row, student, itemTitle, name) : null;
}

// Previous/next order follows the exact filtered student table order.
export function buildReviewPeers(
  rows: LearningRow[],
  scopeItem: string,
  names: ReadonlyMap<string, string>,
  query: string,
  statusFilter: StudentStatusFilter,
): TeachingPeer[] {
  const model = buildLearningModel(rows, scopeItem, names);
  const itemTitles = new Map(
    rows.map((row, index) => [row.item, learningItemTitle(row, index)]),
  );
  const rowsByItem = new Map(rows.map((row) => [row.item, row]));
  const visible = filterLearningStudents(model.students, query, statusFilter);
  const peers: TeachingPeer[] = [];
  for (const student of visible) {
    const row = rowsByItem.get(student.itemId);
    if (!row) continue;
    const title = itemTitles.get(student.itemId) ?? student.itemTitle;
    const peer = defaultPeerForActor(
      rows,
      row,
      title,
      student.actor,
      student.name,
      names,
      scopeItem,
    );
    if (peer) peers.push(peer);
  }
  return peers;
}

export function peerForStudent(
  rows: LearningRow[],
  scopeItem: string,
  actor: string,
  names: ReadonlyMap<string, string>,
): TeachingPeer | null {
  if (scopeItem === "__all__") {
    return peerEntriesForStudent(rows, actor, names).at(-1) ?? null;
  }
  const rowIndex = rows.findIndex((row) => row.item === scopeItem);
  const row = rowIndex >= 0 ? rows[rowIndex] : undefined;
  if (!row) return null;
  const name = names.get(actor) ?? actor;
  const student = row.students.find((entry) => entry.actor === actor);
  if (!student) return null;
  return peerFromStudent(row, student, learningItemTitle(row, rowIndex), name);
}

export function findPeerBySubmission(
  rows: LearningRow[],
  itemId: string,
  submission: string,
  names: ReadonlyMap<string, string>,
): TeachingPeer | null {
  const rowIndex = rows.findIndex((row) => row.item === itemId);
  const row = rowIndex >= 0 ? rows[rowIndex] : undefined;
  if (!row) return null;
  const title = learningItemTitle(row, rowIndex);
  for (const student of row.students) {
    if (student.submission !== submission) continue;
    const name = names.get(student.actor) ?? student.actor;
    return peerFromStudent(row, student, title, name);
  }
  return null;
}
