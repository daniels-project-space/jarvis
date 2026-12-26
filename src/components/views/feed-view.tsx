"use client";
import { useEffect, useMemo, useState } from "react";
import { clientMutation } from "@/lib/client-mutation";

/* ---------------------------------- cinematic feed (news / music / videos) ---------------------------------- */

type FeedItem = { image: string; title: string; subtitle?: string; url?: string; video_id?: string };

export function FeedView({ value }: { value: string }) {
  let w: { mode: string; label: string; items: FeedItem[] } | null = null;
  try {
    w = JSON.parse(value);
  } catch {
    /* noop */
  }
  const items = useMemo(() => w?.items ?? [], [w?.items]);
  const [phase, setPhase] = useState<"hero" | "grid">("hero");
  const [idx, setIdx] = useState(0);
  const [page, setPage] = useState(0);
  const setPanel = (args: Record<string, unknown>) => clientMutation("ui:setPanel", args);

  // fresh content = fresh presentation (state survives panel swaps otherwise:
  // a second search used to open on a stale page/grid)
  const label = w?.label;
  useEffect(() => {
    setPhase("hero");
    setIdx(0);
    setPage(0);
  }, [label]);

  // hero presentation: each story holds ~4.2s, fades to the next, then the grid
  useEffect(() => {
    if (phase !== "hero") return;
    if (idx >= Math.min(items.length, 4) - 1) {
      const t = setTimeout(() => setPhase("grid"), 4500);
      return () => clearTimeout(t);
    }
    const t = setTimeout(() => setIdx((i) => i + 1), 4200);
    return () => clearTimeout(t);
  }, [phase, idx, items.length]);

  if (!w || !items.length) return <div className="flex flex-1 items-center justify-center text-sm text-slate">nothing to show</div>;

  const open = (it: FeedItem) => {
    if (it.video_id) void setPanel({ type: "video", value: `https://www.youtube.com/embed/${it.video_id}?enablejsapi=1&rel=0&autoplay=1`, title: it.title });
    else if (it.url) window.open(it.url, "_blank", "noopener");
  };

  // Videos present as a numbered triptych — three framed picks per page, so
  // Daniel can say "play the second one" without squinting at a grid.
  if (w.mode === "videos") {
    const per = 3;
    const pages = Math.max(1, Math.ceil(items.length / per));
    const cur = Math.min(page, pages - 1);
    const slice = items.slice(cur * per, cur * per + per);
    return (
      <div className="flex min-h-0 flex-1 flex-col p-4">
        <div className="mb-3 flex items-center justify-between">
          <span className="hud-label">{items.length} videos</span>
          <div className="flex items-center gap-2">
            <button disabled={cur === 0} onClick={() => setPage(Math.max(0, cur - 1))} className="hud-label rounded px-2 py-1 transition disabled:opacity-25 hover:text-cyan">
              &lsaquo; prev
            </button>
            <span className="hud-label">{cur + 1}/{pages}</span>
            <button disabled={cur >= pages - 1} onClick={() => setPage(Math.min(pages - 1, cur + 1))} className="hud-label rounded px-2 py-1 transition disabled:opacity-25 hover:text-cyan">
              next &rsaquo;
            </button>
          </div>
        </div>
        <div className="grid flex-1 grid-cols-1 content-center gap-4 @min-[720px]:grid-cols-3">
          {slice.map((it, i) => {
            const n = cur * per + i + 1;
            return (
              <button key={n} onClick={() => open(it)} className="tile rise group text-left" style={{ animationDelay: `${i * 90}ms` }}>
                <div className="relative">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={it.image} alt="" className="aspect-video w-full rounded-t-[13px] object-cover" />
                  <span className="absolute left-2 top-2 grid h-8 w-8 place-items-center rounded-full bg-black/75 font-mono text-sm text-cyan ring-1 ring-cyan/50">{n}</span>
                  <span className="absolute inset-0 grid place-items-center opacity-0 transition group-hover:opacity-100">
                    <span className="grid h-12 w-12 place-items-center rounded-full bg-cyan/90 pl-0.5 text-xl text-black">&#9654;</span>
                  </span>
                </div>
                <div className="p-3.5">
                  <div className="line-clamp-2 text-[15px] font-medium leading-snug text-ice">{it.title}</div>
                  {it.subtitle && <div className="mt-1 truncate text-[11px] text-slate">{it.subtitle}</div>}
                </div>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  if (phase === "hero") {
    return (
      <div className="relative min-h-0 flex-1 cursor-pointer overflow-hidden" onClick={() => setPhase("grid")} title="tap to browse all">
        {items.slice(0, 4).map((it, i) => (
          <div
            key={i}
            className="absolute inset-0 bg-[radial-gradient(120%_100%_at_50%_0%,rgba(19,32,51,0.9),rgba(6,10,18,0.98))] transition-opacity duration-1000 ease-in-out"
            style={{ opacity: i === idx ? 1 : 0 }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {it.image && <img src={it.image} alt="" loading="lazy" onError={(e)=>{e.currentTarget.style.opacity="0"}} className="h-full w-full object-cover transition-opacity" />}
            <div className="absolute inset-0 bg-gradient-to-t from-black/95 via-black/30 to-black/20" />
            <div className={`absolute bottom-0 left-0 right-0 p-6 transition-transform duration-1000 ${i === idx ? "translate-y-0" : "translate-y-3"}`}>
              <div className="hud-label mb-1 !text-cyan">{w!.label} · {i + 1}/{Math.min(items.length, 4)}</div>
              <div className="max-w-3xl text-xl font-semibold leading-snug text-white md:text-3xl">{it.title}</div>
              {it.subtitle && <div className="mt-1.5 text-sm text-white/70">{it.subtitle}</div>}
            </div>
          </div>
        ))}
        <div className="absolute right-4 top-4 rounded-full bg-black/50 px-3 py-1 text-[10px] uppercase tracking-widest text-white/70 backdrop-blur">
          tap to browse
        </div>
      </div>
    );
  }

  return (
    <div className="scrollbar-thin min-h-0 flex-1 overflow-auto p-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="hud-label">{w.label}</span>
        <button onClick={() => { setIdx(0); setPhase("hero"); }} className="hud-label rounded px-1.5 hover:text-cyan">▶ replay</button>
      </div>
      <div className="grid grid-cols-2 gap-3 @min-[620px]:grid-cols-3 @min-[900px]:grid-cols-4">
        {items.map((it, i) => (
          <button key={i} onClick={() => open(it)} className="card-lift glass rise overflow-hidden rounded-xl text-left" style={{ animationDelay: `${i * 45}ms` }}>
            <div className={`relative bg-[radial-gradient(120%_100%_at_50%_0%,rgba(19,32,51,0.9),rgba(6,10,18,0.98))] ${w!.mode === "music" ? "aspect-square" : "aspect-video"}`}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {it.image && <img src={it.image} alt="" loading="lazy" onError={(e)=>{e.currentTarget.style.opacity="0"}} className="absolute inset-0 h-full w-full object-cover transition-opacity" />}
              <span className="absolute left-1.5 top-1.5 rounded bg-black/70 px-1.5 py-0.5 font-mono text-[10px] text-cyan">{i + 1}</span>
              {w!.mode === "music" && (
                <span className="absolute bottom-1.5 right-1.5 grid h-8 w-8 place-items-center rounded-full bg-[#1DB954] pl-0.5 text-sm text-black">▶</span>
              )}
            </div>
            <div className="p-2.5">
              <div className="line-clamp-2 text-[13px] leading-snug text-ice">{it.title}</div>
              {it.subtitle && <div className="mt-1 truncate text-[10px] text-slate">{it.subtitle}</div>}
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}

