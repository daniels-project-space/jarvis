import "server-only";

// ── Travel planner: drafts are explicit and never confused with saved trips ──
export type TravelToolWorkspace = { id: string; storage: "draft" | "creation"; field: "draft_id" | "creation_id" | "trip_id" };

