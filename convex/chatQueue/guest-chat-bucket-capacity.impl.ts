import { query } from "../_generated/server";
import { ConvexError } from "convex/values";

const GUEST_CHAT_BUCKET_CAPACITY = 3;

const GUEST_CHAT_REFILL_MS = 2 * 60_000;

const GUEST_CHAT_DAILY_LIMIT = 24;

const GUEST_CHAT_MAX_IN_FLIGHT = 2;

const utcDay = (now: number) => new Date(now).toISOString().slice(0, 10);

async function admitGuestTurn(ctx: { db: any }, guestId: string, now: number) {
  const existing = await ctx.db
    .query("chatGuestLimits")
    .withIndex("by_guest", (q: any) => q.eq("guestId", guestId))
    .first();
  const day = utcDay(now);
  const dayChanged = existing?.day !== day;
  const tokens = Math.min(
    GUEST_CHAT_BUCKET_CAPACITY,
    Number(existing?.tokens ?? GUEST_CHAT_BUCKET_CAPACITY) +
      Math.max(0, now - Number(existing?.refilledAt ?? now)) /
        GUEST_CHAT_REFILL_MS,
  );
  const dailyCount = dayChanged ? 0 : Number(existing?.dailyCount ?? 0);
  const inFlight = Number(existing?.inFlight ?? 0);
  const retryAfterMs = Math.max(
    1_000,
    Math.ceil((1 - tokens) * GUEST_CHAT_REFILL_MS),
  );
  if (
    inFlight >= GUEST_CHAT_MAX_IN_FLIGHT ||
    tokens < 1 ||
    dailyCount >= GUEST_CHAT_DAILY_LIMIT
  ) {
    throw new ConvexError({
      code: "GUEST_CHAT_RATE_LIMITED",
      reason:
        inFlight >= GUEST_CHAT_MAX_IN_FLIGHT
          ? "too_many_active_turns"
          : dailyCount >= GUEST_CHAT_DAILY_LIMIT
            ? "daily_limit"
            : "token_bucket",
      retryAfterMs:
        dailyCount >= GUEST_CHAT_DAILY_LIMIT ? 60 * 60_000 : retryAfterMs,
    });
  }
  const next = {
    guestId,
    tokens: tokens - 1,
    refilledAt: now,
    day,
    dailyCount: dailyCount + 1,
    inFlight: inFlight + 1,
  };
  if (existing) await ctx.db.patch(existing._id, next);
  else await ctx.db.insert("chatGuestLimits", next);
}

