import "server-only";
import { convexMutation, convexQuery } from "../context";
import { getServiceSecrets } from "../vault";
import { hubActionsFailureMessage, listHubTodos } from "../hub-actions";
import { listBrowserCredentials, runApprovedErrand } from "../browser-errand";
import type { ManagedMission } from "../../mastra/supervisor";
import { withAdminSession } from "../control-context";
import { wakeAgentFleet } from "../agent-fleet-dispatch";
import { cloudProviderAdmissionReadinessAtRuntime } from "../cloud-provider-admission-runtime";
import { SHALLOW_PROVENANCE_RULE } from "../git-delivery";
import { selectCodexWorkPolicy } from "../codex-work-router";
import { parseWorkModelTier, workModelLabel, workModelPriority } from "../work-models";
import { exactTextWorkOrder } from "../work-order";
import { resolveHostProjectContext } from "../host-project-context";
import { withHostContext } from "../host-context";
import { gmailSearch, gmailReadMessage, gmailCreateDraft, gmailListLikelySubscriptions } from "../gmail";
import { resolveProjectSourceAdmission } from "../source-admission-server";
import { isSafeSourceBranch, type ProjectSourceAdmission } from "../source-admission";
import { admissionMutationName, v2AdmissionEnabled } from "../mission-protocol-rollout";
import { normalizeForegroundBrowserErrandExecution, normalizeToolInvocationContext, type ToolExecutionHostContext } from "../tool-invocation-context";
import { startSupervisedOrchestrationIfSelected } from "../mission-supervisor-orchestration";
import { activeThread, creationFiling, londonDateStr, showWidget } from "./show-results-panel";
import { admittedProject, creationsList, openFileAsDoc, openUploadedTranscript, resolveMissionProjectAdmissions, showUploadedImage, tripFinalizeTool } from "./trip-finalize-tool";
import { SELF_IMPROVE_RULES, TASK_TEMPLATES, YT_ID, flightSearch, readUrl, rentalAvailability, rentalsCalendar, serpapi, webSearch, youtubeSearch, youtubeTranscript } from "./self-improve-rules";
import { chartTool, musicSearch, newsToday, projectGoalTool, visualSceneTool } from "./visual-scene-tool";
import { marketWidget, rankFocus, rentalStats, showRanking, timerWidget, weatherWidget } from "./rental-stats";
import { draftDoc, memoryMapTool, openTravelSite, planMyDay, priceChartTool, shopSearch, transportRoute } from "./transport-route";
import { briefingWidget, calendarAdd, calendarRemove, iCloudCalendarCreate, todoAdd, todoDone, todoRemove } from "./briefing-widget";
import { bookingsCheck, bookingsLookup, calendarView } from "./calendar-view";
import { travelOfflineMapsPrepare } from "./travel-offline-maps-prepare";
import { createImage, createPdf, deliberateTool, hostUi, openApp, researchTool, storeImage } from "./publish-host-action";
import { boardTool, mindMap } from "./board-tool";
import { marketAnalysisTool, tripPlanTool } from "./market-analysis-tool";
import { tripUpdateTool } from "./trip-update-tool";
import { placesNear, travelMap } from "./travel-map";
import { reviewUploadedFile, showUploadedFile } from "./show-uploaded-file";


export async function executeToolCases1(
  name: string,
  args: any,
  invocationContext: ReturnType<typeof normalizeToolInvocationContext>,
  foregroundBrowserErrandExecution: ReturnType<typeof normalizeForegroundBrowserErrandExecution>,
  boundedHostContext: ToolExecutionHostContext,
  authTokenHash: string | undefined,
): Promise<string | undefined> {
  switch (name) {
    case "dispatch_agent": {
      const hostProject = args.host_context === undefined
        ? null
        : resolveHostProjectContext(args.host_context);
      if (args.host_context !== undefined && !hostProject) {
        return "TOOL DID NOTHING: the host page did not match a registered project, so I will not infer a repository from it.";
      }
      const task = exactTextWorkOrder(hostProject
        ? withHostContext(String(args.task ?? ""), hostProject.context)
        : String(args.task ?? ""));
      if (!task.trim()) return "Give me the outcome you want the team to own.";
      // A verified host scope wins over a caller-provided repository. This
      // prevents a page message from retargeting a Music House request while
      // retaining normal explicit-repository dispatches outside an embed.
      const repo = hostProject?.project.repo ?? (args.repo ? String(args.repo) : undefined);
      const [{ routeWork, suggestedAcceptanceCriteria }, { TEAM_BY_SLUG }] = await Promise.all([
        import("../../mastra/routing"),
        import("../../mastra/team"),
      ]);
      const route = routeWork(task, {
        repo,
        requestedModel: args.model ? String(args.model) : undefined,
        readonly: typeof args.readonly === "boolean" ? args.readonly : undefined,
      });
      const requested = String(args.agent_id ?? "");
      const agentId = ["paul", "atlas", "iris", "maya", "sentry"].includes(requested)
        ? (requested as keyof typeof TEAM_BY_SLUG)
        : route.agentId;
      // Keep explicit choices and route-enforced non-downgrade floors, while
      // allowing ordinary work to use the shared request-aware policy rather
      // than treating every fast handoff as a generic Terra job.
      const requestedModel = parseWorkModelTier(args.model);
      const modelFloor = route.modelFloor;
      const requestedModelFloor = modelFloor
        && (!requestedModel || workModelPriority(modelFloor) > workModelPriority(requestedModel))
        ? modelFloor
        : requestedModel ?? undefined;
      const modelPolicy = selectCodexWorkPolicy({
        task,
        role: agentId,
        repo,
        readonly: route.readonly,
        risk: route.risk,
        tools: Array.isArray(args.mcp) ? args.mcp.map(String) : [],
        requestedModel: requestedModelFloor,
        requestedReasoningEffort: args.reasoning_effort,
      });
      const originThreadId = await activeThread();
      const criteria = Array.isArray(args.acceptance_criteria) && args.acceptance_criteria.length
        ? args.acceptance_criteria.map(String).slice(0, 8)
        : suggestedAcceptanceCriteria(task, route);
      const protocolV2 = v2AdmissionEnabled();
      // Voice and text dispatch must give the same truthful admission result as
      // Goal Mode. Do not create a durable mission/job that will only become a
      // blocked worker later when the live provider proof is unavailable.
      if (protocolV2) {
        const readiness = await cloudProviderAdmissionReadinessAtRuntime();
        if (!readiness.ready) {
          return `Agent dispatch is temporarily unavailable because secure workspace readiness evidence is ${readiness.code.replaceAll("_", " ")}. No mission, job, or Trigger worker was started. Open Options, choose Cloud worker release, select Verify release, wait for attested, then run Background readiness and retry.`;
        }
      }
      const [projectAdmission] = protocolV2 ? await resolveMissionProjectAdmissions([repo]) : [undefined];
      const missionId = await convexMutation(admissionMutationName("mission"), {
        authTokenHash,
        goal: task,
        agentCount: 1,
        ...(protocolV2 ? { mode: "single", projectAdmissions: [projectAdmission!] } : {}),
        originThreadId,
        managerAgentId: "jarvis",
        priority: route.priority,
        risk: route.risk,
        acceptanceCriteria: criteria,
      });
      const jobId = await convexMutation(admissionMutationName("job"), {
        authTokenHash,
        task,
        repo: projectAdmission?.repository ?? repo,
        missionId: String(missionId),
        readonly: route.readonly,
        model: modelPolicy.model,
        reasoningEffort: modelPolicy.reasoningEffort,
        mcp: Array.isArray(args.mcp) ? args.mcp.map(String) : undefined,
        originThreadId,
        visibility: "conversation",
        agentId,
        risk: route.risk,
        priority: route.priority,
        approvalRequired: route.approvalRequired,
        acceptanceCriteria: criteria,
        modelReason: modelPolicy.modelReason,
        parentJobId: args.parent_job_id ? String(args.parent_job_id) : undefined,
        label: `${TEAM_BY_SLUG[agentId].name} · ${task.slice(0, 58)}`,
      });
      if (!route.approvalRequired) await wakeAgentFleet(`job:${String(jobId)}`).catch(() => false);
      return route.approvalRequired
        ? `${TEAM_BY_SLUG[agentId].name} has a scoped plan ready as job ${jobId}, but it includes a consequential external action. I put it in Needs you and will not execute it until Daniel approves.`
        : `${TEAM_BY_SLUG[agentId].name} owns job ${jobId}${args.parent_job_id ? ` as a concurrent follow-up to ${String(args.parent_job_id)}` : ""}. It is bound to this conversation, visible live in the command deck, and can run beside that specialist's other jobs on its own lease and checkout.`;
    }
    case "goal_mode": {
      const action = String(args.action ?? "status");
      const missionId = String(args.mission_id ?? "").trim();
      if (action === "status") {
        const missions: any[] = (await convexQuery("missions:active", {})) ?? [];
        const goal = missionId
          ? missions.find((mission) => String(mission._id) === missionId && mission.mode === "goal")
          : missions.find((mission) => mission.mode === "goal" && ["running", "split", "paused", "needs_input"].includes(mission.status));
        return goal
          ? `Goal ${goal._id} is ${goal.status}, phase ${goal.phase}, ${goal.percent}% complete${goal.failureReason ? ` — ${goal.failureReason}` : ""}. Its durable sessions and evidence are on screen.`
          : "There is no active Goal Mode outcome.";
      }
      if (action === "pause" || action === "resume" || action === "cancel" || action === "steer") {
        if (!missionId) return `Choose the Goal Mode outcome to ${action}.`;
        const input = action === "steer" ? String(args.input ?? "").trim() : undefined;
        if (action === "steer" && !input) return "Tell me the new direction for the unfinished Goal Mode nodes.";
        const ok = await convexMutation("goalMode:control", { id: missionId, action, input, authTokenHash });
        let shouldWake = action === "resume" || action === "steer";
        if (ok) {
          const { goalCoordinationDemand, syncExternalGoalControls, syncExternalGoalRevisions } = await import("../../trigger/goal-runtime");
          await syncExternalGoalControls().catch(() => null);
          await syncExternalGoalRevisions().catch(() => null);
          if (action === "resume" || action === "steer") {
            const demand = await goalCoordinationDemand().catch(() => null);
            if (demand) shouldWake = demand.needed === true;
          }
        }
        if (ok && shouldWake) await wakeAgentFleet(`goal-resume:${missionId}`).catch(() => false);
        return ok ? `Goal Mode ${missionId} ${action} request applied.` : `That goal cannot be ${action}d from its current state.`;
      }
      if (action !== "start") return "Unknown Goal Mode action.";
      const goal = String(args.goal ?? "").trim();
      if (goal.length < 12) return "Tell me the concrete outcome Goal Mode must achieve.";
      const requestedSourceBranch = args.source_branch;
      if (requestedSourceBranch !== undefined && !isSafeSourceBranch(requestedSourceBranch)) {
        return "Explicit source branch is invalid; use an exact Git-safe branch name.";
      }
      const { routeGoal } = await import("../goal-mode");
      const route = routeGoal(goal, args.repo ? String(args.repo) : undefined);
      const protocolV2 = v2AdmissionEnabled();
      if (requestedSourceBranch !== undefined && !protocolV2) {
        return "Explicit source branch requires the v2 mission protocol; no mission was created.";
      }
      if (requestedSourceBranch !== undefined && !route.primaryRepo) {
        return "Explicit source branch requires a routed repository; no mission was created.";
      }
      if (protocolV2) {
        const readiness = await cloudProviderAdmissionReadinessAtRuntime();
        if (!readiness.ready) {
          return `Goal Mode is temporarily unavailable because secure workspace readiness evidence is ${readiness.code.replaceAll("_", " ")}. No mission or Trigger worker was started. Open Options, choose Cloud worker release, select Verify release, wait for attested, then run Background readiness and retry.`;
        }
      }
      let projectAdmission: ProjectSourceAdmission | undefined;
      if (protocolV2) {
        try {
          projectAdmission = await resolveProjectSourceAdmission(route.primaryRepo, requestedSourceBranch);
        } catch (error) {
          const reason = error instanceof Error ? error.message : "Project source admission failed";
          return `Goal Mode did not create a mission because exact source admission failed: ${reason.slice(0, 240)}.`;
        }
      }
      const originThreadId = await activeThread();
      const created = await convexMutation(admissionMutationName("goal"), {
        authTokenHash,
        goal,
        route: route.kind,
        routeReason: route.reason,
        primaryRepo: projectAdmission?.repository ?? route.primaryRepo,
        ...(protocolV2 ? { projectAdmission } : {}),
        infrastructureContext: route.infrastructureContext,
        originThreadId,
        priority: 98,
        risk: "high",
        acceptanceCriteria: Array.isArray(args.acceptance_criteria) ? args.acceptance_criteria.map(String).slice(0, 10) : undefined,
        maxBuildSessions: Number(args.build_sessions) || 6,
        maxRevisionWaves: Number(args.revision_waves) || 2,
      });
      const id = String(created?.missionId ?? "");
      if (!id) throw new Error("Goal Mode did not create a durable mission");
      if (!created?.held) await wakeAgentFleet(`goal:${id}`).catch(() => false);
      return created?.held
        ? `Goal Mode ${id} is durably held while the mission protocol rollout is dormant; no planner or repository workspace was started.`
        : `Goal Mode ${id} is live. Route: ${route.kind}${route.primaryRepo ? ` in ${route.primaryRepo}` : ""} — ${route.reason} Its planner and final validation use Terra/xhigh or Terra/ultra by default, reserving Sol/max for exceptional critical-risk work. Every worker saves a durable checkpoint before continuation.`;
    }
    default:
      return undefined;
  }
}
