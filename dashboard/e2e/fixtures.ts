// The e2e tests' fixtures: a dashboard server per test, started on the global setup's review data with the fake gh
// (fake/gh.ts) first on its PATH, the page opened as its owner, and the Claude session's side of the API.
import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { test as base, expect, type Page } from "@playwright/test";

import { type Scenario, scenario } from "./fake/github";

const here = resolve(import.meta.dirname, "..");
const fakeGh = resolve(import.meta.dirname, "fake", "gh.ts");
// A tiny grey square for every profile picture, since GitHub's hosts are not ours to call from a test.
const AVATAR = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mN89+7dfwAI3AOyBmbv1gAAAABJRU5ErkJggg==", "base64");

export type Call = { args: string[]; input?: string };

export type Github = {
  // The scenario as the fake holds it now, after whatever the page has changed.
  read(): Scenario;
  // Changes the scenario; the fake reads it again on the server's next call.
  set(change: Partial<Scenario> | ((s: Scenario) => void)): void;
  // Every gh call the server has made, in order.
  calls(): Call[];
  // The gh calls whose arguments, joined by spaces, contain each of `parts`.
  callsWith(...parts: string[]): Call[];
};

export type Dashboard = { origin: string; link: string; token: string; dir: string };

export type Session = {
  get<T = unknown>(path: string): Promise<T>;
  post<T = unknown>(path: string, body?: unknown): Promise<T>;
  // Listens as scripts/listen.mjs does, so the page sees a session; each frame it gets lands in `frames`.
  listen(): Promise<{ frames: string[]; next(match?: RegExp): Promise<string> }>;
};

type Options = {
  // Which of the global setup's data folders to serve: rich is the work layer as acme/blog#128.
  data: "rich" | "work" | "stack";
  // Changes to the default scenario before the server starts. Playwright takes a function here for a fixture, so a
  // change that needs the scenario itself goes through `gh.set` in the test.
  github: Partial<Scenario>;
  serverArgs: string[];
};

type Fixtures = Options & {
  gh: Github;
  dashboard: Dashboard;
  session: Session;
  // Console errors, page errors and CSP violations; each test fails if any are left at its end.
  problems: string[];
  // Lets through console errors that match, such as the failed request a test sets up.
  allowErrors(pattern: RegExp): void;
  allowed: RegExp[];
};

export const test = base.extend<Fixtures>({
  data: ["rich", { option: true }],
  github: [{}, { option: true }],
  serverArgs: [[], { option: true }],

  gh: async ({ data, github }, use, info) => {
    const dir = info.outputPath("gh");
    mkdirSync(dir, { recursive: true });
    const statePath = join(dir, "scenario.json");
    const logPath = join(dir, "calls.jsonl");
    const fx = fixtureDir();
    const head = JSON.parse(readFileSync(join(fx, data, "hunks.json"), "utf8")).meta.headSha as string;
    const start = scenario(head);
    apply(start, github);
    writeFileSync(statePath, JSON.stringify(start, null, 2));
    writeFileSync(logPath, "");
    const calls = () =>
      readFileSync(logPath, "utf8")
        .split("\n")
        .filter(Boolean)
        .map(line => JSON.parse(line) as Call);
    await use({
      read: () => JSON.parse(readFileSync(statePath, "utf8")),
      set: change => {
        const now = JSON.parse(readFileSync(statePath, "utf8"));
        apply(now, change);
        writeFileSync(statePath, JSON.stringify(now, null, 2));
      },
      calls,
      callsWith: (...parts) => calls().filter(call => parts.every(part => call.args.join(" ").includes(part))),
    });
  },

  dashboard: async ({ data, gh: _gh, serverArgs }, use, info) => {
    const dir = mkdtempSync(join(tmpdir(), "prg-e2e-server-"));
    const bin = join(dir, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "gh"), `#!/bin/sh\nexec bun "${fakeGh}" "$@"\n`);
    chmodSync(join(bin, "gh"), 0o755);
    const fx = fixtureDir();
    const state = join(dir, "state", "review.json");
    mkdirSync(join(dir, "state"), { mode: 0o700 });
    const ghDir = info.outputPath("gh");
    const child = spawn(
      "bun",
      [
        "run",
        "server/index.ts",
        "--state",
        state,
        "--data",
        join(fx, data),
        "--repo",
        join(fx, "repo"),
        "--static",
        "build",
        ...serverArgs,
      ],
      {
        cwd: here,
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          CLAUDE_CONFIG_DIR: join(dir, "claude"),
          PRG_FAKE: join(ghDir, "scenario.json"),
          PRG_FAKE_LOG: join(ghDir, "calls.jsonl"),
          CLAUDE_CODE_MESSAGING_SOCKET: "",
          CLAUDE_CODE_MESSAGING_TOKEN: "",
          LINEAR_API_KEY: "",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let log = "";
    child.stdout?.on("data", chunk => {
      log += chunk;
    });
    child.stderr?.on("data", chunk => {
      log += chunk;
    });
    const started = await waitForState(state, child, () => log);
    await use({ ...started, dir });
    await stop(child, started);
    if (info.status !== info.expectedStatus) {
      await info.attach("server.log", { body: log, contentType: "text/plain" });
    }
    rmSync(dir, { recursive: true, force: true });
  },

  session: async ({ dashboard }, use) => {
    const headers = { Authorization: `Bearer ${dashboard.token}`, "content-type": "application/json" };
    const answer = async (response: Response) => {
      const text = await response.text();
      if (!response.ok) {
        throw new Error(`${response.url}: ${response.status} ${text}`);
      }
      return (text ? JSON.parse(text) : null) as never;
    };
    const sockets: WebSocket[] = [];
    await use({
      get: async path => answer(await fetch(`${dashboard.origin}/api/${path}`, { headers })),
      post: async (path, body) =>
        answer(await fetch(`${dashboard.origin}/api/${path}`, { method: "POST", headers, body: JSON.stringify(body ?? {}) })),
      listen: async () => {
        const socket = new WebSocket(`${dashboard.origin.replace(/^http/, "ws")}/api/session/ws?t=${dashboard.token}`);
        sockets.push(socket);
        const frames: string[] = [];
        socket.onmessage = event => {
          frames.push(String(event.data));
          socket.send("ok");
        };
        await new Promise((done, failed) => {
          socket.onopen = done;
          socket.onerror = failed;
        });
        const next = async (match = /./) => {
          await expect.poll(() => frames.some(frame => match.test(frame)), { message: `a frame matching ${match}` }).toBe(true);
          return frames.find(frame => match.test(frame)) as string;
        };
        return { frames, next };
      },
    });
    for (const socket of sockets) {
      socket.close();
    }
  },

  // biome-ignore lint/correctness/noEmptyPattern: Playwright reads a fixture's dependencies from this pattern
  allowed: async ({}, use) => {
    await use([]);
  },

  allowErrors: async ({ allowed }, use) => {
    await use(pattern => allowed.push(pattern));
  },

  problems: async ({ allowed }, use) => {
    const problems: string[] = [];
    await use(problems);
    expect(
      problems.filter(problem => !allowed.some(pattern => pattern.test(problem))),
      "console errors, page errors or CSP violations",
    ).toEqual([]);
  },

  // The owner's page: the context opens the single-use owner link once, then goes to the hash the test asks for.
  page: async ({ context, dashboard, problems }, use) => {
    await context.route(/\/avatar\/[^/?]+/, route => route.fulfill({ status: 200, contentType: "image/png", body: AVATAR }));
    const page = await context.newPage();
    await page.addInitScript(() => {
      document.addEventListener("securitypolicyviolation", event => {
        console.error(`CSP violation: ${event.violatedDirective} blocked ${event.blockedURI}`);
      });
    });
    page.on("pageerror", error => problems.push(`page error: ${error.message}`));
    page.on("console", message => {
      if (message.type() === "error") {
        problems.push(`console: ${message.text()}`);
      }
    });
    await page.goto(dashboard.link);
    await page.getByRole("banner").waitFor();
    await use(page);
  },
});

export { expect };

// Goes to a hash on the page's own origin, as a link inside the page would: `#128/diff`, `#128/guide/f3h1`.
export async function go(page: Page, hash: string) {
  await page.goto(`${new URL(page.url()).origin}/${hash}`);
  await page.getByRole("banner").waitFor();
}

function fixtureDir() {
  const fx = process.env.PRG_E2E_FX;
  if (!fx) {
    throw new Error("PRG_E2E_FX isn't set: run the tests with `bunx playwright test`, whose global setup builds the fixture");
  }
  return fx;
}

function apply(s: Scenario, change: Partial<Scenario> | ((s: Scenario) => void)) {
  if (typeof change === "function") {
    change(s);
  } else {
    Object.assign(s, change);
  }
}

async function waitForState(path: string, child: ChildProcess, log: () => string) {
  for (let i = 0; i < 200; i++) {
    if (child.exitCode !== null) {
      throw new Error(`the server exited with ${child.exitCode}:\n${log()}`);
    }
    if (existsSync(path)) {
      try {
        return JSON.parse(readFileSync(path, "utf8")) as Omit<Dashboard, "dir">;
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
