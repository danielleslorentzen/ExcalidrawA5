import { del, delMany, get, getMany, set, setMany } from "idb-keyval";
import type { Catalog, NotebookBackupV1, PageContent } from "./types";
import { convertV1, type Incoming } from "./backup";
import { insertPages, newNotebook, newPageMeta, newSection } from "./catalog";
import {
  SCHEMA_KEY,
  SCHEMA_VERSION,
  allKeys,
  loadCatalog,
  putFiles,
  putRecords,
  saveLastOpen,
  store,
} from "./storage";

const V1_BACKUP_KEY = "meta:v1-backup";
const MIGRATED_AT_KEY = "meta:migrated-at";
/** The safety copy of v1 data is kept this long after migrating. */
const KEEP_V1_BACKUP_MS = 30 * 24 * 60 * 60 * 1000;

/** Writes the drawings and images of converted or restored pages (records are saved separately). */
export async function writeIncoming(incoming: Pick<Incoming, "content" | "files">) {
  await putFiles(Object.values(incoming.files));
  await setMany(
    Object.entries(incoming.content).map(([id, page]) => [`pc:${id}`, { elements: page.elements }]),
    store,
  );
}

/**
 * Opens local storage: migrates v1 data once, cleans up after it, and makes
 * sure there's at least one notebook with a page. Returns the catalog.
 */
let opening: Promise<Catalog> | null = null;
export const openStorage = () => (opening ??= openOnce());

async function openOnce(): Promise<Catalog> {
  const schema = await get<number>(SCHEMA_KEY, store);
  if (schema !== SCHEMA_VERSION) await migrateV1();
  else await cleanUpV1();

  let cat = await loadCatalog();
  if (!cat.notebooks.length) {
    const notebook = newNotebook(cat, "My notebook");
    cat = { ...cat, notebooks: [notebook] };
    const section = newSection(cat, notebook.id, "Notes", notebook.color);
    cat = { ...cat, sections: [section] };
    cat = insertPages(cat, section, [newPageMeta(section, notebook.defaults)]);
    await putRecords(cat);
    await saveLastOpen({ notebookId: notebook.id, pages: { [notebook.id]: cat.pages[0].id } });
  }
  return cat;
}

/** v1 (one notebook: `index` + `page:<uuid>` keys) → v2 records. */
async function migrateV1() {
  const index = await get<NotebookBackupV1["index"]>("index", store);
  if (index?.pages?.length) {
    const pageKeys = index.pages.map((p) => `page:${p.id}`);
    const contents = await getMany<PageContent | undefined>(pageKeys, store);
    const pages: Record<string, PageContent> = {};
    index.pages.forEach((p, i) => (pages[p.id] = contents[i] ?? { elements: [], files: {} }));

    // Safety copy of everything as it was, in v1 backup form.
    const v1: NotebookBackupV1 = { format: "a5excalidraw-notebook", version: 1, exportedAt: Date.now(), index, pages };
    await set(V1_BACKUP_KEY, v1, store);

    const empty: Catalog = { notebooks: [], sections: [], pages: [] };
    const notebook = newNotebook(empty, "My notebook");
    const incoming = await convertV1(v1, notebook, { ...empty, notebooks: [notebook] });
    await writeIncoming(incoming);
    await putRecords({ ...incoming, notebooks: [notebook] });

    // Thumbnails move to the new page ids.
    const oldThumbs = await getMany<string | undefined>(index.pages.map((p) => `thumb:${p.id}`), store);
    const thumbs: [string, string][] = [];
    index.pages.forEach((p, i) => {
      const newId = incoming.idMap.get(p.id);
      if (oldThumbs[i] && newId) thumbs.push([`thumb:${newId}`, oldThumbs[i]!]);
    });
    if (thumbs.length) await setMany(thumbs, store);

    const lastPage = index.lastPageId ? incoming.idMap.get(index.lastPageId) : undefined;
    await saveLastOpen({ notebookId: notebook.id, pages: lastPage ? { [notebook.id]: lastPage } : {} });
    await set(MIGRATED_AT_KEY, Date.now(), store);
  }
  await set(SCHEMA_KEY, SCHEMA_VERSION, store);
}

/**
 * The start after a migration removes the old v1 keys (the safety copy stays
 * for 30 days, then goes too).
 */
async function cleanUpV1() {
  const keys = await allKeys();
  const old = keys.filter((k) => k === "index" || k.startsWith("page:") || (k.startsWith("thumb:") && !/^thumb:[a-z0-9]{15}$/.test(k)));
  if (old.length) await delMany(old, store);
  const migratedAt = await get<number>(MIGRATED_AT_KEY, store);
  if (migratedAt && Date.now() - migratedAt > KEEP_V1_BACKUP_MS) {
    await del(V1_BACKUP_KEY, store);
    await del(MIGRATED_AT_KEY, store);
  }
}

/** The v1 safety copy, if it's still kept (for "Restore pre-upgrade notebook"). */
export const loadV1SafetyCopy = () => get<NotebookBackupV1>(V1_BACKUP_KEY, store);
