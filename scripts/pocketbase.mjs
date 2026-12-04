// Runs the notebook backend (PocketBase) locally for development.
//
//   npm run server            downloads the pinned PocketBase once into server/bin/, then serves
//                             http://127.0.0.1:8090 with the schema and hooks from server/
//   npm run server -- <args>  passes other PocketBase commands through (e.g. superuser create …)
//
// server/ mirrors /srv/apps/notebooks on the home server (see server/README.md).
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PB_VERSION = "0.43.0";
// Releases after 0.40.x are published here rather than on GitHub.
const RELEASES = "https://ganigeorgiev.com/meta/pocketbase/pocketbase/download";
// SHA-256 of each release zip, pinned here rather than fetched from the same host.
const SHA256 = {
  [`pocketbase_${PB_VERSION}_windows_amd64.zip`]: "394d2f5894dd01a9a0ea96c5cd87b81a6f4a6d17e0a6dd4551a4dc09aec231a2",
  [`pocketbase_${PB_VERSION}_windows_arm64.zip`]: "270eb5cbbfd88d2b058732d1e78eb0eab9f4b80daec6a4364b78035a4f56376e",
  [`pocketbase_${PB_VERSION}_linux_amd64.zip`]: "ee919171755ee3fadec1dbf127010263157b6390fb4b1158902a5b1d8a816156",
  [`pocketbase_${PB_VERSION}_linux_arm64.zip`]: "81c07246885c3f257f6b325b65fb9658341e576bbb638cc0eedc1059849a169b",
  [`pocketbase_${PB_VERSION}_darwin_amd64.zip`]: "001f4bc226e71781495b82a1db4e54c924672ffff4507fe340889a24b518b5ae",
  [`pocketbase_${PB_VERSION}_darwin_arm64.zip`]: "461701ff53515564bf15d43feb7d172b92dfa4659be677c085914c442f61655f",
};

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const server = path.join(root, "server");
const bin = path.join(server, "bin");
const win = process.platform === "win32";
const exe = path.join(bin, win ? "pocketbase.exe" : "pocketbase");
const versionFile = path.join(bin, "VERSION");

function platformAsset() {
  const os = { win32: "windows", darwin: "darwin", linux: "linux" }[process.platform];
  const arch = { x64: "amd64", arm64: "arm64" }[process.arch];
  if (!os || !arch) throw new Error(`No PocketBase build for ${process.platform}/${process.arch}`);
  return `pocketbase_${PB_VERSION}_${os}_${arch}.zip`;
}

async function download() {
  const asset = platformAsset();
  console.log(`Downloading PocketBase ${PB_VERSION} (${asset})…`);
  const res = await fetch(`${RELEASES}/v${PB_VERSION}/${asset}`);
  if (!res.ok) throw new Error(`${res.status} for ${asset}`);
  const zip = await res.arrayBuffer();
  const expected = SHA256[asset];
  const actual = createHash("sha256").update(Buffer.from(zip)).digest("hex");
  if (!expected || expected !== actual) throw new Error(`Checksum mismatch for ${asset}: expected ${expected}, got ${actual}`);

  mkdirSync(bin, { recursive: true });
  const zipPath = path.join(bin, asset);
  writeFileSync(zipPath, Buffer.from(zip));
  const unzip = win
    ? spawnSync("powershell", ["-NoProfile", "-Command", `Expand-Archive -Force -LiteralPath '${zipPath}' -DestinationPath '${bin}'`], { stdio: "inherit" })
    : spawnSync("unzip", ["-o", zipPath, "-d", bin], { stdio: "inherit" });
  if (unzip.status !== 0) throw new Error("Unzipping PocketBase failed");
  rmSync(zipPath);
  writeFileSync(versionFile, PB_VERSION);
}

const installed = existsSync(exe) && existsSync(versionFile) && readFileSync(versionFile, "utf8").trim() === PB_VERSION;
if (!installed) await download();

const dirs = [
  `--dir=${path.join(server, "pb_data")}`,
  `--migrationsDir=${path.join(server, "pb_migrations")}`,
  `--hooksDir=${path.join(server, "pb_hooks")}`,
  `--publicDir=${path.join(server, "pb_public")}`,
];
const args = process.argv.slice(2);
const command = args.length ? [...args, ...dirs] : ["serve", "--http=127.0.0.1:8090", ...dirs];
const child = spawn(exe, command, { stdio: "inherit" });
child.on("exit", (code) => process.exit(code ?? 0));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
