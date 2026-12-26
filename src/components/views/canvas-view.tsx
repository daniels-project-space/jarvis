"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../../convex/_generated/api";
import { useJarvisQuery } from "@/lib/secure-convex";
import { CreationSourceFiles, type CreationSourceFile } from "../CreationSourceFiles";
import type { CNode } from "./cnode";
import { NODE_COLOR, nodeHeight } from "./briefing2-view";
import type { CEdge } from "./briefing2-view";
import { PanelUnavailable } from "./panel-unavailable";

// Tidy left→right tree; multiple roots stack. Orphans (bad parent) become roots.
function layout(nodes: CNode[], _edges: CEdge[]) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const children = new Map<string, CNode[]>();
  const roots: CNode[] = [];
  for (const n of nodes) {
    if (n.parent && byId.has(n.parent) && n.parent !== n.id) {
      const arr = children.get(n.parent) ?? [];
      arr.push(n);
      children.set(n.parent, arr);
    } else roots.push(n);
  }
  const pos = new Map<string, { x: number; y: number; h: number }>();
  const W = 210;
  const GX = 84;
  const GY = 14;
  let cursor = 16;
  const seen = new Set<string>();
  const place = (n: CNode, depth: number): { top: number; bottom: number; mid: number } => {
    if (seen.has(n.id)) {
      const p = pos.get(n.id)!;
      return { top: p.y, bottom: p.y + p.h, mid: p.y + p.h / 2 };
    }
    seen.add(n.id);
    const kids = (children.get(n.id) ?? []).filter((k) => !seen.has(k.id));
    const h = nodeHeight(n);
    if (!kids.length) {
      const y = cursor;
      cursor += h + GY;
      pos.set(n.id, { x: 16 + depth * (W + GX), y, h });
      return { top: y, bottom: y + h, mid: y + h / 2 };
    }
    const spans = kids.map((k) => place(k, depth + 1));
    const mid = (spans[0].mid + spans[spans.length - 1].mid) / 2;
    const y = Math.max(16, mid - h / 2);
    cursor = Math.max(cursor, y + h + GY);
    pos.set(n.id, { x: 16 + depth * (W + GX), y, h });
    return { top: y, bottom: y + h, mid: y + h / 2 };
  };
  for (const r of roots) {
    place(r, 0);
    cursor += 10;
  }
  let maxX = 0,
    maxY = 0;
  for (const p of pos.values()) {
    maxX = Math.max(maxX, p.x + W);
    maxY = Math.max(maxY, p.y + p.h);
  }
  return { pos, W, width: maxX + 24, height: maxY + 24, children };
}

type CanvasDocument = { title: string; nodes: CNode[]; edges?: CEdge[]; creationId?: string };

export function CanvasView({ value }: { value: string }) {
  const reference = useMemo(() => {
    try { return JSON.parse(value) as CanvasDocument; } catch { return null; }
  }, [value]);
  const creation = useJarvisQuery(
    api.creations.get,
    reference?.creationId ? ({ id: reference.creationId } as never) : "skip",
  ) as { data?: string; sourceFiles?: CreationSourceFile[] } | null | undefined;
  const doc = useMemo(() => {
    try { return JSON.parse(creation?.data ?? value) as CanvasDocument; } catch { return null; }
  }, [creation?.data, value]);
  const nodes = useMemo(() => doc?.nodes ?? [], [doc?.nodes]);
  const edges = useMemo(() => doc?.edges ?? [], [doc?.edges]);
  const { pos, W, width, height } = useMemo(() => layout(nodes, edges), [nodes, edges]);
  if (!doc) return <PanelUnavailable label="mind map" />;

  const treeLinks: { from: string; to: string; label?: string }[] = [];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const n of nodes) if (n.parent && byId.has(n.parent) && n.parent !== n.id) treeLinks.push({ from: n.parent, to: n.id });

  const path = (a: { x: number; y: number; h: number }, b: { x: number; y: number; h: number }) => {
    const x1 = a.x + W,
      y1 = a.y + a.h / 2,
      x2 = b.x,
      y2 = b.y + b.h / 2;
    const dx = Math.max(34, (x2 - x1) / 2);
    return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <CreationSourceFiles files={creation?.sourceFiles} className="shrink-0 border-b border-white/5 px-3 py-2 sm:px-4" />
      <div className="scrollbar-thin min-h-0 flex-1 overflow-auto">
        <svg width={Math.max(width, 400)} height={Math.max(height, 240)} className="block">
        {/* tree connectors */}
        {treeLinks.map((l, i) => {
          const a = pos.get(l.from),
            b = pos.get(l.to);
          if (!a || !b) return null;
          return <path key={`t${i}`} d={path(a, b)} fill="none" stroke="rgba(0,255,136,0.35)" strokeWidth="1.6" />;
        })}
        {/* cross connections */}
        {edges.map((l, i) => {
          const a = pos.get(l.from),
            b = pos.get(l.to);
          if (!a || !b) return null;
          const mx = (a.x + W + b.x) / 2;
          const my = (a.y + a.h / 2 + b.y + b.h / 2) / 2;
          return (
            <g key={`x${i}`}>
              <path d={path(a, b)} fill="none" stroke="rgba(255,180,84,0.5)" strokeWidth="1.3" strokeDasharray="5 4" />
              {l.label && (
                <text x={mx} y={my - 4} textAnchor="middle" fontSize="9" fill="#ffb454" style={{ letterSpacing: "0.08em" }}>
                  {l.label}
                </text>
              )}
            </g>
          );
        })}
        {/* nodes */}
        {nodes.map((n) => {
          const p = pos.get(n.id);
          if (!p) return null;
          const accent = NODE_COLOR[n.color ?? ""] ?? NODE_COLOR.green;
          return (
            <foreignObject key={n.id} x={p.x} y={p.y} width={W} height={p.h}>
              <div
                className="mm-node flex h-full flex-col justify-center rounded-xl border bg-[rgba(13,22,38,0.75)] px-3 py-1.5 backdrop-blur-md"
                style={{ borderColor: `${accent}55`, boxShadow: `0 0 18px ${accent}22` }}
              >
                {n.url ? (
                  <a href={n.url} target="_blank" rel="noreferrer" className="truncate text-[13px] font-semibold underline decoration-dotted" style={{ color: accent }}>
                    {n.label} ↗
                  </a>
                ) : (
                  <div className="truncate text-[13px] font-semibold" style={{ color: accent }}>
                    {n.label}
                  </div>
                )}
                {n.detail && <div className="truncate text-[10px] text-slate">{n.detail}</div>}
                {n.image && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={n.image} alt="" className="mt-1 h-[84px] w-full rounded-lg object-cover" />
                )}
                {n.rows && n.rows.length > 0 && (
                  <table className="mt-1 w-full border-collapse">
                    <tbody>
                      {n.rows.map((r, i) => (
                        <tr key={i} className={i === 0 ? "text-[9px] font-semibold text-ice" : "text-[9px] text-slate"}>
                          {r.map((c, j) => (
                            <td key={j} className="border border-white/10 px-1 py-0.5">
                              {c}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </foreignObject>
          );
        })}
        </svg>
      </div>
    </div>
  );
}

/* ---------------------------------- launcher ---------------------------------- */

export function LaunchView({ value }: { value: string }) {
  let app: { name: string; url: string } | null = null;
  try {
    app = JSON.parse(value);
  } catch {
    /* noop */
  }
  const opened = useRef(false);
  useEffect(() => {
    // best-effort auto-open — if the popup blocker eats it, the button remains
    if (app?.url && !opened.current) {
      opened.current = true;
      try {
        window.open(app.url, "_blank", "noopener");
      } catch {
        /* button fallback */
      }
    }
  }, [app?.url]);
  if (!app) return <PanelUnavailable label="app launcher" />;
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-5 p-8 text-center">
      <div className="hud-label">launching</div>
      <div className="text-3xl font-semibold tracking-wide text-ice">{app.name}</div>
      <a
        href={app.url}
        target="_blank"
        rel="noreferrer"
        className="rounded-2xl bg-cyan/15 px-8 py-4 text-lg font-medium text-cyan ring-1 ring-cyan/50 transition hover:bg-cyan/25"
        style={{ boxShadow: "0 0 42px rgba(0,255,136,0.18)" }}
      >
        Open {app.name} ↗
      </a>
      <div className="max-w-xs truncate font-mono text-[11px] text-slate">{app.url}</div>
      <div className="text-xs text-slate/70">Opens in a new tab — I&apos;ll stay right here.</div>
    </div>
  );
}

/* ---------------------------------- creations library ---------------------------------- */

export function StructuredListView({ value }: { value: string }) {
  type Item = { id?: string; label?: string; detail?: string; status?: string; value?: string | number; icon?: string; group?: string; href?: string; checked?: boolean };
  let doc: { title?: string; subtitle?: string; ordered?: boolean; items?: Item[] } = {};
  let invalid = false;
  try { doc = JSON.parse(value); } catch { invalid = true; }
  const items = Array.isArray(doc.items) ? doc.items.slice(0, 80) : [];
  const keyedItems = items.map((item, index) => ({ item, id: item.id ?? `item-${index}` }));
  const initialChecked = () => new Set(keyedItems.filter(({ item }) => item.checked).map(({ id }) => id));
  const [checked, setChecked] = useState<Set<string>>(initialChecked);
  const [selected, setSelected] = useState<string | null>(null);
  useEffect(() => {
    setChecked(initialChecked());
    setSelected(null);
    // The stable serialized panel value is the reset boundary.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  if (invalid) return <PanelUnavailable label="structured list" />;
  const groups = [...new Set(items.map((item) => item.group ?? "Overview"))];
  return (
    <div className="scrollbar-thin min-h-0 flex-1 overflow-auto bg-[radial-gradient(circle_at_20%_0%,rgba(0,255,136,.07),transparent_32%)] p-4 sm:p-6">
      {(doc.title || doc.subtitle) && (
        <header className="mb-5">
          {doc.title && <h1 className="font-display text-xl font-semibold text-ice">{doc.title}</h1>}
          {doc.subtitle && <p className="mt-1 max-w-2xl text-xs leading-relaxed text-slate">{doc.subtitle}</p>}
        </header>
      )}
      <div className="space-y-5">
        {groups.map((group) => (
          <section key={group}>
            {groups.length > 1 && <div className="hud-label mb-2 !text-cyan-dim">{group}</div>}
            <div className="space-y-2">
              {keyedItems.filter(({ item }) => (item.group ?? "Overview") === group).map(({ item, id }, index) => {
                const done = checked.has(id);
                const active = selected === id;
                const className = `flex w-full items-start gap-3 rounded-xl border p-3 text-left transition ${active ? "border-cyan/35 bg-cyan/[0.07]" : "border-white/8 bg-white/[0.025] hover:border-white/15"}`;
                const information = (
                  <>
                    <span className="min-w-0 flex-1">
                      <span className={`block text-sm font-medium ${done ? "text-slate line-through" : "text-ice"}`}>{item.label ?? "Untitled item"}</span>
                      {item.detail && <span className={`mt-1 block text-[11px] leading-relaxed ${active ? "text-slate" : "line-clamp-2 text-slate/80"}`}>{item.detail}</span>}
                      {item.status && <span className="mt-2 inline-block rounded-full border border-white/10 px-2 py-0.5 text-[8px] uppercase tracking-wider text-cyan-dim">{item.status}</span>}
                    </span>
                    {item.value !== undefined && <span className="shrink-0 font-mono text-sm text-cyan">{item.value}</span>}
                  </>
                );
                return (
                  <div key={id} className={className}>
                    <button
                      type="button"
                      onClick={() => setChecked((current) => {
                        const next = new Set(current);
                        if (next.has(id)) next.delete(id); else next.add(id);
                        return next;
                      })}
                      className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border text-[10px] transition ${done ? "border-cyan/45 bg-cyan/15 text-cyan" : "border-white/12 text-slate"}`}
                      aria-label={done ? "Mark not complete" : "Mark complete"}
                    >
                      {done ? "✓" : doc.ordered ? index + 1 : item.icon ?? "·"}
                    </button>
                    {item.href && /^https?:\/\//.test(item.href)
                      ? <a href={item.href} target="_blank" rel="noreferrer" className="flex min-w-0 flex-1 items-start gap-3">{information}</a>
                      : <button type="button" onClick={() => setSelected(active ? null : id)} className="flex min-w-0 flex-1 items-start gap-3 text-left">{information}</button>}
                  </div>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

