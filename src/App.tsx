import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CaptureUpdateAction,
  Excalidraw,
  Footer,
  MainMenu,
  Sidebar,
  getCommonBounds,
  getSceneVersion,
  loadFromBlob,
  newElementWith,
  restoreElements,
  serializeAsJSON,
} from "@excalidraw/excalidraw";
import type {
  AppState,
  BinaryFiles,
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState,
} from "@excalidraw/excalidraw/types";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { onLaunchFiles, takeSharedFiles } from "./incoming";
import type { Catalog, Notebook, PageContent, PageMeta, Section } from "./types";
import {
  deletePageData,
  getFiles,
  loadLastOpen,
  loadPage,
  loadStoredPage,
  loadThumbs,
  requestPersistentStorage,
  saveChanges,
  saveLastOpen,
  savePage,
  saveThumb,
  type LastOpen,
} from "./storage";
import {
  SECTION_COLORS,
  diffCatalog,
  ensurePage,
  insertPages,
  mergeRecords,
  newNotebook,
  newPageMeta,
  newSection,
  pagesInSection,
  removeNotebook,
  sortedNotebooks,
  viewOf,
  withLocalSyncState,
  type CatalogChanges,
} from "./catalog";
import { between, byPosition, reposition } from "./positions";
import { buildBackup, convertV1, fromV2, parseBackup, type Incoming } from "./backup";
import { openStorage, writeIncoming } from "./migrate";
import { ChoiceDialog, useChoice } from "./Dialog";
import { account as currentAccount, refresh as refreshAccount, signIn, signOut, type Account } from "./sync/account";
import { SyncEngine, roleIn, type SyncHost, type SyncStatus } from "./sync/engine";
import type { PendingDelete } from "./sync/merge";
import { AccountDialog, ShareDialog } from "./sync/SyncDialogs";
import { buildPdf, buildPng, deliverFile, renderThumbnail } from "./exporting";
import { contentFromScan, filesToScans, orientationFor, scanToElement } from "./scans";
import { MM, RULING_MM, pageLabel, pageSize } from "./page";
import { PageBackdrop } from "./PageBackdrop";
import { TextRulingTracker } from "./textRuling";
import STROKE_PRESETS from "./strokeWidths.json";
import {
  FocusBar,
  PhoneBottomBarSlot,
  canToggleFullscreen,
  isTouchDevice,
  setFullscreen,
  useFullscreen,
  type FitMode,
} from "./screen";
import { NotebookSwitcher, PagesPanel, type Layout, type PanelActions } from "./PagesPanel";
import {
  CheckboxOffIcon,
  CheckboxOnIcon,
  ChevronLeft,
  ChevronRight,
  CloudIcon,
  DownloadIcon,
  FileIcon,
  FocusIcon,
  FullscreenIcon,
  ImageIcon,
  MenuIcon,
  PagesIcon,
  PdfIcon,
  PlusIcon,
  ScanIcon,
  SectionIcon,
  UploadIcon,
} from "./icons";

const SIDEBAR = "pages";
const PREFS_KEY = "a5x-prefs";
const DOCKED_KEY = "a5x-sidebar-docked";
const PRINT_RULING_KEY = "a5x-print-ruling";
const FIT_MODE_KEY = "a5x-fit-mode";
const SNAP_TEXT_KEY = "a5x-snap-text";
/** Typed text wraps this far from the right edge of the page... */
const WRAP_MARGIN_MM = 6;
/** ...unless it starts closer than this to that margin. */
const WRAP_MIN_MM = 25;
const SAVE_DELAY = 400;
const THUMB_DELAY = 1500;

/** Tool settings remembered between sessions. */
const PREF_KEYS = [
  "theme",
  "penMode",
  "currentItemStrokeColor",
  "currentItemBackgroundColor",
  "currentItemFillStyle",
  "currentItemStrokeWidth",
  "currentItemStrokeStyle",
  "currentItemRoughness",
  "currentItemOpacity",
  "currentItemFontFamily",
  "currentItemFontSize",
  "currentItemTextAlign",
  "currentItemRoundness",
  "currentItemArrowType",
] as const satisfies readonly (keyof AppState)[];

const readJSON = <T,>(key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
};
const writeJSON = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable */
  }
};

/** Only keep live elements and the image files they actually reference. */
function toContent(elements: readonly ExcalidrawElement[], files: BinaryFiles): PageContent {
  const live = elements.filter((el) => !el.isDeleted);
  const used: BinaryFiles = {};
  for (const el of live) {
    if (el.type === "image" && el.fileId && files[el.fileId]) used[el.fileId] = files[el.fileId];
  }
  return { elements: live, files: used };
}

function recordOf(cat: Catalog, kind: CatalogChanges["del"][number]["kind"], id: string) {
  const list: { id: string; synced?: boolean }[] = kind === "notebook" ? cat.notebooks : kind === "section" ? cat.sections : cat.pages;
  return list.find((r) => r.id === id);
}

/**
 * The notebook a change would alter that's shared with you to view only, if any.
 * Folding a section is allowed (it's per device), and so is giving an empty
 * notebook its first page.
 */
function viewOnlyNotebook(prev: Catalog, changes: CatalogChanges, me: string | undefined): Notebook | null {
  if (!me) return null;
  const nb = (id: string) => prev.notebooks.find((n) => n.id === id);
  const viewOnly = (id: string | undefined) => (id && roleIn(nb(id), me) === "viewer" ? nb(id)! : null);
  const notebookIdOf = (kind: string, r: { id: string; notebookId?: string } | undefined) => (kind === "notebook" ? r?.id : r?.notebookId);
  const ignore = (r: object) => JSON.stringify({ ...r, collapsed: 0, updatedAt: 0, dirty: 0 });
  for (const { kind, record } of changes.put) {
    const before = recordOf(prev, kind, record.id) as (typeof record & { notebookId?: string }) | undefined;
    const locked = viewOnly(notebookIdOf(kind, record as { id: string; notebookId?: string })) ?? viewOnly(notebookIdOf(kind, before));
    if (!locked) continue;
    if (before ? ignore(before) === ignore(record) : !prev.pages.some((p) => p.notebookId === locked.id)) continue;
    return locked;
  }
  for (const { kind, id } of changes.del) {
    const locked = viewOnly(notebookIdOf(kind, recordOf(prev, kind, id) as { id: string; notebookId?: string } | undefined));
    if (locked) return locked;
  }
  return null;
}

function saveKey(elements: readonly ExcalidrawElement[], files: BinaryFiles) {
  let present = 0;
  for (const el of elements) if (el.type === "image" && !el.isDeleted && el.fileId && files[el.fileId]) present++;
  return `${getSceneVersion(elements)}:${present}`;
}

const isMobileWidth = () => window.innerWidth < 730;

export default function App() {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [notebookId, setNotebookId] = useState("");
  const [currentPageId, setCurrentPageId] = useState<string>("");
  const [choice, choose] = useChoice();
  const [syncAccount, setSyncAccount] = useState<Account | null>(() => currentAccount());
  const [syncStatus, setSyncStatus] = useState<SyncStatus>({ state: "off" });
  const [syncDialog, setSyncDialog] = useState<{ kind: "account" } | { kind: "share"; notebookId: string } | null>(null);
  const [conflictIds, setConflictIds] = useState<string[]>([]);
  const [initialData, setInitialData] = useState<ExcalidrawInitialDataState | null>(null);
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [theme, setTheme] = useState<"light" | "dark">(() => readJSON(PREFS_KEY, {} as { theme?: "light" | "dark" }).theme ?? "light");
  const [docked, setDocked] = useState<boolean>(() => readJSON(DOCKED_KEY, false));
  const [printRuling, setPrintRuling] = useState<boolean>(() => readJSON(PRINT_RULING_KEY, false));
  const [focus, setFocus] = useState(false);
  const [fitMode, setFitMode] = useState<FitMode>(() => readJSON(FIT_MODE_KEY, "page"));
  const [activeTool, setActiveTool] = useState("selection");
  const fullscreen = useFullscreen();
  const focusRef = useRef(false);
  const fitModeRef = useRef<FitMode>(fitMode);
  const focusOpenedFullscreen = useRef(false);
  const [snapText, setSnapText] = useState<boolean>(() => readJSON(SNAP_TEXT_KEY, true));
  const snapTextRef = useRef(snapText);
  const textRuling = useRef(new TextRulingTracker());
  /** Set until the first onChange after load, which records the page's existing text. */
  const textBaselinePending = useRef(true);

  const catalogRef = useRef<Catalog | null>(null);
  const notebookRef = useRef("");
  const lastOpen = useRef<LastOpen>({ pages: {} });
  const currentRef = useRef("");
  const pending = useRef<{ pageId: string; elements: readonly ExcalidrawElement[]; files: BinaryFiles; key: string } | null>(null);
  const saveTimer = useRef(0);
  const lastSavedKey = useRef("");
  const thumbTimers = useRef<Record<string, number>>({});
  const prefsJson = useRef("");
  const switching = useRef(false);
  const scanInput = useRef<HTMLInputElement>(null);
  const sceneInput = useRef<HTMLInputElement>(null);
  const backupInput = useRef<HTMLInputElement>(null);

  // ---------- sync ----------
  // The engine is created once; what it calls into is refreshed every render (syncHost below).
  const accountRef = useRef<Account | null>(syncAccount);
  const syncHost = useRef<SyncHost>(null!);
  const engineRef = useRef<SyncEngine | null>(null);
  engineRef.current ??= new SyncEngine({
    catalog: () => syncHost.current.catalog(),
    apply: (fn) => syncHost.current.apply(fn),
    flush: () => syncHost.current.flush(),
    hasUnsavedEdits: (id) => syncHost.current.hasUnsavedEdits(id),
    contentChanged: (ids) => syncHost.current.contentChanged(ids),
    pagesRemoved: (ids) => syncHost.current.pagesRemoved(ids),
    filesArrived: (files) => syncHost.current.filesArrived(files),
    conflicts: (ids) => syncHost.current.conflicts(ids),
    status: (st) => syncHost.current.status(st),
  });
  const engine = engineRef.current;
  /** Shows why a change was refused (set once toasts are available). */
  const refuse = useRef<(message: string) => void>(() => {});

  // ---------- catalog (all notebooks, sections and pages) ----------

  /**
   * Applies a change to the catalog. Records must be replaced, never mutated:
   * changed ones are found by reference, stamped and saved individually.
   */
  const mutate = useCallback(
    (fn: (cat: Catalog) => Catalog) => {
      const prev = catalogRef.current;
      if (!prev) return prev;
      const { next, changes } = diffCatalog(prev, fn(prev));
      const locked = viewOnlyNotebook(prev, changes, accountRef.current?.id);
      if (locked) {
        refuse.current(`“${locked.title}” is shared with you to view only.`);
        return prev;
      }
      catalogRef.current = next;
      setCatalog(next);
      if (changes.put.length || changes.del.length) {
        void saveChanges(changes);
        // Deleting something the server has: delete it there too.
        const gone: PendingDelete[] = changes.del.filter((d) => recordOf(prev, d.kind, d.id)?.synced);
        void engine.deleted(gone);
        engine.schedule();
      }
      return next;
    },
    [engine],
  );

  /** Applies changes from the sync server: saved as they are, not marked as edits made here. */
  const applyRemote = useCallback((fn: (cat: Catalog) => Catalog) => {
    const prev = catalogRef.current;
    if (!prev) return;
    let target = fn(prev);
    if (!target.notebooks.length) {
      // Never leave the app without a notebook.
      const nb = newNotebook(target, "My notebook");
      target = ensurePage({ ...target, notebooks: [nb] }, nb.id).cat;
    }
    const { next, changes } = diffCatalog(prev, target, false);
    if (!changes.put.length && !changes.del.length) return;
    catalogRef.current = next;
    setCatalog(next);
    void saveChanges(changes);
  }, []);

  const metaOf = (id: string) => catalogRef.current?.pages.find((p) => p.id === id);
  const sectionOf = (id: string) => catalogRef.current?.sections.find((s) => s.id === id);
  const notebookOf = (id: string) => catalogRef.current?.notebooks.find((n) => n.id === id);
  /** The open notebook, its sections and pages in order. */
  const currentView = () => viewOf(catalogRef.current!, notebookRef.current)!;

  const rememberPage = (id: string) => {
    const meta = metaOf(id);
    if (!meta) return;
    lastOpen.current = { notebookId: meta.notebookId, pages: { ...lastOpen.current.pages, [meta.notebookId]: id } };
    void saveLastOpen(lastOpen.current);
  };

  // ---------- startup ----------

  useEffect(() => {
    void requestPersistentStorage();
    (async () => {
      let cat = await openStorage();
      const last = await loadLastOpen();
      const nbId = cat.notebooks.some((n) => n.id === last.notebookId) ? last.notebookId! : sortedNotebooks(cat)[0].id;
      const ensured = ensurePage(cat, nbId);
      if (ensured.cat !== cat) {
        await saveChanges(diffCatalog(cat, ensured.cat).changes);
        cat = ensured.cat;
      }
      const remembered = last.pages[nbId];
      const id = cat.pages.some((p) => p.id === remembered && p.notebookId === nbId) ? remembered : ensured.pageId;
      const content = await loadPage(id);
      const prefs = readJSON<Partial<AppState>>(PREFS_KEY, {});
      // Saved widths from before the finer presets (or none yet) → the medium preset.
      const presets = [STROKE_PRESETS.thin, STROKE_PRESETS.bold, STROKE_PRESETS.extraBold];
      if (!presets.includes(prefs.currentItemStrokeWidth as number)) {
        prefs.currentItemStrokeWidth = STROKE_PRESETS.bold;
      }
      catalogRef.current = cat;
      notebookRef.current = nbId;
      lastOpen.current = last;
      currentRef.current = id;
      setCatalog(cat);
      setNotebookId(nbId);
      setCurrentPageId(id);
      setInitialData({
        elements: restoreElements(content.elements, null),
        files: content.files,
        appState: { ...prefs, viewBackgroundColor: "transparent" },
        scrollToContent: false,
      });
      lastSavedKey.current = saveKey(content.elements, content.files);
      setThumbs(await loadThumbs(cat.pages.map((p) => p.id)));
    })();
  }, []);

  // ---------- viewport ----------

  /**
   * Zooms and centres the page in the space the UI leaves free. In focus mode
   * that's nearly the whole screen. "width" fit fills the width and starts at
   * the top of the page (you scroll down), which suits landscape screens.
   */
  const fitPage = useCallback(
    (meta: PageMeta | undefined) => {
      if (!api || !meta) return;
      const { width: w, height: h } = api.getAppState();
      const page = pageSize(meta.orientation);
      const mobile = isMobileWidth();
      const landscape = w > h;
      let top: number, bottom: number, left: number, right: number;
      if (focusRef.current) {
        // Leave room for the focus toolbar: along the bottom in portrait, the right edge in landscape.
        top = left = 6;
        bottom = landscape ? 6 : 60;
        right = landscape ? 60 : 6;
      } else {
        top = mobile ? 72 : 76;
        bottom = mobile ? 80 : 64;
        left = right = mobile ? 10 : 32;
      }
      const availW = w - left - right;
      const availH = h - top - bottom;
      const byWidth = fitModeRef.current === "width";
      const zoom = Math.max(0.1, Math.min(4, byWidth ? availW / page.width : Math.min(availW / page.width, availH / page.height)));
      const scrollX = (left + (availW - page.width * zoom) / 2) / zoom;
      const scrollY = (byWidth && page.height * zoom > availH ? top : top + (availH - page.height * zoom) / 2) / zoom;
      api.updateScene({
        appState: { zoom: { value: zoom as AppState["zoom"]["value"] }, scrollX, scrollY },
        captureUpdate: CaptureUpdateAction.NEVER,
      });
    },
    [api],
  );

  useEffect(() => {
    if (api) requestAnimationFrame(() => fitPage(metaOf(currentRef.current)));
  }, [api, fitPage]);

  // ---------- saving ----------

  const scheduleThumb = useCallback((pageId: string, content?: PageContent) => {
    clearTimeout(thumbTimers.current[pageId]);
    thumbTimers.current[pageId] = window.setTimeout(async () => {
      const meta = metaOf(pageId);
      if (!meta) return;
      try {
        const url = await renderThumbnail(content ?? (await loadPage(pageId)), meta);
        await saveThumb(pageId, url);
        setThumbs((t) => ({ ...t, [pageId]: url }));
      } catch (err) {
        console.warn("Thumbnail failed", err);
      }
    }, THUMB_DELAY);
  }, []);

  const flushSave = useCallback(async () => {
    clearTimeout(saveTimer.current);
    const p = pending.current;
    if (!p) return;
    pending.current = null;
    const content = toContent(p.elements, p.files);
    await savePage(p.pageId, content);
    if (p.pageId === currentRef.current) lastSavedKey.current = p.key;
    // Marks the drawing changed (updatedAt + dirty are stamped by mutate).
    mutate((cat) => ({ ...cat, pages: cat.pages.map((m) => (m.id === p.pageId ? { ...m, contentDirty: true } : m)) }));
    scheduleThumb(p.pageId, content);
  }, [mutate, scheduleThumb]);

  // Save before the tab is hidden or closed (important on mobile).
  useEffect(() => {
    const onHide = () => void flushSave();
    const onVisibility = () => document.visibilityState === "hidden" && onHide();
    window.addEventListener("pagehide", onHide);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", onHide);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [flushSave]);

  const onChange = useCallback(
    (elements: readonly ExcalidrawElement[], appState: AppState, files: BinaryFiles) => {
      // The paper is drawn behind the canvas, so the canvas must stay transparent.
      if (appState.viewBackgroundColor !== "transparent") {
        queueMicrotask(() => api?.updateScene({ appState: { viewBackgroundColor: "transparent" } }));
      }
      if (appState.theme !== theme) setTheme(appState.theme);
      if (appState.activeTool.type !== activeTool) setActiveTool(appState.activeTool.type);
      const prefs = Object.fromEntries(PREF_KEYS.map((k) => [k, appState[k]]));
      const json = JSON.stringify(prefs);
      if (json !== prefsJson.current) {
        prefsJson.current = json;
        writeJSON(PREFS_KEY, prefs);
      }

      if (switching.current || !currentRef.current) return;

      // Text being typed that would run past the right margin gets a fixed width there,
      // so Excalidraw wraps it (drag the box's side edge to change the width later).
      const editing = appState.editingTextElement;
      if (editing?.type === "text") {
        queueMicrotask(() => {
          const meta = metaOf(currentRef.current);
          const el = api?.getSceneElements().find((e) => e.id === editing.id);
          if (!api || !meta || switching.current || el?.type !== "text") return;
          const limit = pageSize(meta.orientation).width - WRAP_MARGIN_MM * MM;
          if (!el.autoResize || el.containerId || el.angle !== 0) return;
          if (el.x + el.width <= limit || el.x > limit - WRAP_MIN_MM * MM) return;
          api.updateScene({
            elements: api
              .getSceneElementsIncludingDeleted()
              .map((e) => (e.id === el.id ? newElementWith(el, { autoResize: false, width: limit - el.x }) : e)),
            captureUpdate: CaptureUpdateAction.EVENTUALLY,
          });
          // Excalidraw sets the open editor's wrapping only when editing starts:
          // switch it to wrap now, and re-send the text so the element rewraps too.
          const editor = document.querySelector<HTMLTextAreaElement>("textarea.excalidraw-wysiwyg");
          if (editor) {
            editor.style.whiteSpace = "pre-wrap";
            editor.style.wordBreak = "break-word";
            editor.dispatchEvent(new Event("input"));
          }
        });
      }

      // Snap new/edited text to the page ruling (not while dragging, resizing or drawing).
      if (textBaselinePending.current) {
        textRuling.current.baseline(elements);
        textBaselinePending.current = false;
      } else if (
        snapTextRef.current &&
        !appState.selectedElementsAreBeingDragged &&
        !appState.isResizing &&
        !appState.isRotating &&
        !appState.newElement
      ) {
        queueMicrotask(() => {
          const meta = metaOf(currentRef.current);
          if (!api || !meta || meta.paper === "blank" || switching.current) return;
          const next = textRuling.current.align(api.getSceneElementsIncludingDeleted(), RULING_MM[meta.paper] * MM);
          if (next) api.updateScene({ elements: next, captureUpdate: CaptureUpdateAction.EVENTUALLY });
        });
      }

      const key = saveKey(elements, files);
      if (key === lastSavedKey.current) return;
      pending.current = { pageId: currentRef.current, elements, files, key };
      clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(() => void flushSave(), SAVE_DELAY);
    },
    [api, theme, activeTool, flushSave],
  );

  // ---------- navigation ----------

  const showPage = useCallback(
    async (id: string, opts: { force?: boolean } = {}) => {
      if (!api || (!opts.force && id === currentRef.current)) return;
      switching.current = true;
      try {
        await flushSave();
        const content = await loadPage(id);
        const elements = restoreElements(content.elements, null);
        const meta = metaOf(id);
        if (meta && meta.notebookId !== notebookRef.current) {
          notebookRef.current = meta.notebookId;
          setNotebookId(meta.notebookId);
        }
        currentRef.current = id;
        setCurrentPageId(id);
        api.addFiles(Object.values(content.files));
        api.updateScene({
          elements,
          appState: { selectedElementIds: {}, selectedGroupIds: {} },
          captureUpdate: CaptureUpdateAction.NEVER,
        });
        api.history.clear();
        textRuling.current.baseline(api.getSceneElements());
        textBaselinePending.current = false;
        lastSavedKey.current = saveKey(elements, api.getFiles());
        fitPage(metaOf(id));
        rememberPage(id);
      } finally {
        switching.current = false;
      }
    },
    [api, flushSave, fitPage],
  );

  const closeSidebarIfFloating = useCallback(() => {
    if (api && (!docked || isMobileWidth())) api.toggleSidebar({ name: SIDEBAR, force: false });
  }, [api, docked]);

  const step = useCallback(
    (dir: -1 | 1) => {
      if (!catalogRef.current) return;
      const order = currentView().pages;
      const i = order.findIndex((p) => p.id === currentRef.current);
      const target = order[i + dir];
      if (target) void showPage(target.id);
    },
    [showPage],
  );

  // ---------- screen space ----------

  const toggleFocus = useCallback(
    (on = !focusRef.current) => {
      focusRef.current = on;
      setFocus(on);
      if (on) {
        api?.toggleSidebar({ name: SIDEBAR, force: false });
        // On phones/tablets, focus mode also hides the system bars.
        if (isTouchDevice() && canToggleFullscreen() && !document.fullscreenElement) {
          focusOpenedFullscreen.current = true;
          void setFullscreen(true);
        }
      } else if (focusOpenedFullscreen.current) {
        focusOpenedFullscreen.current = false;
        void setFullscreen(false);
      }
      requestAnimationFrame(() => fitPage(metaOf(currentRef.current)));
    },
    [api, fitPage],
  );

  const toggleFitMode = useCallback(() => {
    const next: FitMode = fitModeRef.current === "page" ? "width" : "page";
    fitModeRef.current = next;
    setFitMode(next);
    writeJSON(FIT_MODE_KEY, next);
    fitPage(metaOf(currentRef.current));
  }, [fitPage]);

  // Leaving full screen with the system back gesture also leaves focus mode's full screen.
  useEffect(() => {
    if (!fullscreen) focusOpenedFullscreen.current = false;
  }, [fullscreen]);

  // Re-fit when the screen rotates, or when the window changes size in focus mode
  // (e.g. entering/leaving full screen). Otherwise leave your zoom alone.
  useEffect(() => {
    let timer = 0;
    let wasLandscape = window.innerWidth > window.innerHeight;
    const onResize = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        const landscape = window.innerWidth > window.innerHeight;
        if (focusRef.current || landscape !== wasLandscape) fitPage(metaOf(currentRef.current));
        wasLandscape = landscape;
      }, 150);
    };
    window.addEventListener("resize", onResize);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("resize", onResize);
    };
  }, [fitPage]);

  // Alt+PageUp / Alt+PageDown flip pages; Alt+F toggles focus mode.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === "PageUp" || e.key === "PageDown") {
        e.preventDefault();
        e.stopPropagation();
        step(e.key === "PageUp" ? -1 : 1);
      } else if (e.code === "KeyF" && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        toggleFocus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [step, toggleFocus]);

  // ---------- toasts ----------

  const toast = useCallback(
    (message: string, duration = 3000) => api?.setToast({ message, closable: true, duration }),
    [api],
  );

  const run = useCallback(
    async (busy: string, task: () => Promise<string | void>) => {
      toast(busy, Infinity);
      try {
        const done = await task();
        if (done) toast(done);
        else api?.setToast(null);
      } catch (err) {
        console.error(err);
        toast(`Something went wrong: ${(err as Error).message}`, 6000);
      }
    },
    [api, toast],
  );

  // ---------- page operations ----------

  const addPage = useCallback(
    async (sectionId?: string) => {
      const view = currentView();
      const current = metaOf(currentRef.current);
      const section =
        view.sections.find((s) => s.id === (sectionId ?? current?.sectionId)) ?? view.sections[0];
      const meta = newPageMeta(section, view.notebook.defaults);
      const afterId = current && current.sectionId === section.id ? current.id : undefined;
      mutate((cat) => insertPages(cat, section, [meta], afterId));
      await showPage(meta.id);
      return meta;
    },
    [mutate, showPage],
  );

  /** Before the open page leaves this notebook (deleted or moved): open its neighbour, or a new page. */
  const leavePage = useCallback(
    async (ids: Set<string>, fallbackSectionId?: string) => {
      if (!ids.has(currentRef.current)) return;
      pending.current = null;
      const order = currentView().pages;
      const i = order.findIndex((p) => p.id === currentRef.current);
      const rest = (list: PageMeta[]) => list.find((p) => !ids.has(p.id));
      const neighbour = rest(order.slice(i + 1)) ?? rest(order.slice(0, i).reverse());
      if (neighbour) await showPage(neighbour.id);
      else await addPage(fallbackSectionId);
    },
    [addPage, showPage],
  );

  const deletePage = useCallback(
    async (id: string) => {
      const meta = metaOf(id);
      if (!meta || !confirm(`Delete “${pageLabel(meta)}”? This can't be undone.`)) return;
      await leavePage(new Set([id]), meta.sectionId);
      mutate((cat) => ({ ...cat, pages: cat.pages.filter((p) => p.id !== id) }));
      await deletePageData(id);
    },
    [leavePage, mutate],
  );

  const duplicatePage = useCallback(
    async (id: string) => {
      await flushSave();
      const meta = metaOf(id);
      const section = meta && sectionOf(meta.sectionId);
      if (!meta || !section) return;
      const copy = newPageMeta(section, { ...meta, title: `${meta.title} (copy)` });
      await savePage(copy.id, await loadPage(id));
      mutate((cat) => insertPages(cat, section, [copy], id));
      scheduleThumb(copy.id);
      await showPage(copy.id);
    },
    [flushSave, mutate, scheduleThumb, showPage],
  );

  const updatePage = useCallback(
    (id: string, patch: Partial<PageMeta>) => {
      const before = metaOf(id);
      mutate((cat) => ({ ...cat, pages: cat.pages.map((p) => (p.id === id ? { ...p, ...patch } : p)) }));
      if (patch.orientation && before && patch.orientation !== before.orientation) {
        scheduleThumb(id);
        if (id === currentRef.current) fitPage(metaOf(id));
      }
    },
    [fitPage, mutate, scheduleThumb],
  );

  /** One step up or down among its siblings: only the moved record gets a new position. */
  const stepPosition = <T extends { id: string; position: string }>(siblings: T[], id: string, dir: -1 | 1) => {
    const i = siblings.findIndex((s) => s.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= siblings.length) return null;
    return dir < 0
      ? between(siblings[j - 1]?.position, siblings[j].position)
      : between(siblings[j].position, siblings[j + 1]?.position);
  };

  const movePage = useCallback(
    (id: string, dir: -1 | 1) =>
      mutate((cat) => {
        const meta = cat.pages.find((p) => p.id === id);
        const position = meta && stepPosition(pagesInSection(cat, meta.sectionId), id, dir);
        if (!position) return cat;
        return { ...cat, pages: cat.pages.map((p) => (p.id === id ? { ...p, position } : p)) };
      }),
    [mutate],
  );

  const movePageToSection = useCallback(
    (id: string, sectionId: string) =>
      mutate((cat) => {
        const page = cat.pages.find((p) => p.id === id);
        const section = cat.sections.find((s) => s.id === sectionId);
        return page && section ? insertPages(cat, section, [page]) : cat;
      }),
    [mutate],
  );

  const reorderPages = useCallback(
    (layout: Layout) =>
      mutate((cat) => {
        const byId = new Map(cat.pages.map((p) => [p.id, p]));
        const changed = new Map<string, PageMeta>();
        for (const [sectionId, ids] of Object.entries(layout)) {
          const section = cat.sections.find((s) => s.id === sectionId);
          if (!section) continue;
          const items = ids.flatMap((id) => {
            const p = byId.get(id);
            return p ? [{ id, position: p.sectionId === sectionId ? p.position : null }] : [];
          });
          const keys = reposition(items);
          for (const { id } of items) {
            const p = byId.get(id)!;
            if (keys.has(id) || p.sectionId !== sectionId) {
              changed.set(id, { ...p, sectionId, notebookId: section.notebookId, position: keys.get(id) ?? p.position });
            }
          }
        }
        return changed.size ? { ...cat, pages: cat.pages.map((p) => changed.get(p.id) ?? p) } : cat;
      }),
    [mutate],
  );

  const reorderSections = useCallback(
    (ids: string[]) =>
      mutate((cat) => {
        const keys = reposition(ids.flatMap((id) => cat.sections.filter((s) => s.id === id)));
        return keys.size ? { ...cat, sections: cat.sections.map((s) => (keys.has(s.id) ? { ...s, position: keys.get(s.id)! } : s)) } : cat;
      }),
    [mutate],
  );

  const addSection = useCallback(async () => {
    const name = prompt("Name for the new section (like a tab divider):", "New section")?.trim();
    if (!name) return;
    const section = newSection(catalogRef.current!, notebookRef.current, name);
    mutate((cat) => ({ ...cat, sections: [...cat.sections, section] }));
    await addPage(section.id);
  }, [addPage, mutate]);

  const updateSection = useCallback(
    (id: string, patch: Partial<Section>) =>
      mutate((cat) => ({ ...cat, sections: cat.sections.map((s) => (s.id === id ? { ...s, ...patch } : s)) })),
    [mutate],
  );

  const moveSection = useCallback(
    (id: string, dir: -1 | 1) =>
      mutate((cat) => {
        const section = cat.sections.find((s) => s.id === id);
        const siblings = byPosition(cat.sections.filter((s) => s.notebookId === section?.notebookId));
        const position = section && stepPosition(siblings, id, dir);
        if (!position) return cat;
        return { ...cat, sections: cat.sections.map((s) => (s.id === id ? { ...s, position } : s)) };
      }),
    [mutate],
  );

  const deleteSection = useCallback(
    async (id: string) => {
      const view = currentView();
      const section = view.sections.find((s) => s.id === id);
      const pages = view.pages.filter((p) => p.sectionId === id);
      if (!section || view.sections.length < 2) return;
      if (!confirm(`Delete section “${section.name}” and its ${pages.length} page(s)? This can't be undone.`)) return;
      await leavePage(new Set(pages.map((p) => p.id)), view.sections.find((s) => s.id !== id)!.id);
      mutate((cat) => ({
        ...cat,
        sections: cat.sections.filter((s) => s.id !== id),
        pages: cat.pages.filter((p) => p.sectionId !== id),
      }));
      await Promise.all(pages.map((p) => deletePageData(p.id)));
    },
    [leavePage, mutate],
  );

  // ---------- notebooks ----------

  const switchNotebook = useCallback(
    async (id: string) => {
      if (id === notebookRef.current || !notebookOf(id)) return;
      await flushSave();
      const ensured = ensurePage(catalogRef.current!, id);
      if (ensured.cat !== catalogRef.current) mutate(() => ensured.cat);
      const remembered = lastOpen.current.pages[id];
      const target = metaOf(remembered)?.notebookId === id ? remembered : ensured.pageId;
      await showPage(target);
    },
    [flushSave, mutate, showPage],
  );

  const addNotebook = useCallback(async () => {
    const title = prompt("Name for the new notebook:", "New notebook")?.trim();
    if (!title) return;
    await flushSave();
    const cat0 = catalogRef.current!;
    const notebook = newNotebook(cat0, title, SECTION_COLORS[cat0.notebooks.length % SECTION_COLORS.length]);
    const withNotebook = { ...cat0, notebooks: [...cat0.notebooks, notebook] };
    const { cat, pageId } = ensurePage(withNotebook, notebook.id);
    mutate(() => cat);
    await showPage(pageId);
  }, [flushSave, mutate, showPage]);

  const updateNotebook = useCallback(
    (id: string, patch: Partial<Notebook>) =>
      mutate((cat) => ({ ...cat, notebooks: cat.notebooks.map((n) => (n.id === id ? { ...n, ...patch } : n)) })),
    [mutate],
  );

  const deleteNotebook = useCallback(
    async (id: string) => {
      const cat0 = catalogRef.current!;
      const notebook = notebookOf(id);
      if (!notebook || cat0.notebooks.length < 2) return;
      const count = cat0.pages.filter((p) => p.notebookId === id).length;
      if (!confirm(`Delete notebook “${notebook.title}” and its ${count} page(s)? This can't be undone.\n\nTip: back it up first from the notebook menu.`)) return;
      if (id === notebookRef.current) {
        const other = sortedNotebooks(cat0).find((n) => n.id !== id)!;
        await switchNotebook(other.id);
      }
      const { cat, pageIds } = removeNotebook(catalogRef.current!, id);
      mutate(() => cat);
      await Promise.all(pageIds.map((p) => deletePageData(p)));
    },
    [mutate, switchNotebook],
  );

  const reorderNotebooks = useCallback(
    (ids: string[]) =>
      mutate((cat) => {
        const keys = reposition(ids.flatMap((id) => cat.notebooks.filter((n) => n.id === id)));
        return keys.size ? { ...cat, notebooks: cat.notebooks.map((n) => (keys.has(n.id) ? { ...n, position: keys.get(n.id)! } : n)) } : cat;
      }),
    [mutate],
  );

  /** Moves a page to the end of another notebook's first section. */
  const movePageToNotebook = useCallback(
    async (id: string, targetId: string) => {
      const meta = metaOf(id);
      const target = viewOf(catalogRef.current!, targetId);
      if (!meta || !target || meta.notebookId === targetId) return;
      await flushSave();
      await leavePage(new Set([id]), meta.sectionId);
      let cat = catalogRef.current!;
      let section = target.sections[0];
      if (!section) {
        section = newSection(cat, targetId, "Notes", target.notebook.color);
        cat = { ...cat, sections: [...cat.sections, section] };
      }
      const page = cat.pages.find((p) => p.id === id)!;
      mutate(() => insertPages(cat, section, [page]));
      toast(`Moved to “${target.notebook.title}”.`);
    },
    [flushSave, leavePage, mutate],
  );

  /** Moves a section and its pages to the end of another notebook. */
  const moveSectionToNotebook = useCallback(
    async (id: string, targetId: string) => {
      const section = sectionOf(id);
      const target = notebookOf(targetId);
      const view = currentView();
      if (!section || !target || section.notebookId === targetId || view.sections.length < 2) return;
      await flushSave();
      const pageIds = new Set(view.pages.filter((p) => p.sectionId === id).map((p) => p.id));
      await leavePage(pageIds, view.sections.find((s) => s.id !== id)!.id);
      mutate((cat) => {
        const siblings = byPosition(cat.sections.filter((s) => s.notebookId === targetId));
        const position = between(siblings.at(-1)?.position, null);
        return {
          ...cat,
          sections: cat.sections.map((s) => (s.id === id ? { ...s, notebookId: targetId, position } : s)),
          pages: cat.pages.map((p) => (pageIds.has(p.id) ? { ...p, notebookId: targetId } : p)),
        };
      });
      toast(`Moved to “${target.title}”.`);
    },
    [flushSave, leavePage, mutate],
  );

  // ---------- export ----------

  const exportPagesPdf = useCallback(
    (ids: string[], name: string) =>
      run(ids.length > 1 ? `Rendering ${ids.length} pages…` : "Rendering PDF…", async () => {
        await flushSave();
        const pages = [];
        for (const id of ids) {
          const meta = metaOf(id);
          if (meta) pages.push({ meta, content: await loadPage(id) });
        }
        await deliverFile(await buildPdf(pages, { ruling: printRuling }), name, "pdf");
        return "PDF ready. When printing, choose “Actual size” (100%).";
      }),
    [flushSave, run, printRuling],
  );

  const exportCurrentPng = useCallback(
    () =>
      run("Rendering PNG…", async () => {
        await flushSave();
        const meta = metaOf(currentRef.current)!;
        await deliverFile(await buildPng(meta, await loadPage(meta.id), { ruling: printRuling }), meta.title, "png");
      }),
    [flushSave, run, printRuling],
  );

  const saveCurrentAsExcalidraw = useCallback(async () => {
    if (!api) return;
    const meta = metaOf(currentRef.current)!;
    const json = serializeAsJSON(api.getSceneElements(), { viewBackgroundColor: "#ffffff" }, api.getFiles(), "local");
    await deliverFile(new Blob([json], { type: "application/json" }), meta.title, "excalidraw");
  }, [api]);

  // ---------- import ----------

  const importScans = useCallback(
    (files: File[]) =>
      run("Importing scan…", async () => {
        if (!api) return;
        const scans = await filesToScans(files);
        if (!scans.length) return "No images or PDFs found in that selection.";
        await flushSave();
        const current = metaOf(currentRef.current)!;
        const section = sectionOf(current.sectionId)!;
        const currentEmpty = api.getSceneElements().length === 0;
        let rest = scans;
        if (currentEmpty) {
          const orientation = orientationFor(scans[0]);
          if (orientation !== current.orientation) updatePage(current.id, { orientation });
          const { element, file } = await scanToElement(scans[0], orientation);
          api.addFiles([file]);
          api.updateScene({ elements: [element], captureUpdate: CaptureUpdateAction.IMMEDIATELY });
          rest = scans.slice(1);
        }
        const metas: PageMeta[] = [];
        for (const [i, scan] of rest.entries()) {
          const orientation = orientationFor(scan);
          const meta = newPageMeta(section, {
            orientation,
            binding: current.binding,
            paper: "blank",
            title: rest.length > 1 || currentEmpty ? `Scan ${i + (currentEmpty ? 2 : 1)}` : "Scan",
          });
          await savePage(meta.id, await contentFromScan(scan, orientation));
          metas.push(meta);
        }
        if (metas.length) {
          mutate((cat) => insertPages(cat, section, metas, current.id));
          metas.forEach((m) => scheduleThumb(m.id));
          if (!currentEmpty) await showPage(metas[0].id);
        }
        return scans.length === 1 ? "Scan added." : `Imported ${scans.length} pages.`;
      }),
    [api, flushSave, mutate, run, scheduleThumb, showPage, updatePage],
  );

  const openExcalidrawAsPage = useCallback(
    (file: File) =>
      run("Opening drawing…", async () => {
        const scene = await loadFromBlob(file, null, null);
        const meta = await addPage();
        if (!api || !meta) return;
        const elements = scene.elements.filter((el) => !el.isDeleted);
        const page = pageSize(meta.orientation);
        let moved: ExcalidrawElement[] = [...elements];
        if (elements.length) {
          const [minX, minY, maxX, maxY] = getCommonBounds(elements);
          const dx = (page.width - (maxX - minX)) / 2 - minX;
          const dy = (page.height - (maxY - minY)) / 2 - minY;
          moved = elements.map((el) => ({ ...el, x: el.x + dx, y: el.y + dy }));
        }
        api.addFiles(Object.values(scene.files));
        api.updateScene({ elements: moved, captureUpdate: CaptureUpdateAction.IMMEDIATELY });
        updatePage(meta.id, { title: file.name.replace(/\.excalidraw(\.json)?$/i, "") });
        return "Drawing opened as a new page.";
      }),
    [addPage, api, run, updatePage],
  );

  // ---------- backup ----------

  const backupNotebooks = useCallback(
    (all: boolean) =>
      run("Packing backup…", async () => {
        await flushSave();
        const cat = catalogRef.current!;
        const ids = all ? cat.notebooks.map((n) => n.id) : [notebookRef.current];
        const backup = await buildBackup(cat, ids, loadStoredPage, getFiles);
        const date = new Date().toISOString().slice(0, 10);
        const name = all ? `a5-notebooks-${date}` : `${notebookOf(notebookRef.current)?.title ?? "notebook"}-${date}`;
        await deliverFile(new Blob([JSON.stringify(backup)], { type: "application/json" }), name, "json");
        const n = backup.notebooks.length;
        return `Backed up ${n > 1 ? `${n} notebooks, ` : ""}${backup.pages.length} pages.`;
      }),
    [flushSave, run],
  );

  const restoreBackup = useCallback(
    async (file: File) => {
      const backup = parseBackup(await file.text());
      if (!backup) {
        toast("That file isn't an A5 Excalidraw notebook backup.", 5000);
        return;
      }
      const cat0 = catalogRef.current!;
      let incoming: Incoming;
      let newNotebookRecord: Notebook | null = null;
      if (backup.version === 2) {
        const n = backup.notebooks.length;
        const names = backup.notebooks.map((nb) => `“${nb.title}”`).join(", ");
        if (!confirm(`Restore ${n === 1 ? "notebook" : `${n} notebooks`} ${names} (${backup.pages.length} pages)?\n\nNotebooks, sections and pages that are already here are replaced by the backup copy; anything else is kept.`)) return;
        incoming = fromV2(backup);
      } else {
        const n = backup.index.pages.length;
        const current = notebookOf(notebookRef.current)!;
        const where = await choose({
          title: `Restore ${n} page(s)`,
          message: "This backup is from before notebooks. Where should its pages go? Pages that are already here are replaced by the backup copy.",
          options: [
            { value: "current", label: `Add to “${current.title}”` },
            { value: "new", label: "New notebook" },
          ],
        });
        if (!where) return;
        let target = current;
        if (where === "new") {
          const date = new Date(backup.exportedAt || Date.now()).toLocaleDateString();
          target = newNotebookRecord = newNotebook(cat0, `Restored ${date}`);
        }
        incoming = await convertV1(backup, target, newNotebookRecord ? { ...cat0, notebooks: [...cat0.notebooks, target] } : cat0);
      }
      await run("Restoring…", async () => {
        await flushSave();
        await writeIncoming(incoming);
        const notebooks = newNotebookRecord ? [newNotebookRecord, ...incoming.notebooks] : incoming.notebooks;
        mutate((cat) => mergeRecords(cat, withLocalSyncState(cat, { notebooks, sections: incoming.sections, pages: incoming.pages })));
        incoming.pages.forEach((p) => scheduleThumb(p.id));
        if (newNotebookRecord) {
          await switchNotebook(newNotebookRecord.id);
        } else if (incoming.pages.some((p) => p.id === currentRef.current)) {
          await showPage(currentRef.current, { force: true });
        }
        return `Restored ${incoming.pages.length} page(s).`;
      });
    },
    [choose, flushSave, mutate, run, scheduleThumb, showPage, switchNotebook, toast],
  );

  // ---------- sync ----------

  refuse.current = (message) => toast(message, 4000);

  /** Shows the server's copy of the open page after it changed elsewhere. */
  const reloadCurrent = useCallback(async () => {
    if (!api) return;
    const id = currentRef.current;
    if (pending.current?.pageId === id) return;
    switching.current = true;
    try {
      const content = await loadPage(id);
      if (id !== currentRef.current) return;
      const elements = restoreElements(content.elements, null);
      api.addFiles(Object.values(content.files));
      api.updateScene({ elements, captureUpdate: CaptureUpdateAction.NEVER });
      api.history.clear();
      textRuling.current.baseline(api.getSceneElements());
      lastSavedKey.current = saveKey(elements, api.getFiles());
    } finally {
      switching.current = false;
    }
  }, [api]);

  /** Opens a page that exists, after the open page or notebook was removed by a sync. */
  const recoverView = useCallback(async () => {
    const cat = catalogRef.current;
    if (!cat || switching.current) return;
    const nbId = cat.notebooks.some((n) => n.id === notebookRef.current) ? notebookRef.current : sortedNotebooks(cat)[0].id;
    const ensured = ensurePage(cat, nbId);
    if (ensured.cat !== cat) mutate(() => ensured.cat);
    if (pending.current && !metaOf(pending.current.pageId)) pending.current = null;
    const remembered = lastOpen.current.pages[nbId];
    await showPage(metaOf(remembered)?.notebookId === nbId ? remembered : ensured.pageId, { force: true });
  }, [mutate, showPage]);

  useEffect(() => {
    if (catalog && api && !catalog.pages.some((p) => p.id === currentRef.current)) void recoverView();
  }, [catalog, api, recoverView]);

  syncHost.current = {
    catalog: () => catalogRef.current!,
    apply: applyRemote,
    flush: flushSave,
    hasUnsavedEdits: (id) => pending.current?.pageId === id,
    contentChanged: (ids) => {
      ids.forEach((id) => scheduleThumb(id));
      if (ids.includes(currentRef.current)) void reloadCurrent();
    },
    pagesRemoved: (ids) => {
      if (pending.current && ids.includes(pending.current.pageId)) pending.current = null;
      setThumbs((t) => Object.fromEntries(Object.entries(t).filter(([id]) => !ids.includes(id))));
    },
    filesArrived: (files) => {
      api?.addFiles(files);
      scheduleThumb(currentRef.current);
    },
    conflicts: (ids) => setConflictIds((q) => [...new Set([...q, ...ids])]),
    status: setSyncStatus,
  };

  // Resume the session on startup (it's renewed, or dropped if the server no longer accepts it).
  const syncStarted = useRef(false);
  const canSync = !!api && !!catalog;
  useEffect(() => {
    if (!canSync || syncStarted.current) return;
    syncStarted.current = true;
    void refreshAccount().then((acc) => {
      accountRef.current = acc;
      setSyncAccount(acc);
      if (!acc) return;
      setConflictIds((catalogRef.current?.pages ?? []).filter((p) => p.conflictRev !== undefined).map((p) => p.id));
      void engine.start();
    });
  }, [canSync, engine]);

  const signInToSync = useCallback(
    async (url: string, email: string, password: string) => {
      const acc = await signIn(url, email, password);
      accountRef.current = acc;
      setSyncAccount(acc);
      setSyncDialog(null);
      await engine.start();
      toast("Signed in. To sync a notebook, choose “Upload to account” in its menu.", 6000);
    },
    [engine, toast],
  );

  const signOutOfSync = useCallback(async () => {
    const cat = catalogRef.current!;
    const synced = cat.notebooks.filter((n) => n.owner !== null);
    let remove = false;
    if (synced.length) {
      const pick = await choose({
        title: "Sign out",
        message: `Keep this device's copies of the ${synced.length} notebook(s) synced with this account? Kept notebooks sync again when you sign back in.`,
        options: [
          { value: "keep", label: "Keep them here" },
          { value: "remove", label: "Remove from this device" },
        ],
      });
      if (!pick) return;
      remove = pick === "remove";
      const ids = new Set(synced.map((n) => n.id));
      const unsynced = cat.pages.filter((p) => ids.has(p.notebookId) && (p.dirty || p.contentDirty)).length;
      if (remove && unsynced && !confirm(`${unsynced} page(s) have changes that haven't synced yet and will be lost. Remove anyway?`)) return;
    }
    await flushSave();
    engine.stop();
    signOut();
    accountRef.current = null;
    setSyncAccount(null);
    setSyncDialog(null);
    if (remove) {
      const ids = new Set(synced.map((n) => n.id));
      const pageIds = cat.pages.filter((p) => ids.has(p.notebookId)).map((p) => p.id);
      // Not deletions to sync: the account keeps them.
      applyRemote((c) => ({
        notebooks: c.notebooks.filter((n) => !ids.has(n.id)),
        sections: c.sections.filter((x) => !ids.has(x.notebookId)),
        pages: c.pages.filter((p) => !ids.has(p.notebookId)),
      }));
      await Promise.all(pageIds.map((id) => deletePageData(id)));
    }
    toast("Signed out.");
  }, [applyRemote, choose, engine, flushSave, toast]);

  const uploadNotebook = useCallback(
    (id: string) => {
      const me = accountRef.current;
      if (!me) {
        setSyncDialog({ kind: "account" });
        return;
      }
      // New objects mark everything in it as changed, so all of it is pushed.
      mutate((cat) => ({
        notebooks: cat.notebooks.map((n) => (n.id === id ? { ...n, owner: me.id, editors: [], viewers: [] } : n)),
        sections: cat.sections.map((x) => (x.notebookId === id ? { ...x } : x)),
        pages: cat.pages.map((p) => (p.notebookId === id ? { ...p } : p)),
      }));
      engine.schedule(0);
      toast("Uploading to your account…");
    },
    [engine, mutate, toast],
  );

  const takeTheirs = useCallback(
    async (id: string) => {
      if (pending.current?.pageId === id) pending.current = null;
      await engine.takeTheirs(id);
    },
    [engine],
  );

  // Pages changed on two devices: ask which version to keep, one at a time.
  const resolving = useRef(false);
  useEffect(() => {
    if (!conflictIds.length || resolving.current || choice) return;
    const id = conflictIds[0];
    const meta = metaOf(id);
    if (!meta || meta.conflictRev === undefined) {
      setConflictIds((q) => q.filter((x) => x !== id));
      return;
    }
    resolving.current = true;
    void (async () => {
      try {
        const pick = await choose({
          title: "Changed on two devices",
          message: `“${pageLabel(meta)}” was changed on another device while it was also being changed here. Which version should it keep?`,
          options: [
            { value: "both", label: "Keep both" },
            { value: "mine", label: "This device's" },
            { value: "theirs", label: "The other device's" },
          ],
        });
        if (pick === "mine") engine.keepMine(id);
        else if (pick === "theirs") await takeTheirs(id);
        else if (pick === "both") {
          await flushSave();
          const section = sectionOf(meta.sectionId)!;
          const copy = newPageMeta(section, { ...meta, title: `${meta.title || pageLabel(meta)} (this device)` });
          await savePage(copy.id, await loadPage(id));
          mutate((cat) => insertPages(cat, section, [copy], id));
          scheduleThumb(copy.id);
          await takeTheirs(id);
          toast("Kept both: this device's version is the page after it.", 5000);
        }
        // Cancelled: it stays in conflict and is asked about again next time the app starts.
      } finally {
        resolving.current = false;
        setConflictIds((q) => q.filter((x) => x !== id));
      }
    })();
  }, [conflictIds, choice, choose, engine, flushSave, mutate, scheduleThumb, takeTheirs, toast]);

  // Installed desktop app: tint the window's title bar to match the desk colour
  // around the page (see --a5-desk in styles.css), so it follows the theme.
  useEffect(() => {
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#2b2c30" : "#e9ecef");
  }, [theme]);

  // Backups shared to the app (Android share sheet) or opened with it (desktop "Open with").
  const incomingHandled = useRef(false);
  const restoreRef = useRef(restoreBackup);
  restoreRef.current = restoreBackup;
  const ready = !!api && !!catalog;
  useEffect(() => {
    if (!ready || incomingHandled.current) return;
    incomingHandled.current = true;
    const restoreAll = async (files: File[]) => {
      for (const file of files) await restoreRef.current(file);
    };
    onLaunchFiles((files) => void restoreAll(files));
    void takeSharedFiles().then((files) => {
      if (files === "error") toast("Couldn't read the shared file.", 5000);
      else if (files) void restoreAll(files);
    });
  }, [ready, toast]);

  // ---------- UI ----------

  const panelActions: PanelActions = useMemo(
    () => ({
      openPage: (id) => {
        void showPage(id);
        closeSidebarIfFloating();
      },
      addPage: (sectionId) => void addPage(sectionId),
      renamePage: (id, title) => updatePage(id, { title }),
      duplicatePage: (id) => void duplicatePage(id),
      deletePage: (id) => void deletePage(id),
      movePage,
      movePageToSection,
      reorderPages,
      reorderSections,
      updatePage,
      exportPagesPdf: (ids, name) => void exportPagesPdf(ids, name),
      addSection: () => void addSection(),
      updateSection,
      moveSection,
      deleteSection: (id) => void deleteSection(id),
      movePageToNotebook: (id, notebookId) => void movePageToNotebook(id, notebookId),
      moveSectionToNotebook: (id, notebookId) => void moveSectionToNotebook(id, notebookId),
      switchNotebook: (id) => void switchNotebook(id),
      addNotebook: () => void addNotebook(),
      updateNotebook,
      reorderNotebooks,
      deleteNotebook: (id) => void deleteNotebook(id),
      backupNotebook: () => void backupNotebooks(false),
      uploadNotebook,
      shareNotebook: (id) => setSyncDialog({ kind: "share", notebookId: id }),
    }),
    [showPage, closeSidebarIfFloating, addPage, updatePage, duplicatePage, deletePage, movePage, movePageToSection, reorderPages, reorderSections, exportPagesPdf, addSection, updateSection, moveSection, deleteSection, movePageToNotebook, moveSectionToNotebook, switchNotebook, addNotebook, updateNotebook, reorderNotebooks, deleteNotebook, backupNotebooks, uploadNotebook],
  );

  // Falls back to the first notebook for the moment between a sync removing the open one and recoverView.
  const view = useMemo(
    () => (catalog && notebookId ? (viewOf(catalog, notebookId) ?? (catalog.notebooks.length ? viewOf(catalog, sortedNotebooks(catalog)[0].id) : null)) : null),
    [catalog, notebookId],
  );
  const readOnly = !!view && roleIn(view.notebook, syncAccount?.id) === "viewer";
  const syncBadge =
    syncStatus.state === "syncing"
      ? { label: "Syncing…" }
      : syncStatus.state === "offline"
        ? { label: "Offline" }
        : syncStatus.state === "error"
          ? { label: "Not synced", error: true }
          : view?.notebook.dirty || view?.pages.some((p) => p.dirty || p.contentDirty)
            ? { label: "Not synced yet" }
            : syncStatus.state === "synced"
              ? { label: "Synced" }
              : undefined;
  const notebooks = useMemo(() => (catalog ? sortedNotebooks(catalog) : []), [catalog]);
  const currentMeta = view?.pages.find((p) => p.id === currentPageId);
  const order = view?.pages ?? [];
  const position = order.findIndex((p) => p.id === currentPageId);
  const currentSection = view?.sections.find((s) => s.id === currentMeta?.sectionId);

  const pageNav = (isMobile: boolean, placement = "") => (
    <div className={`a5-nav ${placement}`}>
      <button className="a5-nav-btn" title="Previous page (Alt+PageUp)" disabled={position <= 0} onClick={() => step(-1)}>
        {ChevronLeft}
      </button>
      <button
        className="a5-nav-title"
        title="Show pages"
        onClick={() => api?.toggleSidebar({ name: SIDEBAR })}
        style={{ ["--tab" as string]: currentSection?.color }}
      >
        <span className="a5-nav-tab" />
        {!isMobile && <span className="a5-nav-label">{currentMeta ? pageLabel(currentMeta) : ""}</span>}
        <span className="a5-nav-count">
          {position + 1}/{order.length}
        </span>
      </button>
      <button className="a5-nav-btn" title="Next page (Alt+PageDown)" disabled={position >= order.length - 1} onClick={() => step(1)}>
        {ChevronRight}
      </button>
      {/* The phone bottom bar is tight; New page stays in the menu and Notebook panel there. */}
      {placement !== "a5-nav-inbar" && (
        <button className="a5-nav-btn" title="New page" onClick={() => void addPage()}>
          {PlusIcon}
        </button>
      )}
      <button className="a5-nav-btn" title="Focus mode: hide everything but the page (Alt+F)" onClick={() => toggleFocus(true)}>
        {FocusIcon}
      </button>
    </div>
  );

  if (!view || !initialData) return <div className="a5-loading">Opening notebook…</div>;

  return (
    <div className={`a5-app ${focus ? "a5-focus" : ""} ${theme === "dark" ? "a5-dark" : ""}`}>
      {/* The stage stays clear of notches/rounded corners when running full screen. */}
      <div className="a5-stage">
      <PageBackdrop api={api} meta={currentMeta} theme={theme} />
      <div className="a5-canvas">
        <Excalidraw
          excalidrawAPI={setApi}
          initialData={initialData}
          onChange={onChange}
          viewModeEnabled={readOnly}
          handleKeyboardGlobally
          // On phones the top row is full of tools, so the navigator floats above the bottom bar instead.
          // On narrower desktop windows it moves to the (otherwise empty) centre of the footer.
          renderTopRightUI={(isMobile) => (isMobile ? null : pageNav(false, "a5-nav-top"))}
          UIOptions={{
            canvasActions: {
              changeViewBackgroundColor: false,
              loadScene: false,
              saveToActiveFile: false,
              saveAsImage: false,
              export: false,
            },
          }}
        >
          <PhoneBottomBarSlot>{pageNav(true, "a5-nav-inbar")}</PhoneBottomBarSlot>
          <Footer>{pageNav(true, "a5-nav-footer")}</Footer>
          {focus && (
            <FocusBar
              api={api}
              activeTool={activeTool}
              canPrev={position > 0}
              canNext={position < order.length - 1}
              onPrev={() => step(-1)}
              onNext={() => step(1)}
              fitMode={fitMode}
              onToggleFit={toggleFitMode}
              onExit={() => toggleFocus(false)}
            />
          )}

          <MainMenu>
            <MainMenu.Item icon={PagesIcon} onSelect={() => api?.toggleSidebar({ name: SIDEBAR, force: true })}>
              Pages
            </MainMenu.Item>
            <MainMenu.Item icon={PlusIcon} onSelect={() => void addPage()}>
              New page
            </MainMenu.Item>
            <MainMenu.Item icon={ScanIcon} onSelect={() => scanInput.current?.click()}>
              Import scan / photo / PDF…
            </MainMenu.Item>
            <MainMenu.Separator />
            <MainMenu.Item icon={FocusIcon} shortcut="Alt+F" onSelect={() => toggleFocus(true)}>
              Focus mode
            </MainMenu.Item>
            {canToggleFullscreen() && (
              <MainMenu.Item
                icon={fullscreen ? CheckboxOnIcon : FullscreenIcon}
                selected={fullscreen}
                onSelect={() => void setFullscreen(!fullscreen)}
              >
                Full screen
              </MainMenu.Item>
            )}
            <MainMenu.Item
              icon={fitMode === "width" ? CheckboxOnIcon : CheckboxOffIcon}
              selected={fitMode === "width"}
              role="menuitemcheckbox"
              aria-checked={fitMode === "width"}
              onSelect={(event) => {
                event.preventDefault();
                toggleFitMode();
              }}
            >
              Fit page to width
            </MainMenu.Item>
            <MainMenu.Item
              icon={snapText ? CheckboxOnIcon : CheckboxOffIcon}
              selected={snapText}
              role="menuitemcheckbox"
              aria-checked={snapText}
              onSelect={(event) => {
                event.preventDefault();
                snapTextRef.current = !snapText;
                setSnapText(!snapText);
                writeJSON(SNAP_TEXT_KEY, !snapText);
              }}
            >
              Snap text to ruling
            </MainMenu.Item>
            <MainMenu.Separator />
            <MainMenu.Item icon={PdfIcon} onSelect={() => void exportPagesPdf([currentPageId], currentMeta?.title ?? "page")}>
              Export page as A5 PDF
            </MainMenu.Item>
            <MainMenu.Item
              icon={SectionIcon}
              onSelect={() =>
                currentSection &&
                void exportPagesPdf(
                  order.filter((p) => p.sectionId === currentSection.id).map((p) => p.id),
                  currentSection.name,
                )
              }
            >
              Export section as PDF
            </MainMenu.Item>
            <MainMenu.Item icon={ImageIcon} onSelect={() => void exportCurrentPng()}>
              Export page as PNG (300 DPI)
            </MainMenu.Item>
            <MainMenu.Item
              icon={printRuling ? CheckboxOnIcon : CheckboxOffIcon}
              selected={printRuling}
              aria-checked={printRuling}
              role="menuitemcheckbox"
              onSelect={(event) => {
                event.preventDefault(); // keep the menu open so the toggle is visible
                setPrintRuling(!printRuling);
                writeJSON(PRINT_RULING_KEY, !printRuling);
              }}
            >
              Print paper ruling (dots / lines / grid)
            </MainMenu.Item>
            <MainMenu.Separator />
            <MainMenu.Item icon={FileIcon} onSelect={() => sceneInput.current?.click()}>
              Open .excalidraw as page…
            </MainMenu.Item>
            <MainMenu.Item icon={FileIcon} onSelect={() => void saveCurrentAsExcalidraw()}>
              Save page as .excalidraw
            </MainMenu.Item>
            <MainMenu.Item icon={DownloadIcon} onSelect={() => void backupNotebooks(false)}>
              Back up this notebook
            </MainMenu.Item>
            {notebooks.length > 1 && (
              <MainMenu.Item icon={DownloadIcon} onSelect={() => void backupNotebooks(true)}>
                Back up all notebooks
              </MainMenu.Item>
            )}
            <MainMenu.Item icon={UploadIcon} onSelect={() => backupInput.current?.click()}>
              Restore from backup…
            </MainMenu.Item>
            <MainMenu.Separator />
            <MainMenu.Item icon={CloudIcon} onSelect={() => setSyncDialog({ kind: "account" })}>
              {syncAccount ? `Sync: ${syncAccount.name || syncAccount.email}` : "Sign in to sync…"}
            </MainMenu.Item>
            <MainMenu.Separator />
            <MainMenu.DefaultItems.ClearCanvas />
            <MainMenu.DefaultItems.ToggleTheme />
            <MainMenu.DefaultItems.Help />
          </MainMenu>

          <Sidebar
            name={SIDEBAR}
            docked={docked}
            onDock={(d) => {
              setDocked(d);
              writeJSON(DOCKED_KEY, d);
            }}
            className="a5-sidebar"
          >
            <Sidebar.Header>
              {/* On phones the sidebar covers the bottom bar, and with it the main menu. */}
              <button
                className="a5-icon-btn a5-sidebar-menu"
                title="Menu"
                onClick={() => {
                  api?.toggleSidebar({ name: SIDEBAR, force: false });
                  api?.updateScene({ appState: { openMenu: "canvas" } });
                }}
              >
                {MenuIcon}
              </button>
              <NotebookSwitcher view={view} notebooks={notebooks} actions={panelActions} me={syncAccount?.id ?? null} syncStatus={syncAccount ? syncBadge : undefined} />
            </Sidebar.Header>
            <PagesPanel view={view} notebooks={notebooks} currentPageId={currentPageId} thumbs={thumbs} actions={panelActions} readOnly={readOnly} />
          </Sidebar>
        </Excalidraw>
      </div>
      </div>

      {syncDialog?.kind === "account" && (
        <AccountDialog
          account={syncAccount}
          status={syncStatus}
          signIn={signInToSync}
          signOut={() => void signOutOfSync()}
          syncNow={() => void engine.sync()}
          close={() => setSyncDialog(null)}
        />
      )}
      {syncDialog?.kind === "share" && notebookOf(syncDialog.notebookId) && (
        <ShareDialog notebook={notebookOf(syncDialog.notebookId)!} close={() => setSyncDialog(null)} />
      )}
      {choice && <ChoiceDialog {...choice} />}
      <input
        ref={scanInput}
        type="file"
        accept="image/*,application/pdf,.pdf"
        multiple
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          if (files.length) void importScans(files);
        }}
      />
      <input
        ref={sceneInput}
        type="file"
        accept=".excalidraw,.json,application/json"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void openExcalidrawAsPage(file);
        }}
      />
      <input
        ref={backupInput}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void restoreBackup(file);
        }}
      />
    </div>
  );
}
