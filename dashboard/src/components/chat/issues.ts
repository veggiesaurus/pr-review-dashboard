import type { IssueOption } from "shared/comments";

// A number matches from its start and a title anywhere in it; the list comes most recently updated first.
export function matchIssues(issues: IssueOption[], query: string) {
  const q = query.toLowerCase();
  return issues.filter(issue => String(issue.number).startsWith(q) || (q !== "" && issue.title.toLowerCase().includes(q))).slice(0, 8);
}
