// The checking run after a review: what it is given, and what its answer makes of the findings. It is told neither who
// found what nor how many reviewers there were, so it can't take one's word over the other's.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import type { ReviewReport } from "../shared/messages";
import { type Checked, REVIEWER_NAME, type Reviewer, SEVERITIES, VERDICTS } from "../shared/reviews";

const prompt = readFileSync(join(import.meta.dirname, "prompts", "check-findings.md"), "utf8");

type Finding = ReviewReport["findings"][number];
// run is which of the review's runs reported it.
export type Found = Finding & { by: Reviewer; run: number };
export type Judged = Finding & { by?: Reviewer; checked?: Checked };

const answerSchema = z.object({
  id: z.string(),
  verdict: z.enum(VERDICTS),
  reason: z.string(),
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
      ? ` The review followed the repository's own rules. ${rules} A finding that rests on one of those rules is confirmed when the rule is there and the change breaks it.`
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

export type Check = z.infer<typeof schema>;

// Null when it answered for none of the findings; an answer that can't be read is left out and the rest are kept.
export function fitCheck(raw: unknown): Check | null {
  const loose = z.object({ answers: z.array(z.unknown()), same: z.array(z.unknown()).catch([]), summary: z.string().catch("") });
  const check = loose.safeParse(raw).data;
  const answers = check?.answers.flatMap(a => answerSchema.extend({ lines: z.array(z.string()).catch([]) }).safeParse(a).data ?? []) ?? [];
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

function checkedOf({ verdict, reason, lines }: Check["answers"][number]): Checked {
  const at = lines.map(line => line.replace(/[`\s]+/g, " ").trim()).filter(Boolean);
  return {
    verdict,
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
function mergesOf(group: number[], order: Found[], checks: Checked[]) {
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

// One finding for each problem, the worst first. A problem two findings tell of keeps the words of the one that says it
// best, with the graver severity, the verdict on whichever of them held up best, and what the other said and where, so
// that nothing is lost if they weren't the same after all.
export function judge(order: Found[], { answers, same }: Check): Judged[] {
  const checks = order.map((_, i) => {
    const answer = answers.find(a => a.id === `f${i + 1}`);
    return answer ? checkedOf(answer) : UNANSWERED;
  });
  return groupsOf(order.length, same)
    .flatMap(group => mergesOf(group, order, checks))
    .flatMap(merge => {
      const held = merge.toSorted((a, b) => rank(VERDICTS, checks[a]?.verdict) - rank(VERDICTS, checks[b]?.verdict));
      const [best, ...others] = held.flatMap(i => order[i] ?? []);
      const checked = checks[held[0] ?? -1];
      if (!best || !checked) {
        return [];
      }
      const all = [best, ...others];
      const { run: _run, ...finding } = best;
      const also = others.map(other => `${REVIEWER_NAME[other.by]} also reported it, at ${placeText(other)}: ${other.summary}`);
      return [
        {
          ...finding,
          failure_scenario: [finding.failure_scenario, ...also].filter(Boolean).join("\n\n"),
          by: new Set(all.map(f => f.by)).size > 1 ? ("both" as const) : best.by,
          checked,
          severity: SEVERITIES.find(s => all.some(f => f.severity === s)),
          recommended: all.some(f => f.recommended),
          patch: all.find(f => f.patch)?.patch,
        },
      ];
    })
    .toSorted((a, b) => rank(SEVERITIES, a.severity) - rank(SEVERITIES, b.severity));
}
