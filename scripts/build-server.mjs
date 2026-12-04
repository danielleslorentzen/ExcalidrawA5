// Builds the web app to be served by PocketBase itself (server/pb_public), at
// the root of its own address instead of GitHub Pages' /ExcalidrawA5/.
//
//   npm run build:server
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "server", "pb_public");
const run = spawnSync("npm", ["run", "build"], {
  cwd: root,
  stdio: "inherit",
  shell: process.platform === "win32",
  env: { ...process.env, BASE_PATH: "/", OUT_DIR: outDir, VITE_SAME_ORIGIN_SERVER: "1" },
});
writeFileSync(path.join(outDir, ".gitkeep"), "");
process.exit(run.status ?? 1);
