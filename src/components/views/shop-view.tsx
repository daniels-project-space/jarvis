"use client";
import { useEffect, useState } from "react";

/* ---------------------------------- shopping frames ---------------------------------- */

type ShopItem = { image: string; title: string; price: string; merchant: string; delivery?: string; rating?: number; reviews?: number; url?: string };

// Three products per page, each presented cut-out style on its own lit frame.
export function ShopView({ value }: { value: string }) {
  let w: { label: string; items: ShopItem[] } | null = null;
  try {
    w = JSON.parse(value);
  } catch {
    /* noop */
  }
  const [page, setPage] = useState(0);
  const label = w?.label;
  useEffect(() => setPage(0), [label]);
  if (!w?.items?.length) return <div className="flex flex-1 items-center justify-center text-sm text-slate">nothing found</div>;
  const per = 3;
  const pages = Math.max(1, Math.ceil(w.items.length / per));
  const cur = Math.min(page, pages - 1);
  const slice = w.items.slice(cur * per, cur * per + per);
  return (
    <div className="flex min-h-0 flex-1 flex-col p-4">
      <div className="mb-3 flex items-center justify-between">
        <span className="hud-label">{w.items.length} picks</span>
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
      <div className="grid flex-1 grid-cols-1 content-center gap-5 @min-[760px]:grid-cols-3">
        {slice.map((it, i) => {
          const n = cur * per + i + 1;
          const fast = it.delivery && /same.day|next.day|tomorrow|\b1 day|\b1-2 day|24 ?h/i.test(it.delivery);
          return (
            <div key={n} className="tile rise group flex flex-col" style={{ animationDelay: `${i * 90}ms` }}>
              <div className="relative m-3 mb-0 grid h-56 place-items-center overflow-hidden rounded-xl bg-[radial-gradient(circle_at_50%_92%,rgba(0,255,136,0.16),transparent_58%),linear-gradient(180deg,rgba(255,255,255,0.06),rgba(255,255,255,0.01))] ring-1 ring-white/10">
                <span className="pointer-events-none absolute inset-x-6 top-0 h-px bg-gradient-to-r from-transparent via-white/40 to-transparent" />
                <span className="pointer-events-none absolute inset-x-10 bottom-2 h-3 rounded-[100%] bg-black/50 blur-md" />
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={it.image} alt="" className="max-h-44 max-w-[85%] object-contain drop-shadow-[0_18px_26px_rgba(0,0,0,0.65)] transition-transform duration-300 group-hover:scale-[1.04]" />
                <span className="absolute left-2 top-2 grid h-7 w-7 place-items-center rounded-full bg-black/75 font-mono text-xs text-cyan ring-1 ring-cyan/50">{n}</span>
                {fast && (
                  <span className="absolute right-2 top-2 rounded-full bg-cyan/15 px-2 py-0.5 text-[9px] uppercase tracking-wider text-cyan ring-1 ring-cyan/40">fast</span>
                )}
              </div>
              <div className="flex flex-1 flex-col p-3">
                <div className="line-clamp-2 text-[13px] leading-snug text-ice">{it.title}</div>
                <div className="mt-1.5 flex items-baseline gap-2">
                  <span className="text-xl font-semibold tracking-tight text-cyan">{it.price}</span>
                  <span className="min-w-0 truncate text-[10px] text-slate">{it.merchant}</span>
                </div>
                <div className="mt-0.5 flex items-center gap-2 text-[10px] text-slate">
                  {it.delivery && <span className="truncate">{it.delivery}</span>}
                  {it.rating != null && <span className="shrink-0 text-amber">&#9733; {it.rating}{it.reviews ? ` (${it.reviews.toLocaleString("en-GB")})` : ""}</span>}
                </div>
                <div className="mt-auto pt-2.5">
                  {it.url && (
                    <a
                      href={it.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block rounded-lg bg-cyan/10 py-1.5 text-center text-xs text-cyan ring-1 ring-cyan/40 transition hover:bg-cyan/20"
                    >
                      view / buy {"↗"}
                    </a>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

