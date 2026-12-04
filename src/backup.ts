import type { BinaryFileData } from "@excalidraw/excalidraw/types";
import {
  BACKUP_FORMAT,
  type Catalog,
  type Notebook,
  type NotebookBackup,
  type NotebookBackupV1,
  type NotebookBackupV2,
  type PageMeta,
  type Section,
  type StoredPage,
} from "./types";
import { legacyId, randomId } from "./page";
import { keysBetween, byPosition } from "./positions";
import { fileIdsOf } from "./catalog";

export function parseBackup(text: string): NotebookBackup | null {
  try {
    const data = JSON.parse(text);
    if (data?.format !== BACKUP_FORMAT) return null;
    if (data.version === 1 && data.index?.pages && data.pages) return data as NotebookBackupV1;
    if (data.version === 2 && Array.isArray(data.notebooks) && Array.isArray(data.pages)) return data as NotebookBackupV2;
    return null;
  } catch {
    return null;
  }
}

/** Records, drawings and images to write, as produced by a conversion or restore. */
export interface Incoming {
  notebooks: Notebook[];
  sections: Section[];
  pages: PageMeta[];
  content: Record<string, StoredPage>;
  files: Record<string, BinaryFileData>;
  /** Old page id → new page id, for carrying thumbnails over. */
  idMap: Map<string, string>;
}

/**
 * Turns a v1 backup (or the v1 data on this device) into v2 records.
 *
 * Old UUIDs map to stable new ids (`legacyId`), so:
 * - a page that already exists here is replaced in place (it keeps its notebook,
 *   section and position) — the same "replace" behaviour v1 restores had;
 * - other pages go into `target`, in their backup order. Their sections are
 *   reused when they already belong to `target`, otherwise created there.
 */
export async function convertV1(v1: Pick<NotebookBackupV1, "index" | "pages">, target: Notebook, cat: Catalog): Promise<Incoming> {
  const idMap = new Map<string, string>();
  for (const s of v1.index.sections) idMap.set(s.id, await legacyId(s.id));
  for (const p of v1.index.pages) idMap.set(p.id, await legacyId(p.id));
  const now = Date.now();

  const existingPages = new Map(cat.pages.map((p) => [p.id, p]));
  const existingSections = new Map(cat.sections.map((s) => [s.id, s]));
  const sections: Section[] = [];
  const sectionFor = new Map<string, Section>();

  // Sections in backup order, appended after target's existing sections.
  const targetSections = byPosition(cat.sections.filter((s) => s.notebookId === target.id));
  // Only sections that will receive a page not already on this device.
  const receivesNew = new Set(v1.index.pages.filter((p) => !existingPages.has(idMap.get(p.id)!)).map((p) => p.sectionId));
  const needed = v1.index.sections.filter((s) => {
    if (!receivesNew.has(s.id)) return false;
    const sid = idMap.get(s.id)!;
    const existing = existingSections.get(sid);
    if (existing?.notebookId === target.id) {
      sectionFor.set(s.id, existing);
      return false;
    }
    return true;
  });
  const sectionKeys = keysBetween(targetSections.at(-1)?.position ?? null, null, needed.length);
  needed.forEach((s, i) => {
    const sid = idMap.get(s.id)!;
    // An id already used by a section in another notebook gets a fresh one here.
    const id = existingSections.has(sid) ? randomId() : sid;
    const section: Section = {
      id,
      notebookId: target.id,
      name: s.name,
      color: s.color,
      position: sectionKeys[i],
      collapsed: s.collapsed,
      createdAt: now,
      updatedAt: now,
      dirty: true,
    };
    sections.push(section);
    sectionFor.set(s.id, section);
  });

  const pages: PageMeta[] = [];
  const content: Record<string, StoredPage> = {};
  const files: Record<string, BinaryFileData> = {};
  const bySection = new Map<string, typeof v1.index.pages>();
  for (const p of v1.index.pages) {
    const list = bySection.get(p.sectionId) ?? [];
    list.push(p);
    bySection.set(p.sectionId, list);
  }
  for (const [oldSectionId, list] of bySection) {
    const section = sectionFor.get(oldSectionId);
    const fresh = list.filter((p) => !existingPages.has(idMap.get(p.id)!));
    const tail = section ? (byPosition(cat.pages.filter((p) => p.sectionId === section.id)).at(-1)?.position ?? null) : null;
    const keys = keysBetween(tail, null, fresh.length);
    let k = 0;
    for (const p of list) {
      const id = idMap.get(p.id)!;
      const existing = existingPages.get(id);
      if (!existing && !section) continue; // new page in a section the backup doesn't list
      const base = existing ?? {
        id,
        notebookId: section!.notebookId,
        sectionId: section!.id,
        position: keys[k++],
        rev: 0,
        createdAt: p.createdAt ?? now,
      };
      pages.push({
        ...base,
        title: p.title,
        orientation: p.orientation,
        binding: p.binding,
        paper: p.paper,
        updatedAt: p.updatedAt ?? now,
        dirty: true,
      });
      const old = v1.pages[p.id];
      content[id] = { elements: old?.elements ?? [] };
      for (const f of Object.values(old?.files ?? {})) files[f.id] = f;
    }
  }
  return { notebooks: [], sections, pages, content, files, idMap };
}

/** Records from a v2 backup: same ids, so restoring again replaces rather than duplicates. */
export function fromV2(backup: NotebookBackupV2): Incoming {
  const mark = <T extends object>(r: T) => ({ ...r, dirty: true });
  return {
    notebooks: backup.notebooks.map(mark),
    sections: backup.sections.map(mark),
    pages: backup.pages.map(mark),
    content: backup.content,
    files: backup.files,
    idMap: new Map(),
  };
}

/** A v2 backup of the given notebooks. */
export async function buildBackup(
  cat: Catalog,
  notebookIds: string[],
  load: (pageId: string) => Promise<StoredPage>,
  getFiles: (ids: string[]) => Promise<Record<string, BinaryFileData>>,
): Promise<NotebookBackupV2> {
  const ids = new Set(notebookIds);
  // Sync bookkeeping belongs to this device, not to the backup.
  const strip = <T extends { dirty?: boolean; synced?: boolean; contentDirty?: boolean; conflictRev?: number }>({
    dirty: _d,
    synced: _s,
    contentDirty: _c,
    conflictRev: _r,
    ...rest
  }: T) => rest as T;
  const pages = cat.pages.filter((p) => ids.has(p.notebookId));
  const content: Record<string, StoredPage> = {};
  for (const p of pages) content[p.id] = await load(p.id);
  const files = await getFiles(Object.values(content).flatMap((c) => fileIdsOf(c.elements)));
  return {
    format: BACKUP_FORMAT,
    version: 2,
    exportedAt: Date.now(),
    notebooks: cat.notebooks.filter((n) => ids.has(n.id)).map(strip),
    sections: cat.sections.filter((s) => ids.has(s.notebookId)).map(strip),
    pages: pages.map(strip),
    content,
    files,
  };
}
