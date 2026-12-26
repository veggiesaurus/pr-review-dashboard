// The checking run after a review: what it is given, and what its answer makes of the findings. It is told neither who
// found what nor how many reviewers there were, so it can't take one's word over the other's.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import type { ReviewReport } from "../shared/messages";
import { type Checked, REVIEWER_NAME, type Reviewer, SEVERITIES, VERDICTS, WORTHS } from "../shared/reviews";

const prompt = readFileSync(join(import.meta.dirname, "prompts", "check-findings.md"), "utf8");

type Finding = ReviewReport["findings"][number];
// run is which of the review's runs reported it.
export type Found = Finding & { by: Reviewer; run: number };
export type Judged = Finding & { by?: Reviewer; checked?: Checked };

const answerSchema = z.object({
  id: z.string(),
  verdict: z.enum(VERDICTS),
  reason: z.string(),
  worth: z.enum(WORTHS).describe("what to do about it; skip for a refuted one"),
  severity: z.enum(SEVERITIES).optional().describe("how bad a confirmed problem really is"),
  lines: z.array(z.string()).describe("file:line of the code that proves the verdict"),
});
const schema = z.object({
  answers: z.array(answerSchema),
  same: z.array(z.array(z.string())).describe("groups of ids that are the same problem"),
  summary: z.string(),
});
export const checkSchema = JSON.stringify(z.toJSONSchema(schema, { target: "draft-7" }));

// rules is what the review was told of REVIEW.md, when the repository has one: a finding can rest on it alone.
export function checkText(context: string, { stacked, rules }: { stacked: boolean; rules?: string }) {
  const fill: Record<string, string> = {
    CONTEXT: context,
    STACK: stacked ? " The change is a stack of pull requests, and a finding's layer is the number of the one it is about." : "",
    RULES: rules
      ? ` The review followed the repository's own rules. ${rules} A finding that rests on one of those rules is confirmed when the rule is there and the change breaks it, and where the rules say how severe something is, that is its severity.`
      : "",
  };
  return prompt.replace(/\{([A-Z]+)\}/g, (all, name: string) => fill[name] ?? all);
}

const place = ({ file, line = 0 }: Finding) => [file, String(line).padStart(9, "0")].join("\n");

// The findings as the checking run gets them, by place so that their order doesn't say who found which. An id is a
// finding's position in the returned array, counted from 1.
export function poolOf(found: Found[]) {
  const order = found.toSorted((a, b) => (place(a) < place(b) ? -1 : place(a) > place(b) ? 1 : 0));
  const pool = order.map(({ file, line, layer, summary, failure_scenario }, i) => ({
    id: `f${i + 1}`,
    file,
    ...(line !== undefined && { line }),
    ...(layer !== undefined && { layer }),
    summary,
    failure_scenario,
  }));
  return { order, pool };
}

// What only adds to an answer doesn't lose it when it can't be read.
const looseAnswer = answerSchema.extend({
  lines: z.array(z.string()).catch([]),
  worth: z.enum(WORTHS).optional().catch(undefined),
  severity: z.enum(SEVERITIES).optional().catch(undefined),
});

export type Check = Omit<z.infer<typeof schema>, "answers"> & { answers: z.infer<typeof looseAnswer>[] };

// Null when it answered for none of the findings; an answer that can't be read is left out and the rest are kept.
export function fitCheck(raw: unknown): Check | null {
  const loose = z.object({ answers: z.array(z.unknown()), same: z.array(z.unknown()).catch([]), summary: z.string().catch("") });
  const check = loose.safeParse(raw).data;
  const answers = check?.answers.flatMap(a => looseAnswer.safeParse(a).data ?? []) ?? [];
  if (!check || answers.length === 0) {
    return null;
  }
  const same = check.same.flatMap(group => {
    const ids = z.array(z.string()).safeParse(group).data;
    return ids ? [ids] : [];
  });
  return { answers, same, summary: check.summary.trim().slice(0, 8000) };
}

const UNANSWERED: Checked = { verdict: "unsure", why: "The check gave no answer for this one." };

function checkedOf({ verdict, reason, lines, worth }: Check["answers"][number]): Checked {
  const at = lines.map(line => line.replace(/[`\s]+/g, " ").trim()).filter(Boolean);
  return {
    verdict,
    ...(worth && verdict !== "refuted" && { worth }),
    why: [
      reason.trim(),
      at
        .slice(0, 6)
        .map(line => `\`${line.slice(0, 300)}\``)
        .join(", "),
    ]
      .filter(Boolean)
      .join(" ")
      .slice(0, 3000),
  };
}

// The groups as lists of positions. One that shares a finding with an earlier group is part of that group.
function groupsOf(count: number, same: string[][]) {
  const groups: number[][] = [];
  const add = (members: number[]) => {
    const joined = groups.find(group => members.some(m => group.includes(m)));
    if (joined) {
      joined.push(...members.filter(m => !joined.includes(m)));
    } else {
      groups.push(members);
    }
  };
  for (const ids of same) {
    const members = [...new Set(ids.map(id => Number(/^f(\d{1,4})$/.exec(id)?.[1]) - 1))].filter(i => i >= 0 && i < count);
    if (members.length > 1) {
      add(members);
    }
  }
  for (let i = 0; i < count; i++) {
    add([i]);
  }
  return groups;
}

// Which findings of a group to make one. A run lists a problem once, so two of one run's are two problems whatever the
// check says, and taking them for one would lose a bug. One that was refuted doesn't vanish into one that wasn't either.
function mergesOf(group: number[], order: Found[], checks: Checked[] = []) {
  const merges: number[][] = [];
  const refuted = (i: number) => checks[i]?.verdict === "refuted";
  for (const i of group) {
    const into = merges.find(merge => merge.every(m => order[m]?.run !== order[i]?.run && refuted(m) === refuted(i)));
    if (into) {
      into.push(i);
    } else {
      merges.push([i]);
    }
  }
  return merges;
}

const placeText = ({ file, line }: Finding) => `\`${file}${line === undefined ? "" : `:${line}`}\``;

const rank = <T extends string>(names: readonly T[], name?: T) => (name ? names.indexOf(name) : names.length);

// The findings of one merge as one: the first one's words, with the graver severity, and what the others said and where,
// so that nothing is lost if they weren't the same after all. all is for when nobody has looked whether they are;
// otherwise another run of the same reviewer has nothing to add on the same file.
function oneOf([best, ...others]: Found[], all = false): Judged[] {
  if (!best) {
    return [];
  }
  const { run: _run, ...finding } = best;
  const also = others
    .filter(other => all || other.by !== best.by || other.file !== best.file)
    .map(other => `${REVIEWER_NAME[other.by]} also reported it, at ${placeText(other)}: ${other.summary}`);
  const found = [best, ...others];
  return [
    {
      ...finding,
      failure_scenario: [finding.failure_scenario, ...also].filter(Boolean).join("\n\n"),
      by: new Set(found.map(f => f.by)).size > 1 ? "both" : best.by,
      severity: SEVERITIES.find(s => found.some(f => f.severity === s)),
      recommended: found.some(f => f.recommended),
      patch: found.find(f => f.patch)?.patch,
    },
  ];
}

// The check may call a problem it confirmed smaller than the review did, never graver: it wasn't told what the review
// called it, and one it couldn't settle keeps the review's word.
function lowered(finding: Found, answer?: Check["answers"][number]): Found {
  const { severity } = answer?.verdict === "confirmed" ? answer : {};
  return severity && finding.severity && rank(SEVERITIES, severity) > rank(SEVERITIES, finding.severity)
    ? { ...finding, severity }
    : finding;
}

// The worst first, then what is worth doing first, then what both reviewers found: in trials that was hardly ever wrong
// or trivial.
const bySeverity = (a: Judged, b: Judged) =>
  rank(SEVERITIES, a.severity) - rank(SEVERITIES, b.severity) ||
  rank(WORTHS, a.checked?.worth) - rank(WORTHS, b.checked?.worth) ||
  Number(b.by === "both") - Number(a.by === "both");

// One finding for each problem, the confirmed first and the worst first among them. A problem two findings tell of keeps
// the words of the one that says it best among those that held up best, and the verdict on that one. It is worth as much
// as the check said of any of them.
export function judge(order: Found[], { answers, same }: Check): Judged[] {
  const given = order.map((_, i) => answers.find(a => a.id === `f${i + 1}`));
  const checks = given.map(answer => (answer ? checkedOf(answer) : UNANSWERED));
  const found = order.map((finding, i) => lowered(finding, given[i]));
  return groupsOf(order.length, same)
    .flatMap(group => mergesOf(group, order, checks))
    .flatMap(merge => {
      const held = merge.toSorted((a, b) => rank(VERDICTS, checks[a]?.verdict) - rank(VERDICTS, checks[b]?.verdict));
      const worth = WORTHS.find(w => merge.some(i => checks[i]?.worth === w));
      const checked = { ...(checks[held[0] ?? -1] ?? UNANSWERED), ...(worth && { worth }) };
      return oneOf(held.flatMap(i => found[i] ?? [])).map(finding => ({ ...finding, checked }));
    })
    .toSorted((a, b) => rank(VERDICTS, a.checked?.verdict) - rank(VERDICTS, b.checked?.verdict) || bySeverity(a, b));
}

// The findings when there is no check to say which are the same: only those of different runs on the same line are one.
export function unjudged(found: Found[]): Judged[] {
  const lines = new Map<string, number[]>();
  for (const [i, finding] of found.entries()) {
    // Without a line there is nothing to say they are the same.
    const at = finding.line === undefined ? String(i) : place(finding);
    lines.set(at, [...(lines.get(at) ?? []), i]);
  }
  return [...lines.values()]
    .flatMap(group => mergesOf(group, found))
    .flatMap(merge =>
      oneOf(
        merge.flatMap(i => found[i] ?? []),
        true,
      ),
    )
    .toSorted(bySeverity);
}
