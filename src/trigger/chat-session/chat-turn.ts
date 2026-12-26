import { task } from "@trigger.dev/sdk/v3";
import { FOREGROUND_CONCURRENCY, FOREGROUND_LANE_MAX_DURATION_SECONDS, FOREGROUND_QUEUE, type ForegroundTurnPayload } from "../foreground-policy";
import { settleUnclaimedForegroundStartupFailure } from "./convex-url";
import { processChatQueue } from "./process-chat-queue";

// Initial and recovery turns enter the primary lane. Its owner prewarms the
// alternate lane only at the four-hour handoff boundary.
export const chatTurn = task({
  id: "jarvis-chat-turn",
  retry: { maxAttempts: 1 },
  queue: { name: FOREGROUND_QUEUE, concurrencyLimit: FOREGROUND_CONCURRENCY },
  machine: "small-1x",
  maxDuration: FOREGROUND_LANE_MAX_DURATION_SECONDS,
  onFailure: async ({ payload }) => {
    await settleUnclaimedForegroundStartupFailure(payload);
  },
  run: async (payload: ForegroundTurnPayload) => processChatQueue(payload, "primary"),
});

// The alternate lane is always prewarmed by the primary lane, and then
// prewarms the primary lane on its own handoff. Its queue is unoccupied while
// the primary lane owns the authoritative Convex lease.
export const chatHandoff = task({
  id: "jarvis-chat-handoff",
  retry: { maxAttempts: 1 },
  queue: { name: "jarvis-foreground-handoff", concurrencyLimit: 1 },
  machine: "small-1x",
  maxDuration: FOREGROUND_LANE_MAX_DURATION_SECONDS,
  onFailure: async ({ payload }) => {
    await settleUnclaimedForegroundStartupFailure(payload);
  },
  run: async (payload: ForegroundTurnPayload) => processChatQueue({ ...payload, source: "warm-handoff" }, "handoff"),
});

