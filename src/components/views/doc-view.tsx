"use client";
import { useEffect, useRef, useState } from "react";
import { api } from "../../../convex/_generated/api";
import { useJarvisQuery } from "@/lib/secure-convex";
import { clientMutation } from "@/lib/client-mutation";

/* ---------------------------------- live writing desk ---------------------------------- */

// Paper-styled markdown: dark ink on paper, no raw HTML passes through.
function mdPaper(src: string): string {
  const esc = src.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return esc
    .replace(/^### (.+)$/gm, '<div class="mb-1 mt-4 text-[15px] font-semibold">$1</div>')
    .replace(/^## (.+)$/gm, '<div class="mb-1.5 mt-5 text-lg font-semibold">$1</div>')
    .replace(/^# (.+)$/gm, '<div class="mb-2 mt-2 text-xl font-bold">$1</div>')
    .replace(/^[-•] (.*)$/gm, '<span class="text-neutral-400">&bull;</span> $1')
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\*([^*\n]+)\*/g, "<em>$1</em>")
    .replace(/\n/g, "<br/>");
}

// A draft JARVIS is writing WITH Daniel: renders the creations doc reactively,
// flashes softly when a revision lands so edits are visible live.
export function DocView({ value }: { value: string }) {
  let creationId = "";
  try {
    creationId = JSON.parse(value)?.creationId ?? "";
  } catch {
    /* noop */
  }
  const doc = useJarvisQuery(api.creations.get, creationId ? ({ id: creationId } as any) : "skip") as any;
  const [flash, setFlash] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const prev = useRef<string>("");
  useEffect(() => {
    const cur = String(doc?.data ?? "");
    if (prev.current && cur && cur !== prev.current) {
      setFlash(true);
      if (editing) setConflict(true);
      const t = setTimeout(() => setFlash(false), 1200);
      prev.current = cur;
      return () => clearTimeout(t);
    }
    prev.current = cur;
  }, [doc?.data, editing]);
  if (!doc) return <div className="flex flex-1 items-center justify-center text-sm text-slate">opening the draft…</div>;
  const text = String(doc.data ?? "");
  const visibleText = editing ? draft : text;
  const words = visibleText.trim() ? visibleText.trim().split(/\s+/).length : 0;
  const save = async () => {
    setSaving(true);
    try {
      await clientMutation("creations:update", { id: creationId, data: draft });
      setEditing(false);
      setConflict(false);
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="scrollbar-thin min-h-0 flex-1 overflow-auto p-4 md:p-6">
      <div
        className={`mx-auto max-w-2xl rounded-lg bg-[#f6f4ec] p-7 shadow-[0_24px_70px_rgba(0,0,0,0.6)] transition-all duration-500 md:p-10 ${
          flash ? "ring-4 ring-cyan/60" : "ring-1 ring-black/20"
        }`}
      >
        <div className="mb-6 flex items-center justify-between gap-3 border-b border-black/10 pb-3">
          <div className="min-w-0 truncate text-lg font-semibold text-neutral-800">{doc.title}</div>
          <div className="flex shrink-0 items-center gap-2 text-[10px] uppercase tracking-[0.14em] text-neutral-400">
            <span>{flash ? <span className="text-emerald-600">✎ updating…</span> : `${words} words · ${editing ? "editing" : "live"}`}</span>
            <a href={`/api/creation-download?id=${encodeURIComponent(creationId)}`} className="rounded border border-black/10 px-2 py-1 text-neutral-600 hover:bg-black/5">
              download
            </a>
            {editing ? (
              <>
                <button onClick={() => { setDraft(text); setEditing(false); setConflict(false); }} className="rounded border border-black/10 px-2 py-1 text-neutral-600 hover:bg-black/5">cancel</button>
                <button disabled={saving} onClick={() => void save()} className="rounded bg-neutral-800 px-2 py-1 text-white disabled:opacity-50">{saving ? "saving…" : "save"}</button>
              </>
            ) : (
              <button onClick={() => { setDraft(text); setEditing(true); setConflict(false); }} className="rounded border border-black/10 px-2 py-1 text-neutral-600 hover:bg-black/5">edit</button>
            )}
          </div>
        </div>
        {editing && conflict ? (
          <div className="mb-4 rounded border border-amber-400/50 bg-amber-400/10 px-3 py-2 text-[11px] uppercase tracking-[0.12em] text-amber-600">
            Jarvis updated this while you were editing — saving now will overwrite that change.
          </div>
        ) : null}
        {editing ? (
          <textarea
            autoFocus
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            className="min-h-[420px] w-full resize-y bg-transparent font-serif text-[15px] leading-[1.8] text-neutral-800 outline-none md:text-base"
          />
        ) : (
          <div
            className="font-serif text-[15px] leading-[1.8] text-neutral-800 md:text-base"
            dangerouslySetInnerHTML={{ __html: mdPaper(text) }}
          />
        )}
      </div>
    </div>
  );
}

