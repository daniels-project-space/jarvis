import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { patchMissionWithRuntime } from "../controlPlane";
import { projectSourceAdmissionValidator, validProjectAdmissions } from "../sourceAdmission";
import type { ProjectSourceAdmission } from "../../src/lib/source-admission";
import { ownsAdvanceLease } from "./terminal.impl";

export const admitPlanProjectsV2 = mutation({
  args: {
    id: v.id("missions"), expectedAdvanceAttempt: v.number(),
    advanceLeaseOwner: v.optional(v.string()), advanceLeaseToken: v.optional(v.string()),
    advanceLeaseVersion: v.optional(v.number()),
    projectAdmissions: v.array(projectSourceAdmissionValidator),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    const mission: any = await ctx.db.get(args.id);
    if (!mission || mission.admissionProtocolVersion !== 2 || mission.mode !== "goal"
      || mission.status !== "running" || mission.phase !== "planning"
      || Number(mission.advanceAttempt ?? 0) !== args.expectedAdvanceAttempt || !ownsAdvanceLease(mission, args)) {
      return { admitted: false, stale: true };
    }
    if (!await validProjectAdmissions(args.projectAdmissions, { requireFresh: true })) {
      throw new Error("Goal plan project extension requires fresh canonical source admissions");
    }
    const existing = (mission.projectAdmissions ?? []) as ProjectSourceAdmission[];
    if (!await validProjectAdmissions(existing)) throw new Error("Mission source admission ledger is invalid");
    const byScope = new Map(existing.map((admission) => [admission.repository ?? "evidence", admission]));
    let added = 0;
    for (const admission of args.projectAdmissions) {
      const scope = admission.repository ?? "evidence";
      const prior = byScope.get(scope);
      if (prior) {
        if (prior.sourceAdmissionDigest !== admission.sourceAdmissionDigest) {
          throw new Error(`Mission source admission for ${scope} is immutable`);
        }
        continue;
      }
      byScope.set(scope, admission);
      added += 1;
    }
    const projectAdmissions = [...byScope.values()];
    if (!await validProjectAdmissions(projectAdmissions)) throw new Error("Extended mission source admission ledger is invalid");
    if (added) await patchMissionWithRuntime(ctx, mission, { projectAdmissions, updatedAt: Date.now() });
    return { admitted: true, stale: false, added, total: projectAdmissions.length };
  },
});

