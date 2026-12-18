# pr-review-dashboard

A Claude Code plugin that turns a pull request into a dashboard for reviewing your own work before anyone else does. The diff is split into logical sections, each with why it exists and how it works, and formatting and generated files are kept out of the way. A summary of the whole change is written for each person you might need to tell, from an exec to the reviewers, with a test plan for QA where the change has something to try. The dashboard runs on your machine beside your Claude session: notes and questions you leave on lines reach the session as you send them, its answers show in the thread, and the PR's checks and Linear issues stay live.

It's much like Linear's [Guide](https://linear.app/docs/diffs#guides) tab, but it's built locally from the diff, so it works the same whether your team tracks work in Linear, Jira or GitHub issues. It also opens with what to settle before marking the PR ready: size, CI, missing tests, lines that look like an agent's leftovers, the description and linked issue checked claim by claim against the diff, a few things to try by hand, and whether the PR should be split.

Once Claude has worked through your notes, press Rebuild and the dashboard shows what's new since the last build, keeping your threads and your ticks on the files that didn't change. Code that only moved shows as a move, CI's lint and type errors sit under their lines, and you can read the diff side by side or one commit at a time.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/overview-dark.png">
  <img alt="The overview page: a summary of the PR for an exec, its description, what to settle before marking it ready, and its checks" src="docs/screenshots/overview.png">
</picture>

## Install

```
/plugin install pr-review-dashboard --marketplace veggiesaurus/pr-review-dashboard
```

Or add the marketplace first with `/plugin marketplace add veggiesaurus/pr-review-dashboard`, then `/plugin install pr-review-dashboard@pr-review-dashboard`. To use it without the plugin system, copy `skills/pr-review-dashboard` into `~/.claude/skills/`; that gets you the static page only, since the dashboard needs the whole plugin.

Then ask Claude for a review of a PR ("build a review dashboard for #123") or of the current branch. The first run installs the dashboard's packages and builds it.

## Update

Refresh the marketplace, then the plugin, and restart Claude Code:

```
claude plugin marketplace update pr-review-dashboard
claude plugin update pr-review-dashboard@pr-review-dashboard
```

Each version installs into its own folder, so the first review after an update installs the dashboard's packages and builds it again. A dashboard that's already running stays on the old version until it's started again.

## Configuration

The plugin has two settings, both only for sharing. Claude Code asks for them when you install it, and you can change them later with `/plugin configure pr-review-dashboard@pr-review-dashboard` or in `/config`:

- GitHub OAuth app client id: optional, the app guests sign in with when you share a review (see Sharing). Without it they type a name instead.
- Emails allowed into a shared review: an optional comma-separated list such as `alice@acme.com,*@acme.com`. Cloudflare then asks guests for an email one-time PIN before the page loads. Leave it empty for now: Cloudflare's session for a guest lapses soon after the PIN, and the page's background requests can't renew it, so guests get stuck.

A change reaches the next review you ask for, not one that's already running. `PRG_GITHUB_CLIENT_ID` and `PRG_ALLOWED_MAIL` in the environment still work when a setting is empty.

Linear issues need `LINEAR_API_KEY` in the environment Claude Code runs in, exported from your shell profile before starting `claude`. A read-only key is enough, and it only ever goes to `api.linear.app`. It isn't a plugin setting because Claude Code can't hand a secret setting to the dashboard without putting it in the environment of every command Claude runs.

The summary at the top of a review is written once for each of five personas: Exec, Product, Developer, Reviewer and, where the change has something a tester can try, QA. To write it for your own readers instead, put a list of personas in `.claude/pr-review-personas.json` in a repo, where a team can share it, or in `pr-review-dashboard/personas.json` in your Claude folder (`~/.claude`, or `$CLAUDE_CONFIG_DIR`) for every repo. A repo's list takes the place of yours, and yours of the five; the page offers them in the order listed and opens on the first. Each persona has a `name`, a `prompt` saying who reads it and what to write for them, and optionally `words`, the most that reader wants, and `optional`, for one that can be left out where it doesn't apply. The five are in [`personas.json`](skills/pr-review-dashboard/reference/personas.json), a good place to start:

```json
[
  {"name": "Exec", "words": 100, "prompt": "For leadership. What the change achieves for the business and its users, how big and how risky it is."},
  {"name": "Support", "words": 150, "prompt": "For the support team. What customers will see differently, and what to tell one who asks."},
  {"name": "QA", "words": 400, "optional": true, "prompt": "A list of steps for whoever tests it, then the edge cases."}
]
```

A list that doesn't read is passed over with a warning when the review is built, and the next one used.

One thing is per review, and off unless you ask for it when you ask for the review: a plain HTTP link a phone on the same network can open ("with a link for my phone"). Commenting on the PR from the page is on for you, the owner, as your `gh` login; ask for a review "with GitHub read-only" to turn it off.

## The dashboard

A small local server in `dashboard/` serves the page and passes messages between it and the session that started it. Notes and chat take markdown and pasted or dropped screenshots, and the page shows you when the session is stuck at a permission prompt, and you can allow or deny it there from this machine or your phone, though not through the share link. You can also ask Claude for a code review from the page, then fix, dismiss or rate each finding there, mark what it missed, and have Claude turn the ratings into a pull request that improves the repo's `REVIEW.md`; findings are checked again after a rebuild, and so are threads left open on the change. A fix says where the change is and what was run to check it, and each thread shows whose turn it is. Claude can carry out the guide's things to try by hand too, and what happened shows under each step, with a screenshot where one helps. Where your checkout differs from what was pushed, you can preview your local code in place and revert a change. You can post a message to a thread for everyone on the review without sending it to Claude. `@` mentions the owner or a guest, who gets a card and a Mentions group in their notes. Typing `:` and a couple of letters picks an emoji, and `/` lists the skills Claude can run, so you can ask for `/code-review` without knowing the exact name. If messages sit unheard for 30 seconds, the server nudges the session to listen again. Threads and reviewed ticks are kept in a SQLite file between builds and across restarts. `dashboard/README.md` has the details.

Changes are read a section at a time, with the explanation beside the diff and comments, notes and answers under their lines:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/changes-by-section-dark.png">
  <img alt="A section's explanation beside the diff of its first file, with a GitHub comment and two threads with Claude under their lines" src="docs/screenshots/changes-by-section.png">
</picture>

The overview lists what to settle before marking the PR ready:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/ready-check-dark.png">
  <img alt="The ready check: Claude's review findings, flagged lines, CI annotations, mismatches with the description, sections to read closely and things to try by hand" src="docs/screenshots/ready-check.png">
</picture>

Diagrams mark what's new and what changed, and pointing at a part shows its code:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/diagram-sequence-dark.png">
  <img alt="A sequence diagram of paying for a cart, with the new steps in green and the changed ones in blue" src="docs/screenshots/diagram-sequence.png">
</picture>

A finding from Claude's review sits on its line, with a patch where it has one:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/claude-finding-dark.png">
  <img alt="A high severity finding with a proposed patch, and buttons to fix it, reply or dismiss it" src="docs/screenshots/claude-finding.png">
</picture>

When Claude needs a decision from you, it asks in the thread:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/claude-question-dark.png">
  <img alt="A thread in the Claude panel where Claude answers a question, then asks which of two fixes to make" src="docs/screenshots/claude-question.png">
</picture>

The page works on a phone too:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/phone-dark.png">
  <img alt="Four phone screens: the overview, a section, a file's diff and the list of threads" src="docs/screenshots/phone.png">
</picture>

## Sharing

You can open a running review to teammates over a link, so they can read the guide, chat and see Claude's answers. Their page shows which sections you've reviewed, folds the routine ones you've read, and lists where a second look matters. Press Share in the page's header, or ask Claude. The dashboard starts a Cloudflare quick tunnel and shows a link to send them.

- Install [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/). It's free, and quick tunnels need no Cloudflare account. Its email one-time PIN (the allowed emails setting) doesn't work with the dashboard yet; see Configuration.
- A `~/.cloudflared/config.yml` can stop quick tunnels working. If Share fails, move it aside and try again.
- With no setup, teammates type their name to ask to come in. Nothing checks the name is theirs, or that they can see the repo, so your approval is the only gate.
- For a checked identity, have them sign in with GitHub instead, using a code they enter at github.com/login/device. That needs a GitHub OAuth app of your own: [register one](https://github.com/settings/applications/new) with Enable Device Flow ticked (any homepage and callback URL will do, since neither is used, and there is no secret), then put its client id in the plugin's settings (see Configuration). The plugin doesn't ship one, so that GitHub's limit of 50 sign-in codes an hour per app is yours alone and guests see your app's name when they sign in. Guests must then be collaborators on the repo, and your `gh` needs push access to it to check that.
- Either way, each guest then waits for you to let them in from the Share popover. It shows where and in what browser they signed in, and a 4-digit code their page shows too, so you can check it with them before letting them in.
- The link changes each time sharing starts, and stops working when you stop sharing.

Guests see every thread on the review, including ones from before you shared. Claude answers their questions and reads the repo for them, but asks you before it does anything else for a guest. The details are in `dashboard/README.md`.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/share-dark.png">
  <img alt="The Share popover, with the link, a guest waiting to be let in with their 4-digit code, and one already signed in" src="docs/screenshots/share.png">
</picture>

## Stacks

Ask for a review of any PR in a stack and you get one page for every layer. It says what each layer does in the stack, and what only shows across it, such as code a later layer rewrites. The layers come from the open PRs' base branches, so stacks made with [gh-stack](https://github.com/github/gh-stack), [Graphite](https://graphite.dev) or by hand all work, with no checkout. That's why it needs `gh`, and why each layer has to be an open PR in the same repo. Where two open PRs build on the same one, it stops there, so ask from the top PR of the branch you want.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/stack-dark.png">
  <img alt="A stack of three PRs, with what each one does and what to fix across them" src="docs/screenshots/stack.png">
</picture>

## Requirements

- A local clone of the repo and `git`.
- [`gh`](https://cli.github.com) logged in, for a PR by number, its CI and the annotations CI left on lines, its linked GitHub issues, and stacks. Without it, the guide works for any branch on any host, compared against `--base` or the remote's default branch.
- Python 3.9 or later, standard library only.
- [Bun](https://bun.sh) 1.4 or later, for the dashboard.
- `LINEAR_API_KEY` if you want Linear issues shown (see Configuration).
- Without Bun, the skill renders a static page and publishes it with the Artifact tool and its `comments` capability, and notes go back as one comment. Without that either, Claude opens the page from disk and Copy notes takes them back.

`skills/pr-review-dashboard/SKILL.md` has how it runs and how notes come back; `reference/page.md`, `reference/collect.md` and `reference/design-notes.md` beside it have what the page shows, what counts as noise, what gets flagged, and why the models and steps are what they are. `dashboard/SESSION.md` is what the session does with the dashboard.
