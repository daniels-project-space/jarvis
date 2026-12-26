import { query } from "../_generated/server";
import { v } from "convex/values";
import { requireViewer, viewerAuthArgs } from "../controlAuth";
import { GOAL_DAG_MAX_NODES } from "../../src/lib/goal-dag";

// Compact bounded fleet/UI projection. Full plans, prompts, reviews, terminal
// receipts and artifacts stay cold and no heartbeat writes this graph.
export const dagProjection = query({
  args: { id: v.id("missions"), ...viewerAuthArgs },
  handler: async (ctx, args) => {
    await requireViewer(ctx, args);
    const mission: any = await ctx.db.get(args.id);
    if (!mission?.planDigest || !mission.planGeneration) return null;
    const [nodes, handoffs] = await Promise.all([
      ctx.db.query("goalPlanNodes").withIndex("by_parent_generation", (q: any) =>
        q.eq("parentMissionId", mission._id).eq("planGeneration", Number(mission.planGeneration))).take(GOAL_DAG_MAX_NODES + 1),
      ctx.db.query("goalHandoffs").withIndex("by_parent_generation", (q: any) =>
        q.eq("parentMissionId", mission._id).eq("planGeneration", Number(mission.planGeneration))).take(GOAL_DAG_MAX_NODES + 1),
    ]);
    if (nodes.length > GOAL_DAG_MAX_NODES || handoffs.length > GOAL_DAG_MAX_NODES) throw new Error("Goal DAG projection exceeds its hot-data bound");
    const activities = await Promise.all(nodes.map((node: any) => ctx.db.query("jobRuntime")
      .withIndex("by_job", (q: any) => q.eq("jobId", node.jobId)).first()));
    const validHandoffs = new Set(handoffs.filter((handoff: any) => {
      const activity = activities.find((row: any) => row?.jobId === handoff.sourceJobId);
      return activity && handoff.handoffProtocolVersion === 2
        && typeof handoff.handoffPayloadDigest === "string" && typeof handoff.workReceiptDigest === "string"
        && handoff.planDigest === mission.planDigest
        && Number(handoff.sourceAttempt) === Number(activity.attempt ?? 1)
        && Number(handoff.sourceSteerRevision) === Number(activity.steerRevision ?? 0);
    }).map((handoff: any) => String(handoff.sourceJobId)));
    return {
      missionId: String(mission._id), planDigest: mission.planDigest, planGeneration: mission.planGeneration,
      nodeCount: nodes.length, maxNodes: GOAL_DAG_MAX_NODES,
      nodes: nodes.map((node: any, index: number) => {
        const activity: any = activities[index];
        const dependencies = activity?.dependsOn ?? [];
        const attention = Boolean(activity && (["awaiting_approval", "needs_input", "error", "cancelled", "stalled"].includes(activity.status)
          || activity.integrationState === "needs_attention"));
        return {
          id: node.nodeId, label: node.label, agent: node.agentId, repository: node.repository ?? null,
          status: activity?.status ?? "missing", dependencyCount: node.dependencyCount,
          dependenciesSatisfied: dependencies.filter((id: string) => validHandoffs.has(String(id))).length,
          progress: Math.max(0, Math.min(100, Number(activity?.percent ?? 0))),
          progressText: String(activity?.progress ?? "").slice(0, 160), attention,
        };
      }),
    };
  },
});

