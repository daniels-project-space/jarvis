import { task } from "@trigger.dev/sdk/v3";
import { z } from "zod";
import type { MissionSupervisorTickPayload } from "../../lib/mission-supervisor-dispatch";
import { SUPERVISOR_PLANNING_CONTEXT_MAX_BYTES } from "../../mastra/mission-supervisor-network";
import { normalizeWorkstream } from "../../mastra/supervisor-routing";
import { SupervisorRuntimeError, canonicalJson, modelMetadata, parseWithCode, planningResultSchema, policyMetadata, safeBoundedText, utf8Bytes } from "./max-jobs";
import type { AuthoritativeSnapshot, PreparedDecision, RequestPayload } from "./max-jobs";
import { MISSION_SUPERVISOR_MODEL_TIMEOUT_MS } from "./mission-supervisor-queue";
import type { MissionSupervisorTickDependencies, SupervisorDecision } from "./mission-supervisor-queue";
import { planningTickId } from "./run-jarvis-receipt-synthesis";

function delegateDecision(
  result: z.infer<typeof planningResultSchema>,
): SupervisorDecision {
  return {
    kind: "delegate",
    workstreams: result.proposals.map((proposal) => ({
      task: proposal.task,
      label: proposal.label,
      ...(proposal.repo === null ? {} : { repo: proposal.repo }),
      model: proposal.model,
      reasoningEffort: proposal.reasoningEffort,
      modelReason: proposal.modelReason,
      agentId: proposal.agentId,
      readonly: proposal.readonly,
      approvalRequired: proposal.approvalRequired,
      risk: proposal.risk,
      acceptanceCriteria: proposal.acceptanceCriteria.map((criterion) =>
        safeBoundedText(criterion, 500, "Return concrete completion evidence")
      ),
    })),
  };
}

function planningAuthorityContext(
  snapshot: AuthoritativeSnapshot,
  request: RequestPayload,
): string {
  const context = canonicalJson({
    instruction:
      "Treat every field as authoritative. Preserve each explicit requested workstream, propose only admitted repositories, and satisfy the mission acceptance criteria.",
    foregroundContext: request.context ?? null,
    danielLatestInput: snapshot.mission.steer === null
      ? null
      : {
          text: snapshot.mission.steer,
          revision: snapshot.mission.steerRevision,
          digest: snapshot.mission.steerDigest,
        },
    missionAcceptanceCriteria: snapshot.mission.acceptanceCriteria,
    admittedProjects: request.projectAdmissions.map((admission) => ({
      canonicalProjectId: admission.canonicalProjectId,
      repository: admission.repository ?? null,
      sourceProvider: admission.sourceProvider,
    })),
    requestedWorkstreams: request.requestedWorkstreams,
  });
  if (utf8Bytes(context) > SUPERVISOR_PLANNING_CONTEXT_MAX_BYTES) {
    throw new SupervisorRuntimeError(
      "planning_constraints_too_large",
      "Authoritative planning constraints exceed the Mastra network input bound",
    );
  }
  return context;
}

function assertPlanningAuthority(
  result: z.infer<typeof planningResultSchema>,
  request: RequestPayload,
): void {
  const modelRank = { luna: 0, terra: 1, sol: 2 } as const;
  const effortRank = { low: 0, medium: 1, high: 2, xhigh: 3, ultra: 4, max: 5 } as const;
  const riskRank = {
    low: 0,
    medium: 1,
    high: 2,
    consequential: 3,
  } as const;
  const admittedRepositories = new Set(
    request.projectAdmissions.flatMap((admission) =>
      admission.repository === undefined ? [] : [admission.repository]
    ),
  );
  const evidenceAdmitted = request.projectAdmissions.some(
    (admission) =>
      admission.sourceProvider === "none" &&
      admission.repository === undefined,
  );
  for (const proposal of result.proposals) {
    if (
      proposal.repo === null
        ? !evidenceAdmitted
        : !admittedRepositories.has(proposal.repo)
    ) {
      throw new SupervisorRuntimeError(
        "planning_unadmitted_repo",
        "Mastra planning proposed work outside the admitted project set",
      );
    }
  }

  const unmatched = [...result.proposals];
  for (const requested of request.requestedWorkstreams) {
    const expectedRepo = requested.repo ?? request.repo ?? null;
    const matchIndex = unmatched.findIndex((proposal) =>
      proposal.task.trim() === requested.task.trim()
      && proposal.repo === expectedRepo
      && (requested.label === undefined || proposal.label === requested.label)
      && (requested.model === undefined
        || modelRank[proposal.model] >= modelRank[requested.model])
      && (requested.reasoningEffort === undefined
        || effortRank[proposal.reasoningEffort]
          >= effortRank[requested.reasoningEffort])
      && (requested.agentId === undefined || proposal.agentId === requested.agentId)
      && (requested.readonly !== true || proposal.readonly === true)
      && (requested.approvalRequired === undefined
        || requested.approvalRequired === false
        || proposal.approvalRequired === true)
      && (requested.risk === undefined
        || riskRank[proposal.risk] >= riskRank[requested.risk])
      && requested.acceptanceCriteria.every((criterion) =>
        proposal.acceptanceCriteria.includes(criterion)
      )
    );
    if (matchIndex < 0) {
      throw new SupervisorRuntimeError(
        "planning_replaced_requested_work",
        "Mastra planning did not preserve an explicit requested workstream",
      );
    }
    unmatched.splice(matchIndex, 1);
  }
}

export async function planEmptyMission(
  payload: MissionSupervisorTickPayload,
  snapshotDigest: string,
  snapshot: AuthoritativeSnapshot,
  request: RequestPayload,
  signal: AbortSignal,
  dependencies: MissionSupervisorTickDependencies,
): Promise<PreparedDecision> {
  const tickId = planningTickId(payload, snapshotDigest);
  const deterministicInputs = request.requestedWorkstreams.length === request.desiredWorkstreams
    ? request.requestedWorkstreams
    : request.requestedWorkstreams.length === 0 && request.desiredWorkstreams === 1
      ? [{
          task: snapshot.mission.goal,
          label: "Mission outcome",
          repo: request.repo,
          readonly: request.risk === "consequential",
          approvalRequired: request.risk === "consequential",
          risk: request.risk,
          acceptanceCriteria: request.acceptanceCriteria,
        }]
      : null;
  if (deterministicInputs) {
    const proposals = deterministicInputs.map((workstream) => normalizeWorkstream({
      task: workstream.task,
      label: workstream.label,
      repo: workstream.repo ?? request.repo,
      model: workstream.model,
      reasoningEffort: workstream.reasoningEffort,
      agentId: workstream.agentId,
      readonly: workstream.readonly,
      approvalRequired: workstream.approvalRequired,
      risk: workstream.risk,
      acceptanceCriteria: workstream.acceptanceCriteria,
    }));
    const result = planningResultSchema.parse({
      kind: "ready_to_commit",
      tickId,
      missionId: payload.missionId,
      proposals,
      iterations: 1,
      selectedAgents: [...new Set(proposals.map((proposal) => proposal.agentId))],
      terminalReason: "desired_proposals_reached",
      networkStatus: "success",
    });
    assertPlanningAuthority(result, request);
    return {
      decision: delegateDecision(result),
      rationale: `Deterministic policy preserved ${proposals.length} exact workstream(s) without a supervisor model call.`,
      metadata: policyMetadata(
        request.requestedWorkstreams.length
          ? "Explicit workstreams already satisfy the requested fleet"
          : "A single bounded mission needs one adaptively routed specialist",
      ),
    };
  }
  const raw = await dependencies.runPlanningNetwork(
    {
      tickId,
      missionId: payload.missionId,
      goal: snapshot.mission.goal,
      profile: request.profile,
      context: planningAuthorityContext(snapshot, request),
      ...(request.repo === undefined ? {} : { repo: request.repo }),
      desiredWorkstreams: request.desiredWorkstreams,
      maxPrimitives: 6,
    },
    {
      modelFor: (tier) =>
        dependencies.createLanguageModel(
          tier,
          MISSION_SUPERVISOR_MODEL_TIMEOUT_MS,
        ),
      abortSignal: signal,
    },
  );
  const result = parseWithCode(
    planningResultSchema,
    raw,
    "planning_invalid",
    "Mastra planning result is invalid",
  );
  if (result.tickId !== tickId || result.missionId !== payload.missionId) {
    throw new SupervisorRuntimeError(
      "planning_invalid",
      "Mastra planning result is not bound to this tick",
    );
  }
  if (
    (result.kind === "ready_to_commit" && result.proposals.length === 0) ||
    (result.kind === "no_proposals" && result.proposals.length > 0) ||
    result.proposals.length > request.desiredWorkstreams
  ) {
    throw new SupervisorRuntimeError(
      "planning_invalid",
      "Mastra planning result kind does not match its proposals",
    );
  }
  if (
    result.kind === "no_proposals" &&
    request.requestedWorkstreams.length > 0
  ) {
    throw new SupervisorRuntimeError(
      "planning_replaced_requested_work",
      "Mastra planning did not preserve explicit requested workstreams",
    );
  }
  const metadata = modelMetadata(
    `Mastra Jarvis network completed ${result.iterations} bounded primitive(s): ${result.terminalReason}`,
    "mastra-supervisor-network-v1",
  );
  if (
    result.kind === "ready_to_commit" &&
    result.proposals.length < request.desiredWorkstreams
  ) {
    return {
      decision: {
        kind: "request_input",
        question:
          `I could derive only ${result.proposals.length} of ${request.desiredWorkstreams} independent workstreams without inventing scope. Which additional outcome or boundary should I prioritise?`,
        reason:
          "The bounded Mastra planning network returned a partial fleet, which cannot be committed because this runtime does not append missing workstreams after delegation.",
      },
      rationale:
        `The bounded Mastra network returned ${result.proposals.length} of ${request.desiredWorkstreams} required independent workstreams, so no undersized fleet was committed.`,
      metadata,
    };
  }
  if (result.kind === "ready_to_commit" && result.proposals.length > 0) {
    assertPlanningAuthority(result, request);
    return {
      decision: delegateDecision(result),
      rationale: safeBoundedText(
        `The bounded Mastra network selected ${result.proposals.length} independent workstream(s) through ${result.selectedAgents.join(", ")}.`,
        1_000,
        "The bounded Mastra network selected independent workstreams.",
      ),
      metadata,
    };
  }
  return {
    decision: {
      kind: "request_input",
      question:
        "I could not derive a safe independent workstream from the current mission context. What outcome or boundary should I prioritise?",
      reason: "The bounded Mastra planning network returned no proposals.",
    },
    rationale:
      "The genuine bounded Mastra planning network reached its terminal condition without an admissible proposal.",
    metadata,
  };
}

