import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { patchJobWithRuntime, patchMissionWithRuntime } from "../controlPlane";
import { appendEvent, exactFence, fenceArgs } from "./carried-integration-delivery.impl";
import { storedTerminalReceipt, wakeNextIntegration, writeIntegrationTerminalReceipt } from "./controller-state-ms.impl";

export const park = mutation({
  args: { ...fenceArgs, reason: v.string() },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    const attempt: any = await ctx.db.get(args.id);
    const mission: any = attempt ? await ctx.db.get(attempt.missionId) : null;
    const job: any = attempt ? await ctx.db.get(attempt.jobId) : null;
    if (!job || !await exactFence(ctx, mission, attempt, args, job)) return false;
    const terminal = await writeIntegrationTerminalReceipt(ctx, attempt, "parked", { reason: args.reason });
    if (!storedTerminalReceipt(terminal)) return false;
    const now = Date.now();
    await ctx.db.patch(attempt._id, {
      status: "parked", outcome: "parked", retryReason: args.reason.slice(0, 500),
      terminalReceiptDigest: terminal.receiptDigest, leaseUntil: undefined, completedAt: now, updatedAt: now,
    });
    if (job.activeDeliveryAttemptId) {
      const delivery: any = await ctx.db.get(job.activeDeliveryAttemptId);
      if (delivery?.integrationAttemptId === attempt._id) await ctx.db.patch(delivery._id, {
        status: "blocked", outcome: "parked", currentStep: "terminal",
        terminalReceiptDigest: terminal.receiptDigest, completedAt: now, leaseUntil: undefined, updatedAt: now,
      });
    }
    await patchJobWithRuntime(ctx, job, {
      status: "done", stage: "integration parked", completedAt: now, integrationState: "parked",
      evidenceSummary: `parked: ${args.reason.slice(0, 300)}`, progress: "review retained; integration item parked",
    });
    await patchMissionWithRuntime(ctx, mission, {
      activeIntegrationAttemptId: undefined, integrationLeaseOwner: undefined, integrationLeaseToken: undefined,
      integrationLeaseUntil: undefined, updatedAt: now,
    });
    await appendEvent(ctx, job, "integration_parked", args.reason);
    await wakeNextIntegration(ctx, attempt);
    return true;
  },
});

