// Stands in for `claude -p` and `agy` in a background review, saying what each does on its own stream. At xhigh effort
// it never finishes, so a test can cancel it; at low effort agy is out of quota.
const [name, ...args] = process.argv.slice(2);
const claude = name === "claude";
const asked = args.join(" ");
const say = (event: unknown) => console.log(JSON.stringify(event));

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
  ],
};

if (claude) {
  const input = { file_path: `${process.cwd()}/src/posts.ts` };
  say({ type: "assistant", message: { content: [{ type: "tool_use", name: "Read", input }] } });
} else {
  await Bun.stdin.text();
  const params = { AbsolutePath: `${process.cwd()}/src/posts.ts` };
  say({ event: "step_update", step_update: { step_type: "tool_call", state: "ACTIVE", tool_info: { name: "view_file", params } } });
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
