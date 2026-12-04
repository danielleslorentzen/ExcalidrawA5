import { describe, expect, it } from "vitest";
import type { Catalog, Notebook, PageMeta, Section } from "../types";
import { makeLocal, mergeServer, type ServerNotebook, type ServerPage, type ServerSection, type ServerState } from "./merge";

const T = "2026-12-04 10:00:00.000Z";
const ME = "useraaaaaaaaaaa";

const sNb = (id: string, extra: Partial<ServerNotebook> = {}): ServerNotebook => ({
  id,
  owner: ME,
  title: "Notebook",
  color: "#1971c2",
  position: "a0",
  defaults: { orientation: "portrait", binding: "left", paper: "dots" },
  editors: [],
  viewers: [],
  created: T,
  updated: T,
  ...extra,
});
const sSec = (id: string, notebook: string, extra: Partial<ServerSection> = {}): ServerSection => ({
  id,
  notebook,
  name: "Section",
  color: "#e03131",
  position: "a0",
  created: T,
  updated: T,
  ...extra,
});
const sPage = (id: string, notebook: string, section: string, extra: Partial<ServerPage> = {}): ServerPage => ({
  id,
  notebook,
  section,
  title: "Page",
  position: "a0",
  orientation: "portrait",
  binding: "left",
  paper: "dots",
  rev: 1,
  created: T,
  updated: T,
  ...extra,
});

/** A catalog as it looks right after syncing `server`, with every page at its server revision. */
function synced(server: ServerState): Catalog {
  const { cat, fetch } = mergeServer({ notebooks: [], sections: [], pages: [] }, server);
  const revs = new Map(fetch.map((f) => [f.id, f.rev]));
  return { ...cat, pages: cat.pages.map((p) => ({ ...p, rev: revs.get(p.id) ?? p.rev })) };
}

const localNotebook: Notebook = {
  id: "localnbaaaaaaaa",
  title: "Mine only",
  color: "#000",
  position: "a5",
  defaults: { orientation: "portrait", binding: "left", paper: "dots" },
  owner: null,
  editors: [],
  viewers: [],
  createdAt: 1,
  updatedAt: 1,
};

const base: ServerState = {
  notebooks: [sNb("nb1")],
  sections: [sSec("sec1", "nb1")],
  pages: [sPage("p1", "nb1", "sec1"), sPage("p2", "nb1", "sec1", { position: "a1" })],
};

describe("mergeServer", () => {
  it("adds what's new on the server and asks for the drawings", () => {
    const { cat, fetch } = mergeServer({ notebooks: [localNotebook], sections: [], pages: [] }, base);
    expect(cat.notebooks.map((n) => n.id).sort()).toEqual(["localnbaaaaaaaa", "nb1"]);
    expect(cat.sections).toHaveLength(1);
    expect(cat.pages.every((p) => p.synced && !p.dirty && p.rev === 0)).toBe(true);
    expect(fetch).toEqual([
      { id: "p1", rev: 1 },
      { id: "p2", rev: 1 },
    ]);
  });

  it("keeps unchanged records as the same objects", () => {
    const cat = synced(base);
    const r = mergeServer(cat, base);
    expect(r.fetch).toEqual([]);
    expect(r.cat.notebooks[0]).toBe(cat.notebooks[0]);
    expect(r.cat.sections[0]).toBe(cat.sections[0]);
    expect(r.cat.pages[0]).toBe(cat.pages[0]);
  });

  it("leaves notebooks that live only on this device alone", () => {
    const sec: Section = { id: "localsec", notebookId: localNotebook.id, name: "x", color: "#000", position: "a0", createdAt: 1, updatedAt: 1 };
    const r = mergeServer({ notebooks: [localNotebook], sections: [sec], pages: [] }, { notebooks: [], sections: [], pages: [] });
    expect(r.cat.notebooks[0]).toBe(localNotebook);
    expect(r.cat.sections[0]).toBe(sec);
  });

  it("takes metadata from the server and fetches a newer drawing", () => {
    const cat = synced(base);
    const r = mergeServer(cat, { ...base, pages: [sPage("p1", "nb1", "sec1", { title: "Renamed", rev: 3 }), base.pages[1]] });
    const p1 = r.cat.pages.find((p) => p.id === "p1")!;
    expect(p1.title).toBe("Renamed");
    expect(p1.rev).toBe(1); // until the drawing arrives
    expect(r.fetch).toEqual([{ id: "p1", rev: 3 }]);
  });

  it("keeps local metadata changes that haven't been pushed yet", () => {
    const cat = synced(base);
    cat.pages = cat.pages.map((p) => (p.id === "p1" ? { ...p, title: "Mine", dirty: true } : p));
    const r = mergeServer(cat, { ...base, pages: [sPage("p1", "nb1", "sec1", { title: "Theirs" }), base.pages[1]] });
    expect(r.cat.pages.find((p) => p.id === "p1")!.title).toBe("Mine");
  });

  it("flags a conflict when both devices changed a drawing, once", () => {
    const cat = synced(base);
    cat.pages = cat.pages.map((p) => (p.id === "p1" ? { ...p, contentDirty: true, dirty: true } : p));
    const server = { ...base, pages: [sPage("p1", "nb1", "sec1", { rev: 2 }), base.pages[1]] };
    const r = mergeServer(cat, server);
    expect(r.conflicts).toEqual(["p1"]);
    expect(r.fetch).toEqual([]);
    expect(r.cat.pages.find((p) => p.id === "p1")!.conflictRev).toBe(2);
    expect(mergeServer(r.cat, server).conflicts).toEqual([]);
  });

  it("removes pages deleted elsewhere, but keeps unsynced drawings", () => {
    const cat = synced(base);
    cat.pages = cat.pages.map((p) => (p.id === "p2" ? { ...p, contentDirty: true, dirty: true } : p));
    const r = mergeServer(cat, { ...base, pages: [] });
    expect(r.removed).toEqual(["p1"]);
    const p2 = r.cat.pages.find((p) => p.id === "p2")!;
    expect(p2.synced).toBe(false);
    expect(p2.rev).toBe(0);
  });

  it("doesn't bring back records this device is deleting", () => {
    const cat = synced(base);
    cat.pages = cat.pages.filter((p) => p.id !== "p2");
    const r = mergeServer(cat, base, [{ kind: "page", id: "p2" }]);
    expect(r.cat.pages.map((p) => p.id)).toEqual(["p1"]);
  });

  it("removes a notebook that's gone (deleted, or no longer shared)", () => {
    const cat = synced(base);
    const r = mergeServer(cat, { notebooks: [], sections: [], pages: [] });
    expect(r.cat).toEqual({ notebooks: [], sections: [], pages: [] });
    expect(r.removed.sort()).toEqual(["p1", "p2"]);
  });

  it("keeps a local copy of a gone notebook that had unsynced drawings", () => {
    const cat = synced(base);
    cat.pages = cat.pages.map((p) => (p.id === "p1" ? { ...p, contentDirty: true } : p));
    const r = mergeServer(cat, { notebooks: [], sections: [], pages: [] });
    expect(r.cat.notebooks[0].owner).toBeNull();
    expect(r.cat.notebooks[0].title).toBe("Notebook (recovered)");
    expect(r.cat.pages).toHaveLength(2);
    expect(r.removed).toEqual([]);
  });

  it("puts a page whose section disappeared into another section", () => {
    const cat = synced({ ...base, sections: [...base.sections, sSec("sec2", "nb1", { position: "a1" })] });
    cat.pages = cat.pages.map((p) => (p.id === "p1" ? { ...p, sectionId: "sec2", dirty: true, contentDirty: true } : p));
    const r = mergeServer(cat, base); // sec2 deleted on another device
    const p1 = r.cat.pages.find((p) => p.id === "p1")!;
    expect(r.cat.sections.map((s) => s.id)).toContain(p1.sectionId);
  });
});

describe("makeLocal", () => {
  it("turns synced notebooks into ones on this device only", () => {
    const cat = synced(base);
    const local = makeLocal(cat, new Set(["nb1"]));
    expect(local.notebooks[0].owner).toBeNull();
    expect(local.pages.every((p: PageMeta) => p.rev === 0 && !p.synced)).toBe(true);
  });
});
