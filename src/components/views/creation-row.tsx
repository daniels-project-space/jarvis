"use client";
import { useMemo, useState } from "react";
import { api } from "../../../convex/_generated/api";
import { useJarvisQuery } from "@/lib/secure-convex";
import { clientMutation } from "@/lib/client-mutation";
import { CreationSourceFiles, type CreationSourceFile } from "../CreationSourceFiles";

const KIND_ICON: Record<string, string> = { canvas: "◇", board: "✎", chart: "▥", scene: "✦", image: "▧", pdf: "▤", doc: "▱", trip: "◎", list: "☷" };

export type CreationRow = {
  _id: string;
  kind: string;
  title: string;
  data?: string;
  url?: string;
  thumb?: string;
  category: string;
  folder: string;
  project?: string;
  inquiry?: string;
  sourceFiles?: CreationSourceFile[];
  updatedAt: number;
};

export function filterCreationRows(
  rows: CreationRow[],
  { kind, category, folder, search }: { kind: string | null; category: string | null; folder: string | null; search: string },
) {
  const q = search.trim().toLowerCase();
  return rows.filter((row) => {
    if (kind && row.kind !== kind) return false;
    if (category && row.category !== category) return false;
    if (folder && row.folder !== folder) return false;
    if (q && !`${row.title} ${row.category} ${row.folder} ${row.project ?? ""} ${row.inquiry ?? ""}`.toLowerCase().includes(q)) return false;
    return true;
  });
}

export function CreationsView({ value }: { value: string }) {
  let filter: { kind?: string | null; category?: string | null; folder?: string | null; search?: string } = { kind: null, category: null, folder: null };
  try {
    filter = JSON.parse(value);
  } catch {
    /* noop */
  }
  const [kind, setKind] = useState<string | null>(filter.kind ?? null);
  const [category, setCategory] = useState<string | null>(filter.category ?? null);
  const [folder, setFolder] = useState<string | null>(filter.folder ?? null);
  const [search, setSearch] = useState(filter.search ?? "");
  const [editing, setEditing] = useState<{ id: string; title: string; folder: string } | null>(null);
  const queriedRows = useJarvisQuery(api.creations.list, { limit: 100 }) as CreationRow[] | undefined;
  const rows = useMemo(() => queriedRows ?? [], [queriedRows]);
  const setPanel = (args: Record<string, unknown>) => clientMutation("ui:setPanel", args);

  const folders = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of rows) counts.set(row.folder || "Library / General", (counts.get(row.folder || "Library / General") ?? 0) + 1);
    return [...counts.entries()].sort(([a], [b]) => {
      const rank = (name: string) => name.startsWith("Projects /") ? 0 : name.startsWith("Inquiries /") ? 1 : 2;
      return rank(a) - rank(b) || a.localeCompare(b);
    });
  }, [rows]);

  const visible = useMemo(
    () => filterCreationRows(rows, { kind, category, folder, search }),
    [rows, kind, category, folder, search],
  );

  const groups = useMemo(() => {
    const grouped = new Map<string, CreationRow[]>();
    for (const row of visible) {
      const key = row.folder || "Library / General";
      grouped.set(key, [...(grouped.get(key) ?? []), row]);
    }
    return [...grouped.entries()];
  }, [visible]);

  const open = (r: CreationRow) => {
    if (r.kind === "image" && r.url) void setPanel({ type: "image", value: r.url, title: r.title });
    else if (r.kind === "pdf" && r.url) void setPanel({ type: "pdf", value: r.url, title: r.title });
    else if (r.kind === "canvas" && r.data) {
      let value = r.data;
      try {
        const parsed = JSON.parse(r.data);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) value = JSON.stringify({ ...parsed, creationId: r._id });
      } catch {
        /* CanvasView will show its safe unavailable state. */
      }
      void setPanel({ type: "canvas", value, title: `map · ${r.title}` });
    }
    else if (r.kind === "board") void setPanel({ type: "board", value: JSON.stringify({ creationId: r._id }), title: `board · ${r.title}` });
    else if (r.kind === "trip") void setPanel({ type: "trip", value: JSON.stringify({ creationId: r._id }), title: `trip · ${r.title}` });
    else if (r.kind === "scene") void setPanel({ type: "scene", value: JSON.stringify({ creationId: r._id }), title: `visual · ${r.title}` });
    else if (r.kind === "doc") void setPanel({ type: "doc", value: JSON.stringify({ creationId: r._id }), title: `draft · ${r.title}` });
    else if (r.kind === "chart" && r.data) void setPanel({ type: "widget", value: r.data, title: r.title });
    else if (r.kind === "list" && r.data) void setPanel({ type: "list", value: r.data, title: r.title });
    else if (r.data) void setPanel({ type: "markdown", value: r.data, title: r.title });
  };

  return (
    <div className="relative flex min-h-0 flex-1 overflow-hidden">
      <aside className="hidden w-60 shrink-0 flex-col border-r border-white/7 bg-black/10 @min-[760px]:flex">
        <div className="border-b border-white/7 px-4 py-4">
          <div className="hud-label !text-cyan">saved work</div>
          <div className="mt-1 text-[11px] leading-relaxed text-slate">Automatically filed by project, inquiry and format.</div>
        </div>
        <div className="scrollbar-thin min-h-0 flex-1 overflow-auto p-2">
          <button onClick={() => setFolder(null)} className={`mb-1 flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs ${!folder ? "bg-cyan/10 text-cyan" : "text-slate hover:bg-white/5 hover:text-ice"}`}>
            <span>All files</span><span className="font-mono text-[9px] opacity-60">{rows.length}</span>
          </button>
          {folders.map(([name, count]) => {
            const [root, leaf = root] = name.split(" / ");
            return (
              <button key={name} onClick={() => setFolder(name)} title={name} className={`mb-1 flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left ${folder === name ? "bg-cyan/10 text-cyan ring-1 ring-cyan/20" : "text-slate hover:bg-white/5 hover:text-ice"}`}>
                <span className="min-w-0"><span className="block truncate text-[10px] uppercase tracking-wider opacity-55">{root}</span><span className="block truncate text-xs">{leaf}</span></span>
                <span className="font-mono text-[9px] opacity-60">{count}</span>
              </button>
            );
          })}
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="border-b border-white/7 px-3 py-3 sm:px-4">
          <div className="flex flex-wrap items-center gap-2">
            <select value={folder ?? ""} onChange={(event) => setFolder(event.target.value || null)} className="max-w-[48%] rounded-lg border border-white/10 bg-[#0c1524] px-2 py-1.5 text-xs text-ice outline-none @min-[760px]:hidden">
              <option value="">All files</option>
              {folders.map(([name, count]) => <option key={name} value={name}>{name} ({count})</option>)}
            </select>
            <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search saved work…" className="min-w-[150px] flex-1 rounded-lg border border-white/10 bg-black/20 px-3 py-1.5 text-xs text-ice outline-none placeholder:text-slate/60 focus:border-cyan/40" />
            <span className="hud-label shrink-0 !text-[9px]">{visible.length} item{visible.length === 1 ? "" : "s"}</span>
          </div>
          {category ? (
            <button type="button" onClick={() => setCategory(null)} className="mt-2 inline-flex items-center gap-1 rounded-full border border-cyan/25 bg-cyan/[0.08] px-2 py-1 font-mono text-[8px] uppercase tracking-[0.1em] text-cyan transition hover:border-cyan/55" aria-label={`Clear ${category} filter`}>
              {category}<span aria-hidden="true">×</span>
            </button>
          ) : null}
          <div className="scrollbar-thin mt-2 flex gap-1.5 overflow-x-auto pb-0.5">
            {[null, "board", "scene", "canvas", "list", "doc", "chart", "image", "pdf", "trip"].map((k) => (
              <button key={k ?? "all"} onClick={() => setKind(k)} className={`shrink-0 rounded-full px-2.5 py-1 text-[9px] uppercase tracking-widest transition ${kind === k ? "bg-cyan/15 text-cyan ring-1 ring-cyan/35" : "bg-white/[0.025] text-slate hover:text-ice"}`}>
                {k === "canvas" ? "mind maps" : k === "doc" ? "writing" : k ?? "all"}
              </button>
            ))}
          </div>
        </div>

        <div className="scrollbar-thin min-h-0 flex-1 overflow-auto p-3 sm:p-4">
          {visible.length === 0 && <div className="mt-12 text-center text-sm text-slate">No saved work matches this view.</div>}
          <div className="space-y-6">
            {groups.map(([name, items]) => (
              <section key={name}>
                <div className="mb-2 flex items-center gap-2"><span className="hud-label !text-cyan-dim">{name}</span><span className="h-px flex-1 bg-white/5" /></div>
                <div className="grid grid-cols-1 gap-2 @min-[420px]:grid-cols-2 @min-[980px]:grid-cols-3">
                  {items.map((r) => (
                    <div key={r._id} className="card-lift glass group relative flex min-w-0 flex-col overflow-hidden rounded-xl">
                      <button onClick={() => open(r)} className="min-w-0 text-left" title={`Open ${r.title}`}>
                        {r.thumb ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={r.thumb} alt="" className="h-24 w-full object-cover" />
                        ) : (
                          <div className="relative flex h-24 w-full items-center justify-center overflow-hidden bg-[radial-gradient(circle_at_50%_30%,rgba(0,255,136,0.11),transparent_65%)] text-3xl text-cyan/75">
                            <span className="absolute inset-x-4 top-1/2 h-px bg-gradient-to-r from-transparent via-cyan/20 to-transparent" />
                            <span className="relative">{KIND_ICON[r.kind] ?? "✦"}</span>
                          </div>
                        )}
                        <div className="p-2.5 pb-2">
                          <div className="truncate text-xs text-ice">{r.title}</div>
                          <div className="mt-1 truncate text-[9px] uppercase tracking-[0.12em] text-slate">{r.category} · {new Date(r.updatedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}</div>
                        </div>
                      </button>
                      <CreationSourceFiles files={r.sourceFiles} maxVisible={2} className="px-2.5 pb-2" />
                      <div className="flex flex-wrap items-center justify-between gap-1 border-t border-white/5 px-2.5 py-1.5">
                        <button onClick={() => open(r)} className="text-[9px] uppercase tracking-wider text-cyan-dim hover:text-cyan">open / edit</button>
                        <button
                          onClick={() => setEditing({ id: r._id, title: r.title, folder: r.folder })}
                          className="text-[9px] uppercase tracking-wider text-slate hover:text-cyan"
                        >
                          organize
                        </button>
                        {r.kind === "doc" ? (
                          <span className="flex items-center gap-1.5 text-[9px] uppercase tracking-wider">
                            <a href={`/api/creation-download?id=${encodeURIComponent(r._id)}&format=md`} className="text-slate hover:text-cyan">text ↓</a>
                            <span className="text-white/15">·</span>
                            <a href={`/api/creation-download?id=${encodeURIComponent(r._id)}&format=pdf`} className="text-slate hover:text-cyan">pdf ↓</a>
                          </span>
                        ) : r.kind === "board" ? (
                          <span className="flex items-center gap-1.5 text-[9px] uppercase tracking-wider">
                            <a href={`/api/creation-download?id=${encodeURIComponent(r._id)}`} className="text-slate hover:text-cyan" title="Editable .excalidraw source">file ↓</a>
                            <span className="text-white/15">·</span>
                            {r.thumb ? (
                              <a href={r.thumb.startsWith("/api/creation-media?") ? `${r.thumb}&download=1` : r.thumb} download className="text-slate hover:text-cyan">image ↓</a>
                            ) : (
                              <span className="text-slate/40" title="Open the board and use “export image” first">image ↓</span>
                            )}
                          </span>
                        ) : (
                          <a href={`/api/creation-download?id=${encodeURIComponent(r._id)}`} className="text-[9px] uppercase tracking-wider text-slate hover:text-cyan">download ↓</a>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            ))}
          </div>
        </div>
      </div>
      {editing && (
        <div className="absolute inset-0 z-40 flex items-center justify-center bg-[#03070d]/75 p-4 backdrop-blur-sm">
          <form
            className="glass w-full max-w-md rounded-2xl p-5 shadow-2xl"
            onSubmit={(event) => {
              event.preventDefault();
              const next = editing;
              void clientMutation("creations:update", {
                id: next.id,
                title: next.title.trim() || "Untitled",
                folder: next.folder.trim() || "Library / General",
              }).then(() => setEditing(null));
            }}
          >
            <div className="hud-label !text-cyan">organize creation</div>
            <label className="mt-4 block text-[10px] uppercase tracking-wider text-slate">
              title
              <input
                autoFocus
                value={editing.title}
                onChange={(event) => setEditing({ ...editing, title: event.target.value })}
                className="mt-1.5 w-full rounded-xl border border-white/10 bg-black/25 px-3 py-2 text-sm normal-case tracking-normal text-ice outline-none focus:border-cyan/40"
              />
            </label>
            <label className="mt-3 block text-[10px] uppercase tracking-wider text-slate">
              folder
              <input
                list="jarvis-creation-folders"
                value={editing.folder}
                onChange={(event) => setEditing({ ...editing, folder: event.target.value })}
                placeholder="Projects / My project"
                className="mt-1.5 w-full rounded-xl border border-white/10 bg-black/25 px-3 py-2 text-sm normal-case tracking-normal text-ice outline-none focus:border-cyan/40"
              />
              <datalist id="jarvis-creation-folders">
                {folders.map(([name]) => <option key={name} value={name} />)}
              </datalist>
            </label>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => setEditing(null)} className="rounded-lg border border-white/10 px-3 py-2 text-xs text-slate hover:text-ice">cancel</button>
              <button type="submit" className="rounded-lg border border-cyan/35 bg-cyan/10 px-3 py-2 text-xs text-cyan hover:bg-cyan/15">save</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

