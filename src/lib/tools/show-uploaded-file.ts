import "server-only";
import { convexMutation, convexQuery } from "../context";
import { readyPrivateFilePanel } from "../private-file-panel";
import type { ToolInvocationContext } from "../tool-invocation-context";
import type { PrivateUploadedFilePanelRecord } from "./trip-finalize-tool";
import { activeThread } from "./show-results-panel";

export async function showUploadedFile(args: Record<string, unknown>): Promise<string> {
  const fileId = String(args.file_id ?? "").trim();
  if (!fileId) return "TOOL DID NOTHING: no file_id passed.";
  const file = await convexQuery("files:getForOwner", { fileId }).catch(() => null) as PrivateUploadedFilePanelRecord | null;
  if (!file || file.status === "deleted") return "TOOL DID NOTHING: the selected file is not available.";
  const panel = readyPrivateFilePanel({
    fileId: String(file._id ?? fileId),
    name: String(file.originalName ?? ""),
    relativePath: String(file.relativePath ?? ""),
    // This must be the server-side detected MIME, never the declared upload
    // type: a client cannot turn arbitrary bytes into browser-rendered content.
    mimeType: String(file.detectedMimeType ?? ""),
    status: String(file.status ?? ""),
  });
  if (!panel) {
    if (file.status === "stored_only") {
      return "TOOL DID NOTHING: the selected file is stored-only, so it cannot be safely opened in Jarvis yet. It remains private and can be retried from Library.";
    }
    if (file.status !== "ready") {
      return `TOOL DID NOTHING: the selected file is not ready for private display yet (status: ${String(file.status ?? "unknown").slice(0, 40)}).`;
    }
    return "TOOL DID NOTHING: the selected ready file is not a safely detected image, video, or PDF that Jarvis can open privately.";
  }

  const requestedTitle = String(args.title ?? "").trim().replace(/\s+/g, " ").slice(0, 120);
  const title = requestedTitle || panel.title;
  const downloadUrl = `${panel.value}?download=1`;
  const threadId = await activeThread();
  let panelShown = true;
  try {
    await convexMutation("ui:setPanel", { type: panel.type, value: panel.value, title });
  } catch {
    panelShown = false;
  }
  let cardPosted = true;
  try {
    await convexMutation("chatQueue:postCard", {
      threadId,
      type: panel.type,
      value: panel.value,
      title,
      downloadUrl,
    });
  } catch {
    cardPosted = false;
  }
  if (!panelShown || !cardPosted) {
    return `The selected ready ${panel.kind} stayed private${panelShown ? "" : ", but could not be shown on screen"}${cardPosted ? "" : ", and its authenticated download card could not be posted"}.`;
  }
  return `Opened the selected ready ${panel.kind} on screen and attached an owner-authenticated download card.`;
}

const FILE_REVIEW_STATES = new Set(["unreviewed", "favorite", "review_remove"] as const);

type FileReviewState = typeof FILE_REVIEW_STATES extends Set<infer State> ? State : never;

export async function reviewUploadedFile(args: any, invocationContext?: ToolInvocationContext): Promise<string> {
  const fileId = String(args.file_id ?? "").trim();
  if (!fileId) return "TOOL DID NOTHING: no file_id passed.";
  const candidateState = String(args.review_state ?? "").trim();
  if (!FILE_REVIEW_STATES.has(candidateState as FileReviewState)) {
    return "TOOL DID NOTHING: review_state must be unreviewed, favorite, or review_remove.";
  }
  const messageId = invocationContext?.userMessageId;
  if (!messageId) {
    return "TOOL DID NOTHING: this review needs trusted current-message provenance.";
  }
  const reviewState = candidateState as FileReviewState;
  const reviewed = await convexMutation("files:setReviewStateForMessage", {
    messageId,
    fileId,
    reviewState,
  }).catch(() => null) as { reviewState?: FileReviewState } | null;
  if (!reviewed || reviewed.reviewState !== reviewState) {
    return "TOOL DID NOTHING: the selected file is not attached to this message or is no longer available for review.";
  }
  if (reviewState === "favorite") {
    return "Saved the exact attached file as a favourite. Its private bytes and chat links were left untouched.";
  }
  if (reviewState === "review_remove") {
    return "Marked the exact attached file for removal review. Nothing was deleted; it remains available until Daniel explicitly deletes it from the review list.";
  }
  return "Cleared the review marker on the exact attached file. Nothing was deleted.";
}

