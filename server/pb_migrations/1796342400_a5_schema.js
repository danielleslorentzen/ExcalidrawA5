/// <reference path="../pb_data/types.d.ts" />

// A5 Excalidraw notebooks: notebooks → sections → pages, plus image files.
// Ids are made by the app (15 chars of [a-z0-9]) and kept as-is here.
//
// Who can do what (a notebook's rights carry down to its sections, pages and files):
//   owner     everything, including sharing and deleting the notebook
//   editors   read and change contents, add images
//   viewers   read only
// Sharing (editors/viewers) is changed only through POST /api/a5/share (pb_hooks/share.pb.js).

migrate(
  (app) => {
    const users = app.findCollectionByNameOrId("users");
    users.createRule = null; // no public sign-up: accounts are created by you
    app.save(users);

    // Every rule starts with SIGNED_IN: on a notebook with no editors or viewers,
    // `editors.id ?= @request.auth.id` is also true for a visitor who isn't signed in.
    const SIGNED_IN = "@request.auth.id != ''";
    const READ_NB = `${SIGNED_IN} && (owner = @request.auth.id || editors.id ?= @request.auth.id || viewers.id ?= @request.auth.id)`;
    const READ = `${SIGNED_IN} && (notebook.owner = @request.auth.id || notebook.editors.id ?= @request.auth.id || notebook.viewers.id ?= @request.auth.id)`;
    const EDIT = `${SIGNED_IN} && (notebook.owner = @request.auth.id || notebook.editors.id ?= @request.auth.id)`;
    const NOT_SHARING = "@request.body.editors:isset = false && @request.body.viewers:isset = false";
    const dates = [
      { type: "autodate", name: "created", onCreate: true },
      { type: "autodate", name: "updated", onCreate: true, onUpdate: true },
    ];

    const notebooks = new Collection({
      type: "base",
      name: "notebooks",
      listRule: READ_NB,
      viewRule: READ_NB,
      createRule: `${SIGNED_IN} && owner = @request.auth.id && ${NOT_SHARING}`,
      updateRule: `${SIGNED_IN} && (owner = @request.auth.id || editors.id ?= @request.auth.id) && @request.body.owner:isset = false && ${NOT_SHARING}`,
      deleteRule: `${SIGNED_IN} && owner = @request.auth.id`,
      fields: [
        { type: "relation", name: "owner", required: true, collectionId: users.id, maxSelect: 1, cascadeDelete: true },
        { type: "text", name: "title", required: true, max: 200 },
        { type: "text", name: "color", max: 20 },
        { type: "text", name: "position", required: true, max: 200 },
        { type: "json", name: "defaults", maxSize: 2000 },
        { type: "relation", name: "editors", collectionId: users.id, maxSelect: 50 },
        { type: "relation", name: "viewers", collectionId: users.id, maxSelect: 50 },
        ...dates,
      ],
    });
    app.save(notebooks);

    const sections = new Collection({
      type: "base",
      name: "sections",
      listRule: READ,
      viewRule: READ,
      createRule: EDIT,
      updateRule: EDIT,
      deleteRule: EDIT,
      fields: [
        { type: "relation", name: "notebook", required: true, collectionId: notebooks.id, maxSelect: 1, cascadeDelete: true },
        { type: "text", name: "name", required: true, max: 200 },
        { type: "text", name: "color", max: 20 },
        { type: "text", name: "position", required: true, max: 200 },
        ...dates,
      ],
      indexes: ["CREATE INDEX idx_sections_notebook ON sections (notebook)"],
    });
    app.save(sections);

    const pages = new Collection({
      type: "base",
      name: "pages",
      listRule: READ,
      viewRule: READ,
      createRule: EDIT,
      updateRule: EDIT,
      deleteRule: EDIT,
      fields: [
        { type: "relation", name: "notebook", required: true, collectionId: notebooks.id, maxSelect: 1, cascadeDelete: true },
        { type: "relation", name: "section", required: true, collectionId: sections.id, maxSelect: 1, cascadeDelete: true },
        { type: "text", name: "title", max: 300 },
        { type: "text", name: "position", required: true, max: 200 },
        { type: "select", name: "orientation", required: true, values: ["portrait", "landscape"], maxSelect: 1 },
        { type: "select", name: "binding", required: true, values: ["left", "right", "none"], maxSelect: 1 },
        { type: "select", name: "paper", required: true, values: ["blank", "dots", "lines", "grid"], maxSelect: 1 },
        // Content revision: goes up by exactly one with every change to `elements` (pb_hooks/pages.pb.js).
        { type: "number", name: "rev", onlyInt: true, min: 0 },
        // The drawing (Excalidraw elements). Images are separate `files` records.
        { type: "json", name: "elements", maxSize: 10 * 1024 * 1024 },
        ...dates,
      ],
      indexes: ["CREATE INDEX idx_pages_notebook ON pages (notebook)", "CREATE INDEX idx_pages_section ON pages (section)"],
    });
    app.save(pages);

    const files = new Collection({
      type: "base",
      name: "files",
      listRule: READ,
      viewRule: READ,
      createRule: EDIT,
      updateRule: null, // images never change once uploaded
      deleteRule: null, // unused images are cleaned up by pb_hooks/files.pb.js
      fields: [
        { type: "relation", name: "notebook", required: true, collectionId: notebooks.id, maxSelect: 1, cascadeDelete: true },
        // Excalidraw's id for the image: the SHA-1 of its bytes (older images may have random ids).
        { type: "text", name: "fileId", required: true, max: 64, pattern: "^[A-Za-z0-9_-]+$" },
        { type: "text", name: "mimeType", required: true, max: 100 },
        {
          type: "file",
          name: "file",
          required: true,
          maxSelect: 1,
          maxSize: 25 * 1024 * 1024,
          mimeTypes: ["image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml", "image/bmp", "image/x-icon", "image/avif", "image/jfif"],
          // Downloads need a short-lived file token, not just the URL.
          protected: true,
        },
        ...dates,
      ],
      indexes: ["CREATE UNIQUE INDEX idx_files_notebook_fileId ON files (notebook, fileId)"],
    });
    app.save(files);
  },
  (app) => {
    for (const name of ["files", "pages", "sections", "notebooks"]) {
      app.delete(app.findCollectionByNameOrId(name));
    }
  },
);
