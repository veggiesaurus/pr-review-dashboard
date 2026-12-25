// What a repository's REVIEW.md has a reviewer read besides itself. A background review loads no skills, since a pull
// request could bring some of its own, so the ones REVIEW.md names are copied from where the user has them installed.
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import type { Runner } from "./github";
import { type SkillFolder, skillFolders } from "./skills";

// at is its SKILL.md. from is the copy of the repository the skill reads, when there is one.
export type RuleSkill = { name: string; at: string; from?: string };

// The skills named in code marks, `name` or `plugin:name`. Of two with one name, the one whose plugin the text names too
// comes first.
export function namedSkills(rules: string, folders: SkillFolder[]): SkillFolder[] {
  const named = new Set([...rules.matchAll(/`\/?([\w.-]+(?::[\w.-]+)?)`/g)].map(match => match[1]));
  const found = new Map<string, SkillFolder>();
  const wanted = folders.filter(({ name, plugin }) => named.has(name) || (plugin && named.has(`${plugin}:${name}`)));
  for (const skill of wanted.toSorted((a, b) => Number(named.has(b.plugin)) - Number(named.has(a.plugin)))) {
    if (!found.has(skill.name)) {
      found.set(skill.name, skill);
    }
  }
  return [...found.values()];
}

// A skill can keep what it knows in a repository of its own name, cloned beside this one or in a folder further up.
function cloneNamed(name: string, repo: string) {
  for (let folder = dirname(resolve(repo)); ; folder = dirname(folder)) {
    const path = join(folder, name);
    if (existsSync(join(path, ".git")) && path !== resolve(repo)) {
      return path;
    }
    if (folder === dirname(folder)) {
      return null;
    }
  }
}

// Its default branch as files, so reading it takes no command and doesn't depend on what is checked out there.
async function copyClone(clone: string, to: string, tar: string, run: Runner) {
  // Without a network the last one fetched does.
  await run(["git", "fetch", "--quiet", "origin"], clone, 20_000);
  const packed = await run(["git", "archive", "--format=tar", `--output=${tar}`, "origin/HEAD"], clone, 60_000);
  if (packed.code !== 0) {
    return false;
  }
  mkdirSync(to, { recursive: true });
  return (await run(["tar", "-xf", tar, "-C", to], clone, 60_000)).code === 0;
}

type Places = { claudeDir?: string; repo: string; context: string; scratch: string };

// Puts REVIEW.md and the skills it names in a review's context folder. scratch is outside it, for what is only passing.
export async function gatherRules(text: string, { claudeDir, repo, context, scratch }: Places, run: Runner): Promise<RuleSkill[]> {
  writeFileSync(join(context, "REVIEW.md"), text);
  const skills = claudeDir ? namedSkills(text, skillFolders(claudeDir, repo)) : [];
  const gathered = await Promise.all(
    skills.map(async ({ name, dir }): Promise<RuleSkill[]> => {
      const to = join(context, "skills", name);
      try {
        cpSync(dir, to, { recursive: true, dereference: true });
      } catch {
        // One that can't be copied, such as over a broken link, is one the reviewer says it didn't have.
        return [];
      }
      const clone = cloneNamed(name, repo);
      const from = join(context, "repos", name);
      const copied = clone !== null && (await copyClone(clone, from, join(scratch, `${name}.tar`), run));
      return [{ name, at: join(to, "SKILL.md"), ...(copied && { from }) }];
    }),
  );
  return gathered.flat();
}
