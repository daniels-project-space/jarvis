import { query } from "../_generated/server";
import { deleteForegroundOwnerToolState, deleteTurnPrefetch } from "./foreground-owner-tool-definitions-for-worker.impl";
import { TURN_CANCELLATION_PREFIX } from "./chat-turn-stale-ms.impl";

export const BROWSER_ERRAND_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export async function deleteTurnEphemera(ctx: { db: any }, messageId: string) {
  await deleteTurnPrefetch(ctx, messageId);
  await deleteForegroundOwnerToolState(ctx, messageId);
}

export async function releaseGuestTurn(ctx: { db: any }, user: any) {
  if (
    !user ||
    user.role !== "user" ||
    user.guestSlotReleased ||
    !user.threadId.startsWith("guest:")
  )
    return;
  const guestId = user.threadId.slice("guest:".length);
  const limit = await ctx.db
    .query("chatGuestLimits")
    .withIndex("by_guest", (q: any) => q.eq("guestId", guestId))
    .first();
  await ctx.db.patch(user._id, { guestSlotReleased: true });
  if (limit)
    await ctx.db.patch(limit._id, {
      inFlight: Math.max(0, Number(limit.inFlight ?? 0) - 1),
    });
}

export async function settleSession(ctx: { db: any }, threadId: string) {
  const session = await ctx.db
    .query("chatSessions")
    .withIndex("by_thread", (q: any) => q.eq("threadId", threadId))
    .first();
  if (!session) return;
  const [pending, streaming] = await Promise.all([
    ctx.db
      .query("chatMessages")
      .withIndex("by_thread_status", (q: any) =>
        q.eq("threadId", threadId).eq("status", "pending"),
      )
      .first(),
    ctx.db
      .query("chatMessages")
      .withIndex("by_thread_status", (q: any) =>
        q.eq("threadId", threadId).eq("status", "streaming"),
      )
      .first(),
  ]);
  const stillWorking = Boolean(pending || streaming);
  await ctx.db.patch(session._id, {
    status: stillWorking ? "working" : "idle",
    lastActiveAt: Date.now(),
  });
}

export const cancellationReceiptKey = (messageId: string) =>
  `${TURN_CANCELLATION_PREFIX}:receipt:${messageId}`;

// A single warm-runner lease lets /api/chat avoid launching a cold container
// for every follow-up. The pending signal is subscribed over Convex's realtime
// channel, so an idle warm runner consumes no high-frequency polling reads.
export const RUNNER_KEY = "foregroundRunner";

