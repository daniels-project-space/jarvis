import { patchJobWithRuntimeInternal } from "./defined.impl";

export async function patchJobWithRuntime(ctx: any, job: any, patch: Record<string, unknown>) {
  await patchJobWithRuntimeInternal(ctx, job, patch);
}

export async function promoteCompletedJobDependents(ctx: any, source: any, now = Date.now()) {
  if (!source.planParentMissionId || !source.planGeneration) return;
  const edges = await ctx.db.query("goalPlanEdges")
    .withIndex("by_source", (q: any) => q.eq("sourceJobId", source._id)
      .eq("planGeneration", Number(source.planGeneration))).take(9);
  const targetIds = [...new Set(edges.map((edge: any) => String(edge.targetJobId)))];
  for (const targetId of targetIds) {
    const id = ctx.db.normalizeId("jobs", targetId);
    const target: any = id ? await ctx.db.get(id) : null;
    if (!target || target.status !== "pending" || target.dispatchReady === true) continue;
    const dependencies = await Promise.all((target.dependsOn ?? []).map((dependency: string) => {
      const dependencyId = ctx.db.normalizeId("jobs", dependency);
      return dependencyId ? ctx.db.get(dependencyId) : null;
    }));
    if (dependencies.length !== (target.dependsOn ?? []).length
      || dependencies.some((dependency: any) => dependency?.status !== "done")) continue;
    let sealed = true;
    for (const dependency of dependencies) {
      const handoff: any = await ctx.db.query("goalHandoffs")
        .withIndex("by_source_attempt", (q: any) => q.eq("sourceJobId", dependency._id)
          .eq("sourceAttempt", Number(dependency.attempt ?? 1))
          .eq("planGeneration", Number(target.planGeneration))).first();
      if (!handoff || handoff.handoffProtocolVersion !== 2
        || typeof handoff.handoffPayloadDigest !== "string"
        || typeof handoff.workReceiptId !== "string" || typeof handoff.workReceiptDigest !== "string"
        || handoff.parentMissionId !== target.planParentMissionId
        || handoff.planDigest !== target.planDigest || handoff.sourceNodeId !== dependency.planNodeId
        || handoff.sourceJobId !== dependency._id
        || handoff.workOrderRevisionId !== dependency.workOrderRevisionId
        || Number(handoff.workOrderRevision) !== Number(dependency.workOrderRevision)
        || handoff.workOrderRevisionDigest !== dependency.workOrderRevisionDigest
        || (dependency.repo && (handoff.reviewReceiptId !== dependency.reviewReceiptId
          || handoff.reviewReceiptDigest !== dependency.reviewReceiptDigest))
        || (dependency.repo && !dependency.readonly && (handoff.integrationAttemptId !== dependency.integrationAttemptId
          || typeof handoff.integrationTerminalReceiptId !== "string"
          || typeof handoff.integrationTerminalReceiptDigest !== "string"))
        || Number(handoff.sourceSteerRevision) !== Number(dependency.steerRevision ?? 0)) {
        sealed = false;
        break;
      }
    }
    if (!sealed) continue;
    await patchJobWithRuntime(ctx, target, {
      dispatchReady: true,
      nextRunAt: target.nextRunAt ?? now,
      progress: target.progress === "Queued · waiting for dependencies" ? "Queued · dependencies verified" : target.progress,
    });
  }
}

