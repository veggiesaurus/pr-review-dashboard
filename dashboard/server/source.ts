import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { Runner } from "./comments";

const MAX_BYTES = 2 * 1024 * 1024;
const CACHED_BYTES = 1024 * 1024;
const CACHED_FILES = 200;
const TTL = 10 * 60_000;

export type Source = { lines: string[] } | { status: 404 | 413 | 415 | 502; error: string };

// "owner/name", lower case, from a GitHub remote in its ssh or https form.
export const remoteRepo = (url: string) =>
  /^(?:git@github\.com:|https:\/\/github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url.trim())?.[1]?.toLowerCase() ?? null;

function toLines(text: string): Source {
  if (Buffer.byteLength(text) > MAX_BYTES) {
    return { status: 413, error: "that file is too large to show" };
  }
  if (text.slice(0, 8000).includes("\0")) {
    return { status: 415, error: "not text" };
  }
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") {
    lines.pop();
  }
  return { lines };
}

type Kept<T> = Map<string, { at: number; value: Promise<T> }>;

function kept<T>(cache: Kept<T>, key: string, make: () => Promise<T>) {
  const entry = cache.get(key);
  if (entry && Date.now() - entry.at < TTL) {
    return entry.value;
  }
  const value = make();
  cache.set(key, { at: Date.now(), value });
  return value;
}

// Reads files at a commit for one server: from the reviewed repo's clone, a clone of another repo beside it, or GitHub.
// Repo names are given in lower case. With keep, each file read is also written there and served from there when its
// commit can no longer be read: a link into a pull request's branch outlives a force-push of that branch.
export function sourceReader(runner: Runner, repo: string, keep?: string) {
  const clones: Kept<string[]> = new Map();
  const collaborators: Kept<boolean> = new Map();
  const files = new Map<string, string>();

  const clonesOf = (name: string) =>
    kept(clones, name, async () => {
      const parent = dirname(repo);
      const entries = await readdir(parent, { withFileTypes: true }).catch(() => []);
      const dirs = entries.filter(entry => entry.isDirectory()).map(entry => join(parent, entry.name));
      const origins = await Promise.all(dirs.map(dir => runner(["git", "-C", dir, "config", "--get", "remote.origin.url"], repo)));
      return dirs.filter((_, index) => origins[index]?.code === 0 && remoteRepo(origins[index].stdout) === name);
    });

  async function cloneWith(name: string, sha: string) {
    for (const clone of await clonesOf(name)) {
      if ((await runner(["git", "-C", clone, "cat-file", "-e", `${sha}^{commit}`], repo)).code === 0) {
        return clone;
      }
    }
    return null;
  }

  async function fromGithub(name: string, sha: string, path: string): Promise<Source> {
    const key = `${name}@${sha}:${path}`;
    const cached = files.get(key);
    if (cached !== undefined) {
      return toLines(cached);
    }
    const url = `repos/${name}/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${sha}`;
    const got = await runner(["gh", "api", url, "-H", "Accept: application/vnd.github.raw"], repo);
    if (got.code !== 0) {
      return /HTTP 404/.test(got.stderr)
        ? { status: 404, error: "no such file at that commit" }
        : { status: 502, error: "GitHub didn't give the file" };
    }
    // A commit's content never changes, so it is kept until newer files push it out.
    if (Buffer.byteLength(got.stdout) <= CACHED_BYTES) {
      const [oldest] = files.keys();
      if (files.size >= CACHED_FILES && oldest !== undefined) {
        files.delete(oldest);
      }
      files.set(key, got.stdout);
    }
    return toLines(got.stdout);
  }

  async function fromClone(clone: string, sha: string, path: string): Promise<Source> {
    const shown = await runner(["git", "-C", clone, "show", `${sha}:${path}`], repo);
    return shown.code === 0 ? toLines(shown.stdout) : { status: 404, error: "no such file at that commit" };
  }

  return {
    // name is null for the reviewed repo.
    async read(name: string | null, sha: string, path: string): Promise<Source> {
      const clone = name === null ? repo : await cloneWith(name, sha);
      const read = await (clone ? fromClone(clone, sha, path) : fromGithub(name ?? "", sha, path));
      if (!keep) {
        return read;
      }
      const kept = join(keep, `${new Bun.CryptoHasher("sha256").update(`${name ?? ""}@${sha}:${path}`).digest("hex")}.txt`);
      if ("lines" in read) {
        await mkdir(keep, { recursive: true, mode: 0o700 });
        await writeFile(kept, read.lines.join("\n"), { mode: 0o600 }).catch(() => undefined);
        return read;
      }
      const text = await readFile(kept, "utf8").catch(() => null);
      return text === null ? read : { lines: text.split("\n") };
    },

    // The clone of another repo that has a commit, for a check that needs more than one file of it.
    clone: cloneWith,

    // Any failure to find out counts as no.
    collaborator: (login: string, name: string) =>
      kept(collaborators, `${login.toLowerCase()} ${name}`, async () => {
        const checked = await runner(["gh", "api", `repos/${name}/collaborators/${encodeURIComponent(login)}`], repo).catch(() => null);
        return checked?.code === 0;
      }),
  };
}
