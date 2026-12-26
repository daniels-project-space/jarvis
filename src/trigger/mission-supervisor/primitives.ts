import { z } from "zod";

export const MAX_JOBS = 24;

export const MAX_RECOVERY_BATCH = 4;

export const MAX_RECOVERY_GENERATION = 4;

export const MAX_AUTONOMOUS_RECOVERIES = 2;

export const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/;

export const DIGEST = /^[0-9a-f]{64}$/;

export const TERMINAL_CODE = /^[a-z][a-z0-9_:-]{0,79}$/;

export const nonNegativeInteger = z.number().int().nonnegative().safe();

export const positiveInteger = z.number().int().positive().safe();

export const digest = z.string().regex(DIGEST);

export const nullableDigest = digest.nullable();

export const boundedString = (maximum: number) => z.string().max(maximum);
