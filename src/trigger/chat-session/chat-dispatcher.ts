import { schedules, task, tasks } from "@trigger.dev/sdk/v3";
import { FOREGROUND_DURABLE_RECOVERY_CRON } from "../foreground-policy";
import { dispatchForegroundRecoverySnapshot, loadForegroundRecoverySnapshot, type ForegroundRecoverySnapshot } from "../foreground-recovery";
import { convexCall } from "./convex-call";

// Recovery lane only: if an immediate trigger is lost between Vercel and
// Trigger, the next schedule drains the durable Convex queue.
export const chatDispatcher = schedules.task({
  id: "jarvis-chat-dispatcher",
  // A lost Trigger response remains ambiguous, so recover it durably rather
  // than terminally failing the turn. This intentionally matches the
  // foreground one-minute recovery boundary.
  cron: FOREGROUND_DURABLE_RECOVERY_CRON,
  queue: { name: "jarvis-foreground-recovery", concurrencyLimit: 1 },
  maxDuration: 60,
  run: async () => {
    const snapshot = await loadForegroundRecoverySnapshot(
      async () => {
        const result = await convexCall("mutation", "chatQueue:recoverySnapshot", {});
        return result as ForegroundRecoverySnapshot | null;
      },
      async () => {
        const [reaped, lease, pending] = await Promise.all([
          convexCall("mutation", "chatQueue:reapStuck", {})
            .then((result) => result as ForegroundRecoverySnapshot["reaped"] | null)
            .catch(() => null),
          convexCall("query", "chatQueue:runnerLeaseForWorker", {}) as Promise<{ updatedAt?: number } | null>,
          convexCall("query", "chatQueue:pendingSignal", {}) as Promise<{ messageId?: string; threadId?: string } | null>,
        ]);
        return {
          reaped: reaped ?? { requeued: 0, failed: 0, sessionsSettled: 0 },
          pending: pending?.messageId && pending.threadId
            ? { messageId: pending.messageId, threadId: pending.threadId }
            : null,
          warmRunner: Boolean(lease?.updatedAt && Date.now() - lease.updatedAt < 25_000),
        };
      },
    );
    return await dispatchForegroundRecoverySnapshot(snapshot, {
      requestRecovery: async ({ messageId, threadId }) => await convexCall(
        "mutation",
        "chatQueue:requestRecovery",
        { messageId, threadId },
      ),
      trigger: async (messageId, dispatchEpoch, threadId) => {
        const handle = await tasks.trigger(
          "jarvis-chat-turn",
          { source: "recovery", messageId, threadId, dispatchEpoch },
          { idempotencyKey: `jarvis-recovery-${messageId}-${dispatchEpoch}` },
        );
        return { id: handle.id };
      },
    });
  },
});

