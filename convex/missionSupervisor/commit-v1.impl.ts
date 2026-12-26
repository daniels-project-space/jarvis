import { mutation, query } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { insertJobWithRuntime, patchMissionWithRuntime, readJobSchedulingAuthority, readJobWorkOrderAuthority } from "../controlPlane";
import { admissionForRepository, validProjectAdmissions } from "../sourceAdmission";
import { workApprovalPolicy } from "../workPolicy";
import { sha256Hex } from "../../src/lib/source-admission";
import { selectCodexRetryPolicy } from "../../src/lib/codex-work-router";
import { normalizeMinimumReasoningEffort } from "../../src/lib/work-order-revision";
import { exactTerminalWorkReceipt } from "../workReceiptAuthority";
import { syncMissionSupervisorCommand } from "../missionSupervisorCommand";
import { MISSION_SUPERVISOR_MAX_AUTONOMOUS_RECOVERIES, MISSION_SUPERVISOR_MAX_RECOVERY_GENERATION } from "../missionSupervisorProtocol";
import { MISSION_SUPERVISOR_MAX_DECISIONS, MISSION_SUPERVISOR_MAX_JOBS, SUPERVISOR_DELEGATE_RECHECK_MS, decisionOriginValidator, modelProviderValidator, reasoningEffortValidator, supervisorDecisionValidator } from "./mission-supervisor-lease-ms.impl";
import { TERMINAL_JOB_STATUSES, canonicalJson, clearLease, modelTierValidator, stateForMission, truncateUtf8 } from "./safe-key.impl";
import type { Mission, WorkRisk } from "./safe-key.impl";
import { leaseFenceMatches, requireSha256Digest, validateLeaseFenceInput } from "./hold-mission-for-input.impl";
import { committedDecisionResult, decisionReceiptMatches, modelRank, normalizedCommitEnvelope, postSupervisorNotification, riskRank, sameStrings } from "./release-failure-v1.impl";
import { policyDelegationMatchesRequest } from "./normalize-workstreams.impl";
import { delegatedWorkIdentity } from "./normalize-supervisor-decision.impl";
import { validateRecoveryLedger } from "./validate-recovery-ledger.impl";
import { exactAppliedInputControl, exactQualityFailureCount, sourceAdmissionMatchesAuthority, supersessionDigest } from "./supersession-digest.impl";
import { upsertSupervisorAttention } from "./authoritative-snapshot.impl";
import { boundedSynthesisSummary, synthesisEvidence } from "./synthesis-gate.impl";

export const commitV1 = mutation({
  args: {
    missionId: v.id("missions"),
    leaseOwner: v.string(),
    leaseToken: v.string(),
    leaseVersion: v.number(),
    expectedEpoch: v.number(),
    expectedDecisionSequence: v.number(),
    expectedInputRevision: v.number(),
    expectedSnapshotDigest: v.string(),
    decision: supervisorDecisionValidator,
    rationale: v.string(),
    decisionOrigin: decisionOriginValidator,
    modelProvider: modelProviderValidator,
    modelTier: modelTierValidator,
    modelId: v.string(),
    reasoningEffort: reasoningEffortValidator,
    tierReason: v.string(),
    supervisorPromptVersion: v.string(),
    triggerRunId: v.string(),
    deploymentVersion: v.optional(v.string()),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    validateLeaseFenceInput(args);
    requireSha256Digest(args.expectedSnapshotDigest, "expectedSnapshotDigest");
    const envelope = await normalizedCommitEnvelope(args);

    // Lost-response replay is resolved from append-only authority before any
    // mutable lease/state read. The original result remains replayable after
    // the mission has advanced, terminalized, or accepted new input.
    const [slotRows, keyRows] = await Promise.all([
      ctx.db
        .query("missionSupervisorDecisions")
        .withIndex("by_mission_epoch_sequence", (q) =>
          q
            .eq("missionId", args.missionId)
            .eq("epoch", args.expectedEpoch)
            .eq("sequence", args.expectedDecisionSequence)
        )
        .take(2),
      ctx.db
        .query("missionSupervisorDecisions")
        .withIndex("by_key", (q) =>
          q.eq("decisionKey", envelope.decisionKey)
        )
        .take(2),
    ]);
    if (slotRows.length > 1 || keyRows.length > 1) {
      throw new Error("Supervisor decision authority is not unique");
    }
    const prior = slotRows[0] ?? keyRows[0];
    if (prior) {
      if (
        slotRows[0]?._id !== prior._id
        || keyRows[0]?._id !== prior._id
        || !decisionReceiptMatches(prior, args, envelope)
      ) {
        throw new Error(
          "Supervisor decision slot conflicts with a different immutable decision",
        );
      }
      return committedDecisionResult(prior, true);
    }

    const state = await stateForMission(ctx, args.missionId);
    if (!state) {
      return {
        committed: false as const,
        replayed: false,
        reason: "missing_state",
      };
    }
    if (!leaseFenceMatches(state, args)) {
      return {
        committed: false as const,
        replayed: false,
        reason: "fence_mismatch",
      };
    }
    if (state.inputRevision !== args.expectedInputRevision) {
      return {
        committed: false as const,
        replayed: false,
        reason: "input_revision_mismatch",
      };
    }
    if (state.lastSnapshotDigest !== args.expectedSnapshotDigest) {
      return {
        committed: false as const,
        replayed: false,
        reason: "snapshot_digest_mismatch",
      };
    }
    const now = Date.now();
    if ((state.leaseUntil ?? 0) <= now) {
      return {
        committed: false as const,
        replayed: false,
        reason: "lease_expired",
      };
    }
    if (state.deadlineAt <= now) {
      return {
        committed: false as const,
        replayed: false,
        reason: "deadline_reached",
      };
    }
    if (
      state.decisionCount >= state.maxDecisions
      || state.decisionCount >= MISSION_SUPERVISOR_MAX_DECISIONS
    ) {
      return {
        committed: false as const,
        replayed: false,
        reason: "decision_limit_reached",
      };
    }
    const mission = await ctx.db.get(args.missionId);
    if (
      !mission
      || mission.mode !== "supervised"
      || mission.status !== "running"
      || mission.admissionProtocolVersion !== 2
    ) {
      return {
        committed: false as const,
        replayed: false,
        reason: "invalid_mission",
      };
    }
    if (
      envelope.metadata.decisionOrigin === "policy"
      && envelope.decision.kind === "delegate"
      && !policyDelegationMatchesRequest(
        envelope.decision,
        state.requestPayloadJson,
        mission.goal,
      )
    ) {
      throw new Error("Deterministic policy delegation does not match the admitted request");
    }

    const createdJobIds: Id<"jobs">[] = [];
    const supersessionIds: Id<"missionSupervisorSupersessions">[] = [];
    const chatMessageIds: Id<"chatMessages">[] = [];
    let attentionItemId: Id<"attentionItems"> | undefined;
    let inputTargetJobId: Id<"jobs"> | undefined;
    let inputTargetReceiptDigest: string | undefined;
    let nextTickAt: number | undefined;
    let resultState:
      | "ready"
      | "waiting"
      | "needs_input"
      | "terminal";
    let totalJobs = state.totalJobs;
    let nonterminalJobCount = state.nonterminalJobCount;
    let missionPatch: Record<string, unknown> = { updatedAt: now };

    if (envelope.decision.kind === "delegate") {
      const existingJobs = await ctx.db
        .query("jobs")
        .withIndex("by_mission", (q) =>
          q.eq("missionId", String(args.missionId))
        )
        .take(MISSION_SUPERVISOR_MAX_JOBS + 1);
      if (
        existingJobs.length > MISSION_SUPERVISOR_MAX_JOBS
        || existingJobs.length !== state.totalJobs
      ) {
        return {
          committed: false as const,
          replayed: false,
          reason: "job_ledger_mismatch",
        };
      }
      if (
        existingJobs.length + envelope.decision.workstreams.length
          > Math.min(MISSION_SUPERVISOR_MAX_JOBS, state.maxJobs)
      ) {
        return {
          committed: false as const,
          replayed: false,
          reason: "job_limit_reached",
        };
      }
      const admissions = mission.projectAdmissions ?? [];
      if (!await validProjectAdmissions(admissions)) {
        throw new Error("Supervisor mission project admission ledger is invalid");
      }
      const planned = envelope.decision.workstreams.map((workstream, index) => {
        const repo = workstream.repo ?? mission.primaryRepo;
        const projectAdmission = admissionForRepository(admissions, repo);
        if (!projectAdmission) {
          throw new Error(
            `decision.workstreams[${index}] is outside the mission project admissions`,
          );
        }
        const readonly = Boolean(workstream.readonly || !repo);
        const approval = workApprovalPolicy({
          task: workstream.task,
          repo,
          readonly,
          risk: workstream.risk,
          approvalRequired: workstream.approvalRequired,
        });
        return {
          workstream,
          repo,
          readonly,
          approval,
          projectAdmission,
          ordinal: index,
        };
      });
      const existingWork = new Set(existingJobs.map((job) =>
        delegatedWorkIdentity({
          agentId: job.agentId,
          repo: job.repo,
          task: job.task,
        })
      ));
      const plannedWork = planned.map((item) =>
        delegatedWorkIdentity({
          agentId: item.workstream.agentId,
          repo: item.repo,
          task: item.workstream.task,
        })
      );
      if (
        new Set(plannedWork).size !== plannedWork.length
        || plannedWork.some((fingerprint) => existingWork.has(fingerprint))
      ) {
        throw new Error(
          "delegate.workstreams duplicates existing mission work",
        );
      }
      for (const item of planned) {
        const approvalRequired = item.approval.required;
        const jobId = await insertJobWithRuntime(ctx, {
          admissionProtocolVersion: 2,
          projectAdmission: item.projectAdmission,
          requireFreshSourceAdmission: false,
          missionId: String(args.missionId),
          supervisorEpoch: args.expectedEpoch,
          supervisorDecisionKey: envelope.decisionKey,
          supervisorJobOrdinal: item.ordinal,
          task: item.workstream.task,
          label: item.workstream.label,
          repo: item.repo,
          model: item.workstream.model,
          reasoningEffort: item.workstream.reasoningEffort,
          modelReason: item.workstream.modelReason,
          agentId: item.workstream.agentId,
          readonly: item.readonly,
          approvalRequired,
          approvalReason: item.approval.reason,
          approvalStatus: approvalRequired ? "pending" : undefined,
          deliveryMode: item.approval.deliveryMode,
          risk: approvalRequired ? "consequential" : item.workstream.risk,
          priority: mission.priority ?? 50,
          acceptanceCriteria: item.workstream.acceptanceCriteria,
          dependsOn: [],
          dispatchReady: true,
          originThreadId: mission.originThreadId ?? "main",
          visibility: "conversation",
          status: approvalRequired ? "awaiting_approval" : "pending",
          stage: approvalRequired ? "approval" : "queued",
          percent: 0,
          progressAt: now,
          stallCount: 0,
          steerRevision: 0,
          attempt: 1,
          maxAttempts: 12,
          nextRunAt: now,
          createdAt: now,
        });
        createdJobIds.push(jobId);
        if (approvalRequired) {
          await ctx.db.insert("approvals", {
            jobId: String(jobId),
            kind: "consequential-work",
            summary: item.workstream.label.slice(0, 240),
            risk: "consequential",
            payload: {
              repo: item.repo,
              agentId: item.workstream.agentId,
              reason: item.approval.reason,
            },
            status: "pending",
            requestedAt: now,
          });
        }
      }
      totalJobs = existingJobs.length + createdJobIds.length;
      nonterminalJobCount = existingJobs.filter((job) =>
        !TERMINAL_JOB_STATUSES.has(job.status)
      ).length + createdJobIds.length;
      nextTickAt = now + SUPERVISOR_DELEGATE_RECHECK_MS;
      resultState = "waiting";
      missionPatch = {
        agentCount: totalJobs,
        phase: "executing",
        updatedAt: now,
      };
    } else if (envelope.decision.kind === "recover") {
      const [existingJobs, existingSupersessions] = await Promise.all([
        ctx.db
          .query("jobs")
          .withIndex("by_mission", (q) =>
            q.eq("missionId", String(args.missionId))
          )
          .take(MISSION_SUPERVISOR_MAX_JOBS + 1),
        ctx.db
          .query("missionSupervisorSupersessions")
          .withIndex("by_mission_created", (q) =>
            q.eq("missionId", args.missionId)
          )
          .take(MISSION_SUPERVISOR_MAX_JOBS + 1),
      ]);
      if (
        existingJobs.length > MISSION_SUPERVISOR_MAX_JOBS
        || existingJobs.length !== state.totalJobs
      ) {
        return {
          committed: false as const,
          replayed: false,
          reason: "job_ledger_mismatch",
        };
      }
      if (
        existingJobs.length + envelope.decision.recoveries.length
          > Math.min(MISSION_SUPERVISOR_MAX_JOBS, state.maxJobs)
      ) {
        return {
          committed: false as const,
          replayed: false,
          reason: "job_limit_reached",
        };
      }
      if (existingSupersessions.length > MISSION_SUPERVISOR_MAX_JOBS - 1) {
        return {
          committed: false as const,
          replayed: false,
          reason: "recovery_lineage_too_large",
        };
      }
      const lineage = await validateRecoveryLedger(
        ctx,
        args.missionId,
        existingJobs,
        existingSupersessions,
      );
      if (!lineage.ok) {
        return {
          committed: false as const,
          replayed: false,
          reason: lineage.reason,
          jobId: lineage.jobId,
        };
      }
      const admissions = mission.projectAdmissions ?? [];
      if (!await validProjectAdmissions(admissions)) {
        throw new Error("Supervisor mission project admission ledger is invalid");
      }

      for (
        let ordinal = 0;
        ordinal < envelope.decision.recoveries.length;
        ordinal += 1
      ) {
        const recovery = envelope.decision.recoveries[ordinal];
        const predecessor = existingJobs.find((job) =>
          String(job._id) === String(recovery.predecessorJobId)
        );
        if (!predecessor) {
          throw new Error(
            `decision.recoveries[${ordinal}] is outside the mission job ledger`,
          );
        }
        if (lineage.ledger.outgoing.has(String(predecessor._id))) {
          return {
            committed: false as const,
            replayed: false,
            reason: "recovery_predecessor_not_leaf",
            jobId: predecessor._id,
          };
        }
        const node = lineage.ledger.nodes.get(String(predecessor._id));
        const terminal = await exactTerminalWorkReceipt(ctx, predecessor);
        const [scheduling, workOrder] = await Promise.all([
          readJobSchedulingAuthority(ctx, predecessor),
          readJobWorkOrderAuthority(ctx, predecessor),
        ]);
        if (
          !node
          || !terminal
          || !scheduling
          || !workOrder
          || terminal.receipt.receiptDigest
            !== recovery.predecessorReceiptDigest
        ) {
          return {
            committed: false as const,
            replayed: false,
            reason: "recovery_receipt_or_authority_mismatch",
            jobId: predecessor._id,
          };
        }
        const disposition = terminal.receipt.recoveryDisposition;
        if (
          (recovery.mode === "retry" && disposition !== "retryable")
          || (recovery.mode === "remediate"
            && disposition !== "retryable"
            && disposition !== "remediable")
          || (recovery.mode === "input_revision"
            && !["retryable", "remediable", "needs_input", "operator_stop"]
              .includes(disposition ?? ""))
        ) {
          return {
            committed: false as const,
            replayed: false,
            reason: "recovery_disposition_mismatch",
            jobId: predecessor._id,
          };
        }
        const generation = node.generation + 1;
        const autonomousRecoveryCount =
          node.autonomousRecoveryCount
          + (recovery.mode === "input_revision" ? 0 : 1);
        if (generation > MISSION_SUPERVISOR_MAX_RECOVERY_GENERATION) {
          return {
            committed: false as const,
            replayed: false,
            reason: "recovery_generation_limit_reached",
            jobId: predecessor._id,
          };
        }
        if (
          autonomousRecoveryCount
            > MISSION_SUPERVISOR_MAX_AUTONOMOUS_RECOVERIES
        ) {
          return {
            committed: false as const,
            replayed: false,
            reason: "autonomous_recovery_limit_reached",
            jobId: predecessor._id,
          };
        }
        const projectAdmission = admissionForRepository(
          admissions,
          predecessor.repo,
        );
        if (
          !projectAdmission
          || !sourceAdmissionMatchesAuthority(projectAdmission, scheduling)
        ) {
          return {
            committed: false as const,
            replayed: false,
            reason: "recovery_project_authority_mismatch",
            jobId: predecessor._id,
          };
        }
        const predecessorOrder = workOrder.binding;
        const revised = recovery.mode === "retry" ? null : recovery;
        if (
          revised
          && (
            modelRank(revised.model) < modelRank(predecessorOrder.minimumModel)
            || riskRank(revised.risk) < riskRank(predecessorOrder.risk)
            || predecessorOrder.acceptanceCriteria.some((criterion) =>
              !revised.acceptanceCriteria.includes(criterion)
            )
          )
        ) {
          return {
            committed: false as const,
            replayed: false,
            reason: "recovery_authority_downgrade",
            jobId: predecessor._id,
          };
        }
        const inputControl = recovery.mode === "input_revision"
          ? await exactAppliedInputControl(
            ctx,
            args.missionId,
            predecessor._id,
            args.expectedInputRevision,
            mission.steer,
          )
          : null;
        if (recovery.mode === "input_revision" && !inputControl) {
          return {
            committed: false as const,
            replayed: false,
            reason: "recovery_input_control_missing_or_ambiguous",
            jobId: predecessor._id,
          };
        }
        const task = revised?.task ?? predecessorOrder.executableTask;
        const label = revised?.label
          ?? predecessor.label
          ?? truncateUtf8(predecessorOrder.executableTask, 80);
        const predecessorModelReason =
          typeof predecessor.modelReason === "string"
          && predecessor.modelReason.trim().length > 0
            ? truncateUtf8(predecessor.modelReason, 300)
            : undefined;
        const adaptiveRoute = revised
          ? selectCodexRetryPolicy({
              model: predecessorOrder.minimumModel,
              reasoningEffort: predecessorOrder.minimumReasoningEffort,
              modelReason: predecessorModelReason,
              qualityFailureCount: exactQualityFailureCount(
                predecessor._id,
                terminal,
                lineage.ledger,
              ),
              evidence: terminal.receipt.terminalCode,
            })
          : null;
        const model = revised && adaptiveRoute
          ? modelRank(revised.model) > modelRank(adaptiveRoute.model)
            ? revised.model
            : adaptiveRoute.model
          : predecessorOrder.minimumModel;
        const reasoningEffort = adaptiveRoute
          ? normalizeMinimumReasoningEffort(
              adaptiveRoute.reasoningEffort,
              model,
            )
          : predecessorOrder.minimumReasoningEffort;
        const modelReason = revised && adaptiveRoute
          ? modelRank(revised.model) > modelRank(adaptiveRoute.model)
            ? truncateUtf8(
                `Supervisor ${recovery.mode} strengthened ${adaptiveRoute.model} to ${revised.model} after exact ${terminal.receipt.terminalCode}. Prior: ${adaptiveRoute.modelReason}`,
                300,
              )
            : adaptiveRoute.modelReason
          : predecessorModelReason;
        const agentId = revised?.agentId ?? predecessorOrder.agentId;
        const risk = revised?.risk as WorkRisk | undefined
          ?? predecessorOrder.risk as WorkRisk;
        const acceptanceCriteria = revised?.acceptanceCriteria
          ?? [...predecessorOrder.acceptanceCriteria];
        const approval = workApprovalPolicy({
          task,
          repo: predecessorOrder.repository,
          readonly: predecessorOrder.readonly,
          risk,
          // Every consequential successor receives a fresh approval; an
          // approval on the predecessor never transfers across job identity.
          approvalRequired: predecessorOrder.approvalRequired,
        });
        const approvalRequired = approval.required;
        const successorId = await insertJobWithRuntime(ctx, {
          admissionProtocolVersion: 2,
          projectAdmission,
          requireFreshSourceAdmission: false,
          missionId: String(args.missionId),
          supervisorEpoch: args.expectedEpoch,
          supervisorDecisionKey: envelope.decisionKey,
          supervisorJobOrdinal: ordinal,
          task,
          policyTask: recovery.mode === "retry"
            ? predecessorOrder.policyTask
            : task,
          label,
          repo: predecessorOrder.repository,
          model,
          reasoningEffort,
          ...(modelReason === undefined ? {} : { modelReason }),
          mcp: [...predecessorOrder.mcpScope],
          agentId,
          readonly: predecessorOrder.readonly,
          approvalRequired,
          approvalReason: approval.reason,
          approvalStatus: approvalRequired ? "pending" : undefined,
          deliveryMode: approval.deliveryMode,
          risk: approvalRequired ? "consequential" : risk,
          priority: predecessor.priority ?? mission.priority ?? 50,
          acceptanceCriteria,
          dependsOn: [],
          dispatchReady: true,
          originThreadId: mission.originThreadId ?? "main",
          visibility: "conversation",
          status: approvalRequired ? "awaiting_approval" : "pending",
          stage: approvalRequired ? "approval" : "queued",
          percent: 0,
          progressAt: now,
          stallCount: 0,
          steerRevision: 0,
          attempt: 1,
          maxAttempts: 4,
          nextRunAt: approvalRequired ? undefined : now,
          createdAt: now,
        });
        const successor = await ctx.db.get(successorId);
        if (!successor) {
          throw new Error("Recovery successor was not persisted");
        }
        const [successorScheduling, successorOrder] = await Promise.all([
          readJobSchedulingAuthority(ctx, successor),
          readJobWorkOrderAuthority(ctx, successor),
        ]);
        if (
          !successorScheduling
          || !successorOrder
          || !sourceAdmissionMatchesAuthority(
            projectAdmission,
            successorScheduling,
          )
        ) {
          throw new Error("Recovery successor authority was not admitted");
        }
        if (recovery.mode === "retry") {
          const clone = successorOrder.binding;
          if (
            clone.executableTask !== predecessorOrder.executableTask
            || clone.policyTask !== predecessorOrder.policyTask
            || !sameStrings(
              clone.acceptanceCriteria,
              predecessorOrder.acceptanceCriteria,
            )
            || clone.readonly !== predecessorOrder.readonly
            || !sameStrings(clone.toolScope, predecessorOrder.toolScope)
            || !sameStrings(clone.mcpScope, predecessorOrder.mcpScope)
            || clone.deliveryPolicy !== predecessorOrder.deliveryPolicy
            || clone.risk !== predecessorOrder.risk
            || clone.approvalRequired !== predecessorOrder.approvalRequired
            || clone.approvalReason !== predecessorOrder.approvalReason
            || clone.agentId !== predecessorOrder.agentId
            || clone.minimumModel !== predecessorOrder.minimumModel
            || clone.minimumReasoningEffort
              !== predecessorOrder.minimumReasoningEffort
          ) {
            throw new Error("Policy retry did not clone immutable work authority");
          }
        }
        const supersessionKey = await sha256Hex(canonicalJson({
          protocolVersion: 1,
          missionId: String(args.missionId),
          decisionKey: envelope.decisionKey,
          decisionOrdinal: ordinal,
          predecessorJobId: String(predecessor._id),
          predecessorReceiptDigest: recovery.predecessorReceiptDigest,
        }));
        const [priorKey, priorPredecessor, priorGeneration] =
          await Promise.all([
            ctx.db
              .query("missionSupervisorSupersessions")
              .withIndex("by_key", (q) =>
                q.eq("supersessionKey", supersessionKey)
              )
              .take(2),
            ctx.db
              .query("missionSupervisorSupersessions")
              .withIndex("by_predecessor", (q) =>
                q.eq("predecessorJobId", predecessor._id)
              )
              .take(2),
            ctx.db
              .query("missionSupervisorSupersessions")
              .withIndex("by_root_generation", (q) =>
                q
                  .eq("rootJobId", node.rootJobId)
                  .eq("generation", generation)
              )
              .take(2),
          ]);
        if (
          priorKey.length
          || priorPredecessor.length
          || priorGeneration.length
        ) {
          throw new Error("Recovery supersession authority conflicts");
        }
        const supersession = {
          protocolVersion: 1 as const,
          supersessionKey,
          missionId: args.missionId,
          decisionKey: envelope.decisionKey,
          decisionOrdinal: ordinal,
          mode: recovery.mode,
          rootJobId: node.rootJobId,
          generation,
          autonomousRecoveryCount,
          predecessorJobId: predecessor._id,
          predecessorAttempt: terminal.receipt.attempt,
          predecessorReceiptId: terminal.receipt._id,
          predecessorReceiptDigest: recovery.predecessorReceiptDigest,
          successorJobId: successorId,
          successorSchedulingBindingDigest: successorScheduling.digest,
          successorWorkOrderRevisionId: successorOrder.row._id,
          successorWorkOrderRevisionDigest: successorOrder.digest,
          successorCanonicalProjectId:
            successorScheduling.binding.canonicalProjectId,
          successorRepository:
            successorScheduling.binding.projectRepository,
          successorSourceAdmissionDigest:
            successorScheduling.binding.sourceAdmissionDigest,
          observedInputRevision: args.expectedInputRevision,
          inputControlReceiptId: inputControl?._id,
          inputControlRequestDigest: inputControl?.requestDigest,
          inputControlDigest: inputControl?.inputDigest,
        };
        const supersessionId = await ctx.db.insert(
          "missionSupervisorSupersessions",
          {
            ...supersession,
            supersessionDigest: await supersessionDigest(supersession),
            createdAt: now,
          },
        );
        createdJobIds.push(successorId);
        supersessionIds.push(supersessionId);
        if (approvalRequired) {
          await ctx.db.insert("approvals", {
            jobId: String(successorId),
            kind: "consequential-work-recovery",
            summary: label.slice(0, 240),
            risk: "consequential",
            payload: {
              repo: predecessorOrder.repository,
              agentId,
              reason: approval.reason,
              predecessorJobId: String(predecessor._id),
            },
            status: "pending",
            requestedAt: now,
          });
        }
      }
      totalJobs = existingJobs.length + createdJobIds.length;
      nonterminalJobCount = existingJobs.filter((job) =>
        !TERMINAL_JOB_STATUSES.has(job.status)
      ).length + createdJobIds.length;
      nextTickAt = now + SUPERVISOR_DELEGATE_RECHECK_MS;
      resultState = "waiting";
      missionPatch = {
        agentCount: totalJobs,
        phase: "executing",
        failureReason: undefined,
        updatedAt: now,
      };
    } else if (envelope.decision.kind === "wait") {
      nextTickAt = now + envelope.decision.delayMs;
      resultState = "waiting";
      missionPatch = { phase: "supervising", updatedAt: now };
    } else if (envelope.decision.kind === "request_input") {
      const [jobs, supersessions] = await Promise.all([
        ctx.db
          .query("jobs")
          .withIndex("by_mission", (q) =>
            q.eq("missionId", String(args.missionId))
          )
          .take(MISSION_SUPERVISOR_MAX_JOBS + 1),
        ctx.db
          .query("missionSupervisorSupersessions")
          .withIndex("by_mission_created", (q) =>
            q.eq("missionId", args.missionId)
          )
          .take(MISSION_SUPERVISOR_MAX_JOBS + 1),
      ]);
      if (
        jobs.length > MISSION_SUPERVISOR_MAX_JOBS
        || jobs.length !== state.totalJobs
      ) {
        return {
          committed: false as const,
          replayed: false,
          reason: "job_ledger_mismatch",
        };
      }
      nonterminalJobCount = jobs.filter((job) =>
        !TERMINAL_JOB_STATUSES.has(job.status)
      ).length;
      if (jobs.length > 0 && !envelope.decision.target) {
        return {
          committed: false as const,
          replayed: false,
          reason: "request_input_target_required",
        };
      }
      if (jobs.length === 0 && envelope.decision.target) {
        return {
          committed: false as const,
          replayed: false,
          reason: "request_input_target_not_allowed",
        };
      }
      if (envelope.decision.target) {
        const decisionTarget = envelope.decision.target;
        const lineage = await validateRecoveryLedger(
          ctx,
          args.missionId,
          jobs,
          supersessions,
        );
        if (!lineage.ok) {
          return {
            committed: false as const,
            replayed: false,
            reason: lineage.reason,
            jobId: lineage.jobId,
          };
        }
        const target = jobs.find((job) =>
          String(job._id)
            === String(decisionTarget.predecessorJobId)
        );
        const terminal = target
          ? await exactTerminalWorkReceipt(ctx, target)
          : null;
        if (
          !target
          || lineage.ledger.outgoing.has(String(target._id))
          || !terminal
          || terminal.receipt.receiptDigest
            !== decisionTarget.predecessorReceiptDigest
          || !["retryable", "remediable", "needs_input", "operator_stop"].includes(
            terminal.receipt.recoveryDisposition ?? "",
          )
        ) {
          return {
            committed: false as const,
            replayed: false,
            reason: "request_input_target_invalid",
            jobId: target?._id,
          };
        }
        inputTargetJobId = target._id;
        inputTargetReceiptDigest = terminal.receipt.receiptDigest;
      }
      attentionItemId = await upsertSupervisorAttention(
        ctx,
        mission,
        "supervisor_request_input",
        state.consecutiveFailures,
        envelope.decision.question,
        now,
      );
      chatMessageIds.push(await postSupervisorNotification(
        ctx,
        mission,
        envelope.decisionKey,
        "request-input",
        `JARVIS needs your input · ${envelope.decision.question}`,
        envelope.metadata.modelId,
        now,
      ));
      resultState = "needs_input";
      missionPatch = {
        status: "needs_input",
        phase: "needs_input",
        failureReason: envelope.decision.question,
        updatedAt: now,
      };
    } else if (envelope.decision.kind === "replan") {
      nextTickAt = now;
      resultState = "ready";
      missionPatch = {
        phase: "planning",
        failureReason: undefined,
        updatedAt: now,
      };
    } else if (envelope.decision.kind === "synthesize") {
      const jobs = await ctx.db
        .query("jobs")
        .withIndex("by_mission", (q) =>
          q.eq("missionId", String(args.missionId))
        )
        .take(MISSION_SUPERVISOR_MAX_JOBS + 1);
      if (
        jobs.length > MISSION_SUPERVISOR_MAX_JOBS
        || jobs.length !== state.totalJobs
      ) {
        return {
          committed: false as const,
          replayed: false,
          reason: "job_ledger_mismatch",
        };
      }
      const gate = await synthesisEvidence(ctx, args.missionId, jobs);
      if (!gate.ok) {
        return {
          committed: false as const,
          replayed: false,
          reason: gate.reason,
          jobId: gate.jobId,
        };
      }
      if (
        envelope.metadata.decisionOrigin === "policy"
        && gate.leafCount !== 1
      ) {
        throw new Error("Deterministic policy synthesis requires exactly one receipt-bound leaf");
      }
      nonterminalJobCount = jobs.filter((job) =>
        !TERMINAL_JOB_STATUSES.has(job.status)
      ).length;
      const summary = boundedSynthesisSummary(
        envelope.decision.summary,
        gate.evidence,
      );
      chatMessageIds.push(await postSupervisorNotification(
        ctx,
        mission,
        envelope.decisionKey,
        "synthesized",
        `Mission complete · ${mission.goal}\n${summary}`,
        envelope.metadata.modelId,
        now,
      ));
      resultState = "terminal";
      missionPatch = {
        status: "done",
        phase: "done",
        percent: 100,
        summary,
        failureReason: undefined,
        completedAt: now,
        updatedAt: now,
      };
    } else {
      const reason = envelope.decision.reason;
      attentionItemId = await upsertSupervisorAttention(
        ctx,
        mission,
        "supervisor_terminal_failure",
        state.consecutiveFailures,
        reason,
        now,
        {
          fingerprintSuffix: "failed",
          titlePrefix: "Supervisor mission failed",
          severity: "high",
        },
      );
      chatMessageIds.push(await postSupervisorNotification(
        ctx,
        mission,
        envelope.decisionKey,
        "failed",
        `Mission stopped safely · ${mission.goal}\n${reason}`,
        envelope.metadata.modelId,
        now,
      ));
      resultState = "terminal";
      missionPatch = {
        status: "failed",
        phase: "failed",
        failureReason: reason,
        completedAt: now,
        updatedAt: now,
      };
    }

    const decisionId = await ctx.db.insert("missionSupervisorDecisions", {
      protocolVersion: 1,
      missionId: args.missionId,
      epoch: args.expectedEpoch,
      sequence: args.expectedDecisionSequence,
      decisionKey: envelope.decisionKey,
      observedInputRevision: args.expectedInputRevision,
      snapshotDigest: args.expectedSnapshotDigest,
      kind: envelope.decision.kind,
      payloadJson: envelope.payloadJson,
      payloadDigest: envelope.payloadDigest,
      rationale: envelope.rationale,
      decisionOrigin: envelope.metadata.decisionOrigin,
      modelProvider: envelope.metadata.modelProvider,
      modelTier: envelope.metadata.modelTier,
      modelId: envelope.metadata.modelId,
      reasoningEffort: envelope.metadata.reasoningEffort,
      tierReason: envelope.metadata.tierReason,
      supervisorPromptVersion: envelope.metadata.supervisorPromptVersion,
      leaseVersion: args.leaseVersion,
      triggerRunId: envelope.metadata.triggerRunId,
      deploymentVersion: envelope.metadata.deploymentVersion,
      createdJobIds,
      supersessionIds,
      inputTargetJobId,
      inputTargetReceiptDigest,
      attentionItemId,
      chatMessageIds,
      resultState,
      nextTickAt,
      createdAt: now,
    });
    const statePatch = {
      state: resultState,
      epoch: envelope.decision.kind === "replan"
        ? state.epoch + 1
        : state.epoch,
      nextDecisionSequence: state.nextDecisionSequence + 1,
      handledInputRevision: state.inputRevision,
      dirtyJobIds: [],
      nextTickAt,
      ...clearLease(),
      totalJobs,
      ...(nonterminalJobCount === undefined
        ? {}
        : { nonterminalJobCount }),
      decisionCount: state.decisionCount + 1,
      lastDecisionKey: envelope.decisionKey,
      lastDecisionDigest: envelope.payloadDigest,
      lastDecisionAt: now,
      consecutiveFailures: 0,
      lastErrorCode: undefined,
      lastErrorAt: undefined,
      updatedAt: now,
    };
    await ctx.db.patch(state._id, statePatch);
    await patchMissionWithRuntime(ctx, mission, missionPatch);
    await syncMissionSupervisorCommand(
      ctx,
      { ...mission, ...missionPatch } as Mission,
      { ...state, ...statePatch },
      envelope.decision.kind === "request_input"
        ? { mode: "set", question: envelope.decision.question }
        : { mode: "clear" },
      envelope.decision.kind === "request_input"
        ? Boolean(envelope.decision.target)
        : false,
    );
    const receipt = await ctx.db.get(decisionId);
    if (!receipt) throw new Error("Supervisor decision receipt was not persisted");
    return committedDecisionResult(receipt, false);
  },
});

