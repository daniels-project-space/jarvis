import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { readModularSource } from "../src/test/read-modular-source";

type IndexDefinition = { name: string; fields: string[] };

function indexesForTable(schema: string, table: string, nextTable: string): IndexDefinition[] {
  const tableSource = schema.slice(schema.indexOf(`${table}: defineTable`), schema.indexOf(`${nextTable}: defineTable`));
  return [...tableSource.matchAll(/\.index\("([^"]+)", \[([^\]]+)\]\)/g)].map((match) => ({
    name: match[1],
    fields: [...match[2].matchAll(/"([^"]+)"/g)].map((field) => field[1]),
  }));
}

function assertUniqueFieldTuples(indexes: IndexDefinition[]) {
  const namesByTuple = new Map<string, string>();
  for (const index of indexes) {
    const tuple = index.fields.join("\u0000");
    const existing = namesByTuple.get(tuple);
    if (existing) throw new Error(`index ${index.name} duplicates ${existing}: [${index.fields.join(", ")}]`);
    namesByTuple.set(tuple, index.name);
  }
}

describe("goalPlanNodes schema index contract", () => {
  const schema = readModularSource(fileURLToPath(new URL("./schema.ts", import.meta.url)));
  const indexes = indexesForTable(schema, "goalPlanNodes", "goalPlanEdges");

  it("keeps the canonical parent-generation index as the sole tuple owner", () => {
    expect(indexes).toContainEqual({
      name: "by_parent_generation",
      fields: ["parentMissionId", "planGeneration", "nodeId"],
    });
    expect(() => assertUniqueFieldTuples(indexes)).not.toThrow();
  });

  it("rejects duplicate field tuples even when their index names differ", () => {
    const canonical = indexes.find((index) => index.name === "by_parent_generation");
    expect(canonical).toBeDefined();
    expect(() => assertUniqueFieldTuples([
      canonical!,
      { name: "by_parent_generation_node", fields: [...canonical!.fields] },
    ])).toThrow(/duplicates by_parent_generation/);
  });
});

describe("mission supervisor schema index contract", () => {
  const schema = readModularSource(fileURLToPath(new URL("./schema.ts", import.meta.url)));

  it("keeps one compact current-state lookup and two bounded due-lease cursors", () => {
    const indexes = indexesForTable(
      schema,
      "missionSupervisorState",
      "missionSupervisorCommand",
    );
    expect(indexes).toEqual([
      { name: "by_mission", fields: ["missionId"] },
      { name: "by_request", fields: ["requestKey"] },
      { name: "by_state_due", fields: ["state", "nextTickAt"] },
      { name: "by_state_lease", fields: ["state", "leaseUntil"] },
    ]);
    expect(() => assertUniqueFieldTuples(indexes)).not.toThrow();
  });

  it("keeps one thread-scoped command projection cursor and exact mission owner", () => {
    const indexes = indexesForTable(
      schema,
      "missionSupervisorCommand",
      "missionSupervisorDecisions",
    );
    expect(indexes).toEqual([
      { name: "by_mission", fields: ["missionId"] },
      {
        name: "by_thread_active_priority",
        fields: ["originThreadId", "active", "priority", "updatedAt"],
      },
    ]);
    expect(() => assertUniqueFieldTuples(indexes)).not.toThrow();
  });

  it("keeps decision replay and ordered mission history on distinct tuples", () => {
    const indexes = indexesForTable(
      schema,
      "missionSupervisorDecisions",
      "missionSupervisorControls",
    );
    expect(indexes).toEqual([
      { name: "by_key", fields: ["decisionKey"] },
      {
        name: "by_mission_epoch_sequence",
        fields: ["missionId", "epoch", "sequence"],
      },
    ]);
    expect(() => assertUniqueFieldTuples(indexes)).not.toThrow();
  });

  it("keeps control replay and ordered mission audit on distinct tuples", () => {
    const indexes = indexesForTable(
      schema,
      "missionSupervisorControls",
      "missionSupervisorSupersessions",
    );
    expect(indexes).toEqual([
      { name: "by_key", fields: ["requestKey"] },
      { name: "by_mission_created", fields: ["missionId", "createdAt"] },
    ]);
    expect(() => assertUniqueFieldTuples(indexes)).not.toThrow();
  });

  it("keeps recovery lineage lookups exact and bounded", () => {
    const indexes = indexesForTable(
      schema,
      "missionSupervisorSupersessions",
      "controlPlaneMigrations",
    );
    expect(indexes).toEqual([
      { name: "by_key", fields: ["supersessionKey"] },
      { name: "by_mission_created", fields: ["missionId", "createdAt"] },
      { name: "by_predecessor", fields: ["predecessorJobId"] },
      { name: "by_successor", fields: ["successorJobId"] },
      {
        name: "by_root_generation",
        fields: ["rootJobId", "generation"],
      },
    ]);
    expect(() => assertUniqueFieldTuples(indexes)).not.toThrow();
  });
});

describe("supervisor batch lookup index contract", () => {
  const schema = readModularSource(fileURLToPath(new URL("./schema.ts", import.meta.url)));

  it("keeps mission activity and paused-claim reconciliation on compact projections", () => {
    const indexes = indexesForTable(
      schema,
      "jobRuntime",
      "workGroupScheduling",
    );
    expect(indexes).toContainEqual({
      name: "by_mission_active_priority",
      fields: ["missionId", "active", "priority", "createdAt"],
    });
    expect(indexes).toContainEqual({
      name: "by_pause_checkpoint_heartbeat",
      fields: ["status", "pauseCheckpointPending", "heartbeatAt"],
    });
    expect(() => assertUniqueFieldTuples(indexes)).not.toThrow();
  });

  it("resolves the one pending approval without scanning approval history", () => {
    const indexes = indexesForTable(schema, "approvals", "attentionItems");
    expect(indexes).toContainEqual({
      name: "by_job_status",
      fields: ["jobId", "status"],
    });
    expect(() => assertUniqueFieldTuples(indexes)).not.toThrow();
  });

  it("replays one receipt-bound fleet member through its exact two-field index", () => {
    const indexes = indexesForTable(
      schema,
      "dispatchReceipts",
      "goalPlanNodes",
    );
    expect(indexes).toContainEqual({
      name: "by_supervisor_control_member",
      fields: ["sourceSupervisorControlReceiptId", "jobId"],
    });
    expect(() => assertUniqueFieldTuples(indexes)).not.toThrow();
  });
});
