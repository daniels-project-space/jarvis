import { ConvexError, v } from "convex/values";
import { mutation, query } from "../_generated/server";
import { actorAuthArgs, requireActor } from "../controlAuth";
import { publicFile } from "./ingest-claim-stale-ms.impl";

const fileReviewState = v.union(
  v.literal("unreviewed"),
  v.literal("favorite"),
  v.literal("review_remove"),
);

// Review is deliberately metadata-only: it never schedules deletion, touches
// R2, or changes a thread/message link. "unreviewed" is the reversible clear.
export const setReviewState = mutation({
  args: { fileId: v.id("files"), reviewState: fileReviewState, ...actorAuthArgs },
  handler: async (ctx, args) => {
    await requireActor(ctx, args);
    const file = await ctx.db.get(args.fileId);
    if (!file || file.status === "deleted" || file.status === "deleting") return null;
    const now = Date.now();
    await ctx.db.patch(file._id, { reviewState: args.reviewState, updatedAt: now });
    return publicFile({ ...file, reviewState: args.reviewState, updatedAt: now });
  },
});

// Tool calls must be bound to the exact user message that attached the file.
// This is still metadata-only: no R2 operation or thread/message link changes.
export const setReviewStateForMessage = mutation({
  args: {
    messageId: v.id("chatMessages"),
    fileId: v.id("files"),
    reviewState: fileReviewState,
    ...actorAuthArgs,
  },
  handler: async (ctx, args) => {
    await requireActor(ctx, args);
    const message = await ctx.db.get(args.messageId);
    if (!message || message.role !== "user") {
      throw new ConvexError({ code: "INVALID_FILE_MESSAGE", message: "File review requires a user message" });
    }
    const attachment = await ctx.db
      .query("messageFiles")
      .withIndex("by_message_file", (q) => q.eq("messageId", message._id).eq("fileId", args.fileId))
      .first();
    if (!attachment) {
      throw new ConvexError({ code: "FILE_NOT_ATTACHED", message: "That file is not attached to this message" });
    }
    const file = await ctx.db.get(args.fileId);
    if (!file || file.status === "deleted" || file.status === "deleting") {
      throw new ConvexError({ code: "FILE_NOT_REVIEWABLE", message: "Attached file is unavailable for review" });
    }
    const now = Date.now();
    await ctx.db.patch(file._id, { reviewState: args.reviewState, updatedAt: now });
    return publicFile({ ...file, reviewState: args.reviewState, updatedAt: now });
  },
});

