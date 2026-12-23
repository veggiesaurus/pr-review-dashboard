import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

import { fitReport, type Message, reviewReportSchema } from "../shared/messages";
import type { Layer } from "../shared/payload";
import { REVIEWER_NAME, type ReviewEffort, type Reviewer, type ReviewersInfo, type ReviewRun } from "../shared/reviews";
import type { Runner } from "./comments";
import { childEnv, parseJson, run } from "./exec";
import { brief } from "./format";
import type { Store } from "./store";

const geminiPrompt = readFileSync(join(import.meta.dirname, "prompts", "gemini-review.md"), "utf8");
const REPORT_SCHEMA = JSON.stringify(z.toJSONSchema(reviewReportSchema, { target: "draft-7" }));
// Google's strongest for work across files, as `agy models` names it; each effort is a model of its own.
const GEMINI_MODEL = "gemini-4-neon";
const SHA = /^[0-9a-f]{40}$/;
const LIMIT_MS = 60 * 60_000;

export type ReviewBrief = { layers: Layer[]; dismissed: Message[]; open: Message[] };
type Command = { cmd: string[]; input?: string; env: Record<string, string | undefined> };

// What makes the child a session of its own. With these it would pass for the session that started the dashboard.
const SESSION_VARS = [
  "CLAUDECODE",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_SESSION_ID",
];

function reviewEnv(by: Reviewer) {
  // Gemini's CLI is another company's program, so it gets none of Claude's settings or keys.
  const drop = (name: string) => (by === "claude" ? SESSION_VARS.includes(name) : /^(CLAUDE|ANTHROPIC_)/.test(name));
  return Object.fromEntries(Object.entries(childEnv()).filter(([name]) => !drop(name)));
}

// What earlier reviews leave for this one, as a file the reviewer reads: findings quote code and people, so they are
// kept out of its instructions.
function knownText({ dismissed, open }: ReviewBrief) {
  return [
    ...(dismissed.length
      ? ["The author dismissed these in earlier reviews of this repository, or rated them noise or wrong:", ...dismissed.map(brief), ""]
      : []),
    ...(open.length ? ["These are still open from your earlier reviews of this change:", ...open.map(brief), ""] : []),
  ].join("\n");
}

const nameOf = (layer: Layer) => (layer.meta.number ? `#${layer.meta.number}` : layer.meta.head);

function aboutText(layers: Layer[]) {
  return layers
    .map(({ meta }) =>
      [
        `# ${meta.number ? `#${meta.number} ` : ""}${meta.title}`,
        "",
        meta.body || "(no description)",
        "",
        "Commits, oldest first:",
        "",
        ...meta.commits.map(c => `- ${c.replace(/\n+/g, "\n  ")}`),
      ].join("\n"),
    )
    .join("\n\n");
}

const KNOWN_RULE = (path: string) =>
  `${path} lists findings the author has dismissed and findings still open. Read it first. Don't report any of them again, in other words either, and if you leave out one you would have reported, say how many in the report's summary.`;

// The skill reports in prose; this is how its findings go into the report.
function claudeRules(context: string, known: boolean, layers: Layer[]) {
  return [
    "This run answers a review page, not a person at a terminal. Change nothing, and post nothing to GitHub.",
    ...(known ? [KNOWN_RULE(join(context, "known.md"))] : []),
    "Once the review is done, give every finding it reports in the structured output, most severe first. file is a path from the repository's root, and line a line of the new version of the file: check it against the diff.",
    "severity is high for wrong behaviour users will meet, medium for a real bug on a narrower path, and low for a cleanup or a nit. recommended is true on the findings worth acting on. patch is a few lines of unified diff, only when the fix is that small.",
    ...(layers.length > 1
      ? [
          `The review covers a stack of pull requests, and layer is the number of the one whose diff has the line: ${layers.map(l => `${nameOf(l)} at ${l.meta.headSha.slice(0, 12)}`).join(", ")}, bottom first. If --stack was ignored or found other layers than these, say so in summary.`,
        ]
      : []),
    "summary is two to four sentences to the author: which findings to act on and why. An empty list of findings is a fine answer.",
  ].join("\n");
}

// The model the user picked in their settings, which --restricted leaves unread.
function claudeModel(claudeDir?: string) {
  const path = claudeDir && join(claudeDir, "settings.json");
  const settings = path && existsSync(path) ? parseJson(readFileSync(path, "utf8")) : null;
  const { model } = (settings ?? {}) as { model?: unknown };
  return typeof model === "string" && model ? model : undefined;
}

type ClaudeRun = { claude: string; effort: ReviewEffort; layers: Layer[]; context: string; known: boolean; model?: string };

export function claudeCommand({ claude, effort, layers, context, known, model }: ClaudeRun): Command {
  const meta = layers[0]?.meta;
  // The commits the page shows rather than the PR's URL, whose head can have moved on since. A target turns --stack off.
  const target = layers.length > 1 ? "--stack" : `${meta?.mergeBase}...${meta?.headSha}`;
  return {
    cmd: [
      claude,
      "-p",
      // Typed as a command the skill answers in its own text format and leaves the schema alone, so Claude is asked to
      // run it instead, and then reports.
      `Run the code-review skill with the Skill tool, with exactly these arguments: ${effort} ${target}\nWhen it is done, report what it found in the structured output.`,
      "--output-format",
      "stream-json",
      "--verbose",
      "--json-schema",
      REPORT_SCHEMA,
      "--append-system-prompt",
      claudeRules(context, known, layers),
      "--add-dir",
      context,
      // A pull request can carry settings, hooks and MCP servers of its own, and -p starts without asking whether to
      // trust the folder. --restricted reads none of them, and keeps the file tools inside the two folders.
      "--restricted",
      "--strict-mcp-config",
      "--tools",
      "Bash,Read,Grep,Glob,Agent,Skill",
      // Whatever would ask is refused, since nobody is there to answer: Bash is left with git's reading commands.
      "--permission-mode",
      "dontAsk",
      "--allowedTools",
      "Skill(code-review *)",
      "Agent",
      ...(model ? ["--model", model] : []),
      "--no-session-persistence",
    ],
    env: reviewEnv("claude"),
  };
}

export function geminiText(layers: Layer[], context: string, has: { known: boolean; rules: boolean }) {
  const stacked = layers.length > 1;
  const diffs = layers.map(
    layer =>
      `- \`${join(context, `${layer.id}.diff`)}\` is the diff to review${stacked ? ` of ${nameOf(layer)}` : ""}, with some lines of context.`,
  );
  const fill: Record<string, string> = {
    CONTEXT: context,
    DIFFS: [
      ...diffs,
      ...(stacked
        ? [
            "- These pull requests are a stack, listed bottom first: each builds on the one before it, and the checkout is the top one. Review them all, and look for what only shows across them, such as a layer that breaks until a later one lands.",
          ]
        : []),
    ].join("\n"),
    KNOWN: has.known ? `- ${KNOWN_RULE(`\`${join(context, "known.md")}\``)}\n` : "",
    RULES: has.rules
      ? `- \`${join(context, "REVIEW.md")}\` has this repository's own rules for reviews, from its default branch. Follow them on what to report and how severe to call it, over what is said below.\n`
      : "",
    TRUST: has.rules ? "; only that REVIEW.md has a say in how you review" : "",
    LAYER: stacked ? "- `layer`: the number of the pull request whose diff has the line.\n" : "",
  };
  return geminiPrompt.replace(/\{([A-Z]+)\}/g, (all, name: string) => fill[name] ?? all);
}

// Files inside the checkout and the folder beside it can be read without asking; what would ask is refused, since
// nobody is there to answer. The rest is denied outright.
const GEMINI_SETTINGS = JSON.stringify({
  // "" is the mode that asks; without it agy takes auto, which edits files and runs commands by itself.
  agentMode: "",
  toolPermission: "request-review",
  allowNonWorkspaceAccess: false,
  permissions: { deny: ["write_file(*)", "command(*)", "read_url(*)", "execute_url(*)", "download_url(*)", "mcp(*)"] },
});

export function geminiCommand(agy: string, effort: ReviewEffort, text: string, context: string): Command {
  return {
    // The prompt goes in on stdin, where its length has no limit.
    cmd: [
      agy,
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--json-schema",
      REPORT_SCHEMA,
      "--settings",
      GEMINI_SETTINGS,
      "--sandbox",
      "--model",
      `${GEMINI_MODEL}-${effort}`,
      "--add-dir",
      context,
    ],
    input: `${JSON.stringify({ event: "user", message: { content: text } })}\n`,
    env: reviewEnv("gemini"),
  };
}

const AGENT_FOLDER = /^[._]agents?$/i;

// Run without a terminal, agy takes hooks and MCP servers from these folders of whatever checkout it is in, and runs
// them (antigravity-cli#2076), so a pull request could run code here. The diff still shows what the PR does to them.
export function dropAgentFolders(tree: string) {
  for (const entry of readdirSync(tree, { withFileTypes: true })) {
    const path = join(tree, entry.name);
    if (AGENT_FOLDER.test(entry.name)) {
      rmSync(path, { recursive: true, force: true });
    } else if (entry.isDirectory()) {
      dropAgentFolders(path);
    }
  }
}

type Seen = { step?: string; done?: { report: unknown; error?: string } };
const text = (value: unknown) => (typeof value === "string" ? value : "");
const oneLine = (value: string) => value.replace(/\s+/g, " ").trim().slice(0, 160);

// What a tool call is about, by the argument that says so; the two command lines name their tools differently.
function stepText(name: string, input: Record<string, unknown>, tree: string) {
  const about = ["description", "command", "CommandLine", "file_path", "AbsolutePath", "path", "pattern", "Query", "skill"]
    .map(key => text(input[key]))
    .find(Boolean);
  return oneLine([name, about?.replaceAll(`${tree}/`, "")].filter(Boolean).join(": "));
}

// One line of `claude -p --output-format stream-json`.
export function readClaude(line: string, tree: string): Seen {
  const event = (parseJson(line) ?? {}) as {
    type?: string;
    is_error?: boolean;
    result?: unknown;
    structured_output?: unknown;
    message?: { content?: { type?: string; name?: string; input?: Record<string, unknown> }[] };
  };
  if (event.type === "result") {
    const failed = event.is_error || !event.structured_output;
    return { done: { report: event.structured_output, ...(failed && { error: text(event.result) }) } };
  }
  const calls = event.type === "assistant" && Array.isArray(event.message?.content) ? event.message.content : [];
  const call = calls.findLast(part => part.type === "tool_use" && part.name !== "StructuredOutput");
  return call ? { step: stepText(call.name ?? "", call.input ?? {}, tree) } : {};
}

// One line of agy's --output-format stream-json: what happened is under the event's own name.
export function readGemini(line: string, tree: string): Seen {
  const event = (parseJson(line) ?? {}) as {
    result?: { status?: string; response?: unknown; error?: unknown; structured_output?: unknown };
    step_update?: { tool_info?: { name?: string; params?: Record<string, unknown> } };
  };
  if (event.result) {
    const { status, response, error, structured_output } = event.result;
    const output = structured_output ?? response;
    const report = typeof output === "string" ? parseJson(output) : output;
    const failed = status !== "SUCCESS" || !report;
    return { done: { report, ...(failed && { error: text(error) || text(response) }) } };
  }
  const tool = event.step_update?.tool_info;
  return tool?.name ? { step: stepText(tool.name, tool.params ?? {}, tree) } : {};
}

type Job = ReviewRun & { request: Message; root?: string; branch?: string; stop: () => void; stopped?: "cancelled" | "timeout" };
type Options = {
  store: Store;
  repo: string;
  onChange: () => void;
  claudeDir?: string;
  runner?: Runner;
  which?: (name: string) => string | null;
  limitMs?: number;
};

// The reviews the server runs itself: `claude -p` with the code-review skill, or Gemini through agy, each in a
// throwaway checkout of the head the page shows, so the user's clone and session are left alone.
export class Reviewers {
  private readonly jobs = new Map<number, Job>();
  private readonly bins: Record<Reviewer, string | null>;
  private readonly runner: Runner;

  constructor(private readonly options: Options) {
    const which = options.which ?? Bun.which;
    this.bins = { claude: which("claude"), gemini: which("agy") };
    this.runner = options.runner ?? run;
  }

  has(by: Reviewer) {
    return this.bins[by] !== null;
  }

  get busy() {
    return this.jobs.size > 0;
  }

  get info(): ReviewersInfo {
    return { gemini: this.has("gemini"), running: [...this.jobs.values()].map(({ n, by, text, at }) => ({ n, by, text, at })) };
  }

  // Runs a request the store took as a background one. Resolves when it is over; nothing it does throws.
  async start(request: Message) {
    const n = request.review?.n ?? 0;
    const by = request.by ?? "claude";
    const job: Job = { n, by, text: "Getting the code", at: new Date().toISOString(), request, stop: () => {} };
    this.jobs.set(n, job);
    this.options.onChange();
    const limit = setTimeout(() => this.halt(job, "timeout"), this.options.limitMs ?? LIMIT_MS);
    try {
      await this.review(job);
    } catch (error) {
      this.options.store.failReview(request, `The review didn't run: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      clearTimeout(limit);
      await this.tidy(job);
      this.jobs.delete(n);
      this.options.onChange();
    }
  }

  cancel(n: number) {
    const job = this.jobs.get(n);
    if (job) {
      this.halt(job, "cancelled");
    }
    return Boolean(job);
  }

  // The server is going, so there is no waiting: whatever is running is stopped and its checkout removed.
  shutdown() {
    for (const job of this.jobs.values()) {
      job.stop();
      for (const cmd of this.tidying(job)) {
        Bun.spawnSync(cmd, { cwd: this.options.repo, env: childEnv(), stdout: "ignore", stderr: "ignore" });
      }
      if (job.root) {
        rmSync(job.root, { recursive: true, force: true });
      }
    }
  }

  private halt(job: Job, why: "cancelled" | "timeout") {
    job.stopped ??= why;
    job.stop();
  }

  private git(args: string[], cwd = this.options.repo, timeoutMs = 120_000) {
    return this.runner(["git", ...args], cwd, timeoutMs);
  }

  // The checkout of the head, or why there is none. Hooks of the repository's own don't run for it.
  private async checkout(job: Job, layers: Layer[]): Promise<string | null> {
    const head = layers.at(-1)?.meta.headSha ?? "";
    if (!job.root || !layers.every(layer => SHA.test(layer.meta.headSha) && SHA.test(layer.meta.mergeBase))) {
      return "the review doesn't say which commits it covers";
    }
    if ((await this.git(["cat-file", "-e", `${head}^{commit}`])).code !== 0) {
      const fetched = await this.git(["fetch", "--quiet", "origin", head]);
      if (fetched.code !== 0) {
        return `the clone doesn't have ${head.slice(0, 12)}, and fetching it failed: ${oneLine(fetched.stderr)}`;
      }
    }
    // --stack looks for the branches beneath the one checked out, so a stack needs a branch of its own.
    const stacked = job.by === "claude" && layers.length > 1;
    if (stacked) {
      await this.git(["fetch", "--quiet", "origin"]);
    }
    job.branch = stacked ? `prg-stack-review-${job.n}` : undefined;
    const quiet = ["-c", "core.hooksPath=/dev/null", ...(job.by === "gemini" ? ["-c", "core.symlinks=false"] : [])];
    const added = await this.git([
      ...quiet,
      "worktree",
      "add",
      "--quiet",
      ...(job.branch ? ["-B", job.branch] : ["--detach"]),
      join(job.root, "tree"),
      head,
    ]);
    return added.code === 0 ? null : oneLine(added.stderr) || "git couldn't check the head out";
  }

  private async review(job: Job) {
    const { store } = this.options;
    const { request } = job;
    const brief = store.briefFor(request);
    const { layers } = brief;
    job.root = realpathSync(mkdtempSync(join(tmpdir(), "prg-review-")));
    const problem = await this.checkout(job, layers);
    if (job.stopped) {
      return this.stopped(job);
    }
    if (problem) {
      // The session can still review a pull request this clone has no commits of.
      return job.by === "claude" ? store.handOver(request) : store.failReview(request, `Gemini couldn't start: ${problem}.`);
    }
    const tree = join(job.root, "tree");
    const context = join(job.root, "context");
    mkdirSync(context);
    const known = knownText(brief);
    if (known) {
      writeFileSync(join(context, "known.md"), known);
    }
    const command =
      job.by === "claude"
        ? this.claude(job, layers, context, Boolean(known))
        : await this.gemini(job, brief, tree, context, Boolean(known));
    if (job.stopped) {
      return this.stopped(job);
    }
    if (typeof command === "string") {
      return store.failReview(request, command);
    }
    const { done, stderr } = await this.watch(job, command, tree);
    const report = done && done.error === undefined ? fitReport(done.report) : null;
    if (report) {
      return store.finishReview(request, report);
    }
    if (job.stopped) {
      return this.stopped(job);
    }
    const why = oneLine(done?.error || stderr.trim().split("\n").at(-1) || "it ended without a report");
    store.failReview(request, `${REVIEWER_NAME[job.by]}'s review failed: ${why}`);
  }

  private stopped(job: Job) {
    const name = REVIEWER_NAME[job.by];
    const minutes = Math.round((this.options.limitMs ?? LIMIT_MS) / 60_000);
    this.options.store.failReview(
      job.request,
      job.stopped === "cancelled" ? "Cancelled." : `${name} was still going after ${minutes} minutes, so the review was stopped.`,
    );
  }

  private claude(job: Job, layers: Layer[], context: string, known: boolean): Command {
    return claudeCommand({
      claude: this.bins.claude ?? "claude",
      effort: job.request.review?.effort ?? "medium",
      layers,
      context,
      known,
      model: claudeModel(this.options.claudeDir),
    });
  }

  private async gemini(job: Job, brief: ReviewBrief, tree: string, context: string, known: boolean): Promise<Command | string> {
    dropAgentFolders(tree);
    writeFileSync(join(context, "about.md"), aboutText(brief.layers));
    for (const { id, meta } of brief.layers) {
      const diff = await this.git(["diff", "--no-ext-diff", "--no-textconv", "--no-color", "-U8", "-M", meta.mergeBase, meta.headSha]);
      if (diff.code !== 0) {
        return `Gemini couldn't start: ${oneLine(diff.stderr) || "git diff failed"}.`;
      }
      writeFileSync(join(context, `${id}.diff`), diff.stdout);
    }
    // The default branch's rules, never the pull request's own: it could rewrite how it is reviewed.
    const rules = await this.git(["show", "origin/HEAD:REVIEW.md"]);
    const has = { known, rules: rules.code === 0 && rules.stdout.trim() !== "" };
    if (has.rules) {
      writeFileSync(join(context, "REVIEW.md"), rules.stdout);
    }
    return geminiCommand(
      this.bins.gemini ?? "agy",
      job.request.review?.effort ?? "medium",
      geminiText(brief.layers, context, has),
      context,
    );
  }

  private async watch(job: Job, { cmd, input, env }: Command, tree: string) {
    const read = job.by === "claude" ? readClaude : readGemini;
    const proc = Bun.spawn(cmd, {
      cwd: tree,
      env,
      stdin: input === undefined ? "ignore" : new Blob([input]),
      stdout: "pipe",
      stderr: "pipe",
    });
    job.stop = () => {
      proc.kill();
      setTimeout(() => proc.kill("SIGKILL"), 5000).unref();
    };
    this.step(job, "Starting");
    const stderr = new Response(proc.stderr).text();
    let done: Seen["done"];
    let rest = "";
    const decoder = new TextDecoder();
    for await (const chunk of proc.stdout) {
      const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) {
        const seen = read(line, tree);
        done = seen.done ?? done;
        if (seen.step) {
          this.step(job, seen.step);
        }
      }
    }
    done = read(rest, tree).done ?? done;
    await proc.exited;
    job.stop = () => {};
    return { done, stderr: await stderr };
  }

  private step(job: Job, text: string) {
    if (job.text !== text) {
      job.text = text;
      this.options.onChange();
    }
  }

  private tidying(job: Job) {
    return [
      ...(job.root ? [["git", "worktree", "remove", "--force", join(job.root, "tree")]] : []),
      ...(job.branch ? [["git", "branch", "-D", job.branch]] : []),
    ];
  }

  private async tidy(job: Job) {
    for (const cmd of this.tidying(job)) {
      await this.runner(cmd, this.options.repo, 60_000);
    }
    if (job.root) {
      rmSync(job.root, { recursive: true, force: true });
    }
  }
}
