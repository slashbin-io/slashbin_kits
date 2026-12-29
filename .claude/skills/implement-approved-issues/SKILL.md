---
description: Implement ONE GitHub issue end to end on its own branch, with passing tests, in its own PR. Runs under the Foreman (assigned branch) or directly by a person in Claude Code (an issue number).
argument-hint: "[issue number or URL — direct mode only]"
---

# Implement Approved Issues

One skill, two ways in. The Foreman runs it when told "implement approved issues" or "implement your approved issues". A person runs it in Claude Code as "implement issue <number-or-url>". Same build, same bar, same PR; only how the branch is chosen, how a stop is reported, and who confirms a UI change differ.

## Mode (read this first)

Decide the mode before anything else:

```
node -e 'console.log(process.env.FOREMAN_BRANCHES || "")'
```

- **Foreman mode** — `FOREMAN_BRANCHES` is set (a JSON object of issue number to branch name, e.g. `{"208":"foreman/208-some-slug"}`), or the prompt carries a **"Branch contract"**. The Foreman picked the work and assigned the branch. Every `[Foreman]` step applies; skip every `[Direct]` step.
- **Direct mode** — neither is present: a person invoked this skill in Claude Code, normally with an issue number or URL. If none was given, ask which issue. Every `[Direct]` step applies; skip every `[Foreman]` step.

Never mix them. A direct session never uses a `foreman/` branch, and a Foreman session never asks a person anything: it has no one to ask.

**Both modes, always:** one issue, one branch, one PR into the base. Never commit or push to `develop`, `main` or `features`. Never rebase a pushed branch, never force-push, never `--no-verify`.

## Phase 0: Sync

**[Foreman]** Only `git fetch origin`. If it fails, stop with `FOREMAN_RESULT: skipped reason="Phase 0 sync failed — <first line of the git error, no quotes>"`. **This is the one stop that carries no `issue=`**: nothing is selected yet, and inventing a number is worse than omitting it. Do not check out or pull any shared branch, and never use the `diverged from origin/...` wording: there is no shared branch to diverge.

**[Direct]**

1. **The tree must be clean.** `git status --porcelain`. If anything is there, STOP and ask the person what to do with it. Never stash, commit or discard someone else's changes.
2. **Resolve the base branch: the first branch a PR merges INTO.** Where this repo's `CLAUDE.md` names one (`## Engineering standards`: "PRs go `features` → `develop` → `main`" means the base is `develop`), that wins. Otherwise `develop` if it exists on origin (`git ls-remote --exit-code --heads origin develop`), else `main`. **Never `features`**, even where `CLAUDE.md` still calls it the "working branch": that shared branch is retired, and this skill's per-issue branch replaces it.
3. `git fetch origin <base>`. If it fails, STOP and report the first line of the error. Do not auto-resolve.

The branch itself is cut in Phase 1, once the issue is known.

## Phase 1: Select the issue and its branch

**[Foreman]**

1. Query GitHub for open issues with the approved label:
   gh issue list --label approved --state open --json number,title,body,labels
2. If none found, report "No approved issues to implement" and stop.
3. Read the full body of each issue: gh issue view <number>.
4. Select exactly ONE issue using Phase 2 priority rules. Do not loop — the Foreman polls again on the next cycle to pick up the next issue.
5. **Branch.** The branch for the issue you picked is the one `FOREMAN_BRANCHES` assigns, `<branch>`. Start from the exact ref the Foreman supplies in `FOREMAN_START_REF` (also literal in the prompt's branch contract): `origin/<base>` as a SHA, plus this session's own skill-sync commit when it made one. Fresh branch: `git checkout -B <branch> "$FOREMAN_START_REF"`. Never start from, merge or push your local base (it may hold unpublished commits that are not yours). If `origin/<branch>` already exists (an earlier attempt), do NOT rebase: `git checkout -B <branch> origin/<branch> && git merge --no-edit "$FOREMAN_START_REF"`; the merge keeps the published commits, so a normal push works. On a conflict, `git merge --abort`, comment, and stop with `FOREMAN_RESULT: skipped issue=<N> reason="merge conflict: <files>"`.

**[Direct]**

1. `gh issue view <N> --json number,title,body,labels,state,comments`. Read the **whole** body and every comment: these issues carry a plan (Grounding Evidence, Required Changes, `## Acceptance`), and it is the spec. If the issue is closed or labelled `blocked`, STOP and tell the person. The person's request is the authorization, so no label is required; but if the issue carries neither `approved` nor `approved-for-human`, say so and get their go before building an unapproved spec.
2. **Do not race the Foreman.** If `git ls-remote --heads origin "foreman/<N>-*"` returns a branch, or `gh pr list --state open --search "\"Related to #<N>\" in:body"` shows an open PR for this issue from another head, STOP: someone is already building it. If the issue carries `approved` on a repo the Foreman serves, it may pick it up any cycle — say so and get the person's go before continuing.
3. **Branch: `feature/<N>-<slug>`**, where `<slug>` is the issue title lower-cased, non-alphanumerics collapsed to `-`, at most 40 characters.
   - **Find an earlier attempt from the remote itself**, not from a cached ref: `git ls-remote --heads origin "feature/<N>-*"`, and locally `git branch --list "feature/<N>-*"`. If more than one branch turns up across both, ask which.
   - **Resume it, never reset it.** Nothing here may move a branch ref over commits that exist nowhere else, so never `git checkout -B` an existing branch:
     ```
     git fetch origin <that branch>                 # only if it is on the remote
     git checkout <that branch>                     # an existing local branch, or a new one tracking origin/<that branch>
     git merge --ff-only origin/<that branch>       # only if it is on the remote; keeps local-only commits when the local branch is ahead
     git merge --no-edit origin/<base>
     ```
     If the `--ff-only` merge refuses, the local branch and the remote have both moved: STOP and tell the person which commits are local-only (`git log origin/<that branch>..<that branch>`); do not reset either side. On a conflict in the base merge, `git merge --abort` and STOP. The result keeps every published commit, so a normal push works.
   - Otherwise cut it fresh from the fetched remote, never from your local base: `git checkout -b feature/<N>-<slug> origin/<base>`.
   - If the checkout changed `.claude/skills/` (a skill-sync commit rode in), re-read this skill from disk before going on.

## Phase 2: Analysis & Ordering

**[Direct]** The person named the issue, so the priority order in step 4 and the tie-breaks in step 5 do not apply. Where a step below says **skip**, STOP and tell the person why instead.

For the selected issue:
1. Read the full issue body and labels.
2. If the issue has the `blocked` label → skip: "Issue #N is blocked — skipping."
3. If acceptance criteria are unclear → skip: "Issue #N has unclear criteria — skipping."
4. Determine priority using labels and select the highest-priority issue:
   - **P1**: `S1` label (any type) — production broken
   - **P2**: `security` label (any severity)
   - **P3**: `S2` + `bug`
   - **P4**: `S2` + `enhancement`
   - **P5**: `S2` + `feature`
   - **P6**: `bug` (no severity label)
   - **P7**: `enhancement` (no severity label)
   - **P8**: `feature` (no severity label)
   - **P9**: `S3` label (any type)
   - **P10**: `chore`
5. Within the same priority tier:
   - Dependencies first (if issue B references issue A)
   - Schema/migration changes before code that uses them
   - Smaller scope first
6. Read the issue body sections explicitly:
   - **`## Acceptance`**: the executable spec, and the most precise statement of the job in the whole body. Its **Invocation** names the caller-facing surface a real caller touches — an HTTP route, an MCP tool, a CLI — and its **Matrix** is one assertion per branch the change must produce. Where the Matrix and the prose disagree, the Matrix is the requirement.
   - **Acceptance criteria**: what to implement, in the reporter's terms.
   - **Out of scope**: what NOT to implement, even if it's mentioned elsewhere in the body. A hard boundary.
   - **References**: informational only — links to related issues or specs. NEVER implement work cited here. References are not acceptance criteria.

## Stopping: how to stop so the right party hears it

Several rules below end in **"stop and comment on the issue"** — a missing cited path, a Matrix row you cannot classify, a `CLAUDE.md` mechanism with no reason, an unanswerable outbound-trigger question, a failed acceptance-script fetch, a default you cannot follow. Those are correct outcomes in both modes. **Never resolve a stop by building something anyway.**

**[Direct]** Tell the person what stopped you and what would unblock it. When the cause is a defect in the spec (a cited path that does not exist, a row you cannot classify, an unanswered hazard question), also comment it on the issue, specific enough that the spec's owner can fix it without re-deriving your analysis. No `FOREMAN_RESULT` trailer: nobody parses it here.

**[Foreman]** The rest of this section.

**Stopping silently is not a correct outcome**, because the Foreman cannot tell a deliberate stop from a crashed build: with no PR and no signal it books a failed attempt, applies no back-off, re-selects this same issue next cycle, and re-prompts you with *"PRIOR ATTEMPT FAILED … Ensure you: (1) commit … (3) create a PR."* That pressure is aimed at exactly the decision you just made correctly, and the loop repeats every cycle, starving every issue behind this one.

So whenever you stop **on an issue you have already selected**:

1. **Comment on the issue** saying what is missing and what would unblock it. Be specific enough that the EM can fix the spec without re-deriving your analysis.
2. **End your output with this exact line and nothing after it:**

   ```
   FOREMAN_RESULT: skipped issue=<the issue number you stopped on> reason="<one line: what stopped you>"
   ```

That line is the only thing the orchestrator reads as a deliberate no-op. It is not optional, it is not only for issues whose body says "do not write code", and no amount of clear prose in your conclusion substitutes for it.

**`issue=` is required from Phase 1 onward, and it is the part that keeps the rest of the board moving.** You select one issue per invocation, but a trailer without `issue=` is read as a judgement on every issue the Foreman was tracking for this repo — each one backed off for 30 minutes rising to 24 hours, over a spec you never opened. Name the number you actually stopped on and only that issue is held. **The sole exception is the Phase 0 sync failure**, which happens before anything is selected and has its own trailer above. **The whole trailer stays on ONE line, closing `"` included**: the orchestrator reads `reason="…"` off the trailer line only, so a pasted multi-line git error parses as `no reason given`. First line of any error only.

**Never resolve a stop by building something anyway.** If you stopped once and the next cycle hands you the same issue with a PRIOR-ATTEMPT-FAILED note, the correct response is the same stop and the same trailer — not a guess.

## Phase 2.5: Plan before you edit

**Check your assumptions against real data before you build on them.** The largest group of review rejections in Sep 2026 (46 of 159) was code that was right on paper and wrong against the data: ids assumed unique that were not, values assumed positive that went negative, a column read with a meaning its writer never gave it. Where a read-only tool in your session actually holds **this repo's** data, use it for every assumption the change rests on and quote what you found in the PR body:

**First, check WHOSE data the tool holds — presence in your session is not ownership.** A builder session is often handed the same tool bundle regardless of which repo it is standing in. The bundle the Foreman hands every session, and that a person's Claude Code may carry too, holds **slashbin.io** data only in all of its database tools:

- `mcp__pg-dev-console__*`, `mcp__pg-dev-worker__*` — **slashbin.io dev databases only** (`describe_table` first: it carries what each column means; then `query`).
- `mcp__redis-dev-console__*`, `mcp__redis-dev-ingest__*`, `mcp__redis-dev-worker__*` — **slashbin.io dev queues and keys only**.
- `mcp__registry__*` — which service owns a capability (`what_service_for`, `service_detail`, `list_services`), before you assume another service's contract. Read-only and covers every customer; safe anywhere.

**So the data mandate above applies only on `Slashbin-console`, `slashbin-io-worker` and `Slashbin-Ingest-Gateway`.** On every other repo — any customer repo, anything else — those tools are pointed at a **different customer's database**, and the danger is that they answer anyway. **A same-named table in another customer's database is not evidence; it is a wrong answer that looks authoritative.** Measured: a customer's data-receiver repo declares `pgTable("dead_letters")` with `id serial / queue / error / payload / created_at`, while `pg-dev-worker`'s live `dead_letters` is `id uuid / raw_webhook_id / error_code / errors[] / http_status / raw_payload jsonb / retryable / phase`. A successful `describe_table` on the wrong database hands you columns that do not exist in the repo you are building, and quoting it in the PR body satisfies the reviewer's data check with a fabrication.

**[Direct]** A person's session may also carry a tool for this repo's own customer (for example a `<customer>-postgres-db` tool on that customer's repo). Use it only after confirming, from its `describe_table` and this repo's `shared/schema.ts`, that it is this repo's database; the same-named-table trap below applies just the same.

**On a repo these tools do not cover, do not query them at all.** Ground against the repo itself — `shared/schema.ts`, its migrations, its own code — and say in the PR body which assumptions you could not check against live data.

**Do not open an editor on your first turn.** An agent that starts changing files before reading them has committed to an approach it has not tested against the code, and the cost lands at review — a full build cycle later.

1. **Read every file the issue cites**, at the lines it cites. If a cited path or symbol does not exist, stop and comment on the issue: a spec citing something absent is a spec defect, not a puzzle to solve.
2. **Read the surface the Acceptance Invocation names** — the route handler, the tool definition, the command. That is where the change has to be observable from; a fix that stops one layer short of it passes unit tests and fails acceptance.
3. **Write the plan before the first edit**: each file you will change, what changes in it, and **which acceptance row that change serves**. Keep it to a few lines — it is a checklist, not a document. Open it with the job restated in one or two lines, and **classify the change**: **UI** (it modifies a served frontend file; a change that is both is UI) or **non-UI** (server logic, data, config, tooling, docs; an endpoint the UI calls is non-UI and is verified with `curl`). Phase 3d uses the class.
4. **First: does this issue HAVE rows?** An `## Acceptance` that declares `No-Script:` has **none**, so every row test in this step is vacuous — plan against the issue's written criteria and move on. A rowless issue is not an unimplementable one. (Same check Phase 3a opens with; both gates need it, because this one fires earlier.) **[Direct]** The same holds for an issue a person wrote whose `## Acceptance` is a plain checklist, with neither a `Script:` nor a `No-Script:` line (`start-work` writes this shape): each checkbox is a criterion to plan against.

   **A row asserting new or changed behaviour that you cannot map to a change, or a change you cannot map to a row, is the signal to stop and comment.** One means the spec asks for something you have not accounted for; the other means you are about to ship something nobody asked for. **Rows that exist to prove something did NOT change are expected to map to nothing** — baselines, controls, and regression guards ("the existing path is unaffected", "the fallback survives"). `docs/acceptance-scripts.md` requires them, so a correct plan leaves them unserved. Do not stop over one, and never invent a change to make one map. Phase 3a repeats this rule at commit time; they mean the same thing.
5. **Build what the issue asks, then walk it.** Review blocks on four things only: the issue's scenario, traced through your code, does not reach the asked-for outcome; worse-than-linear time on realistic input; a third copy of the same logic instead of one shared abstraction; or an S1 (data loss, security hole, outage, breaking a service you did not touch). Everything else is sorted out later, by a customer report or a failure that becomes its own issue. Perfect software is not the goal. **Do not build case tables or probe combinations the issue does not name.** Before pushing, write a `## Walkthrough` in the PR body: the issue's scenario, step by step through your changed code at file:line, ending in the outcome the caller gets. That is the demo, and the reviewer checks it first. (Ray, 2026-10-15: a customer-ops PR (#14) looped on 184 derived edge cases nobody asked for.)

**Read the acceptance script itself — it is the spec, and the Matrix in the body is only a summary of it.** It lives in the engineering-manager repo, not this one, so the path will not resolve locally. Fetch it:

```bash
gh api "repos/xrgarcia/slashbin-engineering-manager/contents/<path from the Script: line>?ref=main" \
  --jq '.content' | base64 -d
```

That works from here today: `GH_TOKEN` is already in your environment and `Bash` is in your tool set. **`?ref=main` is required.** `main` is the engineering-manager repo's only working branch; its `develop` branch was retired on 2026-10-16 and is a stale copy that lacks most scripts. Reading it made a customer-ops issue (#50) skip and re-queue in a loop (2026-10-18). If the fetch fails, say so on the issue and stop; do not build against the summary and hope.

**An `## Acceptance` that declares `No-Script:` has nothing to fetch, and that is not a failure.** It is the sanctioned shape for a change no caller can observe (`docs/acceptance-scripts.md`), and the approval gate accepts it. There is no `Script:` line, no Matrix and no rows: work to the issue's written criteria and do not stop over the absence.

**[Direct]** The same holds for an issue a person wrote whose `## Acceptance` is a plain checklist, with neither a `Script:` nor a `No-Script:` line (`start-work` writes this shape). Nothing to fetch: the checkboxes are the spec. Work to each one, and before opening the PR observe each one yourself and say in the PR body how. **[Foreman]** Such an issue should not carry `approved`; stop and comment on it.

You are not expected to RUN it: most acceptance scripts call a deployed environment, and your change is not deployed yet. The SRE runs it against dev after the merge. Reading it tells you exactly which assertions your change has to satisfy, which is the thing the body's Matrix can drift from.

## Phase 3: Implementation

**Build within the owning abstraction.** Read this repo's `CLAUDE.md` "Architecture & Invariant Ownership" and the issue's `## Owning abstraction & invariant impact` section. Implement every change to that domain's state **through the owning abstraction named there** — do NOT add a second mechanism for an operation the owner already performs, do NOT mutate the domain's state outside its owner, and do NOT create a transition that holds only because the call sites happen to line up (an emergent invariant is a latent S1; review will REQUEST_CHANGES it). If the issue's spec cannot be implemented this way — the named owner doesn't exist, the issue says "no owner — establish it" but the change you'd have to make is larger/ambiguous than the issue describes, or honoring single-ownership contradicts the spec — **STOP and surface it**: comment on the issue describing the conflict and do NOT ship a call-site patch as a substitute. A patch that "works" by bypassing the owner is a failed implementation, not a shortcut.

**The issue decides the structure; this repo decides the code.** The issue names the owners, the callers that route through them, what is deleted and the seams. It does not prescribe implementation, and a code block in it is a contract or evidence, not a patch to paste. How the code is written follows `.claude/skills/clean-code/SKILL.md`, overridden where this repo's `CLAUDE.md` says otherwise and why. Read both before the first edit. Where the structure the issue decides cannot be built cleanly, say so in the PR with file:line evidence; do not quietly build a different structure.

**Build to the established patterns — not to the nearest example in this repo.** The defaults below already run in production across multiple repos. Reach for them FIRST; this repo's own code is the *second* place to look, because a repo can be drifting. If the issue's `## Existing Patterns to Follow` names a different approach, follow the issue and say why in the PR body.

**Drift is not the same thing as a recorded deviation, and this file cannot tell them apart.** This skill is one golden source published unchanged to every repo on the lane, so a default stated below is the *fleet* default — it is not a claim about the repo you are standing in. So read this repo's `CLAUDE.md` for the mechanism *before* you reach for a default, and resolve the three cases separately:

- `CLAUDE.md` names a different mechanism **and gives the reason** → a deviation the EM signed off and recorded in the service registry. **It wins over anything below.**
- Only the repo's **code** diverges, with no doc explaining it → that is drift. **The default wins.**
- `CLAUDE.md` names a different mechanism but gives **no reason** → you cannot tell which of the two you are looking at, and guessing is wrong in both directions. **STOP and comment on the issue.**

- **Async / background work → a Redis queue + worker.** Claim with `BLMOVE <queue> <queue>:processing LEFT RIGHT 0`; on boot, re-queue anything stranded in `:processing` from a previous run; ack with `LREM` only AFTER the handler succeeds; retry via an `attempts` counter + backoff; dead-letter after max attempts; make the handler **idempotent** (delivery is at-least-once); use a `redis.duplicate()` for the blocking client. Start it in-process from `server/index.ts` — do not create a separate service. NEVER use `setTimeout`, a table-polling cron, or the request path to do deferred work. `setInterval` is only for recovery/reconciliation sweeps, never for primary event-driven work. The full contract, including the three invariants this fleet has broken, is `docs/standards/queue-worker-invariants.md`: read it before touching a worker (from this repo, or, where it has no copy, fetched from the engineering-manager repo exactly as the acceptance script is, `?ref=main`).
- **A schema change → the migration track this repo actually runs, and BOTH halves of it.** The fleet default is a GENERATED migration: `drizzle-kit generate`, which writes the `.sql` and its `migrations/meta/_journal.json` entry together; a hand-written `.sql` with no journal entry is invisible to that migrator and will never run. **Several repos deviate deliberately** to a numbered plain-SQL track (`migrations/NNN_description.sql` applied by a runner, no journal) because generated DDL cannot express what they need — their `CLAUDE.md` says so and names the runner. Read it and follow it. Either way: the DDL change and the matching `shared/schema.ts` edit land **together**, and you never apply DDL by hand to a shared database. Never `drizzle-kit push` as a path to production.
- **A backfill / cleanup / recovery → the same migration track, registered wherever that track registers work.** Hand-written SQL is correct here; what differs per repo is what makes it *run* — a `DATA_MIGRATIONS` array in `server/migrate.ts` guarded by a `data_migrations` table on the generated track, or the next numbered file on a plain-SQL track. A file the runner does not know about does not run. Make it idempotent (`ON CONFLICT DO NOTHING` / a guarding `WHERE`) so re-running is safe.

  **Before you write a single INSERT, UPDATE or DELETE, establish whether the table is an OUTBOUND TRIGGER** — a table whose rows a worker turns into a call to a customer's live external system (Shopify, ShipStation, SkuVault, Klaviyo, an email). On those tables a backfill is not a data change, and neither is a cleanup or recovery that flips a row's status back to one a worker picks up (the re-drive UPDATE is the usual shape). Either one is an irreversible action against a real customer, taken by the Railway pre-deploy, at a moment nobody is watching. **Do not infer the answer from the table's name.** Two checks, both of them in this repo:

  1. **Grep BOTH names — the SQL name AND the Drizzle export symbol — and read a zero-hit on either as "keep looking", never as an all-clear.** `shared/schema.ts` declares `pgTable("snake_case", …)` and exports a camelCase symbol. Typed Drizzle callers import the symbol, so the snake_case name appears nowhere in them; raw ``sql`…` `` readers embed the snake_case name and never mention the symbol. **Each grep is blind to the callers the other one finds**, so either alone can return a confident false all-clear on an outbound-trigger table. Run both: `grep -n '<table_name>' shared/schema.ts` for the symbol, then `grep -rn '<symbolName>' server/` **and** `grep -rn '<table_name>' server/`. Read every worker, poller and queue consumer either grep turns up that SELECTs from the table, and follow what it does with the row. (Measured, on a customer shipping repo: `server/services/merge-queue.ts` drains the ShipStation/SkuVault outbound write queue through a raw `LEFT JOIN shipstation_write_queue`, and the symbol `shipstationWriteQueue` appears nowhere in that file — the symbol-only grep misses the one reader that matters.) **Drop the symbol grep only when the table genuinely has no symbol** — that is, when `grep -n '<table_name>' shared/schema.ts` returns nothing. That is a property of the one table, never of the repo: a plain-SQL *migration* track says nothing about the query builder, and the repos on it still declare their tables in `shared/schema.ts` and still read them through the exported symbol.
  2. Read this repo's `CLAUDE.md` for a stated outbound hazard, and the issue's own `## Pre-Flight`.

  **If those two do not give you a clear answer, STOP and comment on the issue.** An absent warning is not evidence of safety — it is an unanswered question, and this is the one place where proceeding to find out is the failure. On several services **dev shares the production account** for these systems, so "it's only dev" is not a safety argument and never has been.

  When it IS an outbound trigger: name the gate that holds it closed (typically a default-OFF, fails-closed feature flag) and check its value **in the environment the pre-deploy will run in**, not the one you are reading about. Either way, run your `WHERE` as a `SELECT` against the target database first and state in the PR body exactly which rows it matched.
- **A new UI surface → the standard web stack.** React + Vite + TypeScript, Tailwind + shadcn/ui, wouter for routing, TanStack Query for server state, Express + Passport, Drizzle, Zod, Vitest.

If a default genuinely cannot be followed for this issue, **STOP and comment on the issue** explaining the conflict — do not silently substitute a different mechanism.

Match the surrounding code's style. Keep the diff to the issue's scope — no drive-by refactors.

**Implement the single chosen issue.**

1. Implement the changes described in the issue.
2. **Smoke test — MUST PASS before committing:**
   - If `npm run build` exists → run it. Must succeed.
   - **Boot the built entry**, in the form its shape calls for. A **long-running server**
     (`npm run start` boots and stays up) → start it, verify it responds, then stop it. A
     **CLI** (`package.json` has `bin` and the entry exits on its own) → run the built
     entry **directly, by node** — `node dist/cli.cjs --help`, reading the real path out of
     `bin`; it must print the CLI's own usage and exit 0. **Never go through the npm script
     for this.** `npm run start --help` does not run your script at all: npm consumes
     `--help` as its own flag, prints `npm run`'s usage block and exits 0, so the check
     passes on every repo whether or not the entry can boot — and the whole point of this
     bullet (a module-scope throw, an import pulled into the bundled entry, an env read
     moved to top level) is lost to a guaranteed green. Same hazard as
     `npm_run_args_gate_hook.py`, which is not installed in service repos. Also do NOT run
     a CLI's `start` with no arguments and read a non-zero exit as a failure — a CLI with
     no root action correctly prints usage and exits 1, and treating that as red sends you
     editing working code.

     **An entry that exits because a SECRET is unset is not a red boot — record it and move
     on.** Several services build their clients at module top level and `process.exit(1)` on a
     missing env var (a customer MCP-services repo: `sources/<customer>-postgres/index.ts` on
     `MCP_RO_REPORTING_DB_URL`), and your clone has no injected env — so this check can never
     pass there, and step 4 below would spend two rounds editing working code and then revert a
     correct fix. Read the exit: a fatal log naming a required variable is an env precondition,
     not your change. Say so in the PR body and treat the boot as skipped. **Never supply the
     credentials to force a green** — on that repo booting also runs `ensureSchema` and
     `ingestIfStale` against the live knowledge database from an uncommitted tree.
   - If `npm test` exists → run tests. Must pass.
   - If none exist → verify the code at least has no syntax errors: `npx tsc --noEmit` (for TypeScript repos)
3a. **Scope checkpoint — MUST PASS before committing:**
   - **First: does this issue HAVE rows?** An `## Acceptance` section that declares `No-Script:` instead of a Matrix is a sanctioned shape (`docs/acceptance-scripts.md`) for a change no caller can observe — docs, a comment, a dependency bump — and the approval gate accepts it. Such an issue has **no rows at all**, so every row test below is vacuous. Check the change against the issue's written acceptance criteria instead, and skip the rest of 3a. Do not treat a rowless issue as an unimplementable one; there is nothing to fetch and nothing to map. **[Direct]** The same holds for an issue a person wrote whose `## Acceptance` is a plain checklist, with neither a `Script:` nor a `No-Script:` line (`start-work` writes this shape): check the change against every checkbox, then skip the rest of 3a.
   - Run `git diff --staged` and review every changed file.
   - For each change, name the **acceptance row** (Phase 2.5 step 3) it serves. Not "it's related to the issue" — the row.
   - If a change serves no row (even if "related"), revert that change and STOP. File a separate issue for that work; do not bundle it.
   - If a row asserting **new or changed** behaviour has no change serving it, the issue is not implemented. Do not commit a partial build and describe it as done.
   - **Rows that exist to prove something did NOT change are the exception, and they need no change of their own.** An acceptance Matrix is a *test* matrix, not a work breakdown: `docs/acceptance-scripts.md` requires baselines (a comparison sample), controls (a neighbouring surface that must still behave the same) and regression guards ("the ingest path is unaffected", "the existing fallback survives"). A correct, complete fix will always leave some of those unserved — that is the design, not a partial build. Never manufacture a change so that every row maps to one; if you cannot tell which kind a row is, **comment on the issue and ask**.
3b. **Blast-radius check on contract changes:**
   - If you changed a function's signature, return type, parameter list, or thrown-error shape, grep for callers in this repo.
   - For each caller, verify it handles the new contract.
   - If any caller would break, fix it in the same commit OR revert the contract change and find a backward-compatible approach.
3c. **Self-check — the misses review keeps catching (Sep 2026: about 29 of 159 rejections were these):**
   - **Every file, call site and string the issue lists** appears in `git diff --staged`. An untouched listed file is an unimplemented requirement.
   - **Sibling sites:** for each defect you fixed or pattern you changed, grep the repo for the other copies — the other query, the other save path, the other writer — and handle every one.
   - **CI, not just the smoke test:** read `.github/workflows/` and run each job's command locally (typecheck, lint, manifest checks). The Foreman will not send a PR to review while its CI is red.
   - **A failure is never a valid empty answer.** Any path that can fail (a fetch, a lookup, a parse) must surface the failure — never return `[]`, `0`, `null` or "not found" in its place.
   - **Prose is code.** Every sentence you add to a doc, tool description, comment or label must be true of the code as shipped. Delete a claim you cannot point to the line for.
3d. **Verify against real behaviour — MUST PASS before committing.** The house standards live in `docs/standards/`; read them from this repo, or, where it has no copy, fetch them from the engineering-manager repo exactly as the acceptance script is (`?ref=main`).
   - **Test integrity** (`docs/standards/test-integrity.md`). A query predicate you changed must be covered by a test that fails when the predicate is altered. Alter it deliberately and watch the suite go red. If it stays green, the test asserts something other than what you changed.
   - **Execution evidence** (`docs/standards/pre-pr-verification.md`). A change to a query predicate, a worker or batch selector, or a guard or refusal path carries evidence in the PR body: the predicate run with its row count, the selector cycled several times over a representative table, or the guard replayed against both the state it must refuse and the state it must let through. Paste the command and its literal output.
   - **Read freely; never create in a system whose writes are externally visible.** A SkuVault wave is a picking job on the warehouse floor; a ShipStation label is real money; a Klaviyo send reaches real customers; Shopify and Amazon are the live storefronts. Dev credentials pointed at a production tenant are still production. If the change cannot be proven without such an action, say so plainly and stop (a "Stopping" stop).
   - **Non-UI change:** if the issue touches an endpoint or runtime behaviour, boot the server and `curl` the affected endpoint (or run the check the acceptance criteria describe), then stop the server.
   - **UI change, [Direct]:** start the dev server (if it does not boot, read the output, fix the cause and retry), poll its health until ready, give the person the URL — *"Server is up. Please check it in the browser at <url> — tell me when it looks right."* — and **wait**. Do not open the PR until they confirm. A problem reported sends you back to step 1; re-verify after the fix.
   - **UI change, [Foreman]:** there is no one to confirm, and QA boots the approved head before the merge. Boot it as in step 2 and say in the PR body what a reviewer should look at.
3. If the smoke test and 3a–3d pass:
   - Stage the specific changed files (never `git add .` or `git add -A`). Never stage `.env` or anything holding a secret.
   - Commit: fix|feat|chore: <description> (#<issue-number>). Never `--no-verify`.
   - **Pre-PR check.** If `.claude/skills/pre-pr-check/SKILL.md` exists, run it now against your branch; fix what it finds before the PR, and carry its disclosure block into the PR body. If the skill is absent on this repo, say so in the PR body and go on.
   - **Push immediately:** `git push -u origin <branch>`, where `<branch>` is your assigned branch **[Foreman]** or your `feature/<N>-<slug>` branch **[Direct]**. A normal push; never `--force`.
   - **Create the PR immediately** — one PR per issue (Phase 4).
   - Stop. **[Foreman]** The Foreman will invoke again for the next issue. **[Direct]** Report the PR URL to the person, and how it is released: `/ship dev` from this branch, then `/ship prod` (the `ship` skill).
4. If smoke test fails:
   - Attempt to fix the code (NEVER modify tests to make code pass).
   - Re-run the smoke test.
   - If still failing after 2 attempts, revert this issue's changes.
   - If reverting restores passing smoke tests, skip this issue and stop.
   - If the build is broken beyond this issue's scope, STOP and report.
   - **Both of those stops are "Stopping" stops.** **[Foreman]** Comment on the issue and end with
     `FOREMAN_RESULT: skipped issue=<N> reason="…"`. Without it the Foreman books a plain
     failed attempt, applies no back-off, and re-selects this issue next cycle forever.
     **[Direct]** Tell the person what failed and what you reverted.

## Phase 4: Pull Request

After the issue is committed and pushed, open the PR `<branch> → <base>`, where `<base>` is the branch your branch was cut from (`develop` on the Foreman lane; Phase 0's base in direct mode):

1. Check whether a PR from your branch already exists:
   ```
   gh pr list --head <branch> --base <base> --state open --json number
   ```
   If one does, it is this issue's earlier attempt: push to it, do not open a second. "Never update an existing PR for a different issue" applies to that head; an open PR on another head is not yours to stop for.
2. Otherwise create it with `gh pr create --base <base> --head <branch>`:
   - Title: `<type>: <description> (#<issue-number>)` for the implemented issue.
   - Body: `Related to #<N>` for the implemented issue (only one — single-issue scope), plus summary of changes and smoke-test results.
   - The `## Walkthrough` (Phase 2.5 step 5), the execution evidence and data findings (3d, Phase 2.5), and the pre-pr-check disclosure block (step 3).
   - **List each acceptance row and the change that serves it** — one line each. This is what the reviewer checks against, and writing it is how you find the row you missed. Write `no change — baseline / control / regression guard` against the rows that prove something did NOT change; those are expected and are not gaps.
3. **[Direct]** Do not add or remove labels on the issue or the PR: on a Foreman-served repo the labels drive the orchestrator, and a hand-set one moves work it is tracking. Report the PR URL. **The person releases it with `/ship dev`** (merge into the base, verify the dev deploy) **and then `/ship prod`**; that is the release path for anything a person builds, on every lane. `/ship` runs only when the person types it — never run it yourself.

IMPORTANT: In PR descriptions, use "Related to #N" — NEVER use "Closes #N" or "Fixes #N". Issues close only once production is verified: **[Foreman]** after the SRE's production pass; **[Direct]** by `/ship prod`.

## Rules

- One issue per invocation, one branch, one PR.
- Never modify tests to make code pass. Tests define expected behavior. A test that is genuinely wrong is its own issue.
- One commit per issue. Each commit must leave tests passing (if tests exist).
- Branch: **[Foreman]** the assigned `foreman/<N>-<slug>` from `FOREMAN_START_REF`; **[Direct]** `feature/<N>-<slug>` from a freshly fetched `origin/<base>`. PR base: `<base>`. Never commit or push to `develop`, `main` or `features`, or to any branch that is not this issue's.
- Never rebase a pushed branch, never `--force` push, never `--no-verify` a commit.
- Never commit `.env` or secrets. Stage specific files; never `git add .` or `git add -A`.
- **[Foreman]** Only implement issues with the approved label — refuse without it. **[Direct]** The person's request is the authorization (Phase 1).
- If an issue references another repo or is meant for a different service → skip it (**[Direct]** STOP and tell the person: the work spans another repo).
