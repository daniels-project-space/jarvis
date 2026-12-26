import { mutation, query } from "../_generated/server";
import { v } from "convex/values";
import { FOREGROUND_OWNER_TOOL_NAMES, isForegroundOwnerToolName, isToolBeltName, TOOL_BELTS } from "../../src/lib/tool-belts";
import { requireWorker } from "../controlAuth";
import { BROWSER_ERRAND_ID_RE, cancellationReceiptKey } from "./browser-errand-id-re.impl";

const FOREGROUND_OWNER_TOOL_MAX_USES_PER_TURN = 48;

export async function deleteTurnPrefetch(ctx: { db: any }, messageId: string) {
  const rows = await ctx.db
    .query("chatTurnPrefetches")
    .withIndex("by_message", (q: any) => q.eq("messageId", messageId))
    .take(4);
  for (const row of rows) await ctx.db.delete(row._id);
}

export async function deleteForegroundOwnerToolState(ctx: { db: any }, messageId: string) {
  const [grants, uses] = await Promise.all([
    ctx.db
      .query("chatTurnOwnerToolGrants")
      .withIndex("by_message", (q: any) => q.eq("messageId", messageId))
      .take(4),
    ctx.db
      .query("chatTurnOwnerToolUses")
      .withIndex("by_message", (q: any) => q.eq("messageId", messageId))
      .take(FOREGROUND_OWNER_TOOL_MAX_USES_PER_TURN + 1),
  ]);
  if (uses.length > FOREGROUND_OWNER_TOOL_MAX_USES_PER_TURN) {
    throw new Error("foreground owner tool receipt cleanup bound exceeded");
  }
  for (const row of grants) await ctx.db.delete(row._id);
  for (const row of uses) await ctx.db.delete(row._id);
}

type ForegroundOwnerToolLiveGrant = {
  toolNames: string[];
  browserErrandId?: string;
  calendarAndHubTodo?: true;
};

async function foregroundOwnerToolGrantForLiveClaim(
  ctx: { db: any },
  claim: { messageId: any; assistantId: any; claimToken: string },
): Promise<ForegroundOwnerToolLiveGrant> {
  const [message, assistant, grant, cancellation] = await Promise.all([
    ctx.db.get(claim.messageId),
    ctx.db.get(claim.assistantId),
    ctx.db
      .query("chatTurnOwnerToolGrants")
      .withIndex("by_message", (q: any) => q.eq("messageId", claim.messageId))
      .first(),
    ctx.db
      .query("ui")
      .withIndex("by_key", (q: any) => q.eq("key", cancellationReceiptKey(String(claim.messageId))))
      .first(),
  ]);
  const now = Date.now();
  if (
    !message || message.role !== "user"
    || !assistant || assistant.role !== "assistant"
    || assistant.status !== "streaming"
    || assistant.delivery !== "foreground"
    || assistant.parentMessageId !== message._id
    || assistant.threadId !== message.threadId
    || assistant.claimToken !== claim.claimToken
    || !grant || grant.messageId !== message._id
    || grant.threadId !== message.threadId
    || grant.expiresAt <= now
    || cancellation
  ) return { toolNames: [] };
  // This is the exact authenticated admission scope. Do not rescan the user
  // row here: the model, quoted text, or attachments must never expand it.
  // A legacy/generic browser grant is deliberately stripped: browser runs
  // require the owner-message ID that was persisted at admission.
  const browserErrandId = typeof grant.browserErrandId === "string"
    && BROWSER_ERRAND_ID_RE.test(grant.browserErrandId)
    ? grant.browserErrandId
    : undefined;
  const toolNames = [...FOREGROUND_OWNER_TOOL_NAMES].filter((name) =>
    Array.isArray(grant.toolNames)
    && grant.toolNames.includes(name)
    && (name !== "browser_errand_run" || Boolean(browserErrandId)),
  );
  return {
    toolNames,
    ...(toolNames.includes("icloud_calendar_create") && grant.calendarAndHubTodo === true
      ? { calendarAndHubTodo: true as const }
      : {}),
    ...(toolNames.includes("browser_errand_run") && browserErrandId ? { browserErrandId } : {}),
  };
}

// The Vercel foreground-owner endpoint is dispatch-authenticated, but this
// second worker-only fence is the authority: it ties every definition lookup
// to the current streaming assistant row and the exact claim token.
export const foregroundOwnerToolDefinitionsForWorker = query({
  args: {
    messageId: v.id("chatMessages"),
    assistantId: v.id("chatMessages"),
    claimToken: v.string(),
    belt: v.string(),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    if (!isToolBeltName(a.belt)) return { allowed: false, toolNames: [] as string[] };
    const grant = await foregroundOwnerToolGrantForLiveClaim(ctx, a);
    const toolNames = grant.toolNames.filter((name) => TOOL_BELTS[a.belt].has(name));
    return { allowed: toolNames.length > 0, toolNames };
  },
});

// One dynamic call ID can be redeemed at most once. This is deliberately a
// mutation rather than a query so a stale Trigger/Vercel retry cannot replay a
// Gmail draft or a Calendar proposal after the model has moved on.
export const redeemForegroundOwnerToolForWorker = mutation({
  args: {
    messageId: v.id("chatMessages"),
    assistantId: v.id("chatMessages"),
    claimToken: v.string(),
    callId: v.string(),
    toolName: v.string(),
    browserErrandId: v.optional(v.string()),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const toolName = a.toolName.trim();
    const callId = a.callId.trim();
    if (!isForegroundOwnerToolName(toolName) || !/^[A-Za-z0-9_.:-]{1,256}$/.test(callId)) {
      return { allowed: false };
    }
    const browserErrandId = a.browserErrandId?.trim();
    if (
      (toolName === "browser_errand_run" && (!browserErrandId || !BROWSER_ERRAND_ID_RE.test(browserErrandId)))
      || (toolName !== "browser_errand_run" && browserErrandId !== undefined)
    ) return { allowed: false };
    const grant = await foregroundOwnerToolGrantForLiveClaim(ctx, a);
    if (!grant.toolNames.includes(toolName)) return { allowed: false };
    if (toolName === "browser_errand_run" && grant.browserErrandId !== browserErrandId) {
      return { allowed: false };
    }
    const receiptKey = `${String(a.assistantId)}:${callId}`;
    const [existing, uses] = await Promise.all([
      ctx.db
        .query("chatTurnOwnerToolUses")
        .withIndex("by_receipt", (q: any) => q.eq("receiptKey", receiptKey))
        .first(),
      ctx.db
        .query("chatTurnOwnerToolUses")
        .withIndex("by_message", (q: any) => q.eq("messageId", a.messageId))
        .take(FOREGROUND_OWNER_TOOL_MAX_USES_PER_TURN + 1),
    ]);
    const browserRunAlreadyRedeemed = toolName === "browser_errand_run"
      && uses.some((use: any) => use.toolName === "browser_errand_run");
    if (existing || uses.length >= FOREGROUND_OWNER_TOOL_MAX_USES_PER_TURN || browserRunAlreadyRedeemed) {
      return { allowed: false };
    }
    // This insert is the irrevocable linearization point. Once it succeeds,
    // cancellation/recovery may retire the reply but cannot safely pretend a
    // provider request that starts immediately afterward did not happen.
    await ctx.db.insert("chatTurnOwnerToolUses", {
      receiptKey,
      messageId: a.messageId,
      assistantId: a.assistantId,
      callId,
      toolName,
      ...(browserErrandId ? { browserErrandId } : {}),
      committedAt: Date.now(),
    });
    return toolName === "browser_errand_run"
      ? { allowed: true, receiptKey }
      : { allowed: true };
  },
});

