import type { Id } from "../../../convex/_generated/dataModel";
import type { ChatThreadFileCatalogItem } from "../../lib/chat-files";
import type { PrivateClaimAttachment } from "../private-attachment-fence";
import { callForegroundConvex } from "../foreground-convex-call";
import { CONVEX_URL } from "./convex-url";

export async function convexCall(kind: "query" | "mutation", path: string, args: unknown) {
  const workerToken = process.env.JARVIS_WORKER_TOKEN;
  if (!workerToken) throw new Error("JARVIS_WORKER_TOKEN is not configured");
  return await callForegroundConvex(CONVEX_URL, workerToken, kind, path, args);
}

export async function convexMutation(path: string, args: unknown) {
  return convexCall("mutation", path, args);
}

export type QueueClaim = {
  threadId: string;
  guest?: boolean;
  userText: string;
  requestId?: string;
  userMessageId: Id<"chatMessages">;
  assistantId: Id<"chatMessages">;
  claimToken: string;
  ownerToolAccess?: boolean;
  ownerToolNames?: string[];
  ownerCalendarAndHubTodo?: true;
  attemptCount: number;
  history: Array<{ role: string; text: string }>;
  researchPrefetch?: { basis: string; context: string; expiresAt: number };
  attachments: PrivateClaimAttachment[];
  fileCatalog: ChatThreadFileCatalogItem[];
};

