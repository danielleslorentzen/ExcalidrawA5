// Integration test for the notebook backend's rules and hooks, against the
// local server (npm run server; npm run seed-users once). Leaves no data behind.
//
//   npm run test:server
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, randomBytes } from "node:crypto";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = Object.fromEntries(
  readFileSync(path.join(root, "server", ".env.local"), "utf8")
    .split(/\r?\n/)
    .filter((l) => l.includes("="))
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
);
const URL_ = process.env.PB_URL ?? "http://127.0.0.1:8090";
const id = () => {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  return [...randomBytes(15)].map((b) => chars[b % 36]).join("");
};

let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `  ${detail}`}`);
  if (!ok) failures++;
};

async function api(token, method, p, body) {
  const isForm = body instanceof FormData;
  const res = await fetch(URL_ + p, {
    method,
    headers: { ...(token ? { authorization: token } : {}), ...(body && !isForm ? { "content-type": "application/json" } : {}) },
    body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
  });
  const text = await res.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: res.status, data };
}
const login = async (email, password, coll = "users") =>
  (await api(null, "POST", `/api/collections/${coll}/auth-with-password`, { identity: email, password })).data;

const alice = await login(env.A5_USER_A_EMAIL, env.A5_USER_A_PASSWORD);
const bob = await login(env.A5_USER_B_EMAIL, env.A5_USER_B_PASSWORD);
const admin = await login(env.PB_SUPERUSER_EMAIL, env.PB_SUPERUSER_PASSWORD, "_superusers");
const A = alice.token;
const B = bob.token;
const rec = (c) => `/api/collections/${c}/records`;

const nbId = id();
const nb2Id = id();
const secId = id();
const sec2Id = id();
const pageId = id();
try {
  // --- creating ---
  let r = await api(A, "POST", rec("notebooks"), { id: nbId, owner: alice.record.id, title: "Test", position: "a0", defaults: {} });
  check("owner creates a notebook with their own id", r.status === 200 && r.data.id === nbId, JSON.stringify(r.data));
  r = await api(A, "POST", rec("notebooks"), { id: id(), owner: bob.record.id, title: "x", position: "a0" });
  check("can't create a notebook owned by someone else", r.status >= 400);
  r = await api(A, "POST", rec("notebooks"), { id: id(), owner: alice.record.id, title: "x", position: "a0", editors: [bob.record.id] });
  check("can't share by writing editors directly", r.status >= 400);
  await api(A, "POST", rec("notebooks"), { id: nb2Id, owner: alice.record.id, title: "Second", position: "a1" });
  await api(A, "POST", rec("sections"), { id: secId, notebook: nbId, name: "S", position: "a0" });
  await api(A, "POST", rec("sections"), { id: sec2Id, notebook: nb2Id, name: "S2", position: "a0" });

  const page = { id: pageId, notebook: nbId, section: secId, title: "P", position: "a0", orientation: "portrait", binding: "left", paper: "dots", rev: 7, elements: [] };
  r = await api(A, "POST", rec("pages"), page);
  check("new page starts at rev 1", r.status === 200 && r.data.rev === 1, JSON.stringify(r.data));
  r = await api(A, "POST", rec("pages"), { ...page, id: id(), section: sec2Id });
  check("page's section must be in its notebook", r.status === 400, JSON.stringify(r.data));

  // --- revisions ---
  r = await api(A, "PATCH", `${rec("pages")}/${pageId}`, { elements: [{ id: "x" }], rev: 2 });
  check("content update with rev+1 succeeds", r.status === 200 && r.data.rev === 2, JSON.stringify(r.data));
  r = await api(A, "PATCH", `${rec("pages")}/${pageId}`, { elements: [{ id: "y" }], rev: 2 });
  check("stale content update is refused with 409", r.status === 409, JSON.stringify(r.data));
  r = await api(A, "PATCH", `${rec("pages")}/${pageId}`, { title: "Renamed", rev: 99 });
  check("metadata update keeps rev", r.status === 200 && r.data.rev === 2 && r.data.title === "Renamed", JSON.stringify(r.data));

  // --- privacy and sharing ---
  r = await api(B, "GET", `${rec("pages")}/${pageId}`);
  check("another user can't see the page", r.status === 404);
  r = await api(B, "GET", rec("notebooks"));
  check("another user's notebook list is empty", r.data.totalItems === 0, JSON.stringify(r.data));
  for (const c of ["notebooks", "sections", "pages"]) {
    r = await api(null, "GET", rec(c));
    check(`signed-out visitors see no ${c}`, r.data.totalItems === 0, JSON.stringify(r.data).slice(0, 200));
  }
  r = await api(null, "GET", `${rec("pages")}/${pageId}`);
  check("signed-out visitors can't open a page", r.status === 404, `${r.status}`);
  r = await api(B, "POST", "/api/a5/share", { notebook: nbId, email: env.A5_USER_B_EMAIL, role: "editor" });
  check("only the owner can share", r.status === 403);
  r = await api(A, "POST", "/api/a5/share", { notebook: nbId, email: "nobody@a5.test", role: "viewer" });
  check("sharing with an unknown email says so", r.status === 404);

  r = await api(A, "POST", "/api/a5/share", { notebook: nbId, email: env.A5_USER_B_EMAIL, role: "viewer" });
  check("owner shares as viewer", r.status === 200 && r.data.viewers?.[0]?.email === env.A5_USER_B_EMAIL, JSON.stringify(r.data));
  r = await api(B, "GET", `${rec("pages")}/${pageId}`);
  check("viewer can read the page", r.status === 200);
  r = await api(B, "PATCH", `${rec("pages")}/${pageId}`, { elements: [], rev: 3 });
  check("viewer can't change the page", r.status === 404 || r.status === 403, `${r.status}`);
  r = await api(B, "GET", `/api/a5/share/${nbId}`);
  check("viewer sees who it's shared with", r.status === 200 && r.data.role === "viewer" && r.data.owner.email === env.A5_USER_A_EMAIL, JSON.stringify(r.data));

  r = await api(A, "POST", "/api/a5/share", { notebook: nbId, email: env.A5_USER_B_EMAIL, role: "editor" });
  check("owner makes them an editor", r.status === 200 && r.data.editors?.length === 1 && r.data.viewers?.length === 0);
  r = await api(B, "PATCH", `${rec("pages")}/${pageId}`, { elements: [{ id: "b" }], rev: 3 });
  check("editor can change the page", r.status === 200 && r.data.rev === 3, JSON.stringify(r.data));
  r = await api(B, "PATCH", `${rec("pages")}/${pageId}`, { notebook: nb2Id, section: sec2Id });
  check("editor can't move a page into a notebook they can't edit", r.status === 403, JSON.stringify(r.data));
  r = await api(B, "PATCH", `${rec("notebooks")}/${nbId}`, { viewers: [bob.record.id] });
  check("editor can't change sharing", r.status >= 400);
  r = await api(B, "DELETE", `${rec("notebooks")}/${nbId}`);
  check("editor can't delete the notebook", r.status >= 400);

  // --- images ---
  const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000" + "1f15c4890000000d49444154789c63f8cfc0f01f0005000201" + "a5f6a4b80000000049454e44ae426082", "hex");
  const fileId = createHash("sha1").update(png).digest("hex");
  const form = () => {
    const f = new FormData();
    f.set("notebook", nbId);
    f.set("fileId", fileId);
    f.set("mimeType", "image/png");
    f.set("file", new Blob([png], { type: "image/png" }), `${fileId}.png`);
    return f;
  };
  r = await api(B, "POST", rec("files"), form());
  check("editor uploads an image", r.status === 200, JSON.stringify(r.data));
  const fileRecord = r.data;
  r = await api(A, "POST", rec("files"), form());
  check("the same image isn't stored twice in a notebook", r.status === 409, JSON.stringify(r.data));
  const plain = await fetch(`${URL_}/api/files/files/${fileRecord.id}/${fileRecord.file}`);
  check("image needs a file token", plain.status === 404 || plain.status === 403, `${plain.status} ${plain.headers.get("content-type")} ${(await plain.text()).slice(0, 120)}`);
  const fileToken = (await api(A, "POST", "/api/files/token")).data.token;
  const withToken = await fetch(`${URL_}/api/files/files/${fileRecord.id}/${fileRecord.file}?token=${fileToken}`);
  const bytes = Buffer.from(await withToken.arrayBuffer());
  check("image downloads with a token and matches its fileId", withToken.status === 200 && createHash("sha1").update(bytes).digest("hex") === fileId);

  // --- moving a section moves its pages ---
  r = await api(A, "PATCH", `${rec("sections")}/${secId}`, { notebook: nb2Id });
  const moved = await api(A, "GET", `${rec("pages")}/${pageId}`);
  check("moving a section moves its pages", r.status === 200 && moved.data.notebook === nb2Id, JSON.stringify(moved.data));

  // --- unsharing ---
  await api(A, "PATCH", `${rec("sections")}/${secId}`, { notebook: nbId });
  r = await api(A, "POST", "/api/a5/share", { notebook: nbId, email: env.A5_USER_B_EMAIL, role: "none" });
  check("owner removes access", r.status === 200 && !r.data.editors.length && !r.data.viewers.length);
  r = await api(B, "GET", rec("notebooks"));
  check("the notebook disappears for them", r.data.totalItems === 0);
} finally {
  for (const n of [nbId, nb2Id]) await api(admin.token, "DELETE", `${rec("notebooks")}/${n}`);
  const left = await api(admin.token, "GET", `${rec("pages")}?filter=${encodeURIComponent(`id="${pageId}"`)}`);
  check("deleting a notebook deletes its pages", left.data.totalItems === 0);
}

console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
