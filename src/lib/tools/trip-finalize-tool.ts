import "server-only";
import { convexMutation, convexQuery } from "../context";
import { privateR2Get } from "../private-r2";
import { transcribableMediaKind } from "../media-types";
import { resolveProjectSourceAdmission } from "../source-admission-server";
import type { ProjectSourceAdmission } from "../source-admission";
import { canonicalizeRepository } from "../workflow-contract";
import type { ToolInvocationContext } from "../tool-invocation-context";
import { activeThread, creationFiling, exactTravelWorkspace } from "./show-results-panel";

export async function tripFinalizeTool(args: any, invocationContext?: ToolInvocationContext): Promise<string> {
  const { getTrip, saveTrip, computeTransfer, buildItinerary, refreshTripItineraryRoutes, saveTripItinerary, lockTripDraft } = await import("../travel");
  const workspace = exactTravelWorkspace(args);
  if (workspace.error) return workspace.error;
  if (!workspace.workspace) return "TRIP ID MISSING — finalize the exact draft_id or creation_id shown on screen, never whichever trip happens to be newest.";
  const draftContext = workspace.workspace.storage === "draft"
    ? { storage: "draft" as const, ...(invocationContext?.userMessageId ? { sourceMessageId: invocationContext.userMessageId } : {}) }
    : undefined;
  const t = await getTrip(workspace.workspace.id, draftContext);
  if (!t) return `${workspace.workspace.field} ${workspace.workspace.id} was not found.`;
  const { doc } = t;
  if (doc.includeFlights !== false && doc.flights.length && !doc.locked.flight)
    return "Choose and lock a specific flight first — I won't silently select option one.";
  if (!doc.locked.stay) return "Lock a hotel first (trip_update lock_stay) — the itinerary and transfer hang off it.";
  if (!doc.transfer) doc.transfer = await computeTransfer(doc);
  doc.itinerary = await refreshTripItineraryRoutes(doc, buildItinerary(doc));
  const calNote = args.add_to_calendar === true
    ? " Calendar sync was requested, but no calendar items were created: protected owner approval is unavailable from this tool."
    : "";
  doc.status = "planned";
  if (t.storage === "draft") {
    await saveTrip(t.id, doc, true, draftContext ?? { storage: "draft" });
    const locked = await lockTripDraft(t.id, doc, { sourceMessageId: invocationContext?.userMessageId });
    return (
      `Trip locked in: ${doc.itinerary?.length} days planned, total ≈ £${doc.totals?.total} of £${doc.budgetGbp}.` +
      calNote +
      (locked.mindmapCreationId ? " Interactive trip map saved to the creations library." : "") +
      " The full permanent plan is on screen. Speak one short confident summary."
    );
  }
  await saveTrip(t.id, doc);
  // This one mutation either updates the verified linked canvas or creates it
  // beside the trip. It is idempotent and cannot leave a legacy retry with an
  // orphaned mind map.
  const finalized = await saveTripItinerary(
    t.id,
    doc,
    doc.itinerary ?? [],
    undefined,
    { storage: "creation" },
    true,
  );
  const mapId = finalized?.mindmapCreationId ?? doc.mindmapCreationId ?? "";
  return (
    `Trip locked in: ${doc.itinerary?.length} days planned, total ≈ £${doc.totals?.total} of £${doc.budgetGbp}.` +
    calNote +
    (mapId ? ` Interactive trip map saved to the creations library.` : "") +
    ` The full plan is on screen. Speak one short confident summary.`
  );
}

export async function creationsList(args: any): Promise<string> {
  const kind = ["board", "scene", "canvas", "chart", "image", "pdf", "doc", "trip"].includes(String(args.kind)) ? String(args.kind) : undefined;
  const folder = args.folder ? String(args.folder).slice(0, 160) : undefined;
  const rows: any[] = (await convexQuery("creations:list", { kind, folder, limit: 30 })) ?? [];
  await convexMutation("ui:setPanel", { type: "creations", value: JSON.stringify({ kind: kind ?? null, folder: folder ?? null }), title: "saved work" });
  if (!rows.length) return "The creations library is empty so far — everything I make from now on lands there.";
  return (
    `Creations library is on screen (${rows.length} items). Latest: ` +
    rows.slice(0, 6).map((r) => `${r.kind} "${r.title}"`).join(", ") +
    "."
  );
}

export async function resolveMissionProjectAdmissions(
  repositories: readonly (string | null | undefined)[],
): Promise<ProjectSourceAdmission[]> {
  const scopes = new Map<string, string | undefined>();
  for (const repository of repositories.length ? repositories : [undefined]) {
    const raw = repository?.trim();
    const canonical = raw ? canonicalizeRepository(raw, { allowShortName: true }) : null;
    if (raw && !canonical) throw new Error("Repository is not a canonical JARVIS project");
    scopes.set(canonical ?? "evidence", canonical ?? undefined);
  }
  return await Promise.all([...scopes.values()].map((repository) => resolveProjectSourceAdmission(repository)));
}

export function admittedProject(
  admissions: readonly ProjectSourceAdmission[],
  repository?: string | null,
): ProjectSourceAdmission {
  const canonical = repository ? canonicalizeRepository(repository, { allowShortName: true }) : null;
  const admission = admissions.find((candidate) => candidate.repository === (canonical ?? undefined));
  if (!admission) throw new Error(`Mission lost project admission for ${canonical ?? "evidence"}`);
  return admission;
}

export async function openFileAsDoc(args: any): Promise<string> {
  const fileId = String(args.file_id ?? "").trim();
  if (!fileId) return "TOOL DID NOTHING: no file_id passed.";
  const file: any = await convexQuery("files:getForOwner", { fileId }).catch(() => null);
  if (!file || file.status === "deleted") return "TOOL DID NOTHING: file not found.";
  if (file.status !== "ready") {
    return `TOOL DID NOTHING: the selected file is not ready for an editable document (status: ${String(file.status ?? "unknown").slice(0, 40)}).`;
  }
  if (!file.extractedTextR2Key) {
    return `TOOL DID NOTHING: "${file.originalName}" has no extracted text available (status: ${file.status}). Only text-bearing files (pdf, docx, csv, plain text) can open as a doc.`;
  }
  const upstream = await privateR2Get(file.extractedTextR2Key).catch(() => null);
  if (!upstream || !upstream.ok) return "TOOL DID NOTHING: couldn't read the extracted text for that file.";
  const MAX_DOC_BYTES = 1_500_000;
  const raw = new Uint8Array(await upstream.arrayBuffer());
  const bounded = raw.byteLength > MAX_DOC_BYTES ? raw.slice(0, MAX_DOC_BYTES) : raw;
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bounded);
  if (!text.trim()) return "TOOL DID NOTHING: extracted text is empty.";
  const title = String(args.title ?? file.originalName ?? "Document").slice(0, 80);
  const filing = await creationFiling(args, "documents");
  const id = await convexMutation("creations:create", {
    kind: "doc",
    title,
    data: text,
    sourceFiles: [{ fileId: String(file._id ?? fileId), name: String(file.originalName ?? title) }],
    ...filing,
  });
  await convexMutation("ui:setPanel", { type: "doc", value: JSON.stringify({ creationId: id }), title: `doc · ${title}` });
  const words = text.trim().split(/\s+/).length;
  return `Opened "${title}" as an editable doc (${words} words, creation_id ${id}) from ${file.originalName}. It updates LIVE on screen — discuss it briefly, don't read it out. To revise it, call draft with creation_id "${id}" and the full new text.`;
}

type PrivateUploadedTranscriptRecord = {
  _id?: string;
  originalName?: string;
  relativePath?: string;
  status?: string;
  detectedMimeType?: string;
  extractedTextR2Key?: string;
  extractedChars?: number;
  summary?: string;
};

/**
 * The transcript view has a deliberately narrower contract than a generic
 * document opener: media must already have passed ingestion, and this only
 * reads the derived text object. Original media bytes and R2 keys never reach
 * the panel, creation metadata, chat card, or model-facing response.
 */
export async function openUploadedTranscript(args: Record<string, unknown>): Promise<string> {
  const fileId = String(args.file_id ?? "").trim();
  if (!fileId) return "TOOL DID NOTHING: no file_id passed.";
  const file = await convexQuery("files:getForOwner", { fileId }).catch(() => null) as PrivateUploadedTranscriptRecord | null;
  if (!file || file.status === "deleted") return "TOOL DID NOTHING: the selected file is not available.";
  if (file.status !== "ready") {
    return `TOOL DID NOTHING: the selected file is not ready for a private transcript yet (status: ${String(file.status ?? "unknown").slice(0, 40)}).`;
  }

  const mediaKind = transcribableMediaKind(file.detectedMimeType ?? "");
  if (!mediaKind) {
    return "TOOL DID NOTHING: the selected ready file is not a safely detected supported audio or video upload.";
  }
  const sourceName = String(file.relativePath || file.originalName || "Uploaded media").trim().slice(0, 160) || "Uploaded media";
  if (!file.extractedTextR2Key) {
    const noSpeechDetected = /\bno speech was detected\b/i.test(String(file.summary ?? ""));
    return noSpeechDetected
      ? `TOOL DID NOTHING: "${sourceName}" was processed but no speech transcript was indexed. Jarvis will not pretend it can inspect the ${mediaKind} contents.`
      : `TOOL DID NOTHING: "${sourceName}" does not have an indexed private transcript available. Jarvis will not pretend it can inspect the ${mediaKind} contents.`;
  }

  const upstream = await privateR2Get(file.extractedTextR2Key).catch(() => null);
  if (!upstream || !upstream.ok) return "TOOL DID NOTHING: couldn't read the private transcript for that file.";
  const MAX_TRANSCRIPT_BYTES = 1_500_000;
  const raw = new Uint8Array(await upstream.arrayBuffer());
  const bounded = raw.byteLength > MAX_TRANSCRIPT_BYTES ? raw.slice(0, MAX_TRANSCRIPT_BYTES) : raw;
  const transcript = new TextDecoder("utf-8", { fatal: false }).decode(bounded).trim();
  if (!transcript) {
    return `TOOL DID NOTHING: the private transcript for "${sourceName}" is empty, so Jarvis will not pretend it can inspect the ${mediaKind} contents.`;
  }

  const requestedTitle = String(args.title ?? "").trim().replace(/\s+/g, " ").slice(0, 100);
  const title = requestedTitle || `Transcript · ${sourceName}`.slice(0, 120);
  const filing = await creationFiling(args, "transcripts");
  const id = await convexMutation("creations:create", {
    kind: "doc",
    title,
    data: transcript,
    sourceFiles: [{ fileId: String(file._id ?? fileId), name: String(file.originalName ?? sourceName) }],
    ...filing,
  });
  await convexMutation("ui:setPanel", { type: "doc", value: JSON.stringify({ creationId: id }), title: `transcript · ${sourceName}`.slice(0, 120) });
  return `Opened the already-indexed private ${mediaKind} transcript for "${sourceName}" (${transcript.length.toLocaleString("en-US")} characters). It is linked to the original upload; this did not start a new transcription or claim any unprocessed media analysis.`;
}

const READY_UPLOADED_IMAGE_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

export async function showUploadedImage(args: any): Promise<string> {
  const fileId = String(args.file_id ?? "").trim();
  if (!fileId) return "TOOL DID NOTHING: no file_id passed.";
  const file: any = await convexQuery("files:getForOwner", { fileId }).catch(() => null);
  if (!file || file.status === "deleted") return "TOOL DID NOTHING: the selected file is not available.";
  if (file.status === "stored_only") {
    return "TOOL DID NOTHING: the selected file is stored-only, so it cannot be shown as a ready image or given an image download card.";
  }
  if (file.status !== "ready") {
    return `TOOL DID NOTHING: the selected file is not ready for image display yet (status: ${String(file.status ?? "unknown").slice(0, 40)}).`;
  }
  const detectedMimeType = String(file.detectedMimeType ?? "").trim().toLowerCase();
  if (!READY_UPLOADED_IMAGE_MIME_TYPES.has(detectedMimeType)) {
    return "TOOL DID NOTHING: the selected ready file is not a safely detected JPEG, PNG, or WebP image.";
  }

  const safeFileId = encodeURIComponent(String(file._id ?? fileId));
  const fileUrl = `/api/files/${safeFileId}`;
  const downloadUrl = `${fileUrl}?download=1`;
  const fallbackTitle = String(file.originalName ?? "Uploaded image").trim().slice(0, 120) || "Uploaded image";
  const requestedTitle = String(args.title ?? "").trim().replace(/\s+/g, " ").slice(0, 120);
  const title = requestedTitle || fallbackTitle;
  const threadId = await activeThread();
  let panelShown = true;
  try {
    await convexMutation("ui:setPanel", { type: "image", value: fileUrl, title });
  } catch {
    panelShown = false;
  }
  let cardPosted = true;
  try {
    await convexMutation("chatQueue:postCard", {
      threadId,
      type: "image",
      value: fileUrl,
      title,
      downloadUrl,
    });
  } catch {
    cardPosted = false;
  }
  if (!panelShown || !cardPosted) {
    return `The selected ready image stayed private${panelShown ? "" : ", but could not be shown on screen"}${cardPosted ? "" : ", and its authenticated download card could not be posted"}.`;
  }
  return "Opened the selected ready image on screen and attached an owner-authenticated download card.";
}

export type PrivateUploadedFilePanelRecord = {
  _id?: string;
  originalName?: string;
  relativePath?: string;
  status?: string;
  detectedMimeType?: string;
};

