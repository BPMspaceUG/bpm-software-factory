# CLAUDE.md

Entry notes for agent sessions in this repo. The global rules in `~/.claude/CLAUDE.md` apply as well; they are not repeated here.

## What this is

The **Software Factory**: a service on a Linux server that turns GitHub issues labelled `factory` into pull requests. Each issue runs in its own Docker container with Claude Code. Most docs and code comments are in German.

## Components

- **Runner** (`runner/main.ts`): polls issues, starts one job container per phase, sets labels and the board column. Writes no code itself. `runner/status.ts` and `runner/sidecar.ts` serve the status page.
- **Labels / status**: one `factory:<status>` label per issue (`new`, `checking`, `question`, `rejected`, `approved`, `working`, `accepting`, `review`, `done`, `failed`), mirrored on the project board. Defined in `STATUS` in `runner/main.ts`. `factory:review` (board column "Review") is the finish line for agents: the PR is done and waits for Robert to merge it. That wait can last hours or days with no comments; it is normal, not a stuck state, and not something an agent or watchdog should try to resolve.
- **Job image** (`image/`): `Dockerfile`, `entrypoint.sh` and the in-container tools `image/bin/factory-report`, `factory-verify` (with `factory-verify-slots`, the host-wide verify limit, and `factory-verify-load`, load-timeout detection), `factory-screenshot`, `factory-version-marker` (makes one commit of the PR end with the version marker that fits the issue, and pushes), plus `factory-claude` (wraps every Claude Code call of a job; ends a call hanging after the background sub-agent stop and records it in `/work/subagent-stop.json`), `factory-implement-spec` (the Pocock implement-spec step) and `factory-subagent-stop` (commits a stopped ticket sub-agent's state if the checks are green, so the step continues with a fresh call) and `factory-stuck-call.mjs` (names the unfinished tool calls of a stopped sub-agent from the stream-json output; also imported by the runner).
- **PR flow**: the build phase works on branch `factory/<issue>`, runs `factory-verify` and opens a PR with `Closes #<issue>` (the Pocock workflow opens it as a draft and marks it ready after `factory-verify`).
- **Review stack**: Prüfung (check spec, write hidden test scenarios) → Bau (build) → Abnahme (independent acceptance agent tests the PR) → human review.
- **Workflows** (`workflows/starter-kit/`, `workflows/pocock/`) define how a job develops; `playbooks/factory.md` holds the fixed rules for every run.

## Run and test a change

The checks the Factory runs are defined in `.factory/setup.json` (source of truth; the copy below can lag behind):

```bash
# unit tests (Node's built-in runner, runs .ts directly)
node --test runner/main.test.ts runner/status.test.ts runner/sidecar.test.ts scripts/add-repo.test.ts scripts/fill-tailnet-host.test.ts scripts/check-orphaned-specs.test.ts runner/verify-slots.test.ts image/verify-slots.test.ts image/verify-load-timeout.test.ts image/factory-claude.test.ts image/factory-stuck-call.test.ts image/factory-implement-spec.test.ts image/version-marker.test.ts

# shell syntax
for f in setup.sh scripts/*.sh image/*.sh image/bin/factory-claude image/bin/factory-implement-spec image/bin/factory-subagent-stop image/bin/factory-report image/bin/factory-screenshot image/bin/factory-verify image/bin/factory-verify-slots image/bin/factory-verify-load image/bin/factory-version-marker; do bash -n "$f" || exit 1; done
```

Orphaned-spec check: `node scripts/check-orphaned-specs.ts` (needs live `gh`, so deliberately not in `.factory/setup.json`; its stub tests are). See README "Wartung".

Server install is `./setup.sh`; the runner runs as the systemd unit in `deploy/software-factory.service`.

## Constraints

- **Robert (repo owner) merges into the default branch. Agents never merge there**: no `gh pr merge`, no auto-merge, no push to `main`. The one exception is the spec-authoring step of `/write-spec`: it commits and pushes only the spec file `features/<ID>-name/spec.md` directly to `main`, before `/to-factory <ID>` hands it to the pipeline. Factory build output (ticket branches, PRs) never goes to `main` directly. Merging ticket branches into a `factory/<issue>` integration branch is fine.

## Docs

- `README.md`: overview, setup, status page
- `playbooks/factory.md`: rules for every Factory run
- `workflows/starter-kit/workflow.md`, `workflows/pocock/workflow.md`: development workflows
- `docs/pocock-workflow.md`, `docs/hostinger-vps-setup.md`: Pocock conversion, server setup
- `features/INDEX.md`: feature specs (`SF-<n>`) and their status
