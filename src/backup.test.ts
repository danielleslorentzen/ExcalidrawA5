import { describe, expect, it } from "vitest";
import type { Catalog, NotebookBackupV1 } from "./types";
import { convertV1, parseBackup } from "./backup";
import { diffCatalog, insertPages, mergeRecords, newNotebook, viewOf } from "./catalog";
import { legacyId } from "./page";

const img = (id: string) => ({ id: id as never, mimeType: "image/png" as const, dataURL: `data:image/png;base64,${id}` as never, created: 1 });
const imageEl = (fileId: string) => ({ type: "image", fileId, isDeleted: false }) as never;

/** The shape v1 devices (and the Notion printout tool) produce. */
const v1: NotebookBackupV1 = {
  format: "a5excalidraw-notebook",
  version: 1,
  exportedAt: 1,
  index: {
    version: 1,
    sections: [
      { id: "4a6c9c3e-0000-4000-8000-000000000001", name: "Work", color: "#1971c2" },
      { id: "4a6c9c3e-0000-4000-8000-000000000002", name: "Home", color: "#e03131" },
    ],
    pages: [
      { id: "p1-uuid", title: "One", sectionId: "4a6c9c3e-0000-4000-8000-000000000001", orientation: "portrait", binding: "left", paper: "dots", createdAt: 1, updatedAt: 1 },
      { id: "p2-uuid", title: "Two", sectionId: "4a6c9c3e-0000-4000-8000-000000000001", orientation: "landscape", binding: "left", paper: "lines", createdAt: 1, updatedAt: 1 },
      { id: "p3-uuid", title: "Three", sectionId: "4a6c9c3e-0000-4000-8000-000000000002", orientation: "portrait", binding: "none", paper: "blank", createdAt: 1, updatedAt: 1 },
    ],
  },
  pages: {
    "p1-uuid": { elements: [imageEl("shared")], files: { shared: img("shared") } },
    "p2-uuid": { elements: [imageEl("shared")], files: { shared: img("shared") } },
    "p3-uuid": { elements: [], files: {} },
  },
};

const empty: Catalog = { notebooks: [], sections: [], pages: [] };

describe("legacyId", () => {
  it("is stable and PocketBase-shaped", async () => {
    const a = await legacyId("p1-uuid");
    expect(a).toMatch(/^[a-z0-9]{15}$/);
    expect(await legacyId("p1-uuid")).toBe(a);
    expect(await legacyId("p2-uuid")).not.toBe(a);
  });
});

describe("convertV1", () => {
  it("keeps sections, page order and settings, and stores shared images once", async () => {
    const nb = newNotebook(empty, "My notebook");
    const inc = await convertV1(v1, nb, { ...empty, notebooks: [nb] });
    const cat = mergeRecords(empty, { notebooks: [nb], sections: inc.sections, pages: inc.pages });
    const view = viewOf(cat, nb.id)!;
    expect(view.sections.map((s) => s.name)).toEqual(["Work", "Home"]);
    expect(view.pages.map((p) => p.title)).toEqual(["One", "Two", "Three"]);
    expect(view.pages[1]).toMatchObject({ orientation: "landscape", paper: "lines", notebookId: nb.id });
    expect(Object.keys(inc.files)).toEqual(["shared"]);
    expect(inc.content[view.pages[0].id].elements).toHaveLength(1);
    expect(inc.idMap.get("p1-uuid")).toBe(await legacyId("p1-uuid"));
  });

  it("restoring the same backup again replaces pages in place", async () => {
    const nb = newNotebook(empty, "My notebook");
    const first = await convertV1(v1, nb, { ...empty, notebooks: [nb] });
    let cat = mergeRecords(empty, { notebooks: [nb], sections: first.sections, pages: first.pages });
    // Restoring into another notebook: existing pages stay where they are.
    const other = newNotebook(cat, "Other");
    cat = mergeRecords(cat, { notebooks: [other] });
    const again = await convertV1(v1, other, cat);
    cat = mergeRecords(cat, { sections: again.sections, pages: again.pages });
    expect(cat.pages).toHaveLength(3);
    expect(cat.pages.every((p) => p.notebookId === nb.id)).toBe(true);
    expect(again.sections).toHaveLength(0);
  });
});

describe("diffCatalog", () => {
  it("saves only changed records and stamps them", () => {
    const nb = newNotebook(empty, "A");
    const base = { ...empty, notebooks: [{ ...nb, dirty: false }] };
    const { changes: none } = diffCatalog(base, base);
    expect(none.put).toHaveLength(0);
    const renamed = { ...base, notebooks: [{ ...base.notebooks[0], title: "B" }] };
    const { next, changes } = diffCatalog(base, renamed);
    expect(changes.put).toHaveLength(1);
    expect(next.notebooks[0].dirty).toBe(true);
  });

  it("insertPages places pages after a given page", () => {
    const nb = newNotebook(empty, "A");
    let cat: Catalog = { ...empty, notebooks: [nb] };
    const section = { id: "s", notebookId: nb.id, name: "S", color: "#000", position: "a0", createdAt: 0, updatedAt: 0 };
    cat = { ...cat, sections: [section] };
    const mk = (id: string) => ({ id, title: id, notebookId: "", sectionId: "", position: "", rev: 0, orientation: "portrait" as const, binding: "left" as const, paper: "dots" as const, createdAt: 0, updatedAt: 0 });
    cat = insertPages(cat, section, [mk("a"), mk("c")]);
    cat = insertPages(cat, section, [mk("b")], "a");
    expect(viewOf(cat, nb.id)!.pages.map((p) => p.id)).toEqual(["a", "b", "c"]);
  });
});

describe("parseBackup", () => {
  it("accepts v1 and rejects other JSON", () => {
    expect(parseBackup(JSON.stringify(v1))?.version).toBe(1);
    expect(parseBackup('{"type":"excalidraw"}')).toBeNull();
    expect(parseBackup("not json")).toBeNull();
  });
});
