import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it("reports startup failure after its sibling is terminated", async () => {
  const directory = await mkdtemp(join(tmpdir(), "eventual-process-test-"));
  const sibling = join(directory, "package-manager.cjs");
  await writeFile(sibling, "setInterval(() => {}, 1000);");
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(process.execPath, ["scripts/dev.mjs"], {
        cwd: new URL("../", import.meta.url),
        env: { ...process.env, npm_execpath: sibling, API_PORT: "0" },
        stdio: "ignore",
      });
      child.on("error", reject);
      child.on("exit", resolve);
    });
    expect(code).toBe(1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 10000);
