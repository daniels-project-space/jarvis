import { task } from "@trigger.dev/sdk/v3";
import { z } from "zod";
import { boundedString } from "./primitives";

export const planningWorkstreamSchema = z.object({
  task: boundedString(4_000).min(12),
  label: boundedString(80).min(3),
  repo: boundedString(120).nullable(),
  model: z.enum(["luna", "terra", "sol"]),
  reasoningEffort: z.enum(["low", "medium", "high", "xhigh", "ultra", "max"]),
  modelReason: boundedString(300).min(1),
  agentId: z.enum(["paul", "atlas", "iris", "maya", "sentry"]),
  readonly: z.boolean(),
  approvalRequired: z.boolean(),
  risk: z.enum(["low", "medium", "high", "consequential"]),
  acceptanceCriteria: z.array(boundedString(1_000)).min(1).max(8),
}).strict();

