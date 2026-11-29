#!/usr/bin/env python3
"""Build a small repo with a feature branch and a review page for it, for the browser smoke test.

Usage: fixture.py OUT

Writes OUT/repo (the repo), OUT/work (what collect.py writes, plus a guide, a description check and the page
at OUT/work/page.html) and OUT/stack, a two-layer stack page made from copies of it. The branch has three commits, moves a function between files, edits code, skips a
test, makes formatting-only changes, and is then amended once and collected again, so the page has a last pass to compare with.
"""
import json
import os
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.join(HERE, "..", "skills", "pr-review-dashboard", "scripts")

UTIL = '''export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

export function titleCase(text: string): string {
  return text.replace(/\\b\\w/g, c => c.toUpperCase());
}
'''
POSTS = '''import { slugify } from "./util";

export function postPath(title: string): string {
  return `/posts/${slugify(title)}`;
}
'''
# The edit sits far enough into the tests block that its hunk doesn't reach the block's opening line.
BRU = '''meta {
  name: get post
  type: http
  seq: 1
}

get {
  url: {{baseUrl}}/posts/1
  body: none
  auth: none
}

tests {
  test("status is 200", function () {
    expect(res.getStatus()).to.equal(200);
  });

  test("has a title", function () {
    expect(res.getBody().title).to.be.a("string");
  });
}
'''
FORMAT = '''export const LIMIT = 20;
export const ORDER = "desc";
'''
TEST = '''import { postPath } from "../src/posts";

it("builds a path", () => {
  expect(postPath("Hello World")).toBe("/posts/hello-world");
});
'''


def sh(cwd, *args):
    subprocess.run(args, cwd=cwd, check=True, capture_output=True)


def write(repo, path, text):
    full = os.path.join(repo, path)
    os.makedirs(os.path.dirname(full), exist_ok=True)
    with open(full, "w") as fh:
        fh.write(text)


def commit(repo, msg):
    sh(repo, "git", "add", "-A")
    sh(repo, "git", "commit", "-q", "-m", msg)


def collect(repo, work):
    # An empty Claude folder, so the user's own personas don't change what the page shows.
    claude = os.path.join(os.path.dirname(work), "claude")
    r = subprocess.run([sys.executable, os.path.join(SCRIPTS, "collect.py"), "--repo", repo, "--base", "main",
                        "--head", "feature", "--out", work], capture_output=True, text=True,
                       env={**os.environ, "CLAUDE_CONFIG_DIR": claude})
    if r.returncode:
        sys.exit(r.stderr)
    return r.stdout


def main():
    out = os.path.abspath(sys.argv[1])
    repo, work = os.path.join(out, "repo"), os.path.join(out, "work")
    os.makedirs(repo)
    sh(repo, "git", "init", "-q", "-b", "main")
    sh(repo, "git", "config", "user.email", "test@example.com")
    sh(repo, "git", "config", "user.name", "Test")
    sh(repo, "git", "config", "commit.gpgsign", "false")
    write(repo, "src/util.ts", UTIL)
    write(repo, "src/posts.ts", POSTS)
    write(repo, "tests/posts.test.ts", TEST)
    write(repo, "src/format.ts", FORMAT)
    write(repo, "api/get-post.bru", BRU)
    commit(repo, "initial")
    sh(repo, "git", "checkout", "-q", "-b", "feature")
    # 1: move slugify into its own file
    write(repo, "src/util.ts", UTIL.split("export function titleCase")[0].split("export function slugify")[0]
          + "export function titleCase" + UTIL.split("export function titleCase")[1])
    write(repo, "src/slug.ts", UTIL.split("\n\nexport function titleCase")[0] + "\n")
    write(repo, "src/posts.ts", POSTS.replace('"./util"', '"./slug"'))
    commit(repo, "moves slugify into its own file")
    # 2: change behaviour
    write(repo, "src/posts.ts", POSTS.replace('"./util"', '"./slug"').replace("`/posts/${slugify(title)}`",
                                                                              "`/blog/${slugify(title)}`"))
    commit(repo, "serves posts under /blog")
    # 3: a test left skipped
    write(repo, "tests/posts.test.ts", TEST.replace('it("builds', 'it.skip("builds').replace("/posts/", "/blog/")
          + '\nit("keeps digits", () => {\n  console.log(postPath("v2"));\n  expect(postPath("v2")).toBe("/blog/v2");\n});\n')
    write(repo, "src/format.ts", FORMAT.replace(";", ""))
    write(repo, "api/get-post.bru", BRU.replace('to.be.a("string")', 'to.equal("Hello World")'))
    commit(repo, "updates the tests")
    collect(repo, work)
    # A second pass: one more change, so the page has something new since the last one.
    # and a formatting-only edit inside the same hunk
    util = open(os.path.join(repo, "src/util.ts")).read().replace("c => c.toUpperCase()", "(c) => c.toUpperCase()")
    write(repo, "src/util.ts", util + "\nexport const MAX_TITLE = 80;\n")
    commit(repo, "caps title length")
    print(collect(repo, work))
    sys.path.insert(0, SCRIPTS)
    import collect as C
    data = json.load(open(os.path.join(work, "hunks.json")))
    # CI annotations need a GitHub check run, so two stand-ins: one on a changed line and one elsewhere.
    data["annotations"] = C.place_annotations(data["files"], [
        {"check": "lint", "link": None, "path": "src/posts.ts", "line": 4, "end": 4, "level": "warning",
         "title": "prefer-template", "message": "Unexpected string concatenation."},
        {"check": "lint", "link": None, "path": "src/other.ts", "line": 9, "end": 9, "level": "failure",
         "title": "no-undef", "message": "'x' is not defined."}])
    json.dump(data, open(os.path.join(work, "hunks.json"), "w"))
    ids = {f["path"]: f["id"] for f in data["files"]}
    guide = {"sections": [
        {"title": "Serve under a new prefix", "why": "Post links now [start with /blog](%s)." % ids["src/posts.ts"],
         "how": "The path builder changes its prefix and the tests follow.", "items": [ids["src/posts.ts"], ids["tests/posts.test.ts"], ids["api/get-post.bru"]],
         "risk": "Old /posts links stop resolving."},
        {"title": "Give slugs their own module", "why": "Slug code [moves out](%s) of the shared helpers." % ids["src/slug.ts"],
         "how": "The function is unchanged.", "items": [ids["src/slug.ts"], ids["src/util.ts"]]},
    ], "try": ["Open an old [post link](%s) and check what it does now." % ids["src/posts.ts"]],
       "summary": {"exec": "Blog posts move to a new web address; old links stop working.",
                   "product": "Post links move from /posts to /blog, so old links stop working.",
                   "developer": "The post path builder takes a new prefix, and slug code moves into a module of its own.",
                   "reviewer": "postPath builds its prefix from BLOG, and slugify moves out of util.ts into slug.ts unchanged.",
                   "qa": "- Open a post from the blog index: its address starts /blog.\n- Open an old /posts link: it no longer resolves."}}
    json.dump(guide, open(os.path.join(work, "guide.json"), "w"))
    hunk = next(h["id"] for f in data["files"] if f["path"] == "src/posts.ts" for h in f["hunks"])
    desc = {"checklist": [{"claim": "posts are served under /blog", "from": "description", "hunks": [hunk]}],
            "unsupported": [{"claim": "old links redirect", "why": "Nothing redirects /posts."}],
            "missing": [{"what": "a title length cap", "hunks": [ids["src/util.ts"] + "h1"]}]}
    json.dump(desc, open(os.path.join(work, "description.json"), "w"))
    sequence = "\n".join([
        "sequenceDiagram", "  participant B as Browser", "  participant R as Router", "  participant P as postPath",
        "  B->>R: open a post link",
        "  alt link starts with /blog", "    rect changed", "      R->>P: build the path", "      P-->>R: /blog/slug", "    end",
        "    R-->>B: the post",
        "  else an old /posts link", "    R-->>B: not found", "  end",
        "  loop each post in the index", "    R->>P: postPath(title)", "    P-->>R: path", "  end"])
    # The flowchart is written as data, each part linked to its code; the sequence diagram is still mermaid text.
    part_hunk = lambda path: {"hunk": ids[path] + "h1"}  # noqa: E731
    flow = {"type": "flow", "nodes": [
        {"id": "posts", "label": "posts.ts postPath", "mark": "changed", "explain": "Builds a post's address.",
         "code": [part_hunk("src/posts.ts"), {"sha": data["meta"]["headSha"], "path": "src/posts.ts", "lines": [3, 3],
                                              "quote": "export function postPath(title: string): string {"}]},
        {"id": "slug", "label": "slug.ts slugify", "mark": "added", "code": [part_hunk("src/slug.ts")]},
        {"id": "util", "label": "util.ts helpers", "mark": "removed", "code": [part_hunk("src/util.ts")]}],
        "edges": [{"id": "uses", "from": "posts", "to": "slug", "mark": "added", "explain": "postPath calls slugify.",
                   "code": [part_hunk("src/slug.ts")]},
                  {"id": "used", "from": "posts", "to": "util", "style": "dashed"}]}
    # A sequence diagram as data, with two ways through it, for stepping.
    steps = {"type": "sequence", "actors": [{"id": "reader", "label": "Reader", "kind": "person"}, {"id": "site", "label": "Blog"}],
             "items": [
                 {"id": "ask", "from": "reader", "to": "site", "label": "GET /blog/slug", "explain": "The address a post now has.",
                  "code": [part_hunk("src/posts.ts")]},
                 {"id": "lookup", "type": "alt", "branches": [
                     {"id": "found", "label": "post exists", "items": [
                         {"id": "ok", "from": "site", "to": "reader", "label": "200 the post", "style": "reply", "mark": "changed",
                          "code": [part_hunk("src/posts.ts")]}]},
                     {"id": "missing", "label": "no such post", "items": [
                         {"id": "gone", "from": "site", "to": "reader", "label": "404", "style": "reply"}]}]}]}
    # A state diagram as data: its states and transitions are parts, its start and end dots are not.
    life = {"type": "state", "initial": "followed", "final": ["shown"], "states": [
        {"id": "followed", "label": "Link followed", "explain": "A reader opens a post's address.", "code": [part_hunk("src/posts.ts")]},
        {"id": "shown", "label": "Post shown", "mark": "changed",
         "code": [{"sha": data["meta"]["headSha"], "path": "src/posts.ts", "lines": [4, 4], "quote": "return `/blog/${slugify(title)}`;"},
                  part_hunk("src/posts.ts")]},
        {"id": "lost", "label": "Not found"}],
        "transitions": [
            {"id": "resolves", "from": "followed", "to": "shown", "label": "starts with /blog", "mark": "changed",
             "explain": "Only the new prefix resolves.", "code": [part_hunk("src/posts.ts")]},
            {"id": "fails", "from": "followed", "to": "lost", "label": "an old /posts link"}]}
    # Class and ER diagrams as data, drawn by mermaid's own renderers with each box and line a part.
    modules = {"type": "class", "classes": [
        {"id": "posts", "label": "posts", "mark": "changed", "explain": "Builds a post's address.",
         "members": [{"name": "postPath", "kind": "method", "args": "title", "type": "string"}], "code": [part_hunk("src/posts.ts")]},
        {"id": "slug", "label": "slug", "mark": "added",
         "members": [{"name": "slugify", "kind": "method", "args": "text", "type": "string"}], "code": [part_hunk("src/slug.ts")]},
        {"id": "util", "label": "util", "code": [part_hunk("src/util.ts")]}],
        "relations": [
            {"id": "calls", "from": "posts", "to": "slug", "kind": "dependency", "label": "calls", "mark": "added",
             "explain": "postPath calls slugify.", "code": [part_hunk("src/slug.ts")]},
            {"id": "used_util", "from": "posts", "to": "util", "kind": "dependency", "mark": "removed"}]}
    tables = {"type": "er", "entities": [
        {"id": "post", "label": "post", "explain": "A post, found by its slug.",
         "columns": [{"name": "slug", "type": "text", "keys": ["PK"]}, {"name": "title", "type": "text"}]},
        {"id": "post_tag", "label": "post_tag", "mark": "added",
         "columns": [{"name": "slug", "type": "text", "keys": ["FK"]}, {"name": "tag", "type": "text"}]}],
        "relationships": [{"id": "tagged", "from": "post", "to": "post_tag", "fromHas": "zero-or-many", "toHas": "one",
                           "label": "is tagged"}]}
    json.dump({"diagrams": [
        {"title": "Opening a post", "why": "Only [the path](%s) changes; old links stop resolving." % ids["src/posts.ts"],
         "sections": [1], "source": sequence},
        {"title": "Where slugs come from", "why": "Slugs move into a module of their own.", "sections": [1, 2], "model": flow},
        {"title": "Asking for a post", "why": "A post is found under /blog, or not at all.", "sections": [1], "model": steps},
        {"title": "A post link's life", "why": "A link ends at the post or at nothing.", "sections": [1], "model": life},
        {"title": "Post modules", "why": "Slugs come from a module of their own.", "sections": [1], "model": modules},
    ]}, open(os.path.join(work, "diagrams.json"), "w"))
    render(work)
    # A stack page from two copies of the same layer, numbered as PRs, for the stack's own code paths.
    stack = os.path.join(out, "stack")
    layers = []
    for n in (11, 12):
        shutil.copytree(work, os.path.join(stack, str(n)))
        if n == 12:
            # The top layer draws its data as tables in place of modules, which keeps it to five diagrams.
            drawn = json.load(open(os.path.join(stack, "12", "diagrams.json")))
            drawn["diagrams"][-1] = {"title": "Post tables", "why": "A post's tags hang off its slug.", "sections": [1],
                                     "model": tables}
            json.dump(drawn, open(os.path.join(stack, "12", "diagrams.json"), "w"))
        d = json.load(open(os.path.join(stack, str(n), "hunks.json")))
        d["meta"].update(number=n, repo="o/r", title=f"layer {n}")
        json.dump(d, open(os.path.join(stack, str(n), "hunks.json"), "w"))
        layers.append({"number": n, "dir": str(n), "title": f"layer {n}", "url": None, "base": "main", "head": f"l{n}",
                       "headSha": d["meta"]["headSha"], "reviewable": 22, "needsRebase": False})
    link = {"name": "slugify", "from": f"11:{ids['src/slug.ts']}h1", "usedIn": [f"12:{hunk}"]}
    json.dump({"repo": "o/r", "focus": 12, "layers": layers, "forks": [], "links": [link], "churn": []},
              open(os.path.join(stack, "stack.json"), "w"))
    render(stack)


def render(where):
    r = subprocess.run([sys.executable, os.path.join(SCRIPTS, "render.py"), where], capture_output=True, text=True)
    if r.returncode:
        sys.exit(r.stdout + r.stderr)
    print(r.stdout.strip())


if __name__ == "__main__":
    main()
