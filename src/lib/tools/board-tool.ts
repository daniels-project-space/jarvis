import "server-only";
import { convexMutation, convexQuery } from "../context";
import { creationMediaUrl, deletePrivateCreationAsset, putPrivateCreationAsset } from "../creation-assets";
import { renderMindMapSvg } from "../mind-map-artifact";
import type { ToolInvocationContext } from "../tool-invocation-context";
import { creationFiling } from "./show-results-panel";

// The infinite canvas: high-level items → excalidraw ops the open board
// applies live (see src/lib/board.ts + BoardView).
export async function boardTool(args: any): Promise<string> {
  const { createBoard, loadBoard, saveBoardDoc, itemToOps, capturesToOps } = await import("../board");
  const action = String(args.action ?? "");
  if (action === "create") {
    const title = String(args.title ?? "Board").slice(0, 80);
    const template = ["film", "scavenger", "blank"].includes(String(args.template)) ? String(args.template) : "blank";
    const filing = await creationFiling(args, "boards");
    const { doc } = await createBoard(title, template, {
      project: filing.project,
      inquiry: filing.inquiry,
      threadId: filing.threadId,
    });
    return (
      `Board "${title}" is live on screen (zones: ${Object.keys(doc.zones).join(", ")}). ` +
      `For creative speech use board/capture to extract every relevant category from the same source sentence; use board/add for freeform marks — then ASK Daniel the next good question. ` +
      `For pictures: create_image first, then add {kind:"image", image_url, zone}.`
    );
  }
  const b = await loadBoard(args.title ? String(args.title) : undefined);
  if (!b) return action === "show" ? "No board found — create one first." : "No board to add to — board/create first.";
  if (action === "show") {
    await saveBoardDoc(b.id, b.doc, true);
    const concepts = Object.keys(b.doc.semanticNodes ?? {}).length;
    return `Board "${b.doc.title}" is back on screen. ${concepts ? `${concepts} structured concepts. ` : ""}Zones: ${Object.keys(b.doc.zones).join(", ")}.`;
  }
  if (action === "capture") {
    const captures = Array.isArray(args.captures) ? args.captures : [];
    if (!captures.length) return "Extract the spoken idea into captures first — include every relevant category, not only one.";
    const sourceText = String(args.source_text ?? "").trim();
    const result = capturesToOps(b.doc, captures, sourceText);
    if (!result.added && !result.updated) return "I couldn't find any titled concepts in that capture.";
    const focusBatch = `semantic-${Date.now()}`;
    b.doc.pendingOps.push(...result.ops.map((op: any) => ({ ...op, focusBatch })));
    await saveBoardDoc(b.id, b.doc, true);
    const categories = [...new Set(captures.map((capture: any) => String(capture.category ?? "note")))].join(", ");
    return (
      `Structured ${result.added} new and ${result.updated} updated concept(s) across ${categories}. ` +
      `They are linked and appearing live on "${b.doc.title}". Keep extracting the conversation into every relevant category.`
    );
  }
  if (action === "update" || action === "remove") {
    const match = String(args.match ?? "").trim();
    if (!match) return "Which item? Give me a few words from its text (match).";
    b.doc.pendingOps.push({
      ts: Date.now(),
      kind: action === "remove" ? "delete" : "edit",
      match,
      text: args.items?.[0]?.text ? String(args.items[0].text).slice(0, 600) : args.text ? String(args.text).slice(0, 600) : undefined,
    });
    await saveBoardDoc(b.id, b.doc, true);
    return `${action === "remove" ? "Removing" : "Rewriting"} the item matching "${match}" — applied live on the board.`;
  }
  if (action === "add") {
    const items = (Array.isArray(args.items) ? args.items : []).slice(0, 20);
    if (!items.length) return "Give me items to add.";
    let added = 0;
    for (const item of items) {
      try {
        b.doc.pendingOps.push(...itemToOps(b.doc, item));
        added++;
      } catch {
        /* skip malformed item */
      }
    }
    await saveBoardDoc(b.id, b.doc, true);
    return `${added} item(s) placed on "${b.doc.title}" — they appear live. Zones: ${Object.keys(b.doc.zones).join(", ")}. Keep building or ask Daniel what's next.`;
  }
  return "board actions: create, capture, add, update, remove, show.";
}

// Live mind map: create/update re-render on Daniel's screen as you talk.
export async function mindMap(args: any, invocationContext?: ToolInvocationContext): Promise<string> {
  const action = ["create", "update", "show"].includes(String(args.action)) ? String(args.action) : "create";
  const cleanNodes = (Array.isArray(args.nodes) ? args.nodes : [])
    .filter((n: any) => n?.id && n?.label)
    .slice(0, 60)
    .map((n: any) => ({
      id: String(n.id).slice(0, 40),
      label: String(n.label).slice(0, 60),
      detail: n.detail ? String(n.detail).slice(0, 90) : undefined,
      parent: n.parent ? String(n.parent).slice(0, 40) : undefined,
      color: ["green", "amber", "blue", "pink", "slate"].includes(n.color) ? n.color : undefined,
      url: n.url && /^https?:\/\//.test(String(n.url)) ? String(n.url).slice(0, 300) : undefined,
      image: n.image && /^https?:\/\//.test(String(n.image)) ? String(n.image).slice(0, 300) : undefined,
      rows: Array.isArray(n.rows) ? n.rows.slice(0, 6).map((r: any) => (Array.isArray(r) ? r.slice(0, 4).map(String) : [String(r)])) : undefined,
    }));
  const cleanEdges = (Array.isArray(args.edges) ? args.edges : [])
    .filter((e: any) => e?.from && e?.to)
    .slice(0, 80)
    .map((e: any) => ({ from: String(e.from), to: String(e.to), label: e.label ? String(e.label).slice(0, 30) : undefined }));

  // Models refer to nodes loosely ("rental-expansion" for id "rental") — match
  // refs against real ids AND labels so parents/edges never silently detach.
  const resolveId = (ref: string | undefined, pool: { id: string; label: string }[]): string | undefined => {
    if (!ref) return undefined;
    const r = ref.toLowerCase().trim();
    const rs = r.replace(/[^a-z0-9]+/g, "-");
    const exact = pool.find((n) => n.id.toLowerCase() === r || n.id.toLowerCase() === rs);
    if (exact) return exact.id;
    const byLabel =
      pool.find((n) => n.label.toLowerCase() === r) ??
      pool.find(
        (n) =>
          n.label.toLowerCase().includes(r) ||
          r.includes(n.label.toLowerCase()) ||
          n.id.toLowerCase().includes(rs) ||
          rs.includes(n.id.toLowerCase()),
      );
    return byLabel?.id;
  };
  const resolveRefs = (nodes: any[], edges: any[]) => {
    const pool = nodes.map((n: any) => ({ id: n.id, label: n.label }));
    for (const n of nodes) if (n.parent) n.parent = resolveId(n.parent, pool.filter((p) => p.id !== n.id)) ?? n.parent;
    let dropped = 0;
    const good = edges.filter((e: any) => {
      e.from = resolveId(e.from, pool) ?? "";
      e.to = resolveId(e.to, pool) ?? "";
      if (!e.from || !e.to || e.from === e.to) {
        dropped++;
        return false;
      }
      return true;
    });
    return { good, dropped };
  };

  if (action === "create") {
    const title = String(args.title ?? "Mind map").slice(0, 80);
    if (!cleanNodes.length) return "Give me at least one node.";
    const { good } = resolveRefs(cleanNodes, cleanEdges);
    const doc = { title, nodes: cleanNodes, edges: good };
    const filing = await creationFiling(args, "mind maps");
    const id = await convexMutation("creations:create", {
      kind: "canvas",
      title,
      data: JSON.stringify(doc),
      ...(invocationContext?.userMessageId ? { sourceMessageId: invocationContext.userMessageId } : {}),
      ...filing,
    });
    if (typeof id !== "string" || !id) return "Mind map could not be saved, so no image or download card was posted.";
    let panelShown = true;
    try {
      await convexMutation("ui:setPanel", { type: "canvas", value: JSON.stringify({ ...doc, creationId: String(id) }), title: `map · ${title}` });
    } catch {
      panelShown = false;
    }
    let asset: Awaited<ReturnType<typeof putPrivateCreationAsset>>;
    try {
      asset = await putPrivateCreationAsset(renderMindMapSvg(doc), "image/svg+xml");
    } catch {
      return `Mind map "${title}" is saved${panelShown ? " and live on screen" : ", but it could not be shown on screen"}, but its private image snapshot could not be created. No download card was posted.`;
    }
    let artifactId: unknown;
    try {
      artifactId = await convexMutation("creations:create", {
        kind: "image",
        title: `${title} · mind map`,
        data: JSON.stringify({ sourceCreationId: id, format: "svg", type: "mind_map_snapshot" }),
        assetR2Key: asset.key,
        assetContentType: asset.contentType,
        ...filing,
      });
      if (typeof artifactId !== "string" || !artifactId) throw new Error("creation persistence returned no id");
    } catch {
      await deletePrivateCreationAsset(asset).catch(() => undefined);
      return `Mind map "${title}" is saved${panelShown ? " and live on screen" : ", but it could not be shown on screen"}, but its image snapshot could not be saved. The fresh private image was cleaned up and no download card was posted.`;
    }
    const mediaUrl = creationMediaUrl(artifactId);
    const downloadUrl = `/api/creation-download?id=${encodeURIComponent(artifactId)}`;
    try {
      await convexMutation("chatQueue:postCard", {
        threadId: filing.threadId,
        type: "image",
        value: mediaUrl,
        title: `${title} · mind map.svg`,
        downloadUrl,
      });
    } catch {
      return `Mind map "${title}" is saved${panelShown ? " and live on screen" : ", but it could not be shown on screen"}, and has a private image snapshot in the creations library, but its download card could not be posted.`;
    }
    return panelShown
      ? `Mind map "${title}" is live on screen, saved with a private image snapshot, and attached with a secure download card. Node ids: ${cleanNodes.map((n: any) => n.id).join(", ")}. Keep talking — use mind_map update (these exact ids) to add/change/remove as the conversation flows.`
      : `Mind map "${title}" is saved with a private image snapshot and attached with a secure download card, but its live panel could not be shown. Node ids: ${cleanNodes.map((n: any) => n.id).join(", ")}. Keep talking — use mind_map update (these exact ids) to add/change/remove as the conversation flows.`;
  }

  const existing: any = await convexQuery("creations:latest", { kind: "canvas", titleMatch: args.title ? String(args.title) : undefined });
  if (!existing?.data) return action === "show" ? "No saved mind map found — create one first." : "There's no mind map to update — use action=create.";
  let doc: any;
  try {
    doc = JSON.parse(existing.data);
  } catch {
    return "The saved map is corrupted — create a fresh one.";
  }

  let droppedEdges = 0;
  if (action === "update") {
    const byId: Record<string, any> = Object.fromEntries((doc.nodes ?? []).map((n: any) => [n.id, n]));
    for (const n of cleanNodes) byId[n.id] = { ...byId[n.id], ...n };
    for (const rid of Array.isArray(args.remove) ? args.remove.map(String) : []) {
      const real = resolveId(String(rid), Object.values(byId).map((n: any) => ({ id: n.id, label: n.label })));
      if (real) delete byId[real];
    }
    doc.nodes = Object.values(byId).slice(0, 80);
    const { good, dropped } = resolveRefs(doc.nodes, [...(doc.edges ?? []), ...cleanEdges]);
    droppedEdges = dropped;
    doc.edges = good
      .filter((e: any, i: number, a: any[]) => a.findIndex((x) => x.from === e.from && x.to === e.to) === i)
      .slice(0, 100);
    if (args.title) doc.title = String(args.title).slice(0, 80);
    await convexMutation("creations:update", {
      id: existing._id,
      title: doc.title,
      data: JSON.stringify(doc),
      ...(invocationContext?.userMessageId ? { sourceMessageId: invocationContext.userMessageId } : {}),
    });
  }
  await convexMutation("ui:setPanel", {
    type: "canvas",
    value: JSON.stringify({ ...doc, creationId: String(existing._id) }),
    title: `map · ${doc.title}`,
  });
  return action === "update"
    ? `Map updated live (${doc.nodes.length} nodes). Node ids: ${doc.nodes.map((n: any) => n.id).join(", ")}.${droppedEdges ? ` ${droppedEdges} connection(s) referenced unknown nodes and were skipped — use the ids listed.` : ""}`
    : `Mind map "${doc.title}" is back on screen. Node ids: ${doc.nodes.map((n: any) => n.id).join(", ")}.`;
}

