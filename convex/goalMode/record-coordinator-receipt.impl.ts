import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";

function receiptError(value: unknown): string | undefined {
  if (!value) return undefined;
  return String(value).slice(0, 1000);
}

function receiptCount(value: unknown): number {
  return Math.max(0, Math.min(100, Number(value) || 0));
}

export const recordCoordinatorReceipt = mutation({
  args: {
    deploymentVersion: v.string(),
    demand: v.object({
      needed: v.boolean(),
      reasons: v.array(v.string()),
      error: v.optional(v.string()),
    }),
    controls: v.object({
      checked: v.number(),
      applied: v.number(),
      blocked: v.number(),
      error: v.optional(v.string()),
    }),
    revisions: v.object({
      checked: v.number(),
      applied: v.number(),
      blocked: v.number(),
      error: v.optional(v.string()),
    }),
    external: v.object({
      checked: v.number(),
      updated: v.number(),
      blocked: v.number(),
      error: v.optional(v.string()),
    }),
    wakeRequested: v.boolean(),
    wakeResult: v.string(),
    wakeTarget: v.optional(v.string()),
    wakeReason: v.optional(v.string()),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    const id = await ctx.db.insert("goalCoordinatorReceipts", {
      deploymentVersion: args.deploymentVersion.slice(0, 160),
      demandNeeded: args.demand.needed,
      demandReasons: args.demand.reasons.map((reason) => reason.slice(0, 400)).slice(0, 12),
      demandError: receiptError(args.demand.error),
      controlsChecked: receiptCount(args.controls.checked),
      controlsApplied: receiptCount(args.controls.applied),
      controlsBlocked: receiptCount(args.controls.blocked),
      controlsError: receiptError(args.controls.error),
      revisionsChecked: receiptCount(args.revisions.checked),
      revisionsApplied: receiptCount(args.revisions.applied),
      revisionsBlocked: receiptCount(args.revisions.blocked),
      revisionsError: receiptError(args.revisions.error),
      externalChecked: receiptCount(args.external.checked),
      externalUpdated: receiptCount(args.external.updated),
      externalBlocked: receiptCount(args.external.blocked),
      externalError: receiptError(args.external.error),
      wakeRequested: args.wakeRequested,
      wakeResult: args.wakeResult.slice(0, 40),
      wakeTarget: args.wakeTarget?.slice(0, 240),
      wakeReason: args.wakeReason?.slice(0, 160),
      createdAt: Date.now(),
    });
    return { id };
  },
});

