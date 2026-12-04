import type { Catalog, Notebook, NotebookView, PageDefaults, PageMeta, RecordBase, Section, StoredPage } from "./types";
import { defaultPageTitle, randomId } from "./page";
import { between, byPosition, keysBetween } from "./positions";

export const SECTION_COLORS = ["#e03131", "#f08c00", "#2f9e44", "#1971c2", "#6741d9", "#c2255c", "#868e96"];

export const DEFAULT_PAGE: PageDefaults = { orientation: "portrait", binding: "left", paper: "dots" };

const stamp = (): Omit<RecordBase, "id"> => {
  const now = Date.now();
  return { createdAt: now, updatedAt: now, dirty: true };
};

const last = <T extends { position: string }>(items: readonly T[]) => byPosition(items).at(-1)?.position ?? null;

export function newNotebook(cat: Catalog, title: string, color = SECTION_COLORS[3]): Notebook {
  return {
    ...stamp(),
    id: randomId(),
    title,
    color,
    position: between(last(cat.notebooks), null),
    defaults: { ...DEFAULT_PAGE },
    owner: null,
    editors: [],
    viewers: [],
  };
}

export function newSection(cat: Catalog, notebookId: string, name: string, color?: string): Section {
  const siblings = cat.sections.filter((s) => s.notebookId === notebookId);
  return {
    ...stamp(),
    id: randomId(),
    notebookId,
    name,
    color: color ?? SECTION_COLORS[siblings.length % SECTION_COLORS.length],
    position: between(last(siblings), null),
  };
}

/** New page metadata; `position` is filled in by `insertPages`. */
export function newPageMeta(section: Section, base: Partial<PageMeta> = {}): PageMeta {
  return {
    ...DEFAULT_PAGE,
    ...base,
    ...stamp(),
    id: randomId(),
    notebookId: section.notebookId,
    sectionId: section.id,
    position: "",
    title: base.title ?? defaultPageTitle(),
    rev: 0,
    synced: false,
    contentDirty: false,
    conflictRev: undefined,
  };
}

export const pagesInSection = (cat: { pages: PageMeta[] }, sectionId: string) =>
  byPosition(cat.pages.filter((p) => p.sectionId === sectionId));

/**
 * Adds pages to a section: right after `afterId` if given (and in that
 * section), otherwise at the end. Their `sectionId`/`notebookId` come from the section.
 */
export function insertPages(cat: Catalog, section: Section, metas: PageMeta[], afterId?: string): Catalog {
  const siblings = pagesInSection(cat, section.id).filter((p) => !metas.some((m) => m.id === p.id));
  const at = afterId ? siblings.findIndex((p) => p.id === afterId) : -1;
  const lo = at >= 0 ? siblings[at].position : (siblings.at(-1)?.position ?? null);
  const hi = at >= 0 ? (siblings[at + 1]?.position ?? null) : null;
  const keys = keysBetween(lo, hi, metas.length);
  const placed = metas.map((m, i) => ({ ...m, notebookId: section.notebookId, sectionId: section.id, position: keys[i] }));
  const ids = new Set(metas.map((m) => m.id));
  return { ...cat, pages: [...cat.pages.filter((p) => !ids.has(p.id)), ...placed] };
}

export function viewOf(cat: Catalog, notebookId: string): NotebookView | null {
  const notebook = cat.notebooks.find((n) => n.id === notebookId);
  if (!notebook) return null;
  const sections = byPosition(cat.sections.filter((s) => s.notebookId === notebookId));
  const pages = sections.flatMap((s) => pagesInSection(cat, s.id));
  return { notebook, sections, pages };
}

/** Pages in reading order: sections in order, pages in order within each. */
export const orderedPages = (view: NotebookView) => view.pages;

export const sortedNotebooks = (cat: Catalog) => byPosition(cat.notebooks);

export type Kind = "notebook" | "section" | "page";

export interface CatalogChanges {
  put: { kind: Kind; record: Notebook | Section | PageMeta }[];
  del: { kind: Kind; id: string }[];
}

/**
 * What changed between two catalogs. Records are compared by reference, so
 * every update must replace a record with a new object (never mutate it).
 * Changed records come back stamped with `updatedAt` and `dirty`, unless
 * `stamp` is false (changes that came from the sync server).
 */
export function diffCatalog(prev: Catalog, next: Catalog, stamp = true): { next: Catalog; changes: CatalogChanges } {
  const changes: CatalogChanges = { put: [], del: [] };
  const now = Date.now();
  const diff = <T extends RecordBase>(kind: Kind, a: T[], b: T[]): T[] => {
    const before = new Map(a.map((r) => [r.id, r]));
    const out = b.map((r) => {
      if (before.get(r.id) === r) return r;
      const stamped = stamp ? { ...r, updatedAt: now, dirty: true } : r;
      changes.put.push({ kind, record: stamped as unknown as Notebook | Section | PageMeta });
      return stamped;
    });
    const after = new Set(b.map((r) => r.id));
    for (const r of a) if (!after.has(r.id)) changes.del.push({ kind, id: r.id });
    return out;
  };
  return {
    next: {
      notebooks: diff("notebook", prev.notebooks, next.notebooks),
      sections: diff("section", prev.sections, next.sections),
      pages: diff("page", prev.pages, next.pages),
    },
    changes,
  };
}

/** Makes sure a notebook has a section and a page; returns the first page. */
export function ensurePage(cat: Catalog, notebookId: string): { cat: Catalog; pageId: string } {
  const view = viewOf(cat, notebookId)!;
  if (view.pages.length) return { cat, pageId: view.pages[0].id };
  let section = view.sections[0];
  if (!section) {
    section = newSection(cat, notebookId, "Notes", view.notebook.color);
    cat = { ...cat, sections: [...cat.sections, section] };
  }
  const meta = newPageMeta(section, view.notebook.defaults);
  return { cat: insertPages(cat, section, [meta]), pageId: meta.id };
}

/** Adds records, replacing any with the same id. */
export function mergeRecords(cat: Catalog, incoming: Partial<Catalog>): Catalog {
  const merge = <T extends { id: string }>(a: T[], b: T[] = []) => {
    const ids = new Set(b.map((r) => r.id));
    return [...a.filter((r) => !ids.has(r.id)), ...b];
  };
  return {
    notebooks: merge(cat.notebooks, incoming.notebooks),
    sections: merge(cat.sections, incoming.sections),
    pages: merge(cat.pages, incoming.pages),
  };
}

/** Removes a notebook with its sections and pages; returns the removed page ids. */
export function removeNotebook(cat: Catalog, notebookId: string): { cat: Catalog; pageIds: string[] } {
  const pageIds = cat.pages.filter((p) => p.notebookId === notebookId).map((p) => p.id);
  return {
    cat: {
      notebooks: cat.notebooks.filter((n) => n.id !== notebookId),
      sections: cat.sections.filter((s) => s.notebookId !== notebookId),
      pages: cat.pages.filter((p) => p.notebookId !== notebookId),
    },
    pageIds,
  };
}

/** Image fileIds a drawing uses. */
export const fileIdsOf = (elements: StoredPage["elements"]) => [
  ...new Set(elements.flatMap((el) => (el.type === "image" && el.fileId ? [el.fileId] : []))),
];

/**
 * Records restored from a backup keep this device's sync state where they
 * replace an existing record (so a synced page is updated rather than
 * duplicated on the server); new ones start out local.
 */
export function withLocalSyncState(cat: Catalog, incoming: Catalog): Catalog {
  const nbs = new Map(cat.notebooks.map((r) => [r.id, r]));
  const secs = new Map(cat.sections.map((r) => [r.id, r]));
  const pages = new Map(cat.pages.map((r) => [r.id, r]));
  return {
    notebooks: incoming.notebooks.map((n) => {
      const here = nbs.get(n.id);
      return here
        ? { ...n, owner: here.owner, editors: here.editors, viewers: here.viewers, synced: here.synced }
        : { ...n, owner: null, editors: [], viewers: [], synced: false };
    }),
    sections: incoming.sections.map((s) => ({ ...s, synced: secs.get(s.id)?.synced ?? false })),
    pages: incoming.pages.map((p) => {
      const here = pages.get(p.id);
      return here
        ? { ...p, synced: here.synced, rev: here.rev, contentDirty: true, conflictRev: here.conflictRev }
        : { ...p, synced: false, rev: 0, contentDirty: false, conflictRev: undefined };
    }),
  };
}
