// What a review by Gemini needs around it. agy's only tool for looking at files reads one at a time, and its permissions
// are all that keeps that tool to the review's own folders.
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, sep } from "node:path";

const DAY_MS = 24 * 60 * 60 * 1000;

// A folder for one review, in the user's cache folder: agy lets its file tool read all of the system's temporary
// folders, so one there would leave whatever else is in them open to it. Nothing clears the cache folder, so what a
// server that was killed left behind goes here.
export function geminiFolder(cache = process.env.XDG_CACHE_HOME || join(homedir(), ".cache")) {
  const parent = join(cache, "pr-review-dashboard");
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  for (const name of readdirSync(parent)) {
    const path = join(parent, name);
    try {
      if (name.startsWith("review-") && Date.now() - statSync(path).mtimeMs > DAY_MS) {
        rmSync(path, { recursive: true, force: true });
      }
    } catch {
      // Another server got to it first.
    }
  }
  return realpathSync(mkdtempSync(join(parent, "review-")));
}

const leadsTo = (link: string, path: string) => {
  try {
    return lstatSync(link).isSymbolicLink() && `${path}${sep}`.startsWith(`${realpathSync(link)}${sep}`);
  } catch {
    return false;
  }
};

// Everything next to a folder and next to each folder above it, which is all there is but the folder itself. agy has no
// way to say "only here": a rule that denies wins over one that allows. Without a rule it asks before it reads outside
// its folders (but for the temporary ones), and with nobody to ask that ends the run, so a rule keeps the run going too.
export function besides(folder: string) {
  const found: string[] = [];
  for (let at = folder; at !== dirname(at); at = dirname(at)) {
    const parent = dirname(at);
    let names: string[] = [];
    try {
      names = readdirSync(parent);
    } catch {
      // Not ours to list. What is in it is left to agy's asking.
    }
    for (const name of names) {
      const path = join(parent, name);
      // Brackets and stars mean something in a rule, and a link on the way to the folder would deny the folder itself.
      if (name !== basename(at) && !/[()[\]{}*?]/.test(name) && !leadsTo(path, folder)) {
        found.push(path);
      }
    }
  }
  return found;
}

const BEFORE =
  "(?:(?:export|default|declare|async|public|private|protected|internal|static|abstract|final|override|open|sealed|data|inline|unsafe|const|pub(?:\\([^)]*\\))?)\\s+)*";
const NAME = "([A-Za-z_$][\\w$]{2,})";
const DECLARES = [
  new RegExp(
    `^\\s*${BEFORE}(?:function\\*?|class|interface|type|enum|struct|trait|protocol|record|def|func|fn|fun|sub|module|namespace)\\s+(?:\\([^)]*\\)\\s*)?${NAME}`,
  ),
  // Only at the top of a file: one inside a function has no use outside it.
  new RegExp(`^(?:export\\s+)?(?:const|let|var|val)\\s+${NAME}`),
  new RegExp(`^\\s+${BEFORE}(?!(?:if|for|while|switch|catch|with|return|function)\\b)${NAME}\\s*\\([^;]*\\)\\s*(?::[^;=]+)?\\{\\s*$`),
];
const MOST_NAMES = 60;
const MOST_LINES = 25;

const declared = (line: string) => DECLARES.map(pattern => pattern.exec(line)?.[1]).find(Boolean);

// The names a diff declares, takes away or changes the inside of. The last is whatever was declared closest above a
// changed line, in the hunk or in what git says the hunk is in.
export function declaredIn(diff: string) {
  const names = new Set<string>();
  let inside: string | undefined;
  for (const line of diff.split("\n")) {
    const hunk = /^@@ .*? @@ ?(.*)$/.exec(line);
    if (hunk) {
      inside = declared(hunk[1] ?? "");
    } else if (/^[ +-]/.test(line) && !/^(?:---|\+\+\+) /.test(line)) {
      inside = declared(line.slice(1)) ?? inside;
      if (inside && line[0] !== " ") {
        names.add(inside);
      }
    }
  }
  return [...names].slice(0, MOST_NAMES);
}

// Where each name is used, from the lines `git grep -n` found any of them on.
export function usesText(names: string[], grep: string) {
  const lines = grep.split("\n").filter(Boolean);
  return names
    .map(name => {
      const word = new RegExp(`(?<![\\w$])${name.replaceAll("$", "\\$")}(?![\\w$])`);
      const on = lines.filter(line => word.test(line.replace(/^.*?:\d+:/, "")));
      const more = on.length > MOST_LINES ? [`(${on.length - MOST_LINES} more lines not shown)`] : [];
      return [`## ${name}`, "", ...on.slice(0, MOST_LINES).map(line => line.slice(0, 240)), ...more, ""].join("\n");
    })
    .join("\n");
}
