import type PocketBase from "pocketbase";
import { ClientResponseError } from "pocketbase";
import type { BinaryFileData, DataURL } from "@excalidraw/excalidraw/types";
import type { FileId } from "@excalidraw/excalidraw/element/types";
import type { Catalog, Notebook, PageMeta, Section } from "../types";
import { fileIdsOf } from "../catalog";
import { getFiles, loadStoredPage, loadSyncState, putFiles, saveSyncState, savePage, deletePageData, type SyncState } from "../storage";
import { account, client, describeError } from "./account";
import { makeLocal, mergeServer, type PendingDelete, type ServerNotebook, type ServerPage, type ServerSection } from "./merge";

export type SyncStatus =
  | { state: "off" }
  | { state: "syncing" }
  | { state: "synced"; at: number }
  | { state: "offline" }
  | { state: "error"; message: string };

/** What the engine needs from the app. */
export interface SyncHost {
  catalog(): Catalog;
  /** Applies changes that came from (or were confirmed by) the server; they aren't marked as local edits. */
  apply(fn: (cat: Catalog) => Catalog): void;
  /** Saves edits still waiting in the editor. */
  flush(): Promise<void>;
  hasUnsavedEdits(pageId: string): boolean;
  /** Drawings replaced by the server's copy. */
  contentChanged(pageIds: string[]): void;
  /** Pages removed because they're gone from the server. */
  pagesRemoved(pageIds: string[]): void;
  filesArrived(files: BinaryFileData[]): void;
  conflicts(pageIds: string[]): void;
  status(status: SyncStatus): void;
}

const COLLECTION = { notebook: "notebooks", section: "sections", page: "pages" } as const;
const PAGE_FIELDS = "id,notebook,section,title,position,orientation,binding,paper,rev,created,updated";
const PULL_EVERY = 60_000;

const statusOf = (err: unknown) => (err instanceof ClientResponseError ? err.status : -1);
/** Errors that mean the server can't be reached (as opposed to refusing one request). */
const isOffline = (err: unknown) => statusOf(err) === 0;

type Role = "owner" | "editor" | "viewer" | null;
export function roleIn(notebook: Notebook | undefined, userId: string | undefined): Role {
  if (!notebook || notebook.owner === null || !userId) return null;
  if (notebook.owner === userId) return "owner";
  if (notebook.editors.includes(userId)) return "editor";
  if (notebook.viewers.includes(userId)) return "viewer";
  return null;
}

/**
 * Keeps this device's notebooks in step with the server: pulls everything's
 * metadata and any newer drawings, then pushes local changes (deletions,
 * notebooks, sections, then images before the pages that use them).
 * Only notebooks with an owner (uploaded to the account) take part.
 */
export class SyncEngine {
  private running: Promise<void> | null = null;
  private again = false;
  private timer = 0;
  private stopFns: (() => void)[] = [];
  private state: SyncState | null = null;
  /** Pages whose images weren't on the server yet: pageId → notebookId. */
  private missingFiles = new Map<string, string>();
  private lastStatus: SyncStatus = { state: "off" };

  constructor(private host: SyncHost) {}

  get status() {
    return this.lastStatus;
  }

  private setStatus(s: SyncStatus) {
    this.lastStatus = s;
    this.host.status(s);
  }

  private async syncState() {
    return (this.state ??= await loadSyncState());
  }

  private async saveState() {
    if (this.state) await saveSyncState(this.state);
  }

  // ---------- lifecycle ----------

  /** Starts syncing for the signed-in account (call after signing in, or on startup). */
  async start() {
    this.stop();
    const pb = client();
    const me = account();
    if (!pb || !me) return this.setStatus({ state: "off" });

    // Notebooks synced for a different account stay on this device, unsynced.
    const state = await this.syncState();
    if (state.userId && state.userId !== me.id) {
      const theirs = new Set(this.host.catalog().notebooks.filter((n) => n.owner !== null).map((n) => n.id));
      if (theirs.size) this.host.apply((cat) => makeLocal(cat, theirs));
      state.deletes = [];
    }
    state.userId = me.id;
    await this.saveState();

    for (const c of Object.values(COLLECTION)) {
      pb.collection(c)
        .subscribe("*", () => this.schedule(800))
        .then((unsub) => this.stopFns.push(() => void unsub().catch(() => {})))
        .catch(() => {});
    }
    const soon = () => this.schedule(0);
    const onVisible = () => document.visibilityState === "visible" && soon();
    window.addEventListener("online", soon);
    window.addEventListener("focus", soon);
    document.addEventListener("visibilitychange", onVisible);
    const interval = window.setInterval(soon, PULL_EVERY);
    this.stopFns.push(() => {
      window.removeEventListener("online", soon);
      window.removeEventListener("focus", soon);
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(interval);
    });
    this.schedule(0);
  }

  stop() {
    clearTimeout(this.timer);
    this.stopFns.forEach((f) => f());
    this.stopFns = [];
    this.setStatus({ state: "off" });
  }

  /** Syncs after a short pause (local edits call this; repeated calls are merged). */
  schedule(delay = 2000) {
    if (!client()) return;
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.sync(), delay);
  }

  /** Syncs now; resolves when this round (and any requested meanwhile) is done. */
  sync(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.run().finally(() => {
      this.running = null;
      if (this.again) {
        this.again = false;
        void this.sync();
      }
    });
    return this.running;
  }

  /** Records that local deletions must also happen on the server. */
  async deleted(items: PendingDelete[]) {
    if (!items.length) return;
    const state = await this.syncState();
    const known = new Set(state.deletes.map((d) => d.id));
    state.deletes.push(...items.filter((d) => !known.has(d.id)));
    await this.saveState();
    this.schedule();
  }

  private async run() {
    const pb = client();
    const me = account();
    if (!pb || !me) return this.setStatus({ state: "off" });
    this.setStatus({ state: "syncing" });
    try {
      await this.host.flush();
      await this.pull(pb);
      await this.push(pb, me.id);
      this.setStatus({ state: "synced", at: Date.now() });
    } catch (err) {
      console.warn("Sync failed", err);
      if (isOffline(err) || !navigator.onLine) this.setStatus({ state: "offline" });
      else if (statusOf(err) === 401) this.setStatus({ state: "error", message: "Your session has expired. Sign in again." });
      else this.setStatus({ state: "error", message: describeError(err, "Sync failed.") });
    }
  }

  // ---------- pull ----------

  private async pull(pb: PocketBase) {
    const [notebooks, sections, pages] = await Promise.all([
      pb.collection("notebooks").getFullList<ServerNotebook>({ batch: 500 }),
      pb.collection("sections").getFullList<ServerSection>({ batch: 500 }),
      pb.collection("pages").getFullList<ServerPage>({ batch: 500, fields: PAGE_FIELDS }),
    ]);
    const state = await this.syncState();
    let result!: ReturnType<typeof mergeServer>;
    this.host.apply((cat) => (result = mergeServer(cat, { notebooks, sections, pages }, state.deletes)).cat);

    if (result.removed.length) {
      await Promise.all(result.removed.map(deletePageData));
      this.host.pagesRemoved(result.removed);
    }
    if (result.conflicts.length) this.host.conflicts(result.conflicts);

    const changed: string[] = [];
    for (const { id } of result.fetch) if (await this.fetchPage(pb, id)) changed.push(id);
    if (changed.length) this.host.contentChanged(changed);

    for (const [pageId, notebookId] of [...this.missingFiles]) {
      const meta = this.host.catalog().pages.find((p) => p.id === pageId);
      if (!meta) this.missingFiles.delete(pageId);
      else await this.downloadFiles(pb, pageId, notebookId, (await loadStoredPage(pageId)).elements);
    }
  }

  /** Downloads a page's drawing (unless it changed here meanwhile). Returns whether it was replaced. */
  private async fetchPage(pb: PocketBase, id: string, force = false): Promise<boolean> {
    const rec = await pb.collection("pages").getOne<{ id: string; rev: number; notebook: string; elements: unknown[] | null }>(id, {
      fields: "id,rev,notebook,elements",
    });
    const meta = this.host.catalog().pages.find((p) => p.id === id);
    if (!meta) return false;
    if (!force && (meta.contentDirty || this.host.hasUnsavedEdits(id))) {
      if (rec.rev > meta.rev && meta.conflictRev !== rec.rev) {
        this.updatePage(id, (p) => ({ ...p, conflictRev: rec.rev, contentDirty: true }));
        this.host.conflicts([id]);
      }
      return false;
    }
    const elements = (rec.elements ?? []) as unknown as Parameters<typeof fileIdsOf>[0];
    await savePage(id, { elements, files: {} });
    this.updatePage(id, (p) => {
      const { conflictRev: _c, ...rest } = p;
      return { ...rest, rev: rec.rev, contentDirty: false };
    });
    await this.downloadFiles(pb, id, rec.notebook, elements);
    return true;
  }

  private async downloadFiles(pb: PocketBase, pageId: string, notebookId: string, elements: Parameters<typeof fileIdsOf>[0]) {
    const ids = fileIdsOf(elements);
    const have = await getFiles(ids);
    const missing = ids.filter((f) => !have[f]);
    if (!missing.length) {
      this.missingFiles.delete(pageId);
      return;
    }
    const params: Record<string, string> = { nb: notebookId };
    missing.forEach((f, i) => (params[`f${i}`] = f));
    const records = await pb.collection("files").getFullList<{ id: string; collectionId: string; fileId: string; mimeType: string; file: string }>({
      filter: pb.filter(`notebook = {:nb} && (${missing.map((_, i) => `fileId = {:f${i}}`).join(" || ")})`, params),
    });
    const got: BinaryFileData[] = [];
    if (records.length) {
      const token = await pb.files.getToken();
      for (const r of records) {
        const res = await fetch(pb.files.getURL(r, r.file, { token }));
        if (!res.ok) continue;
        const now = Date.now();
        got.push({
          id: r.fileId as FileId,
          mimeType: r.mimeType as BinaryFileData["mimeType"],
          dataURL: (await blobToDataUrl(await res.blob())) as DataURL,
          created: now,
          lastRetrieved: now,
        });
      }
      await putFiles(got);
      this.host.filesArrived(got);
    }
    if (got.length < missing.length) this.missingFiles.set(pageId, notebookId);
    else this.missingFiles.delete(pageId);
  }

  // ---------- push ----------

  private async push(pb: PocketBase, me: string) {
    const state = await this.syncState();
    for (const d of [...state.deletes]) {
      try {
        await pb.collection(COLLECTION[d.kind]).delete(d.id);
      } catch (err) {
        if (isOffline(err)) throw err;
        // 404: already gone (deleting a notebook deletes its sections and pages); 403: not ours to delete.
      }
      state.deletes = state.deletes.filter((x) => x.id !== d.id);
      await this.saveState();
    }

    const cat = this.host.catalog();
    const nbById = new Map(cat.notebooks.map((n) => [n.id, n]));
    const role = (notebookId: string) => roleIn(nbById.get(notebookId), me);
    const syncedNb = (notebookId: string) => (nbById.get(notebookId)?.owner ?? null) !== null;

    /** Runs one request; failures other than being offline are logged and skipped (retried next time). */
    const attempt = async (what: string, fn: () => Promise<void>) => {
      try {
        await fn();
      } catch (err) {
        if (isOffline(err) || statusOf(err) === 401) throw err;
        console.warn(`Sync: ${what} failed`, err);
      }
    };

    // Notebooks
    for (const n of cat.notebooks) {
      if (!n.dirty || n.owner === null) continue;
      const r = role(n.id);
      if (r !== "owner" && r !== "editor") {
        this.confirm("notebook", n.id, n.updatedAt, {});
        continue;
      }
      const body = { title: n.title, color: n.color, position: n.position, defaults: n.defaults };
      await attempt(`notebook ${n.id}`, async () => {
        if (n.synced) await pb.collection("notebooks").update(n.id, body);
        else if (n.owner === me) await pb.collection("notebooks").create({ id: n.id, owner: me, ...body });
        else return;
        this.confirm("notebook", n.id, n.updatedAt, { synced: true });
      });
    }

    // Sections
    for (const s of cat.sections) {
      if (!s.dirty) continue;
      if (!syncedNb(s.notebookId)) {
        if (s.synced) await attempt(`section ${s.id}`, () => this.unsync(pb, "section", s));
        continue;
      }
      if (role(s.notebookId) === "viewer" || role(s.notebookId) === null) {
        this.confirm("section", s.id, s.updatedAt, {});
        continue;
      }
      const body = { notebook: s.notebookId, name: s.name, color: s.color, position: s.position };
      await attempt(`section ${s.id}`, async () => {
        if (s.synced) await pb.collection("sections").update(s.id, body);
        else await pb.collection("sections").create({ id: s.id, ...body });
        this.confirm("section", s.id, s.updatedAt, { synced: true });
      });
    }

    // Pages, with their images first
    const serverFiles = new Map<string, Set<string>>();
    const conflicts: string[] = [];
    for (const p of cat.pages) {
      if (!p.dirty && !p.contentDirty) continue;
      if (!syncedNb(p.notebookId)) {
        if (p.synced) await attempt(`page ${p.id}`, () => this.unsync(pb, "page", p));
        continue;
      }
      if (p.conflictRev !== undefined) continue;
      const r = role(p.notebookId);
      if (r !== "owner" && r !== "editor") {
        // Can't change it: forget local changes and take the server's copy next time.
        this.updatePage(p.id, (x) => ({ ...x, dirty: false, contentDirty: false, rev: 0 }));
        continue;
      }
      const body = {
        notebook: p.notebookId,
        section: p.sectionId,
        title: p.title,
        position: p.position,
        orientation: p.orientation,
        binding: p.binding,
        paper: p.paper,
      };
      await attempt(`page ${p.id}`, async () => {
        const { elements } = await loadStoredPage(p.id);
        await this.uploadFiles(pb, p.notebookId, elements, serverFiles);
        let rec: { rev: number };
        if (!p.synced) {
          rec = await pb.collection("pages").create({ id: p.id, ...body, elements }, { fields: "rev" });
        } else if (p.contentDirty) {
          try {
            rec = await pb.collection("pages").update(p.id, { ...body, elements, rev: p.rev + 1 }, { fields: "rev" });
          } catch (err) {
            if (statusOf(err) !== 409) throw err;
            const current = await pb.collection("pages").getOne<{ rev: number }>(p.id, { fields: "rev" });
            this.updatePage(p.id, (x) => ({ ...x, conflictRev: current.rev }));
            conflicts.push(p.id);
            return;
          }
        } else {
          rec = await pb.collection("pages").update(p.id, body, { fields: "rev" });
          this.confirm("page", p.id, p.updatedAt, { synced: true });
          return;
        }
        this.updatePage(p.id, (x) => ({
          ...x,
          synced: true,
          rev: rec.rev,
          dirty: x.updatedAt === p.updatedAt ? false : x.dirty,
          contentDirty: x.updatedAt === p.updatedAt ? false : x.contentDirty,
        }));
      });
    }
    if (conflicts.length) this.host.conflicts(conflicts);
  }

  /** Uploads the images a drawing uses that its notebook doesn't have on the server yet. */
  private async uploadFiles(pb: PocketBase, notebookId: string, elements: Parameters<typeof fileIdsOf>[0], cache: Map<string, Set<string>>) {
    const ids = fileIdsOf(elements);
    if (!ids.length) return;
    let have = cache.get(notebookId);
    if (!have) {
      const records = await pb.collection("files").getFullList<{ fileId: string }>({
        filter: pb.filter("notebook = {:nb}", { nb: notebookId }),
        fields: "fileId",
      });
      have = new Set(records.map((r) => r.fileId));
      cache.set(notebookId, have);
    }
    const need = ids.filter((id) => !have.has(id));
    if (!need.length) return;
    const files = await getFiles(need);
    for (const f of Object.values(files)) {
      const form = new FormData();
      form.set("notebook", notebookId);
      form.set("fileId", f.id);
      form.set("mimeType", f.mimeType);
      form.set("file", dataUrlToBlob(f.dataURL), `${f.id}.${f.mimeType.split("/")[1]?.replace("svg+xml", "svg") ?? "bin"}`);
      try {
        await pb.collection("files").create(form, { fields: "id" });
      } catch (err) {
        if (isOffline(err)) throw err;
        if (statusOf(err) !== 409) console.warn(`Sync: image ${f.id} wasn't accepted`, err);
      }
      have.add(f.id);
    }
  }

  /** A synced record moved into a notebook on this device only: remove the server copy. */
  private async unsync(pb: PocketBase, kind: "section" | "page", r: Section | PageMeta) {
    try {
      await pb.collection(COLLECTION[kind]).delete(r.id);
    } catch (err) {
      if (statusOf(err) !== 404) throw err;
    }
    if (kind === "page") this.updatePage(r.id, (x) => ({ ...x, synced: false, rev: 0 }));
    else this.confirm("section", r.id, r.updatedAt, { synced: false });
  }

  // ---------- conflicts ----------

  /** Keep this device's drawing: it replaces the other device's on the next push. */
  keepMine(pageId: string) {
    this.updatePage(pageId, (p) => {
      const { conflictRev, ...rest } = p;
      return { ...rest, rev: conflictRev ?? p.rev, contentDirty: true, dirty: true };
    });
    this.schedule(0);
  }

  /** Replace this device's drawing with the server's. */
  async takeTheirs(pageId: string) {
    const pb = client();
    if (!pb) return;
    if (await this.fetchPage(pb, pageId, true)) this.host.contentChanged([pageId]);
  }

  // ---------- helpers ----------

  private updatePage(id: string, fn: (p: PageMeta) => PageMeta) {
    this.host.apply((cat) => ({ ...cat, pages: cat.pages.map((p) => (p.id === id ? fn(p) : p)) }));
  }

  /** Marks a pushed record clean, unless it changed again while being pushed. */
  private confirm(kind: "notebook" | "section" | "page", id: string, seenUpdatedAt: number, patch: Partial<Notebook & Section & PageMeta>) {
    const fix = <T extends { id: string; updatedAt: number; dirty?: boolean }>(r: T): T =>
      r.id === id ? { ...r, ...patch, dirty: r.updatedAt === seenUpdatedAt ? false : r.dirty } : r;
    this.host.apply((cat) => ({
      notebooks: kind === "notebook" ? cat.notebooks.map(fix) : cat.notebooks,
      sections: kind === "section" ? cat.sections.map(fix) : cat.sections,
      pages: kind === "page" ? cat.pages.map(fix) : cat.pages,
    }));
  }
}

function dataUrlToBlob(dataUrl: string): Blob {
  const [head, data] = dataUrl.split(",", 2);
  const mime = /data:([^;]+)/.exec(head)?.[1] ?? "application/octet-stream";
  if (!head.includes(";base64")) return new Blob([decodeURIComponent(data)], { type: mime });
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
