---
name: start-work
description: Open the GitHub issue BEFORE any work starts. Use whenever a person asks to build, change, fix, sync, add or push something in this repo and has not named an existing issue number. Finds or files the issue, then hands off to implement-approved-issues. Not for questions, reviews or read-only investigation, and never in a Foreman session.
argument-hint: "[what you want changed]"
---

# Start work: the issue comes first

Every change in this repo starts from a GitHub issue. Review, fixes, dev checks and release
all follow the issue; a PR with no issue has nothing to carry it forward and gets stuck.

**Foreman session?** If `FOREMAN_BRANCHES` is set or the prompt carries a "Branch contract",
the issue already exists. Stop reading and follow `implement-approved-issues`.

**No edits, commits or pushes until there is an issue number.**

## Step 1: Look for the issue

1. The person named an issue number: confirm it is open (`gh issue view <N>`), go to Step 4.
2. Otherwise search with two or three different wordings:
   `gh issue list --state open --search "<words>" --json number,title,labels`
3. One clearly covers the request: show it, ask whether to use it, go to Step 4.

## Step 2: Write the issue

Draft it yourself from what the person said and what the code shows. Ask only what you
cannot work out: normally what should be different afterwards, and who needs it.

- **Title:** the outcome in plain words, under 70 characters.
- **Body**, in this order:
  - `## Problem`: what is wrong or missing today, and who it affects.
  - `## Required Changes`: what will be different, naming the pages, jobs or files involved.
  - `## Acceptance`: checkboxes, each one something a person or a command can observe. Leave it
    a plain checklist: when the Foreman is to build it, the Engineering Manager writes its own
    issue with the acceptance script.
  - `## Out of scope`: what this deliberately leaves alone.
  - `Requested by:` the person's name.

One outcome per issue. Two unrelated changes are two issues. Never put a password, token,
key or customer's personal data in an issue.

## Step 3: File it

Show the person the title and Acceptance, and get their go. Write the body to a temporary
file outside the repo, then:

```bash
gh issue create --title "<title>" --body-file <file>
```

**Never add the `approved` label.** It tells the Foreman to build the issue, and the
Engineering Manager applies it. If the command fails, STOP and report the error: do not
start work without the issue.

## Step 4: Build it, or leave it for the Foreman

Ask which they want:

- **The person builds it here:** run `implement-approved-issues` as `implement issue <N>`. It
  cuts `feature/<N>-<slug>` from the integration branch. Their go in Step 3 is the go that
  skill asks for on an issue without `approved`.
- **Someone else builds it:** stop here and give them the issue link. The Engineering
  Manager takes it from there.

## If the work is already done

Changes made before there was an issue still need one. Do not discard, stash or reset them.

1. Do Steps 1 to 3, describing what the changes do.
2. Uncommitted: `git switch -c feature/<N>-<slug>`, then commit only the files that belong to
   this issue, by name.
3. Already pushed with an open PR: leave the branch alone and add `Related to #<N>` to the end
   of the PR body, keeping what is there.

Never commit or push to `features`, `develop` or `main`.
