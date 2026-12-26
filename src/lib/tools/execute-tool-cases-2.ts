import "server-only";
import { executeTool } from "./execute-tool";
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


export async function executeToolCases2(
  name: string,
  args: any,
  invocationContext: ReturnType<typeof normalizeToolInvocationContext>,
  foregroundBrowserErrandExecution: ReturnType<typeof normalizeForegroundBrowserErrandExecution>,
  boundedHostContext: ToolExecutionHostContext,
  authTokenHash: string | undefined,
): Promise<string | undefined> {
  switch (name) {
    case "orchestrate": {
      const mission = String(args.mission ?? "").trim();
      if (!mission) return "Give the supervisor the outcome the mission must achieve.";
      const supplied = (
        Array.isArray(args.agents) ? args.agents as unknown[] : []
      ).filter((candidate): candidate is Record<string, unknown> =>
        typeof candidate === "object" &&
        candidate !== null &&
        !Array.isArray(candidate) &&
        Boolean((candidate as Record<string, unknown>).task)
      ).slice(0, 6);
      const supervised = await startSupervisedOrchestrationIfSelected({
        mission,
        primaryRepo: args.repo ? String(args.repo) : undefined,
        context: args.context ? String(args.context) : undefined,
        acceptanceCriteria: Array.isArray(args.acceptance_criteria)
          ? args.acceptance_criteria.map(String).slice(0, 8)
          : undefined,
        requestedWorkstreams: supplied.map((candidate) => ({
          task:
            String(candidate.task) +
            (TASK_TEMPLATES[String(candidate.template ?? "")] ?? ""),
          label: candidate.label ? String(candidate.label) : undefined,
          repo: candidate.repo ? String(candidate.repo) : undefined,
          model: candidate.model ? String(candidate.model) : undefined,
          agentId: candidate.agent_id ? String(candidate.agent_id) : undefined,
          readonly:
            typeof candidate.readonly === "boolean"
              ? candidate.readonly
              : undefined,
          acceptanceCriteria: Array.isArray(candidate.acceptance_criteria)
            ? candidate.acceptance_criteria.map(String)
            : undefined,
        })),
        invocationContext,
        authTokenHash,
      }, {
        getOriginThreadId: activeThread,
        resolveProjectAdmissions: resolveMissionProjectAdmissions,
        mutate: convexMutation,
        dispatchWakeTicket: async (wakeTicket) => {
          const { dispatchMissionSupervisorWakeTicket } = await import(
            "../mission-supervisor-dispatch-server"
          );
          return await dispatchMissionSupervisorWakeTicket(wakeTicket);
        },
      });
      if (supervised) {
        const wakeStatus = supervised.wakeDispatched
          ? "Its durable supervisor wake is confirmed"
          : "Its durable supervisor is active; this replay did not need an additional wake";
        return `JARVIS ${supervised.replayed ? "resumed" : "started"} supervised mission ${supervised.missionId}${supervised.requestedWorkstreams ? ` with ${supervised.requestedWorkstreams} routed permanent-specialist workstream${supervised.requestedWorkstreams === 1 ? "" : "s"}` : ""}. ${wakeStatus}, live stages and checkpoints are on screen, and protected external actions still wait in Needs you.`;
      }
      const { planManagedMission } = await import("../../mastra/supervisor");
      const plan: ManagedMission = await planManagedMission(mission, {
        repo: args.repo ? String(args.repo) : undefined,
        context: args.context ? String(args.context) : undefined,
        workstreams: supplied.map((a) => ({
          task: String(a.task),
          label: a.label ? String(a.label) : undefined,
          repo: a.repo ? String(a.repo) : undefined,
          model: a.model ? String(a.model) : undefined,
          agentId: a.agent_id ? String(a.agent_id) : undefined,
          readonly: typeof a.readonly === "boolean" ? a.readonly : undefined,
          acceptanceCriteria: Array.isArray(a.acceptance_criteria) ? a.acceptance_criteria.map(String) : undefined,
        })),
      });
      const originThreadId = await activeThread();
      const riskOrder = { low: 0, medium: 1, high: 2, consequential: 3 } as const;
      const missionRisk = plan.workstreams.reduce(
        (highest, stream) => (riskOrder[stream.risk] > riskOrder[highest] ? stream.risk : highest),
        "low" as keyof typeof riskOrder,
      );
      const protocolV2 = v2AdmissionEnabled();
      const projectAdmissions = protocolV2
        ? await resolveMissionProjectAdmissions(plan.workstreams.map((stream) => stream.repo))
        : [];
      const missionId = await convexMutation(admissionMutationName("mission"), {
        authTokenHash,
        goal: mission,
        agentCount: plan.workstreams.length,
        originThreadId,
        managerAgentId: "jarvis",
        priority: Math.max(...plan.workstreams.map((stream) => workModelPriority(stream.model))),
        risk: missionRisk,
        ...(protocolV2 ? { projectAdmissions } : {}),
        acceptanceCriteria: Array.isArray(args.acceptance_criteria) ? args.acceptance_criteria.map(String).slice(0, 8) : undefined,
      });
      for (const a of plan.workstreams) {
        const projectAdmission = protocolV2 ? admittedProject(projectAdmissions, a.repo) : undefined;
        const suppliedAgent = supplied.find((candidate) => String(candidate.task) === a.task);
        const scaffold = TASK_TEMPLATES[String(suppliedAgent?.template ?? "")] ?? "";
        const sharedContext = plan.context ? `\n\nShared mission context:\n${plan.context}` : "";
        await convexMutation(admissionMutationName("job"), {
          authTokenHash,
          task: `${a.task}${scaffold}${sharedContext}\n\nYou are ${a.agentId}, one permanent specialist on a ${plan.workstreams.length}-workstream mission: "${mission}". Own only this workstream, preserve the mission context, checkpoint useful progress, and stop only when the acceptance criteria are evidenced.`,
          repo: projectAdmission?.repository ?? a.repo,
          readonly: a.readonly,
          model: a.model,
          missionId: String(missionId),
          label: a.label,
          originThreadId,
          visibility: "conversation",
          agentId: a.agentId,
          risk: a.risk,
          priority: workModelPriority(a.model),
          approvalRequired: a.approvalRequired,
          acceptanceCriteria: a.acceptanceCriteria,
          modelReason: `${a.agentId} owns this Mastra-managed workstream; ${workModelLabel(a.model)} is the planned Codex execution tier`,
        });
      }
      if (plan.workstreams.some((stream) => !stream.approvalRequired)) {
        await wakeAgentFleet(`mission:${String(missionId)}`).catch(() => false);
      }
      const waiting = plan.workstreams.filter((stream) => stream.approvalRequired).length;
      return `JARVIS planned mission ${missionId} with ${plan.workstreams.length} permanent specialists: ${plan.workstreams.map((stream) => `${stream.label} [${workModelLabel(stream.model)}]`).join(", ")}. ${waiting ? `${waiting} consequential workstream${waiting === 1 ? " is" : "s are"} waiting in Needs you; ` : ""}live stages and checkpoints are on screen, and one reviewed synthesis returns to this conversation.`;
    }
    case "work_control": {
      const jobId = String(args.job_id ?? "");
      const action = String(args.action ?? "");
      if (!jobId) return "Choose a job from the command deck first.";
      if (action === "approve" || action === "decline") {
        const ok = await convexMutation("approvals:decide", {
          authTokenHash,
          jobId,
          decision: action === "approve" ? "approved" : "declined",
        });
        if (ok && action === "approve") await wakeAgentFleet(`approved:${jobId}`).catch(() => false);
        return ok
          ? action === "approve"
            ? "Approved. The workstream is queued; approval applies only to that scoped job."
            : "Declined. The job is cancelled and will not execute."
          : "That approval is no longer pending.";
      }
      if (action === "answer") {
        const answer = String(args.input ?? "").trim();
        if (!answer) return "Tell me the decision or missing information you want passed back to the agent.";
        const ok = await convexMutation("jobs:provideInput", { jobId, answer, authTokenHash });
        if (ok) await wakeAgentFleet(`continued:${jobId}`).catch(() => false);
        return ok ? "Passed that decision back to the specialist; the continuation is queued." : "That job is not waiting for input now.";
      }
      const input = action === "steer" ? String(args.input ?? "").trim() : undefined;
      if (action === "steer" && !input) return "Tell me the new direction you want the specialist to follow.";
      const ok = await convexMutation("jobs:control", { jobId, action, input, authTokenHash });
      if (ok && (action === "resume" || action === "retry" || action === "steer")) {
        await wakeAgentFleet(`${action}:${jobId}`).catch(() => false);
      }
      return ok ? `Job ${jobId} ${action} request applied.` : `That job cannot be ${action}d from its current state.`;
    }
    case "creative_sprint": {
      const brief = String(args.brief ?? "").trim();
      const output = String(args.output ?? "brainstorm");
      if (!brief) return "Give Atlas and Iris the creative challenge first.";
      return await executeTool("orchestrate", {
        mission: `Develop and visualize: ${brief}`,
        context: `Desired output: ${output}. Preserve the user's stated audience, constraints and taste.`,
        agents: [
          {
            label: "Atlas · directions",
            agent_id: "atlas",
            model: "terra",
            readonly: true,
            template: "research_report",
            task: `Develop 3 genuinely distinct creative directions for this brief: ${brief}. For each, give the core idea, audience logic, reference territory, risks, and what would make it visually unmistakable. Recommend one without flattening the alternatives.`,
            acceptance_criteria: ["Three meaningfully different directions", "A clear recommendation with trade-offs"],
          },
          {
            label: "Iris · visual system",
            agent_id: "iris",
            model: "terra",
            readonly: true,
            task: `Turn this brief into a production-ready ${output} system: ${brief}. Specify composition, visual hierarchy, palette, typography or mark-making, scene/shot structure where relevant, and final image-generation or drawing prompts. Include an editable construction plan, not only adjectives.`,
            acceptance_criteria: ["Production-ready visual specification", "Editable construction steps and exact generation/drawing prompts"],
          },
        ],
      }, boundedHostContext);
    }
    case "visual_scene":
      return await visualSceneTool(args, invocationContext);
    case "show": {
      let { kind, value, title } = args as { kind?: string; value: string; title?: string };
      value = String(value ?? "").trim();
      if (kind === "list") {
        const items = (Array.isArray(args.items) ? args.items : []).slice(0, 40).map((item: any, index: number) => ({
          id: String(item?.id ?? `item-${index + 1}`).slice(0, 80),
          label: String(item?.label ?? "").trim().slice(0, 180),
          detail: item?.detail ? String(item.detail).slice(0, 500) : undefined,
          status: item?.status ? String(item.status).slice(0, 60) : undefined,
          value: typeof item?.value === "number" ? item.value : item?.value ? String(item.value).slice(0, 80) : undefined,
          icon: item?.icon ? String(item.icon).slice(0, 8) : undefined,
          group: item?.group ? String(item.group).slice(0, 80) : undefined,
          href: item?.href && /^https?:\/\//.test(String(item.href)) ? String(item.href).slice(0, 1_000) : undefined,
          checked: Boolean(item?.checked),
        })).filter((item: any) => item.label);
        if (!items.length) return "Nothing to show — add at least one labelled list item.";
        title = String(title ?? "Structured list").slice(0, 120);
        value = JSON.stringify({ title, subtitle: args.subtitle ? String(args.subtitle).slice(0, 300) : undefined, ordered: Boolean(args.ordered), items });
        const filing = await creationFiling(args, "lists");
        const existing: any = await convexQuery("creations:latest", { kind: "list", titleMatch: title.toLowerCase() }).catch(() => null);
        if (existing?._id) await convexMutation("creations:update", { id: existing._id, title, data: value, ...filing });
        else await convexMutation("creations:create", { kind: "list", title, data: value, ...filing });
      }
      if (!value) return "Nothing to show — give me a URL, image, code, text or list items.";
      // Models omit/confuse `kind` — infer and normalize so it always renders.
      const id = YT_ID(value);
      if (id) {
        kind = "video";
        // jsapi enabled so video_control can drive it; autoplay when he asked to play
        value = `https://www.youtube.com/embed/${id}?enablejsapi=1&rel=0${args.play ? "&autoplay=1" : ""}`;
      } else if (!kind || !["url", "video", "image", "code", "markdown", "site", "list"].includes(kind)) {
        kind = /\.(png|jpe?g|gif|webp|svg)(\?|$)/i.test(value) ? "image" : /^https?:\/\//i.test(value) ? "url" : "markdown";
      }
      // Real sites block iframes almost universally (headers, CSP variants, JS
      // frame-busting) — websites always get the screenshot "site" viewport,
      // which looks embedded and scrolls. Only YouTube keeps a real iframe.
      if (kind === "url") kind = "site";
      await convexMutation("ui:setPanel", { type: kind, value: String(value), title: title ? String(title) : undefined });
      // Everything shown also lands in the stream as a persistent card.
      await convexMutation("chatQueue:postCard", {
        threadId: await activeThread(),
        type: kind,
        value: kind === "list" ? String(value) : String(value).slice(0, 4000),
        title: title ? String(title) : undefined,
      }).catch(() => {});
      return "On screen now.";
    }
    case "show_ranking":
      return await showRanking(args);
    case "rank_focus":
      return await rankFocus(args);
    case "hide":
      await convexMutation("ui:clearPanel", {});
      return "Cleared.";
    case "video_control": {
      const action = ["play", "pause", "close"].includes(String(args.action)) ? String(args.action) : "";
      if (!action) return "play, pause or close?";
      await convexMutation("ui:setVideoCmd", { cmd: action });
      return action === "close" ? "Video closed." : `Video ${action === "play" ? "playing" : "paused"}.`;
    }
    default:
      return undefined;
  }
}
