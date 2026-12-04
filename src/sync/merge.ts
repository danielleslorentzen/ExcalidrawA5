import type { Catalog, Notebook, PageDefaults, PageMeta, Section } from "../types";
import { DEFAULT_PAGE, newSection } from "../catalog";
import { byPosition } from "../positions";

/** Records as the server returns them (pages without their drawing). */
export interface ServerNotebook {
  id: string;
  owner: string;
  title: string;
  color: string;
  position: string;
  defaults: Partial<PageDefaults> | null;
  editors: string[];
  viewers: string[];
  created: string;
  updated: string;
}
export interface ServerSection {
  id: string;
  notebook: string;
  name: string;
  color: string;
  position: string;
  created: string;
  updated: string;
}
export interface ServerPage extends PageDefaults {
  id: string;
  notebook: string;
  section: string;
  title: string;
  position: string;
  rev: number;
  created: string;
  updated: string;
}
export interface ServerState {
  notebooks: ServerNotebook[];
  sections: ServerSection[];
  pages: ServerPage[];
}

export interface PendingDelete {
  kind: "notebook" | "section" | "page";
  id: string;
}

export interface MergeResult {
  cat: Catalog;
  /** Pages whose drawing should be downloaded, at this revision. */
  fetch: { id: string; rev: number }[];
  /** Pages changed both here and on another device. */
  conflicts: string[];
  /** Pages removed here because they're gone from the server (their drawings can be deleted). */
  removed: string[];
}

/** PocketBase dates ("2026-12-04 10:00:00.123Z") as epoch ms. */
export const serverTime = (s: string) => Date.parse(s.replace(" ", "T")) || 0;

/** `a` if it already has every field of `b` (so unchanged records keep their identity and aren't re-saved). */
function same<T extends object>(a: T, b: T): T {
  const ka = Object.keys(a) as (keyof T)[];
  const kb = Object.keys(b) as (keyof T)[];
  if (ka.length !== kb.length) return b;
  for (const k of kb) {
    const x = a[k];
    const y = b[k];
    if (x === y) continue;
    if (typeof x === "object" && typeof y === "object" && JSON.stringify(x) === JSON.stringify(y)) continue;
    return b;
  }
  return a;
}

const drop = <T extends object>(r: T, ...keys: string[]) => {
  const out = { ...r } as Record<string, unknown>;
  for (const k of keys) delete out[k];
  return out as T;
};

export function notebookFromServer(s: ServerNotebook, local?: Notebook): Notebook {
  const next: Notebook = {
    id: s.id,
    title: s.title,
    color: s.color,
    position: s.position,
    defaults: { ...DEFAULT_PAGE, ...(s.defaults ?? {}) },
    owner: s.owner,
    editors: s.editors ?? [],
    viewers: s.viewers ?? [],
    createdAt: serverTime(s.created),
    updatedAt: serverTime(s.updated),
    dirty: false,
    synced: true,
  };
  return local ? same(local, next) : next;
}

export function sectionFromServer(s: ServerSection, local?: Section): Section {
  const next: Section = {
    id: s.id,
    notebookId: s.notebook,
    name: s.name,
    color: s.color,
    position: s.position,
    createdAt: serverTime(s.created),
    updatedAt: serverTime(s.updated),
    dirty: false,
    synced: true,
  };
  if (local?.collapsed !== undefined) next.collapsed = local.collapsed;
  return local ? same(local, next) : next;
}

/** A page's metadata from the server; the drawing-related fields (`rev`, …) stay as they are here. */
export function pageFromServer(s: ServerPage, local?: PageMeta): PageMeta {
  const next: PageMeta = {
    id: s.id,
    notebookId: s.notebook,
    sectionId: s.section,
    title: s.title,
    position: s.position,
    orientation: s.orientation,
    binding: s.binding,
    paper: s.paper,
    createdAt: serverTime(s.created),
    updatedAt: serverTime(s.updated),
    dirty: false,
    synced: true,
    rev: local?.rev ?? 0,
  };
  if (local?.contentDirty) next.contentDirty = true;
  if (local?.conflictRev !== undefined) next.conflictRev = local.conflictRev;
  return local ? same(local, next) : next;
}

/**
 * Brings the server's notebooks, sections and pages into this device's catalog.
 *
 * - Notebooks that live only on this device (owner null) are left alone.
 * - Records changed here since the last sync keep their local metadata (they'll be pushed).
 * - Records gone from the server are removed here, unless they hold unsynced
 *   changes to a drawing: those are kept and created again, so nothing is lost silently.
 * - A page whose drawing is newer on the server is fetched, or flagged as a
 *   conflict if this device changed it too.
 */
export function mergeServer(cat: Catalog, server: ServerState, pendingDeletes: PendingDelete[] = []): MergeResult {
  const deleting = new Set(pendingDeletes.map((d) => d.id));
  const srvNb = new Map(server.notebooks.map((r) => [r.id, r]));
  const srvSec = new Map(server.sections.map((r) => [r.id, r]));
  const srvPage = new Map(server.pages.map((r) => [r.id, r]));
  const fetch: MergeResult["fetch"] = [];
  const conflicts: string[] = [];
  const removed: string[] = [];

  const unsavedDrawing = (pageIds: (p: PageMeta) => boolean) => cat.pages.some((p) => pageIds(p) && p.contentDirty);

  // --- notebooks ---
  const notebooks: Notebook[] = [];
  const goneNotebooks = new Set<string>();
  const recovered = new Set<string>();
  for (const n of cat.notebooks) {
    if (n.owner === null) {
      notebooks.push(n);
      continue;
    }
    const s = srvNb.get(n.id);
    if (s) {
      notebooks.push(
        n.dirty ? same(n, { ...n, owner: s.owner, editors: s.editors ?? [], viewers: s.viewers ?? [], synced: true }) : notebookFromServer(s, n),
      );
    } else if (!n.synced) {
      notebooks.push(n); // uploading
    } else if (unsavedDrawing((p) => p.notebookId === n.id)) {
      // Deleted elsewhere, or no longer shared with you, while this device had changes: keep a local copy.
      recovered.add(n.id);
      notebooks.push({ ...n, title: `${n.title} (recovered)`, owner: null, editors: [], viewers: [], synced: false, dirty: true });
    } else {
      goneNotebooks.add(n.id);
    }
  }
  const localNb = new Set(cat.notebooks.map((n) => n.id));
  for (const s of server.notebooks) if (!localNb.has(s.id) && !deleting.has(s.id)) notebooks.push(notebookFromServer(s));

  const nbById = new Map(notebooks.map((n) => [n.id, n]));
  const isSynced = (notebookId: string) => (nbById.get(notebookId)?.owner ?? null) !== null;
  const unsync = <T extends { synced?: boolean }>(r: T) => ({ ...r, synced: false, dirty: true });

  // --- sections ---
  const sections: Section[] = [];
  for (const sec of cat.sections) {
    if (goneNotebooks.has(sec.notebookId)) continue;
    if (recovered.has(sec.notebookId)) {
      sections.push(unsync(sec));
      continue;
    }
    if (!isSynced(sec.notebookId)) {
      sections.push(sec); // in a notebook on this device only (pushing removes any server copy)
      continue;
    }
    const s = srvSec.get(sec.id);
    if (s) sections.push(sec.dirty ? same(sec, { ...sec, synced: true }) : sectionFromServer(s, sec));
    else if (!sec.synced) sections.push(sec);
    else if (unsavedDrawing((p) => p.sectionId === sec.id)) sections.push(unsync(sec));
    // otherwise it was deleted elsewhere: drop it (its pages go too, see below)
  }
  const localSec = new Set(cat.sections.map((s) => s.id));
  for (const s of server.sections) {
    if (!localSec.has(s.id) && !deleting.has(s.id) && nbById.has(s.notebook)) sections.push(sectionFromServer(s));
  }

  // --- pages ---
  const pages: PageMeta[] = [];
  for (const p of cat.pages) {
    if (recovered.has(p.notebookId)) {
      pages.push({ ...unsync(p), rev: 0, conflictRev: undefined, contentDirty: true });
      continue;
    }
    if (goneNotebooks.has(p.notebookId)) {
      removed.push(p.id);
      continue;
    }
    if (!isSynced(p.notebookId)) {
      pages.push(p);
      continue;
    }
    const s = srvPage.get(p.id);
    if (s) {
      let next = p.dirty ? same(p, { ...p, synced: true }) : pageFromServer(s, p);
      if (s.rev > p.rev) {
        if (p.contentDirty) {
          if (p.conflictRev !== s.rev) {
            next = { ...next, conflictRev: s.rev };
            conflicts.push(p.id);
          }
        } else {
          fetch.push({ id: p.id, rev: s.rev });
        }
      }
      pages.push(next);
    } else if (!p.synced) {
      pages.push(p);
    } else if (p.contentDirty) {
      // Deleted elsewhere while edited here: create it again.
      pages.push({ ...unsync(p), rev: 0, conflictRev: undefined, contentDirty: true });
    } else {
      removed.push(p.id);
    }
  }
  const localPage = new Set(cat.pages.map((p) => p.id));
  for (const s of server.pages) {
    if (!localPage.has(s.id) && !deleting.has(s.id) && nbById.has(s.notebook)) {
      pages.push(pageFromServer(s));
      fetch.push({ id: s.id, rev: s.rev });
    }
  }

  return { cat: repair({ notebooks, sections, pages }), fetch, conflicts, removed };
}

/**
 * Keeps the catalog consistent after a merge: every page in an existing
 * section of its notebook (a "Recovered" section is made if needed), and no
 * sections or pages of notebooks that are gone.
 */
export function repair(cat: Catalog): Catalog {
  const nbIds = new Set(cat.notebooks.map((n) => n.id));
  let sections = cat.sections.filter((s) => nbIds.has(s.notebookId));
  const secById = new Map(sections.map((s) => [s.id, s]));
  const pages: PageMeta[] = [];
  for (const p of cat.pages) {
    if (!nbIds.has(p.notebookId)) continue;
    const sec = secById.get(p.sectionId);
    if (sec) {
      pages.push(sec.notebookId === p.notebookId ? p : { ...p, notebookId: sec.notebookId, dirty: true });
      continue;
    }
    let home = byPosition(sections.filter((s) => s.notebookId === p.notebookId))[0];
    if (!home) {
      home = { ...newSection({ ...cat, sections }, p.notebookId, "Recovered"), synced: false };
      sections = [...sections, home];
      secById.set(home.id, home);
    }
    pages.push({ ...p, sectionId: home.id, dirty: true });
  }
  return { notebooks: cat.notebooks, sections, pages };
}

/** Clears sync state, for keeping a copy of a notebook on this device only. */
export function makeLocal(cat: Catalog, notebookIds: Set<string>): Catalog {
  return {
    notebooks: cat.notebooks.map((n) =>
      notebookIds.has(n.id) ? { ...drop(n, "synced"), owner: null, editors: [], viewers: [], dirty: true } : n,
    ),
    sections: cat.sections.map((s) => (notebookIds.has(s.notebookId) ? { ...drop(s, "synced"), dirty: true } : s)),
    pages: cat.pages.map((p) =>
      notebookIds.has(p.notebookId) ? { ...drop(p, "synced", "conflictRev", "contentDirty"), rev: 0, dirty: true } : p,
    ),
  };
}
