"use client";
import type { FleetEdge, FleetNode } from "../../lib/active-work";
import { agentName } from "./agent-name";

const EDGE_STYLE: Record<FleetEdge["readiness"], string> = {
  waiting: "#526274", ready: "#7dd3fc", delivered: "#34d399", blocked: "#fb7185",
};

const FLEET_NODE_STATE_LABEL: Record<FleetNode["state"], string> = {
  queued: "queue",
  dependency_held: "held",
  dispatching: "send",
  running: "run",
  reviewing: "review",
  integrating: "merge",
  paused: "pause",
  done: "done",
  blocked: "block",
  needs_input: "input",
};

export function fleetNodeStateLabel(state: FleetNode["state"]) {
  return FLEET_NODE_STATE_LABEL[state];
}

export function fleetDagLayout(nodes: FleetNode[], edges: FleetEdge[]) {
  // The projection is capped at eight nodes, so a bounded relaxation is both
  // clearer than recursive traversal and safe when an old/malformed plan has a
  // cycle. Sorting is intentional: neither persisted row order nor edge query
  // order should move a node between columns.
  const sortedNodes = [...nodes].sort((left, right) => left.id.localeCompare(right.id));
  const nodeIds = new Set(sortedNodes.map((node) => node.id));
  const depths = new Map(sortedNodes.map((node) => [node.id, 0]));
  const orderedEdges = edges
    .filter((edge) => nodeIds.has(edge.source) && nodeIds.has(edge.target))
    .sort((left, right) => left.source.localeCompare(right.source) || left.target.localeCompare(right.target) || left.id.localeCompare(right.id));
  const depthCap = Math.max(0, sortedNodes.length - 1);
  for (let pass = 0; pass < depthCap; pass += 1) {
    let changed = false;
    for (const edge of orderedEdges) {
      const nextDepth = Math.min(depthCap, (depths.get(edge.source) ?? 0) + 1);
      if (nextDepth > (depths.get(edge.target) ?? 0)) {
        depths.set(edge.target, nextDepth);
        changed = true;
      }
    }
    if (!changed) break;
  }
  const maxDepth = Math.max(0, ...depths.values());
  const byDepth = new Map<number, FleetNode[]>();
  for (const node of sortedNodes) byDepth.set(depths.get(node.id) ?? 0, [...(byDepth.get(depths.get(node.id) ?? 0) ?? []), node]);
  return sortedNodes.map((node) => {
    const depth = depths.get(node.id) ?? 0;
    const column = byDepth.get(depth) ?? [node];
    const row = column.findIndex((candidate) => candidate.id === node.id);
    return {
      id: node.id,
      depth,
      rowCount: column.length,
      x: 50 + (maxDepth ? (depth / maxDepth) * 500 : 250),
      y: 20 + ((row + 0.5) / column.length) * 220,
    };
  });
}

export function FleetDag({ nodes, edges }: { nodes: FleetNode[]; edges: FleetEdge[] }) {
  const positions = fleetDagLayout(nodes, edges);
  const position = new Map(positions.map((item) => [item.id, item]));
  const maxDepth = Math.max(0, ...positions.map((item) => item.depth));
  const nodeWidth = Math.max(10.75, Math.min(14.5, ((500 / Math.max(1, maxDepth)) - 5) / 6));
  return (
    <div className="rounded-xl border border-white/[0.07] bg-black/20 p-2">
      <section aria-labelledby="fleet-dag-title" aria-describedby="fleet-dag-description">
        <h3 id="fleet-dag-title" className="sr-only">Live fleet dependency graph</h3>
        <p id="fleet-dag-description" className="sr-only">All bounded workstreams and their persisted handoff relationships.</p>
        <div className="relative h-[200px] w-full overflow-hidden sm:h-[220px]">
          <svg viewBox="0 0 600 260" aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full">
            <defs>
              <marker id="fleet-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                <path d="M 0 0 L 10 5 L 0 10 z" fill="context-stroke" />
              </marker>
            </defs>
            {edges.map((edge) => {
              const source = position.get(edge.source);
              const target = position.get(edge.target);
              if (!source || !target) return null;
              return <path key={edge.id} d={`M ${source.x} ${source.y} C ${source.x + 40} ${source.y}, ${target.x - 40} ${target.y}, ${target.x} ${target.y}`} fill="none" stroke={EDGE_STYLE[edge.readiness]} strokeWidth="2" strokeOpacity=".8" markerEnd="url(#fleet-arrow)" />;
            })}
          </svg>
          <ol aria-label="Live fleet node states" className="absolute inset-0 m-0 list-none p-0">
            {nodes.map((node) => {
              const point = position.get(node.id);
              if (!point) return null;
              const color = node.needsDaniel ? "#fbbf24" : node.state === "done" ? "#34d399" : node.state === "blocked" ? "#fb7185" : "#22d3ee";
              const cardHeight = Math.max(21, Math.min(38, 170 / point.rowCount));
              return <li key={node.id} data-fleet-node aria-label={`${agentName(node.agent)}: ${node.label}, ${node.percent}% ${node.state.replaceAll("_", " ")}`} className="absolute grid -translate-x-1/2 -translate-y-1/2 content-center rounded-md border bg-[#071019]/95 px-0.5 text-center shadow-[0_2px_10px_rgba(0,0,0,.22)]" style={{ left: `${(point.x / 600) * 100}%`, top: `${(point.y / 260) * 100}%`, width: `clamp(41px, ${nodeWidth}%, 76px)`, height: `${cardHeight}px`, borderColor: color, color }}>
                <span className="block whitespace-nowrap text-[8px] font-medium leading-[9px] sm:text-[10px] sm:leading-[11px]">{agentName(node.agent)}</span>
                <span title={node.state.replaceAll("_", " ")} className="block whitespace-nowrap font-mono text-[6px] leading-[7px] tracking-[-0.08em] text-slate-300 sm:text-[8px] sm:leading-[9px] sm:tracking-normal">{node.percent}% {fleetNodeStateLabel(node.state)}</span>
              </li>;
            })}
          </ol>
        </div>
      </section>
      <ol aria-label="Fleet dependency list" className="grid gap-1 text-[9px] text-slate sm:grid-cols-2">
        {nodes.map((node) => {
          const dependencies = edges.filter((edge) => edge.target === node.id);
          return <li key={node.id} className="min-w-0 truncate"><span className="text-ice">{node.label}</span>{dependencies.length ? ` · after ${dependencies.map((edge) => `${edge.source} (${edge.readiness})`).join(", ")}` : " · ready at root"}</li>;
        })}
      </ol>
      <div aria-label="Handoff readiness legend" className="mt-1 flex flex-wrap gap-x-3 gap-y-1 font-mono text-[7px] uppercase tracking-[0.1em] text-slate">
        {(Object.keys(EDGE_STYLE) as FleetEdge["readiness"][]).map((state) => <span key={state}><span aria-hidden="true" className="mr-1 inline-block h-1.5 w-1.5 rounded-full" style={{ background: EDGE_STYLE[state] }} />{state}</span>)}
      </div>
    </div>
  );
}

