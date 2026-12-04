import { createStore, del, delMany, get, getMany, keys, set, setMany } from "idb-keyval";
import type { BinaryFileData, BinaryFiles } from "@excalidraw/excalidraw/types";
import type { Catalog, Notebook, PageContent, PageMeta, Section, StoredPage } from "./types";
import { fileIdsOf, type CatalogChanges, type Kind } from "./catalog";

/**
 * Everything lives in one IndexedDB object store, one key per record:
 *
 *   nb:<id>     Notebook          sec:<id>   Section
 *   pm:<id>     PageMeta          pc:<id>    StoredPage (the drawing)
 *   file:<id>   BinaryFileData (images, by Excalidraw fileId, shared by all pages)
 *   thumb:<id>  page thumbnail    meta:*     schema version, last open page, …
 *
 * Keys from before notebooks (`index`, `page:<id>`) are migrated by migrate.ts.
 */
export const store = createStore("a5excalidraw", "notebook");

const PREFIX: Record<Kind, string> = { notebook: "nb:", section: "sec:", page: "pm:" };
const contentKey = (id: string) => `pc:${id}`;
const fileKey = (id: string) => `file:${id}`;
const thumbKey = (id: string) => `thumb:${id}`;

export const SCHEMA_KEY = "meta:schema";
export const SCHEMA_VERSION = 2;
const LAST_KEY = "meta:last";

export async function allKeys() {
  return (await keys(store)).map(String);
}

export async function loadCatalog(): Promise<Catalog> {
  const all = await allKeys();
  const load = async <T,>(prefix: string) => {
    const ks = all.filter((k) => k.startsWith(prefix));
    return (await getMany<T | undefined>(ks, store)).filter((r): r is T => !!r);
  };
  const [notebooks, sections, pages] = await Promise.all([
    load<Notebook>(PREFIX.notebook),
    load<Section>(PREFIX.section),
    load<PageMeta>(PREFIX.page),
  ]);
  return { notebooks, sections, pages };
}

export async function saveChanges(changes: CatalogChanges) {
  if (changes.put.length) await setMany(changes.put.map(({ kind, record }) => [PREFIX[kind] + record.id, record]), store);
  if (changes.del.length) await delMany(changes.del.map(({ kind, id }) => PREFIX[kind] + id), store);
}

/** Writes whole records as given (migration and restore). */
export async function putRecords(cat: Partial<Catalog>) {
  const entries: [string, unknown][] = [
    ...(cat.notebooks ?? []).map((r) => [PREFIX.notebook + r.id, r] as [string, unknown]),
    ...(cat.sections ?? []).map((r) => [PREFIX.section + r.id, r] as [string, unknown]),
    ...(cat.pages ?? []).map((r) => [PREFIX.page + r.id, r] as [string, unknown]),
  ];
  if (entries.length) await setMany(entries, store);
}

// ---------- files ----------

/** fileIds known to be in the store, so unchanged images aren't rewritten on every save. */
const knownFiles = new Set<string>();

export async function getFiles(ids: string[]): Promise<BinaryFiles> {
  const unique = [...new Set(ids)];
  const values = await getMany<BinaryFileData | undefined>(unique.map(fileKey), store);
  const out: BinaryFiles = {};
  unique.forEach((id, i) => {
    const file = values[i];
    if (file) {
      out[id] = file;
      knownFiles.add(id);
    }
  });
  return out;
}

/** Stores images that aren't stored yet. Files never change once written. */
export async function putFiles(files: BinaryFileData[]) {
  const fresh = files.filter((f) => !knownFiles.has(f.id));
  if (!fresh.length) return;
  const existing = await getMany(fresh.map((f) => fileKey(f.id)), store);
  const missing = fresh.filter((_, i) => !existing[i]);
  if (missing.length) await setMany(missing.map((f) => [fileKey(f.id), f]), store);
  fresh.forEach((f) => knownFiles.add(f.id));
}

// ---------- pages ----------

export const emptyContent = (): PageContent => ({ elements: [], files: {} });

export async function loadStoredPage(id: string): Promise<StoredPage> {
  return (await get<StoredPage>(contentKey(id), store)) ?? { elements: [] };
}

/** A page's drawing together with the images it uses. */
export async function loadPage(id: string): Promise<PageContent> {
  const page = await loadStoredPage(id);
  return { elements: page.elements, files: await getFiles(fileIdsOf(page.elements)) };
}

export async function savePage(id: string, content: PageContent) {
  await putFiles(Object.values(content.files));
  await set(contentKey(id), { elements: content.elements } satisfies StoredPage, store);
}

/** Removes a page's drawing and thumbnail. Images stay: other pages may use them. */
export async function deletePageData(id: string) {
  await Promise.all([del(contentKey(id), store), del(thumbKey(id), store)]);
}

// ---------- thumbnails ----------

export const saveThumb = (id: string, dataUrl: string) => set(thumbKey(id), dataUrl, store);

export async function loadThumbs(ids: string[]): Promise<Record<string, string>> {
  const values = await getMany<string | undefined>(ids.map(thumbKey), store);
  const out: Record<string, string> = {};
  ids.forEach((id, i) => {
    if (values[i]) out[id] = values[i]!;
  });
  return out;
}

// ---------- where you left off ----------

export interface LastOpen {
  notebookId?: string;
  /** Last page open in each notebook. */
  pages: Record<string, string>;
}

export const loadLastOpen = async (): Promise<LastOpen> => (await get<LastOpen>(LAST_KEY, store)) ?? { pages: {} };
export const saveLastOpen = (last: LastOpen) => set(LAST_KEY, last, store);

/** Ask the browser not to evict our data (matters most on iOS/Safari). */
export async function requestPersistentStorage() {
  try {
    if (navigator.storage?.persisted && !(await navigator.storage.persisted())) {
      await navigator.storage.persist();
    }
  } catch {
    /* not supported */
  }
}

// ---------- sync bookkeeping ----------

export interface SyncState {
  /** Records deleted here that the server still has. */
  deletes: { kind: "notebook" | "section" | "page"; id: string }[];
  /** The account this device's synced notebooks belong to. */
  userId?: string;
}

const SYNC_KEY = "meta:sync";
export const loadSyncState = async (): Promise<SyncState> => (await get<SyncState>(SYNC_KEY, store)) ?? { deletes: [] };
export const saveSyncState = (state: SyncState) => set(SYNC_KEY, state, store);
