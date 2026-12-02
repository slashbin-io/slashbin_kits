---
description: Act on review feedback for ONE PR — read every comment including inline, fix the S1/S2 findings, verify, push to the PR's own branch, and signal re-review. Runs under the Foreman or directly by a person in Claude Code (a PR number).
argument-hint: "[PR number or URL — direct mode only]"
---

# Revise PR Feedback

One skill, two ways in. The Foreman runs it when told "revise PRs with pending feedback" or "revise pr feedback". A person runs it in Claude Code as "revise PR <number>" or "address the review on <number>".

## Mode (read this first)

- **Foreman mode** — the prompt carries the Foreman's revision context: `CONTEXT: PR #<n> needs revision. PR branch: <head>`, or the `FOREMAN_REVISION no-commit` trailer instruction. Every `[Foreman]` step applies.
- **Direct mode** — neither is present: a person invoked this skill, normally with a PR number or URL. If none was given, ask which PR. Every `[Direct]` step applies.

**Both modes, always:** one PR's own head branch. Never push to another PR's branch, to the base branch, or to `develop`, `main` or `features`. Never rebase it, never `--force`, never `--no-verify`: the reviewer's line anchors are how the findings are addressed.

## Phase 0: Select the PR

**[Foreman]**

1. Query GitHub for open PRs with the `pr pending actions` label:
   ```
   gh pr list --label "pr pending actions" --state open --json number,title,url,headRefName,body
   ```
   When the prompt names a PR and its branch, that is the one; work it alone.
2. If none found, report "No PRs pending revision" and stop.
3. For each PR, note the PR number and head branch name.

**[Direct]**

1. The tree must be clean (`git status --porcelain`); if not, STOP and ask.
2. `gh pr view <N> --json number,headRefName,baseRefName,state,url,labels`. If the PR is closed or merged, STOP and say so. If its `headRefName` is `develop`, `main` or `features`, STOP: that is not a per-issue branch and pushing to it is never yours.
3. If the PR carries `pr pending actions` on a repo the Foreman serves, the Foreman may already be revising it — say so and get the person's go before continuing.

## Phase 1: Read Feedback

For each PR from Phase 0 (one in direct mode):

1. Read all review comments:
   ```
   gh pr view <number> --comments --json comments,reviews
   ```
2. **Also read inline review comments — these are where the findings actually are.** A review that reads "one blocker" in its body usually carries the detail inline; skipping this is how a revision addresses the summary and misses the finding:
   ```
   gh api repos/{owner}/{repo}/pulls/<number>/comments --jq '.[] | {path, line, body}'
   ```
3. Categorize findings by severity (S1, S2, S3, S4) from the reviewer's comments.
4. **Build a checklist of the S1 and S2 findings only.** S3 and S4 are comments: do not change code for them and do not file them. They are sorted out later, by a customer report or a failure that becomes its own issue. Every extra change is new code the next round has to review. (Ray, 2026-10-15: "You got to learn what to ignore.")
5. **A comment starting `<!-- foreman-ci-gate -->` is a CI send-back, not a review.** The PR never reached the reviewer because its own CI is red. The checklist is: make each named failing check pass. Read `.github/workflows/` for the exact command each check runs, reproduce it locally, fix the code (never the test), and confirm it passes locally before pushing.
6. **Build to the `Required outcome`, not to the route.** Each finding states the result the next round checks. A `Route (verified: …)` was run by the reviewer — prefer it. A `Route (unverified)` is a hint: if reading the code shows it would not produce the outcome, or would break something else, reach the outcome another way and say why in your PR comment. Building an unverified route you can see is wrong costs a full round.
7. **Fix the class, not the instance.** For each finding, grep the repo for every other site with the same defect — the other copies of the query, the other save paths, the other files in the list — and fix them all in this revision.
8. **A finding with a `Matrix:` line: fix only its blocking rows** (S1/S2) and add a test for each. Do not probe for new combinations. Rows marked S3 are comments. **`Redesign required`** means the code as shaped cannot make the issue's own scenario work. Restructure it around that scenario (`implement-approved-issues` Phase 2.5 step 5), then update the PR's `## Walkthrough`.
9. **A finding you disagree with is answered, not silently ignored.** Reply on that inline comment with the reason (`gh api repos/{owner}/{repo}/pulls/<number>/comments/<id>/replies -f body=...`). An unanswered finding reads as missed.
10. **Each S1/S2 finding gets an outcome: fixed, or answered with a reason.** That checklist is what Phase 3 posts.

## Phase 2: Implement Fixes

For each PR, in priority order (S1 first, then S2):

1. Checkout the PR's head branch and note where it starts, for the scope checkpoint. Never `git checkout -B` it: a local copy may hold commits that exist nowhere else.
   ```
   git fetch origin <headRefName>
   git checkout <headRefName>                  # the local branch, or a new one tracking origin/<headRefName>
   git merge --ff-only origin/<headRefName>    # keeps local-only commits when the local branch is ahead
   git rev-parse origin/<headRefName>          # the pre-revision head: what the reviewer judged
   ```
2. If the `--ff-only` merge refuses, the local branch and the PR have both moved: STOP and report the local-only commits (`git log origin/<headRefName>..<headRefName>`); never reset either side. If the checkout conflicts, STOP and report the conflict. Do not attempt to resolve merge conflicts automatically. Local-only commits on a branch that is merely ahead are kept, and show in the scope checkpoint, so name them in the checklist comment.
3. Implement each requested change from the reviewer's feedback. **Never modify a test to make code pass.**
4. **Smoke test — the same one the implementer runs.** `implement-approved-issues` Phase 3
   step 2 builds before it tests, and this step must too: several repos' suites spawn a
   BUILT artifact, so `npm test` on its own passes against the *previous* build and reports
   a green for a fix it never executed. (slashbin-cli: `tests/helpers/run-cli.ts` spawns
   `dist/cli.cjs`, `dist/` is gitignored, there is no `pretest` hook, and its CI builds
   first for exactly this reason. Caught on PR #138, 2026-09-29.)
   - If `npm run build` exists → run it. Must succeed.
   - **Boot the built entry** — a revision that compiles and passes the suite can still
     break boot (a module-scope throw, an import pulled into the bundled entry, an env
     read moved to top level), and on a repo whose tests never spawn that entry the dev
     deploy is otherwise the first thing to notice. Which form depends on the entry's
     shape, so pick the one that matches and skip the other:
     - **A long-running server** (`npm run start` boots and stays up) → start it, verify
       it responds, then stop it. Same bullet as `implement-approved-issues`, including
       its secret-precondition exit: an entry that `process.exit(1)`s on a missing env var
       cannot boot in your clone — record it in the PR comment and treat the boot as
       skipped, never supply credentials to force a green.
     - **A CLI** (`package.json` has `bin`, and the entry exits on its own) → run it with
       `--help`. Must print usage and exit 0. Do NOT run `npm run start` with no arguments
       and treat a non-zero exit as a failure: a CLI with no root action correctly prints
       usage and exits 1, so that check can never pass and step 7 below would send you
       editing working code. (slashbin-cli: `npm start` is `doppler run -- node
       dist/cli.cjs`; `node dist/cli.cjs --help` is the check that means something.)
   - If `npm test` exists → run tests. Must pass.
   - If none exist → `npx tsc --noEmit` (TypeScript repos) must be clean.
5. **Validate to the same bar as the original implementation** (`implement-approved-issues` Phase 3 step 3d; the `docs/standards/` files from this repo, or fetched from the engineering-manager repo with `?ref=main`):
   - **If a fix changed a query predicate, the test-integrity rule applies to the fix too** (`docs/standards/test-integrity.md`). This is the most common place it is forgotten: the original change was covered, the revision was not.
   - **If a fix touched a predicate, a worker selector or a guard, it needs fresh execution evidence** (`docs/standards/pre-pr-verification.md`). Re-run it and paste the literal output in the PR comment; do not carry the original evidence forward, because the code has changed.
   - Read freely; **never create in a system whose writes are externally visible** (ShipStation, SkuVault, Shopify, Klaviyo, Amazon; dev credentials on a production tenant are production). If a fix cannot be proven without such a write, say so and stop.
   - **Scope checkpoint:** `git diff <pre-revision head>` — every change maps to a review finding. A revision is not an opportunity to fix something else you noticed.
6. If tests pass:
   - Stage the specific changed files (never `git add .` or `git add -A`; never `.env` or secrets)
   - Commit: `fix: address review feedback (#<PR-number>)`. Never `--no-verify`.
   - Multiple commits are fine if changes are logically separate.
7. If tests fail:
   - Attempt to fix the code (NEVER modify tests to make code pass).
   - Re-run tests.
   - If still failing after 2 attempts, STOP and report which fixes were applied and which failed.

## Phase 3: Push & Signal

After all fixes are committed:

1. Push: `git push origin <headRefName>` — always the PR's OWN `headRefName` (a per-issue `foreman/<N>-<slug>` or `feature/<N>-<slug>` branch), as read in Phase 0. A normal push; never `--force`.
2. Update labels to signal ready for re-review. **[Foreman]** always; **[Direct]** only when the PR carries `pr pending actions` (otherwise leave labels alone):
   ```
   gh pr edit <number> --remove-label "pr pending actions" --add-label "pr under review"
   ```
3. Comment on the PR with the checklist: each S1/S2 finding, what you did and where (file:line), any fresh execution evidence, and for anything you did not change, the reason:
   ```
   gh pr comment <number> --body-file <checklist file>
   ```
4. **[Direct]** Report the PR URL and the checklist to the person.

## Rules

- One PR per invocation in direct mode. A revision addresses the review; it does not expand scope.
- Never modify tests to make code pass. Tests define expected behavior.
- Address every S1 and S2 finding. Leave S3 and S4 alone.
- Each commit must leave tests passing.
- Never force-push or rebase a branch under review; never `--no-verify`; never commit `.env` or secrets.
- If a fix requires changes outside this repo's scope, skip it and note it in the PR comment.
- **[Foreman]** Only revise PRs with the `pr pending actions` label — refuse without it. **[Direct]** The person's request is the authorization (Phase 0).
