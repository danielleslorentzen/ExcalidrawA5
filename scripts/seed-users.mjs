// Creates a local superuser and two test accounts on the dev PocketBase
// (npm run server must be running). Credentials are generated once and kept in
// server/.env.local (gitignored), which this script reuses on later runs.
//
//   npm run seed-users
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const envFile = path.join(root, "server", ".env.local");
const URL_ = process.env.PB_URL ?? "http://127.0.0.1:8090";

const env = existsSync(envFile)
  ? Object.fromEntries(
      readFileSync(envFile, "utf8")
        .split(/\r?\n/)
        .filter((l) => l.includes("="))
        .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
    )
  : {};
const secret = () => randomBytes(12).toString("base64url");
const creds = {
  PB_SUPERUSER_EMAIL: env.PB_SUPERUSER_EMAIL ?? "admin@a5.test",
  PB_SUPERUSER_PASSWORD: env.PB_SUPERUSER_PASSWORD ?? secret(),
  A5_USER_A_EMAIL: env.A5_USER_A_EMAIL ?? "alice@a5.test",
  A5_USER_A_PASSWORD: env.A5_USER_A_PASSWORD ?? secret(),
  A5_USER_B_EMAIL: env.A5_USER_B_EMAIL ?? "bob@a5.test",
  A5_USER_B_PASSWORD: env.A5_USER_B_PASSWORD ?? secret(),
};
writeFileSync(envFile, Object.entries(creds).map(([k, v]) => `${k}=${v}`).join("\n") + "\n");

const pb = spawnSync(process.execPath, [path.join(root, "scripts", "pocketbase.mjs"), "superuser", "upsert", creds.PB_SUPERUSER_EMAIL, creds.PB_SUPERUSER_PASSWORD], {
  stdio: "inherit",
});
if (pb.status !== 0) process.exit(pb.status ?? 1);

const api = async (method, p, body, token) => {
  const res = await fetch(URL_ + p, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
};

const admin = await api("POST", "/api/collections/_superusers/auth-with-password", {
  identity: creds.PB_SUPERUSER_EMAIL,
  password: creds.PB_SUPERUSER_PASSWORD,
});
if (admin.status !== 200) throw new Error(`Superuser login failed (${admin.status}); is npm run server running?`);
const token = admin.data.token;

for (const [who, name] of [["A", "Alice"], ["B", "Bob"]]) {
  const email = creds[`A5_USER_${who}_EMAIL`];
  const password = creds[`A5_USER_${who}_PASSWORD`];
  const existing = await api("GET", `/api/collections/users/records?filter=${encodeURIComponent(`email="${email}"`)}`, null, token);
  const record = { email, name, password, passwordConfirm: password, verified: true, emailVisibility: true };
  const res = existing.data.items?.length
    ? await api("PATCH", `/api/collections/users/records/${existing.data.items[0].id}`, record, token)
    : await api("POST", "/api/collections/users/records", record, token);
  if (res.status !== 200) throw new Error(`Creating ${email} failed: ${JSON.stringify(res.data)}`);
  console.log(`User ${name} <${email}> ready.`);
}
console.log(`Credentials are in ${path.relative(root, envFile)}.`);
