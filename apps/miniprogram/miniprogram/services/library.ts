import { listDocuments, retainCopy } from "./api";
import type { Client } from "./client";
import { libraryAssignmentIds } from "./view";

export async function putAssignmentIntoLibrary(
  client: Client,
  assignmentId: string,
  version: string,
): Promise<"already" | "added"> {
  const documents = await listDocuments(client);
  if (libraryAssignmentIds(documents).has(assignmentId)) return "already";
  await retainCopy(client, assignmentId, version);
  return "added";
}
