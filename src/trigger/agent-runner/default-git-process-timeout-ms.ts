
export const DEFAULT_GIT_PROCESS_TIMEOUT_MS = 2 * 60_000;

export type BoundedProcess = { signal?: AbortSignal; timeoutMs?: number };

