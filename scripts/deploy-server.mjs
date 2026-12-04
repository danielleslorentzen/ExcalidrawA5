// Builds the app and deploys it to the home server with the restricted deploy
// key: the server only accepts pb_public/, pb_migrations/ and pb_hooks/ and
// restarts the app when the schema or server rules changed
// (server/deploy/a5-deploy.sh, set up as described in server/README.md).
//
//   npm run deploy:server              build, then deploy
//   npm run deploy:server -- --no-build
//
// Where to deploy: server/deploy.local.json (not in git); key is optional:
//   { "host": "<server>", "user": "<user>", "key": "~/.ssh/a5_deploy" }
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const server = path.join(root, "server");
const configFile = path.join(server, "deploy.local.json");
const config = {
  key: "~/.ssh/a5_deploy",
  ...(existsSync(configFile) ? JSON.parse(readFileSync(configFile, "utf8")) : {}),
};
const key = config.key.replace(/^~(?=$|[\\/])/, os.homedir());
const args = process.argv.slice(2);
// For testing the pipeline without a server: --via "<command that reads the tar on stdin>".
const via = args.includes("--via") ? args[args.indexOf("--via") + 1] : null;

if (!via && !(config.host && config.user)) {
  console.error('Say where to deploy in server/deploy.local.json: { "host": "<server>", "user": "<user>" }');
  console.error('See "Deploying updates from this PC" in server/README.md.');
  process.exit(1);
}

if (!args.includes("--no-build")) {
  const build = spawnSync("npm", ["run", "build:server"], { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
  if (build.status !== 0) process.exit(build.status ?? 1);
}
if (!existsSync(path.join(server, "pb_public", "index.html"))) {
  console.error("server/pb_public is empty: run npm run build:server first.");
  process.exit(1);
}
if (!via && !existsSync(key)) {
  console.error(`No deploy key at ${key}. See "Deploying updates from this PC" in server/README.md.`);
  process.exit(1);
}

console.log(via ? `Deploying through: ${via}` : `Deploying to ${config.user}@${config.host}…`);
const tar = spawn("tar", ["-czf", "-", "--exclude=.gitkeep", "pb_public", "pb_migrations", "pb_hooks"], {
  cwd: server,
  stdio: ["ignore", "pipe", "inherit"],
});
const target = via
  ? spawn(via, { shell: true, stdio: ["pipe", "inherit", "inherit"] })
  : spawn(
      "ssh",
      ["-i", key, "-o", "IdentitiesOnly=yes", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", `${config.user}@${config.host}`, "deploy"],
      { stdio: ["pipe", "inherit", "inherit"] },
    );
tar.stdout.pipe(target.stdin);

const exitOf = (p) => new Promise((resolve) => p.on("close", (code) => resolve(code ?? 1)));
const [tarCode, code] = await Promise.all([exitOf(tar), exitOf(target)]);
if (tarCode !== 0) {
  console.error("Packing the app failed.");
  process.exit(tarCode);
}
if (code !== 0) {
  console.error(`Deploy failed (exit ${code}).`);
  process.exit(code);
}
console.log("Deployed.");
