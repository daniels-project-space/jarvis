import { v } from "convex/values";
import { query } from "../_generated/server";
import { actorAuthArgs, requireActor } from "../controlAuth";
import { messageFileManifests } from "../fileHelpers";

export const contextForMessage = query({
  args: { messageId: v.id("chatMessages"), ...actorAuthArgs },
  handler: async (ctx, args) => {
    await requireActor(ctx, args);
    return await messageFileManifests(ctx, args.messageId);
  },
});

