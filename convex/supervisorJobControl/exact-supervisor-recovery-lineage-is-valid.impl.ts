import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { exactTerminalWorkReceipt } from "../workReceiptAuthority";
import { RESOLVED_PROVIDER_EFFECT_OBSERVATIONS, SUPERVISOR_JOB_CONTROL_MAX_JOBS } from "./supervisor-job-control-max-jobs.impl";
import type { SupervisorJobControlMemberPlan } from "./supervisor-job-control-max-jobs.impl";
import { exactSupersessionEdgeIsValid } from "./dispatch-is-closed-for-resume.impl";
import { deliveryHasUnresolvedProviderEffect, exactDispatchReceipt } from "./exact-dispatch-receipt.impl";

export async function exactSupervisorRecoveryLineageIsValid(
  ctx: Pick<MutationCtx, "db">,
  missionId: Id<"missions">,
  members: readonly SupervisorJobControlMemberPlan[],
): Promise<boolean> {
  const edges = await ctx.db
    .query("missionSupervisorSupersessions")
    .withIndex("by_mission_created", (q) => q.eq("missionId", missionId))
    .take(SUPERVISOR_JOB_CONTROL_MAX_JOBS + 1);
  if (edges.length > Math.max(0, members.length - 1)) {
    return false;
  }
  const membersById = new Map(
    members.map((member) => [String(member.job._id), member]),
  );
  const incoming = new Map<
    string,
    Doc<"missionSupervisorSupersessions">
  >();
  const outgoing = new Map<
    string,
    Doc<"missionSupervisorSupersessions">
  >();
  const keys = new Set<string>();
  const rootGenerations = new Set<string>();
  for (const edge of edges) {
    const predecessorId = String(edge.predecessorJobId);
    const successorId = String(edge.successorJobId);
    const rootGeneration = `${String(edge.rootJobId)}:${edge.generation}`;
    if (
      !membersById.has(predecessorId)
      || !membersById.has(successorId)
      || outgoing.has(predecessorId)
      || incoming.has(successorId)
      || keys.has(edge.supersessionKey)
      || rootGenerations.has(rootGeneration)
      || !await exactSupersessionEdgeIsValid(
        ctx,
        edge,
        missionId,
      )
    ) {
      return false;
    }
    outgoing.set(predecessorId, edge);
    incoming.set(successorId, edge);
    keys.add(edge.supersessionKey);
    rootGenerations.add(rootGeneration);
  }
  for (const member of members) {
    const edge = incoming.get(String(member.job._id));
    if (
      member.provenance.decision.kind === "recover"
        ? !edge
        : Boolean(edge)
    ) {
      return false;
    }
  }

  type RecoveryNode = {
    rootJobId: Id<"jobs">;
    generation: number;
    autonomousRecoveryCount: number;
  };
  const nodes = new Map<string, RecoveryNode>();
  const visiting = new Set<string>();
  const resolve = (jobId: string): RecoveryNode | null => {
    const existing = nodes.get(jobId);
    if (existing) return existing;
    if (visiting.has(jobId)) return null;
    const member = membersById.get(jobId);
    if (!member) return null;
    visiting.add(jobId);
    const edge = incoming.get(jobId);
    let node: RecoveryNode;
    if (!edge) {
      node = {
        rootJobId: member.job._id,
        generation: 0,
        autonomousRecoveryCount: 0,
      };
    } else {
      const parent = resolve(String(edge.predecessorJobId));
      if (!parent) return null;
      node = {
        rootJobId: parent.rootJobId,
        generation: parent.generation + 1,
        autonomousRecoveryCount:
          parent.autonomousRecoveryCount
          + (edge.mode === "input_revision" ? 0 : 1),
      };
      if (
        String(edge.rootJobId) !== String(node.rootJobId)
        || edge.generation !== node.generation
        || edge.autonomousRecoveryCount !== node.autonomousRecoveryCount
      ) {
        return null;
      }
    }
    visiting.delete(jobId);
    nodes.set(jobId, node);
    return node;
  };
  return members.every((member) => Boolean(resolve(String(member.job._id))));
}

export async function terminalMemberAuthorityIsValid(
  ctx: Pick<MutationCtx, "db">,
  member: SupervisorJobControlMemberPlan,
): Promise<boolean> {
  const terminal = await exactTerminalWorkReceipt(ctx, member.job);
  if (!terminal) return false;
  const dispatch = await exactDispatchReceipt(ctx, member);
  if (
    !dispatch.ok
    || (
      dispatch.receipt
      && !["closed", "superseded"].includes(dispatch.receipt.status)
    )
  ) {
    return false;
  }
  if (
    member.job.deliveryLeaseOwner
    || member.job.deliveryLeaseToken
    || member.job.deliveryLeaseUntil
    || (
      !member.job.activeDeliveryAttemptId
      && member.job.deliveryRunId
    )
  ) {
    return false;
  }
  if (member.job.activeDeliveryAttemptId) {
    if (
      !Number.isSafeInteger(member.job.deliveryGeneration)
      || Number(member.job.deliveryGeneration) < 1
    ) {
      return false;
    }
    const deliveries = await ctx.db
      .query("deliveryAttempts")
      .withIndex("by_job_source_generation", (q) =>
        q
          .eq("jobId", member.job._id)
          .eq("sourceWorkAttempt", member.attemptNumber)
          .eq("generation", Number(member.job.deliveryGeneration))
      )
      .take(2);
    const delivery = deliveries[0];
    if (
      deliveries.length !== 1
      || !delivery
      || String(delivery._id)
        !== String(member.job.activeDeliveryAttemptId)
      || String(delivery.jobId) !== String(member.job._id)
      || delivery.sourceWorkAttempt !== member.attemptNumber
      || delivery.generation !== member.job.deliveryGeneration
      || !["done", "blocked", "abandoned"].includes(delivery.status)
      || !delivery.completedAt
      || delivery.leaseOwner
      || delivery.leaseToken
      || delivery.leaseUntil
      || deliveryHasUnresolvedProviderEffect(delivery)
    ) {
      return false;
    }
  }
  if (member.job.integrationAttemptId) {
    const integration = await ctx.db.get(member.job.integrationAttemptId);
    if (
      !integration
      || String(integration.jobId) !== String(member.job._id)
      || !["integrated", "conflict", "stale", "cancelled"].includes(
        integration.status,
      )
      || !integration.completedAt
      || integration.leaseOwner
      || integration.leaseToken
      || integration.leaseUntil
      || (
        integration.preparedEffectId
        && !RESOLVED_PROVIDER_EFFECT_OBSERVATIONS.has(
          String(integration.providerObservation ?? ""),
        )
      )
    ) {
      return false;
    }
  }
  return true;
}

