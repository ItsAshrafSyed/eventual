import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
const pnpm = process.env.npm_execpath;
if (!pnpm) throw new Error("Run with pnpm dev");
const root = fileURLToPath(new URL("../", import.meta.url));
const production = process.argv.includes("--production");
const demo = process.argv.includes("--demo");
if(demo && production)throw new Error("Choose production or the isolated local demo");
const packageCommand =
  pnpm.endsWith(".js") || pnpm.endsWith(".cjs") ? process.execPath : pnpm;
const packageArgs = packageCommand === process.execPath ? [pnpm] : [];
const children = [
  spawn(
    process.execPath,
    demo ? ["probes/run-local-demo.mjs"] : ["--env-file-if-exists=.env", "apps/server/src/main.ts"],
    { cwd: root, stdio: "inherit", env: demo ? {...process.env,API_PORT:"8787",APP_ORIGIN:"http://localhost:3000"}:process.env },
  ),
  spawn(
    packageCommand,
    [...packageArgs, "--filter", "@eventual/web", production ? "start" : "dev"],
    {
      cwd: root,
      stdio: "inherit",
      env: { ...process.env, ...(demo?{API_PORT:"8787",APP_ORIGIN:"http://localhost:3000"}:{}), WATCHPACK_POLLING: "true" },
    },
  ),
];
let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
for (const child of children) {
  child.on("error", (error) => {
    process.stderr.write(error.message + "\n");
    stop();
    process.exitCode = 1;
  });
  child.on("exit", (code) => {
    if (!stopping && code) process.exitCode = code;
    stop();
  });
}
