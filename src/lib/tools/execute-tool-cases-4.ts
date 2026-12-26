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


export async function executeToolCases4(
  name: string,
  args: any,
  invocationContext: ReturnType<typeof normalizeToolInvocationContext>,
  foregroundBrowserErrandExecution: ReturnType<typeof normalizeForegroundBrowserErrandExecution>,
  boundedHostContext: ToolExecutionHostContext,
  authTokenHash: string | undefined,
): Promise<string | undefined> {
  switch (name) {
    case "todo_list": {
      let todos: any[];
      try {
        todos = await listHubTodos();
      } catch (error) {
        return hubActionsFailureMessage(error);
      }
      const open = todos.filter((t: any) => !t.done).slice(0, 24);
      await showWidget(
        {
          kind: "todos",
          label: `to-dos · ${open.length} open`,
          items: open.map((t: any) => ({
            text: String(t.text).slice(0, 120),
            due: t.dueDate ? londonDateStr(t.dueDate) : null,
            tags: (t.tags ?? []).slice(0, 3),
          })),
        },
        "to-do list",
      );
      return `Tickable to-do list is on screen (${open.length} open). Speak one line — maybe which one you'd tackle first.`;
    }
    case "net_worth": {
      return "Wealth data is not available through Jarvis's narrowly scoped Project Hub connection.";
    }
    case "plan_my_day":
      return await planMyDay(args);
    case "clear_chat": {
      const t = await activeThread();
      const n = await convexMutation("chatQueue:clearThread", { threadId: t });
      return `Chat cleared (${n ?? 0} messages gone).`;
    }
    case "new_chat": {
      const id = `t${Date.now().toString(36)}`;
      await convexMutation("ui:setActiveThread", { thread: id });
      return "Fresh chat opened — the old one is saved in history.";
    }
    case "youtube_search":
      return await youtubeSearch(String(args.query));
    case "youtube_transcript":
      return await youtubeTranscript(String(args.video));
    case "read_url":
      return await readUrl(String(args.url));
    case "remember": {
      const { safeMemoryNote } = await import("../memory-safety");
      const note = safeMemoryNote(args.title, args.body);
      if (!note) return "I won't save credentials or likely secrets to memory. Store them in the credential vault instead.";
      const project = args.project ? String(args.project).slice(0, 50) : undefined;
      await convexMutation("memory:write", {
        kind: String(args.kind ?? "fact"),
        title: note.title,
        body: note.body,
        tags: [...(Array.isArray(args.tags) ? args.tags.map(String) : []), ...(project ? [project] : [])].slice(0, 6),
      });
      const { vaultWrite } = await import("../obsidian");
      const mirrored = await vaultWrite(String(args.kind ?? "fact"), note.title, note.body, project);
      if (!mirrored) {
        // Convex is the durable canonical memory here; do not pretend the
        // optional Git-backed Obsidian mirror succeeded when its credentials
        // or transport are unavailable.
        return project
          ? `Saved to Jarvis memory under project ${project}, but the Obsidian mirror did not sync yet.`
          : "Saved to Jarvis memory, but the Obsidian mirror did not sync yet.";
      }
      return project ? `Saved to memory and synced to Obsidian under project ${project}.` : "Saved to memory and synced to Obsidian.";
    }
    case "project_goal":
      return await projectGoalTool(args);
    case "memory_search": {
      const rows = await convexQuery("memory:search", { q: String(args.query), limit: 8 });
      return Array.isArray(rows) && rows.length
        ? rows.map((m: any) => `[${m.kind}] ${m.title}: ${m.body}`).join("\n")
        : "Nothing in memory for that.";
    }
    case "self_repair": {
      const problem = String(args.problem ?? "").slice(0, 1200);
      if (!problem) return "Tell me what's broken first.";
      const app = args.app ? String(args.app) : undefined;
      const protocolV2 = v2AdmissionEnabled();
      const [projectAdmission] = protocolV2 ? await resolveMissionProjectAdmissions([app ?? "jarvis"]) : [undefined];
      const originThreadId = await activeThread();
      const incidentId = await convexMutation("incidents:report", {
        source: "brain",
        app,
        signature: `brain:${problem.slice(0, 100)}`,
        message: problem,
      });
      // Dispatch immediately — don't wait for the healer sweep.
      await convexMutation("incidents:setStatus", { id: incidentId, status: "dispatched" }).catch(() => {});
      const missionId = await convexMutation(admissionMutationName("mission"), {
        authTokenHash,
        goal: `Repair ${problem}`.slice(0, 500),
        agentCount: 1,
        ...(protocolV2 ? { mode: "single", projectAdmissions: [projectAdmission!] } : {}),
        originThreadId,
        managerAgentId: "jarvis",
        priority: 95,
        risk: "high",
      });
      const repairTask =
        `SELF-REPAIR: trace the ROOT CAUSE and fix it — never paper over symptoms. Daniel reports: ${problem}\n` +
        `Method: 1) REPRODUCE (hit live endpoints, read the failing path). 2) Trace to the underlying cause. ` +
        `3) Minimal correct fix. 4) VALIDATE: 'npm install' + 'npx tsc --noEmit' must pass; 'npm run build' must pass for app code. ` +
        `5) Commit only working code ("self-repair: ..."). ${SHALLOW_PROVENANCE_RULE} Never replace or reparent a persisted shared branch based on a truncated revision walk. ` +
        `If it needs convex/ or src/trigger/ redeploy, commit and say so plainly.`;
      const repairPolicy = selectCodexWorkPolicy({
        task: repairTask,
        role: "paul",
        repo: projectAdmission?.repository ?? app ?? "jarvis",
        readonly: false,
        risk: "high",
        tools: ["playwright", "context7"],
      });
      await convexMutation(admissionMutationName("job"), {
        authTokenHash,
        task: repairTask,
        repo: projectAdmission?.repository ?? app ?? "jarvis",
        missionId: String(missionId),
        model: repairPolicy.model,
        reasoningEffort: repairPolicy.reasoningEffort,
        incidentId: String(incidentId),
        originThreadId,
        visibility: "conversation",
        agentId: "paul",
        risk: "high",
        priority: 95,
        acceptanceCriteria: [
          "Reproduce the reported failure",
          "Trace and repair the root cause on an isolated branch",
          "Run relevant typecheck/tests/build",
          "Verify the actual user-visible or provider surface",
        ],
        modelReason: `Paul self-repair uses adaptive quality routing; ${repairPolicy.modelReason}`.slice(0, 300),
        label: `Paul · repair ${problem.slice(0, 48)}`,
      });
      await wakeAgentFleet(`repair:${String(incidentId)}`).catch(() => false);
      return "Paul owns the repair on an isolated branch. He'll reproduce it and verify the fix; the delivery controller will merge it automatically once the evidence and repository checks pass.";
    }
    case "self_improve": {
      const request = String(args.request ?? "").slice(0, 1500);
      if (!request) return "Tell me what ability to build first.";
      const protocolV2 = v2AdmissionEnabled();
      const [projectAdmission] = protocolV2 ? await resolveMissionProjectAdmissions(["jarvis"]) : [undefined];
      const originThreadId = await activeThread();
      const missionId = await convexMutation(admissionMutationName("mission"), {
        authTokenHash,
        goal: `Improve JARVIS: ${request}`.slice(0, 500),
        agentCount: 1,
        ...(protocolV2 ? { mode: "single", projectAdmissions: [projectAdmission!] } : {}),
        originThreadId,
        managerAgentId: "jarvis",
        priority: 80,
        risk: "high",
      });
      const upgradeTask = `${SELF_IMPROVE_RULES}\n\nThe upgrade Daniel wants: ${request}`;
      const upgradePolicy = selectCodexWorkPolicy({
        // SELF_IMPROVE_RULES contains fixed security language. Route only on
        // Daniel's requested outcome so policy boilerplate cannot promote all
        // upgrades to Sol/max.
        task: request,
        role: "paul",
        repo: projectAdmission?.repository ?? "jarvis",
        readonly: false,
        risk: "high",
        tools: ["context7"],
      });
      await convexMutation(admissionMutationName("job"), {
        authTokenHash,
        task: upgradeTask,
        repo: projectAdmission?.repository ?? "jarvis",
        missionId: String(missionId),
        model: upgradePolicy.model,
        reasoningEffort: upgradePolicy.reasoningEffort,
        originThreadId,
        visibility: "conversation",
        agentId: "paul",
        risk: "high",
        priority: 80,
        acceptanceCriteria: ["Connected implementation, not placeholder UI", "Typecheck/tests/build pass", "Verified repository delivery completes without a manual approval"],
        modelReason: `Paul self-improvement uses adaptive quality routing; ${upgradePolicy.modelReason}`.slice(0, 300),
        label: `Paul · upgrade ${request.slice(0, 46)}`,
      });
      await wakeAgentFleet("self-improve").catch(() => false);
      return "Paul has the upgrade on an isolated branch with validation gates; verified delivery will complete automatically and progress is live in the command deck.";
    }
    case "agent_status": {
      const [active, recent, missions, team, attention, approvals] = await Promise.all([
        convexQuery("jobs:active", {}),
        convexQuery("findings:recent", { limit: 4 }),
        convexQuery("missions:active", { includeJobs: true }).catch(() => []),
        convexQuery("agents:list", {}).catch(() => []),
        convexQuery("attention:list", { status: "open", limit: 5 }).catch(() => []),
        convexQuery("approvals:pending", {}).catch(() => []),
      ]);
      const m = Array.isArray(missions) && missions.length
        ? "Missions: " +
          missions
            .map((x: any) => `"${x.goal.slice(0, 60)}" [${x.status}] ${x.jobs.filter((j: any) => j.status === "done").length}/${x.jobs.length} agents done`)
            .join("; ") + "\n"
        : "";
      const a = Array.isArray(active) && active.length
        ? "Work: " + active.map((j: any) => `${j._id} · ${j.agentId ?? "agent"} · "${(j.label ?? j.task).slice(0, 60)}" — ${j.stage ?? j.status} ${j.percent ?? 0}%${(j.attempt ?? 1) > 1 ? ` (attempt ${j.attempt})` : ""}`).join("; ")
        : "No agents running.";
      const roster = Array.isArray(team) && team.length
        ? "\nPermanent team: " + team.map((member: any) => `${member.name} (${member.role})=${member.status}`).join("; ")
        : "";
      const needs = Array.isArray(approvals) && approvals.length
        ? `\nNeeds Daniel: ${approvals.map((item: any) => `${item.jobId} · ${item.summary}`).join("; ")}`
        : "";
      const priorities = Array.isArray(attention) && attention.length
        ? `\nAttention: ${attention.map((item: any) => `${item.title} [impact ${item.impact}, urgency ${item.urgency}, confidence ${Math.round(item.confidence * 100)}%]`).join("; ")}`
        : "";
      const f = Array.isArray(recent) && recent.length
        ? "\nRecent findings: " + recent.map((r: any) => r.spoken).join(" | ")
        : "";
      return m + a + roster + needs + priorities + f;
    }
    case "calculate": {
      const raw = String(args.expression ?? "").trim();
      if (!raw) return "TOOL DID NOTHING: no expression.";
      // Safe evaluator: whitelist arithmetic + a few Math fns, reject anything else.
      const expr = raw
        .replace(/\bpi\b/gi, "Math.PI").replace(/\be\b/g, "Math.E")
        .replace(/\b(sqrt|round|abs|min|max|pow|floor|ceil|log|sin|cos|tan)\s*\(/gi, (_m, f) => `Math.${f.toLowerCase()}(`)
        .replace(/×/g, "*").replace(/÷/g, "/").replace(/[£$€,]/g, "");
      if (!/^[\d\s+\-*/%.()MathPIEsqrtoundabsminxpowfilcegltn]*$/.test(expr))
        return "TOOL DID NOTHING: that expression has characters I won't evaluate — simplify it to plain arithmetic.";
      let result: number;
      try {
        // eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func
        result = Function(`"use strict"; return (${expr});`)() as number;
      } catch {
        return "TOOL DID NOTHING: couldn't parse that calculation.";
      }
      if (typeof result !== "number" || !Number.isFinite(result)) return "That doesn't come out to a finite number.";
      const pretty = Number.isInteger(result) ? result.toLocaleString("en-GB") : result.toLocaleString("en-GB", { maximumFractionDigits: 6 });
      await showWidget({ kind: "calc", label: String(args.label ?? "").slice(0, 60), expression: raw, result: pretty }, `= ${pretty}`);
      return `Calculation on screen: ${raw} = ${pretty}. Say the answer in one short line.`;
    }
    default:
      return undefined;
  }
}
