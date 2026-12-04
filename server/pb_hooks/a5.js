// Shared helpers for the A5 notebook hooks. Load inside a handler with:
//   const a5 = require(`${__hooks}/a5.js`);
// (PocketBase runs each handler in its own context, so top-level code in a
// .pb.js file isn't visible inside handlers.)

/** "owner" | "editor" | "viewer" | null for a user and a notebook record. */
function roleIn(notebook, userId) {
  if (!notebook || !userId) return null;
  if (notebook.getString("owner") === userId) return "owner";
  if (notebook.getStringSlice("editors").includes(userId)) return "editor";
  if (notebook.getStringSlice("viewers").includes(userId)) return "viewer";
  return null;
}

const canEdit = (notebook, userId) => ["owner", "editor"].includes(roleIn(notebook, userId));

function findNotebook(app, id) {
  try {
    return app.findRecordById("notebooks", id);
  } catch (_) {
    return null;
  }
}

/** Public details of a user, for listing who a notebook is shared with. */
function person(user) {
  return { id: user.id, name: user.getString("name"), email: user.email() };
}

module.exports = { roleIn, canEdit, findNotebook, person };
