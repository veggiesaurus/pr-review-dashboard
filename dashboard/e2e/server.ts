// Starts the dashboard's server on one of the global setup's data folders, with the fake gh (fake/gh.ts) first on its
// PATH answering from the scenario file, and fake reviewers (fake/reviewer.ts). Used by the e2e fixtures and by the Storybook capture.
import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const here = resolve(import.meta.dirname, "..");
const fakeGh = resolve(import.meta.dirname, "fake", "gh.ts");
const fakeReviewer = resolve(import.meta.dirname, "fake", "reviewer.ts");

export type Data = "rich" | "work" | "stack";

export type Server = {
  origin: string;
  link: string;
  token: string;
  // What the server printed, for a test that fails.
  log(): string;
  stop(): Promise<void>;
};

export function fixtureDir() {
  const fx = process.env.PRG_E2E_FX;
  if (!fx) {
    throw new Error("PRG_E2E_FX isn't set: run the tests with `bun run e2e`, whose global setup builds the fixture");
  }
  return fx;
}

// The commit a data folder's guide was built from, which the scenario's head has to be for posting to work.
export const headOf = (data: Data) => JSON.parse(readFileSync(join(fixtureDir(), data, "hunks.json"), "utf8")).meta.headSha as string;

export async function startServer({
  data,
  scenario,
  log: callLog,
  args = [],
}: {
  data: Data;
  // The fake gh's scenario file and call log.
  scenario: string;
  log: string;
  args?: string[];
}): Promise<Server> {
  const dir = mkdtempSync(join(tmpdir(), "prg-e2e-server-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), `#!/bin/sh\nexec bun "${fakeGh}" "$@"\n`);
  chmodSync(join(bin, "gh"), 0o755);
  // The reviewers' command lines too, so no test ever starts a real review.
  for (const name of ["claude", "agy"]) {
    writeFileSync(join(bin, name), `#!/bin/sh\nexec bun "${fakeReviewer}" ${name} "$@"\n`, { mode: 0o755 });
  }
  const fx = fixtureDir();
  const state = join(dir, "state", "review.json");
  mkdirSync(join(dir, "state"), { mode: 0o700 });
  const child = spawn(
    "bun",
    ["run", "server/index.ts", "--state", state, "--data", join(fx, data), "--repo", join(fx, "repo"), "--static", "build", ...args],
    {
      cwd: here,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        // Where a review by Gemini has its folder.
        XDG_CACHE_HOME: join(fx, "cache"),
        CLAUDE_CONFIG_DIR: join(dir, "claude"),
        PRG_FAKE: scenario,
        PRG_FAKE_LOG: callLog,
        CLAUDE_CODE_MESSAGING_SOCKET: "",
        CLAUDE_CODE_MESSAGING_TOKEN: "",
        LINEAR_API_KEY: "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  const take = (chunk: Buffer) => {
    output += chunk;
  };
  child.stdout?.on("data", take);
  child.stderr?.on("data", take);
  const log = () => output;
  const started = await waitForState(state, child, log);
  return {
    ...started,
    log,
    stop: async () => {
      await stop(child, started);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function waitForState(path: string, child: ChildProcess, log: () => string) {
  for (let i = 0; i < 200; i++) {
    if (child.exitCode !== null) {
      throw new Error(`the server exited with ${child.exitCode}:\n${log()}`);
    }
    if (existsSync(path)) {
      try {
        return JSON.parse(readFileSync(path, "utf8")) as { origin: string; link: string; token: string };
      } catch {
        // Written but not yet whole.
      }
    }
    await new Promise(done => setTimeout(done, 50));
  }
  throw new Error(`the server didn't start:\n${log()}`);
}

// Waits for the exit, since a server still shutting down writes into the folder being removed.
async function stop(child: ChildProcess, { origin, token }: { origin: string; token: string }) {
  if (child.exitCode !== null) {
    return;
  }
  const exited = new Promise(done => child.once("exit", done));
  await fetch(`${origin}/api/shutdown`, { method: "POST", headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
  const timer = setTimeout(() => child.kill(), 3000);
  await exited;
  clearTimeout(timer);
}
