import type { BoundedStreamLimits } from "../agent-process-bounds";
import { kib } from "./convex-url";

export const mib = 1_024 * kib;

export const streamLimits = (
  maxBytes: number,
  maxChunks: number,
  maxLines: number,
  retain: BoundedStreamLimits["retain"],
): BoundedStreamLimits => Object.freeze({ maxBytes, maxChunks, maxLines, retain });

