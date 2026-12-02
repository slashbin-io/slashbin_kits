---
name: ship
description: A person releases their own change. `/ship dev` merges this issue's branch into the integration branch and verifies the dev deploy; `/ship prod` promotes integration to release and verifies production. Only ever run when a person types /ship.
argument-hint: "dev | prod"
disable-model-invocation: true
---

# /ship — a person releases their own change

Usage: `/ship dev` or `/ship prod`

`/ship` is how a **person** releases what they built. The Foreman never runs it: its work
goes out through its own release gate. It covers the whole rung (review, PR, merge, deploy,
verify), because a release that stops halfway leaves a branch merged and nobody watching
whether it came up.

**It is a skill that only a person can start.** `disable-model-invocation` keeps the model
from reaching for it on its own: `/ship` merges and deploys, so it runs only when someone
types `/ship`. If you are reading this because nobody typed it, stop.

The usual path on any repo, Foreman-served or not:

1. `implement issue <N>` builds the issue on `feature/<N>-<slug>` and opens its PR into the
   integration branch (`implement-approved-issues`, direct mode).
2. `/ship dev` from that branch merges the PR and confirms the dev deploy.
3. `/ship prod` from the integration branch promotes it and confirms production.

## Step 0 — Read the repo's configuration

```bash
cat .claude/ship.json
```

It holds the only per-repo differences, in the same shape as the registry's `spec.ship`:

```json
{
  "integration": "develop",
  "release": "main",
  "dev":  { "kind": "railway", "service_id": "…", "environment_id": "…",
            "url": "https://dev.service.jerky.com",
            "health_url": "https://dev.service.jerky.com", "health_path": "/health" },
  "prod": { "kind": "railway", "service_id": "…", "environment_id": "…",
            "url": "https://service.jerky.com",
            "health_url": "https://service.jerky.com", "health_path": "/health" }
}
```

`kind` is one of `railway`, `gcp-run` (`service` + `region`), `shopify-theme`,
`pull-on-host` or `none`.

**Missing or unreadable → STOP.** Tell the person: "This repo has no `.claude/ship.json`, so
`/ship` doesn't know where it deploys. Ask the EM to add it." Never guess a deploy target from
a sibling repo or a doc: a wrong target makes Step 7 verify a deploy nobody performed.

**`url` and `health_url` are usually the same, and deliberately separate when they are not.**
Step 7 asks one question — *did the thing I just deployed come up?* — so it hits the
service's **own origin** (`health_url`). Where a CDN, proxy or storefront sits in front, the
customer's door is `url`. Exercise the door when your change touches it, in Steps 4 and 8.

Below, `INTEGRATION` and `RELEASE` are the two branch names from this file.

## Step 1 — Validate the branch

```bash
BRANCH=$(git branch --show-current)
```

**`/ship dev`** — must be on this issue's own branch, normally `feature/<N>-<slug>`.

- On `INTEGRATION` or `RELEASE` → STOP. Nobody authors there.
- On `features` → STOP. That shared branch is retired. Build the issue with
  `implement issue <N>`, which cuts `feature/<N>-<slug>`, then `/ship dev` from there.
- On `foreman/*` → STOP. That is the Foreman's branch; its work releases through the
  Foreman's gate, not `/ship`.
- **Do not race the Foreman.** For `feature/<N>-…`, if `git ls-remote --heads origin "foreman/<N>-*"`
  returns a branch, the Foreman is building the same issue → STOP and say so.

**`/ship prod`** — must be on `INTEGRATION`. Anywhere else → STOP.
`git pull --ff-only origin INTEGRATION` first; a refusal is a STOP.

**Never skip a rung.** Issue branch → `INTEGRATION` → `RELEASE`, always, even for a one-line fix.

## Step 2 — Land the work

Only for `/ship dev`; on `/ship prod` the tree must already be clean (`git status --short`
empty, else STOP).

1. `git status --short` — clean → continue.
2. Dirty → stage **explicit paths** (never `git add -A` or `git add .`) and commit with a
   `type(scope): summary (#<N>)` message. A pre-commit hook that rejects the commit is a STOP,
   not a `--no-verify`.
3. `git push -u origin "$BRANCH"`. Rejected as non-fast-forward → STOP and report.
   Never force-push.

## Step 3 — Run `pre-pr-check` — REQUIRED, no exceptions

Invoke the **`pre-pr-check`** skill with the target branch as its base (`INTEGRATION` for
dev, `RELEASE` for prod).

**This is the author checking their own work. It is not a review and it approves nothing.**
Do not describe it as one, here or in the PR body.

- A check finds a defect → fix it, commit, push, run it again. Do **not** open the PR with a
  known defect and a note about it.
- "Could NOT check" entries → keep them; they are meant to reach the PR.
- The skill is missing entirely → STOP. That is a repo setup problem, not a reason to skip.

## Step 4 — Review the diff

```bash
git fetch origin <target> && git diff origin/<target>...HEAD
```

- **dev** — surface findings as warnings and keep moving.
- **prod** — stop on blockers. Ask the person before proceeding past warnings. This is the
  last gate before customers see it.

## Step 5 — Check what else the release carries (prod only)

`INTEGRATION` may hold other people's work. List every PR the promotion would carry:

```bash
git log --merges --format='%s' origin/RELEASE..origin/INTEGRATION
```

- **Any merge from a `foreman/` branch → STOP.** That is the Foreman's work, and it reaches
  production only through its own release gate (EM gate, Tech Lead, SRE). Promoting it here
  ships it unreviewed. Tell the person: "`INTEGRATION` carries Foreman work (<the PRs>). The
  Foreman's next release takes your change out with it; nothing more to do." Your change is
  already on dev and safe.
- **An open `INTEGRATION → RELEASE` PR you did not open → STOP.** It is someone else's
  release in flight, probably the Foreman's. Never reuse or merge it.
- Otherwise list the PRs in the report; the person is releasing all of them.

## Step 6 — Open or reuse the PR

```bash
gh pr list --head "$BRANCH" --base <target> --state open --json number,url
```

On dev this is normally the PR `implement issue <N>` already opened — reuse it; it tracks
the new pushes. Otherwise:

```bash
gh pr create --base <target> --head "$BRANCH" --title "<concise summary>" --body-file <file>
```

Body = bullet summary of `git log --oneline origin/<target>..HEAD`, `Related to #<N>` (never
`Closes`: Step 9 closes the issue once production is verified), then the `pre-pr-check`
disclosure block **verbatim**. Do not edit it into something more confident and do not claim
the change is verified or reviewed. Do not add or remove labels: on a Foreman-served repo the
labels drive the orchestrator.

## Step 7 — Merge

```bash
gh pr merge <number> --merge
MERGE_SHA=$(gh pr view <number> --json mergeCommit --jq .mergeCommit.oid)
```

**`--merge`, never `--squash` or `--rebase`.** `INTEGRATION` and `RELEASE` are permanent
branches. A squash or rebase lands copies under new commit ids, so the target never contains
the source's commits: every later release re-carries work already shipped.

A refused merge (branch protection, a required review or check) → STOP and report GitHub's
message. Never bypass it with admin rights.

On dev, delete the issue branch after the merge (`git push origin --delete "$BRANCH"`). **Never
delete `INTEGRATION` or `RELEASE`.**

## Step 8 — Verify the deploy

Read `dev` or `prod` from `.claude/ship.json` for the rung you just shipped. **A merged PR is
not a deploy and a live URL is not a working service.**

**`railway`**
```bash
deploy_status() {   # one Railway call, killed after 30s; prints a status, NOT_STARTED or ERROR
  MERGE_SHA="$MERGE_SHA" node -e '
    const r=require("child_process").spawnSync("railway",["deployment","list","--service",process.argv[1],"--environment",process.argv[2],"--limit","20","--json"],{encoding:"utf8",timeout:30000});
    let d;try{d=JSON.parse(r.stdout)}catch{console.log("ERROR");process.exit()}
    d=d.find(x=>x.meta?.commitHash===process.env.MERGE_SHA);console.log(d?d.status:"NOT_STARTED")' <service_id> <environment_id>
}
DEADLINE=$((SECONDS+600)); STATUS=TIMEOUT   # a wall-clock deadline, not a count of sleeps
while [ $SECONDS -lt $DEADLINE ]; do
  S=$(deploy_status)
  case "$S" in SUCCESS|FAILED|CRASHED|ERROR) STATUS=$S; break;; esac
  sleep 10
done
echo "$STATUS"
curl -fsSL <health_url><health_path>        # the service's OWN origin, not the front door
```
Wait on the deployment **built from `MERGE_SHA`**, never on the service's latest status. Right
after a merge the newest deployment is still the previous one, already `SUCCESS`, so an
uncorrelated wait passes before the new build has started. Anything but `SUCCESS`, or a
non-2xx health response → STOP and report the status and the body.

`ERROR` means the Railway CLI could not answer (logged out, network, hung past 30s) and
`TIMEOUT` means no final status in about 10 minutes. Neither is a deploy result: report the
deploy as **unverified** and say which.

**`-L`, and read the body.** `curl -sf` treats a 3xx as success and returns the redirect's
empty body. A proxy or CDN error page is itself a 200. Confirm the payload is the service's own
health JSON, not just that something answered.

**Health proves liveness and nothing else.** It usually sits above the auth gates on purpose.
Sign-in, sessions and permissions need a real authenticated request (Step 4 or the report).

**`gcp-run`**
```bash
gcloud run services describe <service> --region <region> \
  --format='value(status.latestReadyRevisionName,status.conditions[0].status)'
curl -fsSL <health_url><health_path>
```
The ready revision must be the one built from `MERGE_SHA`.

**`shopify-theme`** — the Shopify↔GitHub integration syncs `RELEASE` on its own schedule.
Load the storefront and confirm the change is visibly present; if you cannot, the deploy is
**unverified**.

**`pull-on-host`** — merging does not deploy. Run the repo's healthcheck against the host, or
report plainly that the change is merged and **not yet running**, and what has to happen next.

**`none`** — there is no service for this rung. Merging *is* the release. Say exactly that; do
not claim a deploy, a URL or a health check that does not exist.

**Every rung, after the target above: the repo's own deploy workflows.** Read
`.github/workflows/` for every workflow triggered on `push` to this rung's branch; that is what
you expect. Then wait for each to show a run on `MERGE_SHA` (an empty list right after the merge
means *not yet*):

```bash
gh run list --commit "$MERGE_SHA" --event push --json databaseId,workflowName,status   # every 10s, up to 2 minutes
gh run watch <databaseId> --exit-status
```

A failed run means that rung's deploy **FAILED**. An expected workflow with no run after 2
minutes → **unverified**; name it.

## Step 9 — Close the issues (prod only, verified only)

Only when Step 8 verified production. For each issue branch the release carried
(`feature/<N>-…` in the Step 5 list):

```bash
gh issue close <N> --comment "Released to production in $MERGE_SHA via /ship prod."
```

An unverified or failed prod deploy closes nothing.

## Step 10 — Report

- What was deployed, to which environment, and the commit (`MERGE_SHA`).
- Each deploy workflow run and its result.
- The live URL and the health result — or the plain statement of what was *not* verified.
- Any diff findings you deferred in Step 4.
- Next step: `/ship prod` after dev; "you're live" after prod, with the issues closed.

When it stops, it tells the person what failed and leaves the decision with them. It gives no
rollback steps.
