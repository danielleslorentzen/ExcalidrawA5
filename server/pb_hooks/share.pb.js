/// <reference path="../pb_data/types.d.ts" />

// Sharing a notebook with other accounts on this server.
//
//   GET  /api/a5/share/{notebook}   who has access: { owner, editors, viewers, role }
//                                   (anyone who can read the notebook)
//   POST /api/a5/share              { notebook, email, role: "editor" | "viewer" | "none" }
//                                   (owner only; "none" removes access)
//
// Users can't list other users, so sharing goes by email through here.

routerAdd(
  "GET",
  "/api/a5/share/{notebook}",
  (e) => {
    const a5 = require(`${__hooks}/a5.js`);
    const nb = a5.findNotebook(e.app, e.request.pathValue("notebook"));
    const role = a5.roleIn(nb, e.auth?.id);
    if (!role) throw new NotFoundError("Notebook not found.");
    const people = (ids) => e.app.findRecordsByIds("users", ids).map(a5.person);
    return e.json(200, {
      role,
      owner: a5.person(e.app.findRecordById("users", nb.getString("owner"))),
      editors: people(nb.getStringSlice("editors")),
      viewers: people(nb.getStringSlice("viewers")),
    });
  },
  $apis.requireAuth("users"),
);

routerAdd(
  "POST",
  "/api/a5/share",
  (e) => {
    const a5 = require(`${__hooks}/a5.js`);
    const body = e.requestInfo().body;
    const nb = a5.findNotebook(e.app, String(body.notebook ?? ""));
    if (a5.roleIn(nb, e.auth?.id) !== "owner") throw new ForbiddenError("Only the notebook's owner can share it.");
    const role = String(body.role ?? "");
    if (!["editor", "viewer", "none"].includes(role)) throw new BadRequestError("role must be editor, viewer or none.");

    let user;
    try {
      user = e.app.findAuthRecordByEmail("users", String(body.email ?? "").trim());
    } catch (_) {
      throw new NotFoundError("No account on this server has that email.");
    }
    if (user.id === nb.getString("owner")) throw new BadRequestError("That's the notebook's owner.");

    const without = (field) => nb.getStringSlice(field).filter((id) => id !== user.id);
    const editors = without("editors");
    const viewers = without("viewers");
    if (role === "editor") editors.push(user.id);
    if (role === "viewer") viewers.push(user.id);
    nb.set("editors", editors);
    nb.set("viewers", viewers);
    e.app.save(nb);

    const people = (ids) => e.app.findRecordsByIds("users", ids).map(a5.person);
    return e.json(200, {
      role: "owner",
      owner: a5.person(e.auth),
      editors: people(editors),
      viewers: people(viewers),
    });
  },
  $apis.requireAuth("users"),
);
