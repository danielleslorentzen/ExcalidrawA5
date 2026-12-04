/// <reference path="../pb_data/types.d.ts" />

// Images are uploaded once per notebook and never change. Ones that no page in
// their notebook uses any more are deleted after 30 days, so undo on another
// device, "keep both" after a conflict, and restoring an older backup still find
// their images for a while.

cronAdd("a5-unused-files", "30 4 * * *", () => {
  const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().replace("T", " ");
  const old = $app.findRecordsByFilter("files", "created < {:cutoff}", "notebook", 0, 0, { cutoff });
  const used = {}; // notebook id -> { fileId: true }
  let removed = 0;
  for (const file of old) {
    const notebook = file.getString("notebook");
    if (!used[notebook]) {
      used[notebook] = {};
      for (const page of $app.findRecordsByFilter("pages", "notebook = {:nb}", "", 0, 0, { nb: notebook })) {
        let elements = [];
        try {
          elements = JSON.parse(page.getString("elements") || "[]");
        } catch (_) {}
        for (const el of elements) if (el && el.type === "image" && el.fileId) used[notebook][el.fileId] = true;
      }
    }
    if (!used[notebook][file.getString("fileId")]) {
      $app.delete(file);
      removed++;
    }
  }
  if (removed) console.log(`a5-unused-files: removed ${removed} unused image(s)`);
});

// A file record must name an image by the fileId pages use; refuse duplicates
// with a clear message (the unique index would refuse them anyway).
onRecordCreateRequest((e) => {
  const fileId = e.record.getString("fileId");
  const notebook = e.record.getString("notebook");
  let existing = null;
  try {
    existing = e.app.findFirstRecordByFilter("files", "notebook = {:nb} && fileId = {:f}", { nb: notebook, f: fileId });
  } catch (_) {}
  if (existing) throw new ApiError(409, "This image is already uploaded to the notebook.", { fileId });
  e.next();
}, "files");
