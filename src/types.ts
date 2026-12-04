import type { BinaryFileData, BinaryFiles } from "@excalidraw/excalidraw/types";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";

export type Orientation = "portrait" | "landscape";
export type Binding = "left" | "right" | "none";
export type Paper = "blank" | "dots" | "lines" | "grid";

export interface PageDefaults {
  orientation: Orientation;
  /** Which edge the discs go on — shown as a margin guide, not exported. */
  binding: Binding;
  /** On-screen ruling to match your paper — not exported. */
  paper: Paper;
}

/**
 * Fields every synced record carries. Ids are 15 characters of [a-z0-9], the
 * form PocketBase accepts, so the same id is used locally and on the server.
 */
export interface RecordBase {
  id: string;
  createdAt: number;
  updatedAt: number;
  /** Changed on this device since it was last synced. */
  dirty?: boolean;
  /** Exists on the sync server, as far as this device knows. */
  synced?: boolean;
}

export interface Notebook extends RecordBase {
  title: string;
  color: string;
  /** Fractional-index key: notebooks sort by plain string comparison of this. */
  position: string;
  /** Settings new pages start with. */
  defaults: PageDefaults;
  /** Account user id once uploaded to a server; null while it lives on this device only. */
  owner: string | null;
  editors: string[];
  viewers: string[];
}

export interface Section extends RecordBase {
  notebookId: string;
  name: string;
  color: string;
  position: string;
  /** Per device, never synced. */
  collapsed?: boolean;
}

export interface PageMeta extends RecordBase, PageDefaults {
  notebookId: string;
  sectionId: string;
  position: string;
  title: string;
  /** Server revision this device's copy is based on (0 = never synced). */
  rev: number;
  /** The drawing changed on this device since it was last synced. */
  contentDirty?: boolean;
  /** Another device saved this server revision over the one this device's changes are based on. */
  conflictRev?: number;
}

/** Every notebook, section and page known on this device (metadata only). */
export interface Catalog {
  notebooks: Notebook[];
  sections: Section[];
  pages: PageMeta[];
}

/** One notebook, with its sections and pages in reading order. */
export interface NotebookView {
  notebook: Notebook;
  sections: Section[];
  pages: PageMeta[];
}

/** A page's drawing as stored. Images live in the shared file store, by fileId. */
export interface StoredPage {
  elements: readonly ExcalidrawElement[];
}

/** A page's drawing with the images it uses, ready for Excalidraw or export. */
export interface PageContent {
  elements: readonly ExcalidrawElement[];
  files: BinaryFiles;
}

export const BACKUP_FORMAT = "a5excalidraw-notebook";

/** Backups from before notebooks existed (still produced by older tools). */
export interface NotebookBackupV1 {
  format: typeof BACKUP_FORMAT;
  version: 1;
  exportedAt: number;
  index: {
    version: 1;
    sections: { id: string; name: string; color: string; collapsed?: boolean }[];
    pages: (PageDefaults & { id: string; title: string; sectionId: string; createdAt: number; updatedAt: number })[];
    lastPageId?: string;
  };
  pages: Record<string, PageContent>;
}

export interface NotebookBackupV2 {
  format: typeof BACKUP_FORMAT;
  version: 2;
  exportedAt: number;
  notebooks: Notebook[];
  sections: Section[];
  pages: PageMeta[];
  content: Record<string, StoredPage>;
  /** Each image once, keyed by fileId, however many pages use it. */
  files: Record<string, BinaryFileData>;
}

export type NotebookBackup = NotebookBackupV1 | NotebookBackupV2;
