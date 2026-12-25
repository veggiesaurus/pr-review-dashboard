// Stands in for `claude -p` and `agy` in a background review, saying what each does on its own stream. At xhigh effort
// it never finishes, so a test can cancel it; at low effort agy is out of quota; at high effort Claude finds two
// smaller things too. The check after a review confirms what Claude found, says one of the smaller two should be fixed
// before the merge, and refutes the rest.
const [name, ...args] = process.argv.slice(2);
const claude = name === "claude";
const asked = args.join(" ");
const say = (event: unknown) => console.log(JSON.stringify(event));

if (asked.includes("A code review of the change in")) {
  const pool = (await Bun.file(`${args[args.indexOf("--add-dir") + 1]}/findings.json`).json()) as { id: string; summary: string }[];
  const answers = pool.map(({ id, summary }) =>
    /redirect drops|imported twice|trailing slash/.test(summary)
      ? {
          id,
          verdict: "confirmed",
          reason: "The new URL is built from the slug alone.",
          worth: summary.includes("imported twice") ? "skip" : "before_merge",
          lines: ["src/posts.ts:4"],
        }
      : { id, verdict: "refuted", reason: "The route needs at least one character.", worth: "skip", lines: ["src/posts.ts:2"] },
  );
  // Gemini on its own runs twice, and finds the same both times.
  const same = [...new Set(pool.map(f => f.summary))].map(summary => pool.filter(f => f.summary === summary).map(f => f.id));
  const summary = "Fix the redirect before merging: old links lose their query.";
  await Bun.sleep(500);
  say({ type: "result", subtype: "success", is_error: false, result: "", structured_output: { answers, same, summary } });
  process.exit(0);
}

const report = {
  summary: claude ? "Fix the redirect before merging: old links lose their query." : "One edge case is worth a guard.",
  findings: [
    {
      file: "src/posts.ts",
      line: 4,
      summary: claude ? "The redirect drops the query string" : "An empty slug redirects to the index",
      failure_scenario: claude ? "/posts/a?ref=mail lands on /blog/a, and the campaign is lost." : "/posts/ ends up at /blog/.",
      severity: claude ? "high" : "medium",
      recommended: true,
    },
    ...(claude && /arguments: high /.test(asked)
      ? [
          {
            file: "src/posts.ts",
            line: 1,
            summary: "The slug helper is imported twice",
            failure_scenario: "Nothing breaks; the second import is never used.",
            severity: "low",
            recommended: false,
          },
          {
            file: "src/posts.ts",
            line: 2,
            summary: "An old link with a trailing slash isn't matched",
            failure_scenario: "/posts/a/ is not found.",
            severity: "medium",
            recommended: false,
          },
        ]
      : []),
  ],
};

if (claude) {
  const input = { file_path: `${process.cwd()}/src/posts.ts` };
  say({ type: "assistant", message: { content: [{ type: "tool_use", name: "Read", input }] } });
} else {
  await Bun.stdin.text();
  const parameters = { Path: `${process.cwd()}/src/posts.ts` };
  say({ event: "step_update", step_update: { step_type: "tool", state: "ACTIVE", tool_info: { name: "read_file", parameters } } });
}
if (/xhigh/.test(asked)) {
  await Bun.sleep(600_000);
}
await Bun.sleep(1500);
if (claude) {
  say({ type: "result", subtype: "success", is_error: false, result: "", structured_output: report });
} else if (/gemini-\S+-low/.test(asked)) {
  say({ event: "result", result: { status: "ERROR", response: "", error: "Individual quota reached. Resets in 96h49m55s." } });
  process.exit(3);
} else {
  say({ event: "result", result: { status: "SUCCESS", response: "", structured_output: report } });
}
