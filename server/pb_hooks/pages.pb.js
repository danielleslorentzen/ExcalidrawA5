/// <reference path="../pb_data/types.d.ts" />

// Pages carry a content revision (`rev`) so two devices can't silently
// overwrite each other's drawing:
// - a new page starts at rev 1;
// - an update that changes `elements` must send rev = current + 1, otherwise it
//   fails with 409, and the app asks which copy to keep;
// - an update that only changes metadata (title, position, paper…) keeps rev as it is.
//
// Pages and sections may only move to a notebook the user can edit, and a
// page's section must belong to the page's notebook.

onRecordCreateRequest((e) => {
  const a5 = require(`${__hooks}/a5.js`);
  const section = e.app.findRecordById("sections", e.record.getString("section"));
  if (section.getString("notebook") !== e.record.getString("notebook")) {
    throw new BadRequestError("The page's section is in another notebook.");
  }
  if (!e.hasSuperuserAuth()) {
    const nb = a5.findNotebook(e.app, e.record.getString("notebook"));
    if (!a5.canEdit(nb, e.auth?.id)) throw new ForbiddenError("You can't add pages to this notebook.");
  }
  e.record.set("rev", 1);
  e.next();
}, "pages");

onRecordUpdateRequest((e) => {
  const a5 = require(`${__hooks}/a5.js`);
  const original = e.record.original();
  const current = original.getInt("rev");
  const body = e.requestInfo().body;

  if ("elements" in body) {
    const sent = e.record.getInt("rev");
    if (sent !== current + 1) {
      // The app re-reads the page to see the current version.
      throw new ApiError(409, "This page was changed on another device.");
    }
  } else {
    e.record.set("rev", current);
  }

  const notebook = e.record.getString("notebook");
  if (notebook !== original.getString("notebook") && !e.hasSuperuserAuth()) {
    const nb = a5.findNotebook(e.app, notebook);
    if (!a5.canEdit(nb, e.auth?.id)) throw new ForbiddenError("You can't move pages to that notebook.");
  }
  const section = e.app.findRecordById("sections", e.record.getString("section"));
  if (section.getString("notebook") !== notebook) {
    throw new BadRequestError("The page's section is in another notebook.");
  }
  e.next();
}, "pages");

onRecordUpdateRequest((e) => {
  const a5 = require(`${__hooks}/a5.js`);
  const notebook = e.record.getString("notebook");
  if (notebook !== e.record.original().getString("notebook") && !e.hasSuperuserAuth()) {
    const nb = a5.findNotebook(e.app, notebook);
    if (!a5.canEdit(nb, e.auth?.id)) throw new ForbiddenError("You can't move sections to that notebook.");
  }
  e.next();
}, "sections");

// When a section moves to another notebook, its pages move with it.
onRecordAfterUpdateSuccess((e) => {
  const notebook = e.record.getString("notebook");
  if (notebook === e.record.original().getString("notebook")) return e.next();
  const pages = e.app.findRecordsByFilter("pages", "section = {:id}", "", 0, 0, { id: e.record.id });
  for (const page of pages) {
    page.set("notebook", notebook);
    e.app.save(page);
  }
  e.next();
}, "sections");
