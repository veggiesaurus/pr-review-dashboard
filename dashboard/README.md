# Dashboard

A small Bun server that serves the review page and reads GitHub, Linear and the local clone on the page's behalf. It also passes messages between the page and the Claude Code session that started it. The skill starts it when Bun is installed; `SESSION.md` is what the session follows.

Built with Bun, Hono, zod, React, Vite, Tailwind 4, TanStack Query, ky, zustand and Biome, and styled with tweakcn's Modern Minimal theme, whose blue keeps clear of the red, amber and green the page gives a meaning to.

## Running it

The skill does this for you. By hand:

```
bun install
bun run build
mkdir -m 700 -p ~/.cache/prg
bun run server/index.ts --state ~/.cache/prg/review.json --repo ~/repos/some-clone --data /path/to/collect-output
```

`--data` (required) is a folder `collect.py` or `stack.py` wrote, with its `guide.json` and the rest. The server runs the skill's `render.py` on it and serves the payload the skill's page would get, so every layer of a stack is there too. If `render.py` fails, as it does with no guide yet, the page gets the diff alone and `render.py`'s message. `--scripts` is the skill's `scripts/` folder (default: found from this one) and `--static` the built page (default `build/`). After rebuilding the folder, the session sends `POST /api/reload` with its token: the server loads it again and the page refetches. A reload that fails keeps what was there and returns the error.

The server listens on 127.0.0.1, on the port its last run had when that is still free (kept in a `.port` file beside the state file) and otherwise on one the OS picks, and writes `{port, token, origin, link, pid}` to the state file (mode 0600). Nothing secret goes to stdout. `link` is what you open in a browser, and it works once: the browser that opens it becomes the owner, and a copy of it opened later gets nothing. Open on another device makes a new single-use link for a phone or a second browser. `token` is what the session uses. Both are new on every start; keeping the port is what lets the browser keep the theme and the palette, which it stores per address. Keep the state file in a folder only you can read rather than straight in `/tmp`. It stops itself after an hour with nothing connected (`--idle-minutes`). A page whose server has gone says so across its top after a few seconds (above the bottom tabs on a phone), since nothing sent or ticked there is kept, and asks for Claude to open the dashboard again, which gives a new link.

`--host ADDRESS` also listens on that address of this machine (its Wi-Fi address, say) and writes `lanLink`, with a single-use code of its own, to the state file, so a phone on the same network can open the page. It is off by default and plain HTTP: anyone on that network who sees the link can read the review and send messages to the session, so use it for a try and restart without it.

It needs `git` and `gh` on the path, and `gh` logged in. `LINEAR_API_KEY` is optional and a read-only key is enough. The key stays in the server, only ever goes to `api.linear.app`, and isn't passed to `git` or `gh`.

`SESSION.md` is what the Claude session needs (starting it, listening, every frame and answer). `CONTRACT.md` describes the payload, the API and how the code is split up.

## What the page does

Everything the skill's page does, under one bar that stays at the top: the PR's number and title, Overview or Changes, a pill counting what wants a look (it opens to the checks' chips), how many files are reviewed, the view controls and the Claude button.

- Overview has the PR's full title, what it does for each kind of reader, its description and the "Before you mark it ready" checks in a reading column, beside a status column with the PR's facts and what is live on GitHub and Linear. On a PR you opened, the owner can switch it between open and draft from the menu on its state badge; the server checks that `gh`'s login is the PR's author before it changes anything. On a stack the stack panel leads it. The checks are one list, each row with a dot: red where something is wrong, amber where there is something to look at, green once it is settled.
- Changes shows the code by section or by file. By section, an outline on the left lists the sections, with the one in view opened to its explanation: a counter (`01 / 03`), a Reviewed tick, the careful read, what to try by hand with what Claude found when it tried it, why and how, and its files. The code column marks where each section starts, then shows the diagrams that begin there and the section's file cards. By file, the outline lists every file in path order.
- Diagrams show where the change fits in, as mermaid the skill's diagram worker draws from the code around the change and a second reader checks against that code: sequence diagrams for what happens over time, flowcharts for what calls what, and state, class or data model diagrams where those are the point. Each sits above the first section it covers. What the change adds, alters or removes is marked, and everything else is drawn quietly. A diagram fills its card with its labels kept between 11 and 14 pixels, scrolling sideways when it is wider than that allows; its `loop`, `alt` and `opt` blocks fold from their headings, and each opens full screen, where the arrow keys step through them. Every colour and the font come from the theme.
- The Claude panel docks on the right of a wide window (and slides over a narrower one) with every thread, so nothing covers the code.
- On a phone the page is laid out for a thumb: Overview, Changes and Claude along the bottom, one section at a time with its files as rows, each file on the whole screen, and code that scrolls sideways beside its line numbers rather than wrapping.

Diffs are unified or split, with formatting-only lines hidden unless asked for, moved blocks shown once, CI annotations under their lines, "N unchanged lines" expanders, and a filter for what's new since the last build or one commit, each commit listed with its author, date and size. Clicking a name in a changed line of code lists the lines that use it on the PR's branch (not in markdown, JSON, YAML or TOML, or in anything generated). Reviewed ticks are per file and per section and are kept by the server. A card ticked before its code changed says so, marks the hunks that are new and dims the ones already read. Each section names whoever else has reviewed all of it, and a tick lapses when its code changes, so a second look does too. `u` asks the same of a name you type. The theme button opens a menu with light, dark and system across the top and the tweakcn palettes (colours, corner radius and fonts) below, and the choice is remembered in the browser. Its fonts come from Google Fonts through the server, so the page itself still asks no other host for anything; `bun run palettes` fetches the list again. `?` lists the keys (`j`/`k` files, `n`/`p` sections, `r` reviewed, `1` to `3` for the Overview and the changes by section or by file).

On a stack a dropdown in the top bar picks the layer, and the stack panel at the top of the Overview lists each layer with its checks and what the stack check found, including a layer that needs a rebase or conflicts with its base. The layer, the tab and the last file or line jumped to are in the URL, so Back works and a link can point at one file.

The live panel shows the PR's state, conflicts, checks and reviewers from GitHub, including checks the trunk's rules require that nothing has reported, and a card for each Linear issue the PR names. Checks are polled only while a page is open: every 20 s while they run, every 3 minutes once settled, every 10 minutes for a closed PR. The Claude session is told when checks finish or one fails, whenever it is listening.

A PR's [artifacts](https://docs.github.com/en/pull-requests/reference/pull-request-artifacts), the reports tools attach to it, are listed under its description with who made each one, when, and whether it was for an older commit. Markdown ones open in the page; HTML ones open on GitHub. They are in public preview there, so if they can't be read the list is left out.

Pictures pasted into GitHub show in the description and in artifacts. They come through the server, which reads them with `gh`'s login so a private repo's show too, and only ones that text holds. Pictures from anywhere else, and videos, are links.

Any PR, issue, commit or Linear key in the PR's own text or Claude's replies is a link with a preview card on hover: state, author and labels for GitHub, and state, priority, assignee, estimate, project, cycle, labels, due date, parent and sub-issues for Linear. The server only looks up references that text holds, never one the page asks for. Profile pictures come through the server, so the page never sees their address and the CSP stays at `img-src 'self' data:`.

## Talking to Claude

The session listens by arming Monitor on `bun scripts/listen.mjs STATE.json`, which prints each frame and tells the server it arrived; Monitor's `ws` source on `ws://127.0.0.1:<port>/api/session/ws?t=<token>` works too, but a frame then only counts as delivered at the session's next request. A frame the session isn't heard from after goes again, through a restart too. Each thing the page sends arrives as one notification:

- chat goes straight away, from the Claude panel or from any "Ask Claude" button (a line, a hunk, a file, a section, a check), and carries what it's about
- screenshots dropped or pasted into a box go with it, and the session reads them from disk

The boxes format markdown as it is typed (`code`, _emphasis_, lists, and a code block from ``` and a language followed by a space or Enter) and send markdown; a sent code block is coloured by its language. The chat boxes send on Enter, with Shift+Enter for a new line and Enter making a new line inside a code block; the box under a line keeps Enter for a new line and sends to Claude on ⌘↵ or ⇧↵, and ⌘↵ sends from either. That box has Cancel, Post to GitHub (on a line of a PR) and Send to Claude. A `:` and two letters opens an emoji picker, and a typed `:thinking:` turns into the emoji once the list has loaded, which happens on first use. `/` lists the skills the session can run, searched by name and description: the server reads the ones on disk (yours, the repo's and enabled plugins') and the session adds its built-ins, and a pick writes `/code-review ` into the message for the session to run.

While the session is stopped at a permission prompt, the page opens the Claude panel and shows the prompt at its top with Allow and Deny buttons; on a phone it shows in a bar above the bottom tabs. They work on this machine and on the phone link (`--host`). Answering in the terminal works as before and clears the prompt.

Claude answers with `POST /api/replies` and the bearer token, and the reply shows up in the thread on the page. While it works it can say what it's doing with `POST /api/activity`, which the page shows at the top of the Claude panel and under the thread, and a thread waiting on an answer shows one of Claude Code's verbs ("Contemplating…") until it does. A thread's `state` shows it as being worked on, done, answered or declined. If nothing is listening the page says so and keeps the messages until a session connects. When messages have waited 30 seconds with nothing listening, the server writes once to the session's inbox socket asking it to arm the listener again, and does so again only after the next lapse. A server left running by an earlier session points at an inbox that's gone and does nothing.

"Have Claude try them" on the Try by hand list asks the session to carry out each step. Its answer shows under the step as passed, failed or couldn't try, with what it ran and any screenshot, and is marked as from before the latest changes once a rebuild moves the head.

A thread shows who it waits on: one with a question of Claude's says "Your turn". The Claude panel lists what waits on you first, and the tab's title counts those threads, so a page left open in a tab says when it needs you. When Claude settles a thread as done it can say where the change is, which shows as a link to that line, and which checks it ran, each with a tick or a cross. A rebuild at a new head sends back every thread someone left open on the change, as it does open findings, and Claude settles the ones the new head deals with.

Claude Review on the Overview runs the code-review skill on the PR at medium effort, or at any effort from low to xhigh from the menu joined to the button. The server runs it itself, with your own signed-in `claude -p`, so the session stays free for other things; the page says what the review is doing and has a Cancel button. Where there is no `claude` on the server's `PATH`, or the clone can't get the PR's commit, the session is asked for it instead. Where Google's Antigravity CLI (`agy`, signed in with `agy login`) is installed, the same menu has Gemini as an extra, at the same efforts: it reviews the PR with a prompt of the dashboard's own (`server/prompts/gemini-review.md`). The two can run at once, each has a block of its own, and neither is told what the other found. The findings come back as threads the reviewer starts, each on its line and tagged with its severity, with a recommendation on which to act on. The button stays an outline until you've ticked every section, since a review read first narrows where you look. On a stack, Review the stack in the stack panel has one run review every layer, by Claude or, from its menu, by Gemini; each finding lands on the layer whose diff has its line, each layer's ready check shows its share, and Fix the recommended there fixes that layer's. The shield beside the button runs Claude Code's `/security-review` the same way, over the whole stack when there is one, and its findings get a block of their own. Beside it, the wand runs `/simplify` on the PR's code in your checkout, when its branch is the one checked out, and leaves the cleanups unstaged for you to preview and keep or revert; the play button runs `/run` from a worktree at the PR's head, and Claude shows the change working, with screenshots. Fix this on a finding sends it to Claude, who marks it done, and Fix the recommended sends every recommended one at once; a finding can carry the few lines Claude proposes to change. Dismiss asks why (false positive, intentional or fix later), and later reviews of the same repo are told what was dismissed as wrong or intended, and to follow the `REVIEW.md` at the root of the repo's default branch if it has one. Each finding has a thumbs up and a thumbs down. The down vote asks why with tags (wrong, already handled, a nit, intended, out of scope) and a line you can add; a fixed finding counts as a thumbs up and a dismissed one as its reason says, until you vote yourself, and down-voted ones are left out of later reviews too. On a thread you or someone on GitHub started on the code, Review missed this marks what the review should have found. Suggest REVIEW.md changes, under the review, sends the repo's ratings and misses to Claude, who opens a PR on the repo that changes its `REVIEW.md`. Fixes, replies and re-checks of either reviewer's findings go to the session. A rebuild at a new head sends every open finding back to be checked again and marks as outdated any whose code is gone. The review lists its findings by where they stand, and a whole review archives at once from the thread list, where right-clicking a thread archives just that one, shows what it is about, or sends or dismisses a finding. Nothing is posted to GitHub.

A background review only reads. It runs in a throwaway worktree of the head the page shows, which is removed afterwards, and stops by itself after an hour. A pull request can carry settings, hooks and MCP servers of its own, so `claude` runs with `--restricted` and `--strict-mcp-config`, which load none of them, and with `dontAsk`, which refuses what would need a yes. The skill's own `--stack` flag finds no layers that way, so a stack is reviewed as one range, from under its bottom layer to its top, and each finding names its layer and quotes its line, which is how it is placed. `agy` has no such flag and [runs a checkout's hooks](https://github.com/google-antigravity/antigravity-cli/issues/2076) when it has no terminal, so the server takes the `.agents` folders out of its worktree first, and denies it writing, commands and the network. `--no-background-reviews` sends every review to the session and hides Gemini's.

The diff is the pull request as pushed. Where the checkout's code differs from it (unpushed commits, a rebase, or uncommitted edits such as a fix Claude has just made), the first line affected carries a small eye button. Pressing it shows the checkout's code there in place of the reviewed lines, and the button on the previewed lines puts the reviewed code back on the page. A second button there reverts that one change in the checkout itself, after asking, and tells the session. The page looks for such differences every few seconds. In a stack, a layer whose branch isn't checked out uses the checkout of the nearest layer above it that is, for the files no layer in between changes, since that is where the work usually happens.

Messages and reviewed ticks are kept in `prg.db`, a SQLite file in the state file's folder shared by every review started there, each thread with the PR it is about and, in a stack, the stack's number on GitHub. A restart brings them back, a thread shows wherever its PR or its stack is reviewed, and a tick made on one device shows on another. After a reload each thread finds its line again by its code, or is marked as no longer in the diff.

The PR's existing review threads show under their lines, read again every minute while the page is open, and a listening Claude session is told of each new comment someone else leaves. A thread on the whole file, on an earlier version of the code or on a line the diff doesn't show sits at the top of its file's card instead. The owner can also talk on GitHub from the page, as their own `gh` login and never as Claude:

- Reply under a thread opens one box with Cancel, Post to GitHub, which replies on the thread as the owner's login, and Send to Claude, which sends what is typed to Claude about that line (or file) with the thread quoted ahead of it. Anyone gets Send to Claude; Post to GitHub is the owner's, where GitHub lets that login reply. Resolve or Unresolve settles the thread on GitHub.
- Each comment shows its reactions. The owner adds one from the smiley button and takes theirs away with a click on it.
- Post to GitHub in a line's composer posts what is typed as a comment on that line or range straight away, on the commit the guide was built from. It is refused when the PR has moved past that commit, until a rebuild, and for unchanged lines outside the diff, which GitHub doesn't take comments on.

In the message boxes `#` lists the repo's 100 most recently updated issues and pull requests, matched by number or title, and a pick writes `#123`. In a box that goes to GitHub, `@` offers the PR's participants and the repo's mentionable users, and a pick is written as the `@login` GitHub pings. Claude doesn't see any of it. `--no-github-comments` keeps the page read-only: the posting routes then answer 403 and the buttons don't show. There is no merge button.

## Who can call it

The session holds a bearer token. The page holds two things: an HttpOnly cookie the link sets the first time it is opened (kept for 30 days, and useless once the server restarts), and the link's code, which it keeps in the browser's storage for that address and sends with every call. The API wants both, since a cookie alone goes to every port on 127.0.0.1 and another local server could replay it. The cookie by itself only gets the page's files and pictures. Host and Origin are checked on every request, and only a caller with a credential keeps the server from going idle.

The link's code works once: the first browser to open it gets the cookie, and an opening without that cookie is refused after that. A second tab or a re-click in the same browser still works.

Text from the PR that ends up in a frame to the session (a file path, a check's name) has its line breaks flattened, so it can't pass itself off as a frame or an instruction of its own.

## Checking it

```
bun test
bun run typecheck
bunx biome check .
bun tests/smoke.mjs [STATIC_DIR]
bun tests/shot.mjs STATE OUT_DIR [light|dark] [WIDTH] [HASH]
bun scripts/diagrams.mjs WORK/diagrams.json
bun run e2e
bun run storybook
bun run storybook:build && bun run storybook:check
```

`smoke.mjs` walks the page in headless Chromium against a fresh fixture and fails on any console error, page error or CSP violation. `shot.mjs` takes a full-page screenshot of a running server's page under the same rule. `diagrams.mjs` draws each diagram in a `diagrams.json` with the page's own mermaid and fails on any it can't draw; the diagram worker runs it.

`bun run e2e` runs the Playwright tests in `e2e/` against the built page (`bun run build` first). Each test gets its own server on the fixture's work layer dressed as acme/blog#128, with `e2e/fake/gh.ts` first on its `PATH` as `gh` and `e2e/fake/reviewer.ts` as `claude` and `agy`, so no test starts a real review. The fake answers every call the server makes (the live query, review threads, issues, artifacts, required checks) from a scenario file, writes back what a call changes (a reply, a resolve, a reaction, the draft toggle) and logs each call, so a test can set GitHub up with `test.use({ github: { state: "MERGED" } })` or `gh.set(...)`, act on the page and check what went to GitHub with `gh.callsWith(...)`. The `session` fixture plays the Claude session over its socket and the bearer API. Tests fail on any console error, page error or CSP violation, unless one calls `allowErrors(pattern)` for a failure it set up. `PRG_E2E_CHROMIUM=/path/to/chromium` uses a Chromium of your own where Playwright's download isn't there.

`bun run storybook` serves the stories in `src/**/*.stories.tsx` on port 6006 (no browser opens), with the page's own Vite config and theme, light and dark from the toolbar. The server is mocked by MSW: every GET answers from `.storybook/data/rich.json`, which is what the page read from a real server in the e2e harness, and a story changes a route with `beforeEach: serve({ "layers/128/github": … })`. `bun run stories:capture` records that file again after a change to the API or the fixture. `storybook:check` opens every built story in Chromium and fails on any error; a story tagged `http-errors` shows a failing server on purpose.

## Not done, or not tried

- Posting to GitHub has only run against a stand-in for `gh`, never against GitHub, so GitHub's own answers to it (a line it refuses, a comment while you have a pending review open) are untested.
- A Gemini review has only run with another of `agy`'s models standing in for Gemini, so how good Gemini's findings are with the prompt, and whether it keeps to the two folders, is untested.
- Only Chromium has been tried. Not WebKit or Firefox, not a touch device, and not the desktop app's browser pane.
- The diagram worker's prompts were tuned on about 50 real PRs, but diagrams have only just moved into the guide beside their sections, so how that reads on a long PR with several diagrams is untested.
- A long heading on a folded block can run under the count of what it holds.
- The re-check of open threads after a rebuild has only run with the tests playing the session, so how well a real session judges that a new head deals with a thread is untested.
- Review threads on GitHub aren't re-checked after a rebuild, only the dashboard's own.
- Not tried with a real Monitor on the socket, with the session idle when a message arrives, or across Monitor's 30-minute expiry.
- The hover cards don't open on touch. The card in the live panel shows the same details.
- A GitHub issue's preview card, a reviewer list with pictures, the conflict and behind states and deployment previews haven't been seen against a real PR that has them. Nor have the overdue, urgent and milestone parts of the Linear card.
- By section, a thread on an unchanged line between two hunks that sit in different sections can't show under its line. It's still there by file and in the Claude panel.
- Pressing `j` in the same instant as `r` lands the next card about 250px above the window.
