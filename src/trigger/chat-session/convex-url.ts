import { randomUUID } from "node:crypto";
import { ConvexClient } from "convex/browser";
import { api } from "../../../convex/_generated/api";
import { CAPABILITIES, INFRA_MAP, PERSONA, REMEMBER } from "../../lib/persona";
import { visualInitiativeDirective } from "../../lib/visual-initiative";
import { visibleTurnText } from "../../lib/host-context";
import { privateFileSourceKey } from "../../lib/chat-files";
import { shouldUseLunaFastLane } from "../model-policy";
import { resolveReadyClaimAttachments, type PrivateClaimAttachment } from "../private-attachment-fence";
import { FOREGROUND_HANDOFF_OVERLAP_MS, FOREGROUND_MAX_DURATION_SECONDS, FOREGROUND_PROCESS_EXIT_RESERVE_MS, type ForegroundTurnPayload } from "../foreground-policy";
import { CodexAppServer, type CodexTurnInput } from "../codex-app-server";
import { JARVIS_TOOL_INSTRUCTIONS } from "../agent-tool-bridge";
import { StreamPublisher } from "../stream-publisher";
import { convexCall, convexMutation } from "./convex-call";
import type { QueueClaim } from "./convex-call";

// Subscription brain: each queued chat turn runs the Codex CLI headlessly,
// with metered API keys blanked and only the subscription
// credential exposed. This is conversational—repository work is delegated to
// the durable agent runner. Bounded memory and project context come from Convex.

export const CONVEX_URL =
  process.env.CONVEX_URL ?? process.env.NEXT_PUBLIC_CONVEX_URL ?? "https://tangible-goose-318.convex.cloud";

// A normal foreground runner lives for just under four hours. Its successor
// initializes during the final ten-minute overlap, but the Convex lease is
// transferred only after the active owner has stopped admissions and released
// it. The finite safety reserve leaves Trigger time to cancel and clean up.
export const RUN_BUDGET_MS = FOREGROUND_MAX_DURATION_SECONDS * 1_000 - FOREGROUND_PROCESS_EXIT_RESERVE_MS;

export const HANDOFF_AFTER_MS = RUN_BUDGET_MS - FOREGROUND_HANDOFF_OVERLAP_MS;

export async function failForegroundStartup(message: string): Promise<never> {
  await convexMutation("incidents:report", {
    source: "jarvis-chat-turn",
    app: "jarvis",
    signature: `foreground-startup:${message.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 100)}`,
    message: `Foreground Jarvis could not start: ${message}`,
  }).catch(() => undefined);
  throw new Error(message);
}

export async function settleUnclaimedForegroundStartupFailure(payload: ForegroundTurnPayload) {
  const dispatchEpoch = payload.dispatchEpoch;
  if (
    !payload.messageId
    || !payload.threadId
    || typeof dispatchEpoch !== "number"
    || !Number.isSafeInteger(dispatchEpoch)
    || dispatchEpoch < 0
  ) return false;
  // This hook runs only once Trigger has exhausted retries. Convex settles
  // the original wake-up only while its durable dispatch epoch is unchanged
  // and unclaimed; a concurrent recovery always wins instead of losing a live
  // reply to a delayed failure hook.
  return await convexMutation("chatQueue:failPendingStartup", {
    messageId: payload.messageId,
    threadId: payload.threadId,
    expectedDispatchEpoch: dispatchEpoch,
  }).catch(() => false);
}

export function waitForPending(
  client: ConvexClient,
  workerToken: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    let unsubscribe = () => {};
    const finish = (value: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", aborted);
      unsubscribe();
      resolve(value);
    };
    const aborted = () => finish(false);
    const timer = setTimeout(() => finish(false), timeoutMs);
    signal?.addEventListener("abort", aborted, { once: true });
    unsubscribe = client.onUpdate(
      api.chatQueue.pendingSignal,
      { workerToken },
      (pending) => { if (pending) finish(true); },
      () => finish(false),
    );
  });
}

export async function refreshClaimAttachments(claim: Pick<QueueClaim, "userMessageId" | "attachments">) {
  return await resolveReadyClaimAttachments(claim.attachments, async () => await convexCall(
    "query",
    "files:contextForMessage",
    { messageId: claim.userMessageId },
  ));
}

export class PrivateAttachmentFenceChangedError extends Error {
  constructor() {
    super("private attachment changed before model admission");
    this.name = "PrivateAttachmentFenceChangedError";
  }
}

/** This mutation is called by CodexAppServer's `beforeTurn` hook, immediately
 * before private context can cross the app-server protocol. It accepts the
 * exact already-materialized source identities or fails closed. */
async function acquireClaimAttachmentLease(
  claim: Pick<QueueClaim, "threadId" | "userMessageId" | "assistantId" | "claimToken">,
  leaseId: string,
  attachments: readonly PrivateClaimAttachment[],
): Promise<boolean> {
  if (!attachments.length) return true;
  try {
    const result = await convexMutation("files:acquireTurnFileLeases", {
      threadId: claim.threadId,
      messageId: claim.userMessageId,
      assistantId: claim.assistantId,
      claimToken: claim.claimToken,
      leaseId,
      sources: attachments.map((file) => ({
        fileId: file.fileId,
        sourceKey: privateFileSourceKey(file),
      })),
    }) as { leaseId?: unknown; leased?: unknown };
    return Boolean(result && result.leaseId === leaseId && result.leased === true);
  } catch {
    return false;
  }
}

async function releaseClaimAttachmentLease(
  claim: Pick<QueueClaim, "threadId" | "userMessageId" | "assistantId" | "claimToken">,
  leaseId: string | undefined,
): Promise<boolean> {
  if (!leaseId) return true;
  return Boolean(await convexMutation("files:releaseTurnFileLeases", {
    threadId: claim.threadId,
    messageId: claim.userMessageId,
    assistantId: claim.assistantId,
    claimToken: claim.claimToken,
    leaseId,
  }).catch(() => false));
}

type PrivateAttachmentFence = {
  beforeTurn?: () => Promise<void>;
  onTurnRequestWritten?: () => void;
  onTurnAccepted?: () => Promise<void>;
  requestWasWritten?: () => boolean;
  cleanup?: () => Promise<void>;
};

export function createPrivateAttachmentFence(
  claim: Pick<QueueClaim, "threadId" | "userMessageId" | "assistantId" | "claimToken">,
  attachments: readonly PrivateClaimAttachment[],
): PrivateAttachmentFence {
  if (!attachments.length) return {};
  const leaseId = randomUUID();
  let held = false;
  let requestWritten = false;
  let released = false;
  const release = async () => {
    if (!held || released) return true;
    const didRelease = await releaseClaimAttachmentLease(claim, leaseId);
    if (didRelease) released = true;
    return didRelease;
  };
  return {
    beforeTurn: async () => {
      if (!(await acquireClaimAttachmentLease(claim, leaseId, attachments))) {
        throw new PrivateAttachmentFenceChangedError();
      }
      held = true;
    },
    onTurnRequestWritten: () => { requestWritten = true; },
    onTurnAccepted: async () => {
      if (!(await release())) {
        // The app server interrupts the just-admitted turn when this rejects.
        // Keeping the durable row until expiry is conservative for an
        // ambiguous admission and prevents cleanup overtaking it.
        throw new Error("private source lease could not be released after model admission");
      }
    },
    requestWasWritten: () => requestWritten,
    cleanup: async () => {
      // Once bytes have crossed the protocol we cannot know whether a failed
      // request was admitted. Keep the short fence until acknowledgement or
      // expiry; otherwise release immediately.
      if (!requestWritten) await release();
    },
  };
}

function conversationPreamble() {
  return PERSONA +
    `\n\n${CAPABILITIES}\n\n${INFRA_MAP}\n\n${REMEMBER}\n\n` +
    JARVIS_TOOL_INSTRUCTIONS + " " +
    `When Daniel's request implies a supported visual or live-data capability, execute the most specific safe tool before the final reply; never claim that you cannot show a map, chart, weather, search result, briefing, planner, or document when its tool is available. Then keep the default spoken reply to one concise sentence. Never narrate context, memory, shell commands, or tool plumbing.`;
}

// Luna is picked by pickConversationTier() only for short greetings and
// acknowledgements. On a cold runner, routing it onto the main conversation
// thread pays for thread/start's full baseInstructions — PERSONA plus the
// entire CAPABILITIES tool-routing manual and INFRA_MAP — just to say "hi".
// This keeps the same voice and full tool-bridge access (dynamic tools are
// wired at the app-server level below, not in this text) while dropping the
// routing/infra reference manual a greeting never needs. It only governs the
// one-time cost of starting the dedicated fast-lane thread in processChatQueue
// below; terra/sol always use the full conversationPreamble() on the main
// thread, unchanged.
function lunaFastPreamble() {
  return PERSONA +
    `\n\n${REMEMBER}\n\n` +
    JARVIS_TOOL_INSTRUCTIONS + " " +
    `Keep the default spoken reply to one concise sentence. Never narrate context, memory, shell commands, or tool plumbing.`;
}

export async function runTurn(
  server: CodexAppServer,
  conversationId: string,
  assistantId: string,
  claimToken: string,
  userText: string,
  history: { role: string; text: string }[],
  contextBlock: CodexTurnInput["contextBlock"],
  imageInputs: NonNullable<CodexTurnInput["imageInputs"]>,
  model: string,
  hasPrivateFiles: boolean,
  invocationContext: CodexTurnInput["invocationContext"],
  toolHostContext: CodexTurnInput["toolHostContext"],
  cancellationAbort: AbortController,
  beforePrivateSourceTurn?: () => Promise<void>,
  onPrivateSourceRequestWritten?: () => void,
  onPrivateSourceAdmitted?: () => Promise<void>,
  onStage?: (stage: "codexAck" | "firstDelta" | "firstConvexPaint") => void,
){
  const publisher = new StreamPublisher(
    (text, revision) => convexMutation("chatQueue:updateStream", { messageId: assistantId, claimToken, text, revision }),
    350,
    () => onStage?.("firstConvexPaint"),
    () => cancellationAbort.abort(),
  );
  publisher.start();
  try {
    const visualDirective = visualInitiativeDirective(visibleTurnText(userText));
    const freshContext = Promise.resolve(contextBlock).then((value) =>
      `${value}\n\nCurrent date: ${new Date().toDateString()}.` +
        (visualDirective ? `\n\n${visualDirective}` : ""),
    );
    let sawDelta = false;
    const result = await server.runTurn({
      conversationId,
      userText,
      history,
      contextBlock: freshContext,
      imageInputs,
      preamble: shouldUseLunaFastLane(userText, model) ? lunaFastPreamble() : conversationPreamble(),
      modelTier: model,
      allowTools: true,
      invocationContext,
      ...(toolHostContext ? { toolHostContext } : {}),
      signal: cancellationAbort.signal,
      ...(beforePrivateSourceTurn ? { beforeTurn: beforePrivateSourceTurn } : {}),
      ...(onPrivateSourceRequestWritten ? { onTurnRequestWritten: onPrivateSourceRequestWritten } : {}),
      ...(onPrivateSourceAdmitted ? { onTurnAccepted: onPrivateSourceAdmitted } : {}),
      onTurnStarted: () => onStage?.("codexAck"),
      onDelta: (delta) => {
        if (!sawDelta) {
          sawDelta = true;
          onStage?.("firstDelta");
        }
        publisher.push(delta);
      },
    });
    return { ...result, sessionId: result.threadId };
  } finally {
    // This is the decisive ordering barrier: no stream mutation remains alive
    // when processChatQueue writes the final answer.
    // Finalize writes the authoritative complete answer. Drain paints already
    // in flight, but do not serialize a redundant final snapshot before it.
    await publisher.close({ flushFinal: false });
    if (hasPrivateFiles) server.forgetConversation(conversationId);
  }
}

