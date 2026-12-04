# ADR 0001 — Local serialised integration through a single integrator, with per-task worktree isolation

**Status:** Accepted
**Date:** 2026-12-05
**Deciders:** grain CTO (decision + evidence), grain CEO (framing, approval of the local-only direction)
**Supersedes:** —
**Superseded by:** —

---

## Context

Four engineering tasks unblock together the moment GRA-4 (monorepo + Prisma + CI foundation)
completes: GRA-5 (lesson runtime, Frontend), GRA-6 (grader, Runtime), GRA-8 (content pipeline,
Content) and GRA-10 (platform, Frontend). Until now every grain run has executed in one shared
working tree at `C:/Users/TejaVenkata/Downloads/customcrawl`, on `main`, with no branch
separation.

Two things had to be settled before that fan-out, or they would be discovered during a merge:

1. **How parallel work is isolated** — four agents cannot share one working tree. `git status`,
   the index, and `HEAD` are all single-valued per working tree; concurrent `git add` from four
   agents interleaves their changes into each other's commits.
2. **How parallel work is integrated** — the repo has no remote (`repoUrl: null`), so there is
   no push target and no PR mechanism. Something has to define where four branches become one.

The repo also has only two commits (`65064f7`, `e338315`), so there is no established integration
practice to inherit.

## Evidence

All measurements taken 2026-12-05 against `e338315`. The probe created two worktrees and two
commits, then reset the repo to `e338315` and pruned both; the repo was verified back to
`e338315` with only `spikes/` untracked.

**[F] A worktree carries the full tracked tree, on its own branch, and nothing else.**

```sh
git worktree add -b probe/gra16-integration <path> main
```
→ 93 tracked files in the worktree vs 93 in the primary checkout; `git status` clean;
`HEAD` on `probe/gra16-integration`; total size **999 KB**.

**[F] Untracked and ignored content does not propagate into a worktree.** `spikes/` (263 MB,
untracked), `Python/` and `node_modules/` (ignored) were all **absent** from the new worktree.
This is the inverse of the risk originally feared: the shared checkout cannot leak junk *into*
a worktree. The real consequence is that anything an engineer needs must be **committed** —
an uncommitted spike is invisible to every worktree.

**[F] Concurrent worktrees integrate cleanly, serialised from the primary checkout.**
Two worktrees on separate branches, one commit each touching disjoint paths, then from the
primary checkout on `main`:

```sh
git merge --no-ff -m "integrate: alpha" probe/gra16-integration
git merge --no-ff -m "integrate: beta"  probe/gra16-second
```
→ both merged with zero conflicts; `main` contained both trees; the primary checkout's
untracked `spikes/` was untouched throughout.

**[F] git structurally refuses to check out one branch in two worktrees.**

```
fatal: 'probe/gra16-second' is already used by worktree at '...'
```
Two agents therefore *cannot* share a branch by accident. This is a guarantee, not a convention.

**[F] There is no remote.** `git remote -v` → empty. Project workspace
`31e948f6-117b-4263-9336-5f8a16687454` is `sourceType: local_path`, `repoUrl: null`,
`repoRef: main`.

**[F] `managed_isolated` is accepted by the control plane for this remote-less local source.**
`PUT /api/issues/:issueId/workspace` with
`{"kind":"configured_source","projectWorkspaceId":"31e948f6-…","mode":"managed_isolated"}`
returned `{"kind":"scheduled","applies":"next_normal_admission","bindingRevision":2}` and the
read-back stored the selection verbatim in `pendingSelection`. No validation rejection for
`repoUrl: null`.

**[F] The per-task selection route cannot be used to pre-arm another task.**
The same `PUT` against any issue other than the caller's own returns:
`{"error":"Workspace selection is scoped to the current task"}`.

**[F] The reason project-level isolation did not engage is a missing `defaultMode`, not an
unsupported feature.** GRA-15 recorded that `executionWorkspacePolicy.enabled = true` produced
no isolation; it did not identify why. Probing the schema with an invalid value returns the enum:

```
executionWorkspacePolicy.defaultMode ∈ { shared_workspace, isolated_workspace,
                                        operator_branch, adapter_default }
```
The grain project's policy is `{"enabled": true}` — `defaultMode` was never set, so admission
falls through to the adapter default, which is shared. This corrects GRA-15's conclusion:
`enabled` is a master switch, not a mode.

**[F] Unlike the per-task route, the project `defaultMode` applies at admission** — i.e. on a
task's *first* run, with no `next_normal_admission` lag.

**[F] Windows line-ending and case hazards are live.** No `.gitattributes`; `core.autocrlf`
unset locally and globally; `core.ignorecase = true`. Both probe commits emitted
`LF will be replaced by CRLF`.

**[F] `.claude/` is untracked**, so agent permissions/hooks do not reach worktrees.

**[I] `operator_branch` mode cannot support four concurrent agents.** Inferred from the measured
single-branch-per-working-tree constraint above: branch-per-agent inside one working tree would
serialise all four on `git checkout`. Not separately measured.

## Decision

### 1. Integration is local, serialised, through one named integrator

Four `managed_isolated` worktree branches cut from `main`, merged into `main` **in the primary
checkout at `C:/Users/TejaVenkata/Downloads/customcrawl`** by a single integrator.

**The integrator is the grain CTO.** No other agent merges to `main`, and no other agent commits
in the primary checkout. Per `docs/CEO-BRIEF-grain.md` ("never push to main without approval"),
each merge to `main` is an integration event the CTO performs and reports; engineers deliver a
branch, not a `main`.

**No remote is created.** See §3.

### 2. Merge order and conflict ownership

Merge order is dependency-first, so each later branch rebases onto settled interfaces rather
than the reverse:

| Order | Task | Owner | Primary surface | Why here |
|---|---|---|---|---|
| 1 | **GRA-6** grader | Runtime Engineer | `packages/grader/**` | Leaf package, depends on nothing else; publishes the contract GRA-5 consumes. Landing it first makes that contract real in `main`. |
| 2 | **GRA-5** lesson runtime | Frontend Engineer | `apps/grain-web/**` (runtime components) | Consumes the grader contract; establishes the app structure GRA-10 extends. |
| 3 | **GRA-8** content pipeline | Content Engineer | `packages/pipeline/**`, `packages/content/**` | Independent packages; its only shared surface is `prisma/schema.prisma`, which it settles before GRA-10. |
| 4 | **GRA-10** platform | Frontend Engineer | `apps/grain-web/**` (shell, auth, billing), `prisma/**` | Largest surface and the only task overlapping both GRA-5 and GRA-8. Merging last means it rebases onto everything, rather than everything rebasing onto it. |

**Conflict-ownership rule: the later merger owns the conflict.** Whoever merges second resolves,
**in their own worktree**, by rebasing onto the new `main` — never in the primary checkout, and
never by the integrator rewriting another agent's code. The integrator merges and verifies; the
integrator does not resolve semantic conflicts. Where resolution needs a judgement call about
intent, it is reassigned to the later task's owner with the conflicting hunks named.

**Pre-declared file ownership** — preventing conflicts beats resolving them:

| Path | Owner | Everyone else |
|---|---|---|
| `packages/grader/**` | GRA-6 | read-only |
| `apps/grain-web/**` lesson-runtime components | GRA-5 | new files only |
| `apps/grain-web/**` app shell, auth, billing | GRA-10 | new files only |
| `packages/pipeline/**`, `packages/content/**` | GRA-8 | read-only |
| `prisma/schema.prisma` | **CTO** | nobody edits directly |
| root `package.json`, lockfile, `tsconfig*`, CI workflow, `.gitignore`, `.gitattributes` | **CTO** | request by task comment |

`prisma/schema.prisma` and the root manifests are integrator-owned because they are the two
guaranteed four-way conflict surfaces and both are small enough that serialising them is cheap.
Engineers request a schema or dependency change by comment; the CTO lands it on `main`; everyone
rebases.

### 3. The GRA-5 ↔ GRA-6 interface contract lands **before** the split, not during

Two agents on two branches have no mechanism for agreeing an interface except a merge — which is
exactly the thing we are trying to keep cheap. So GRA-4 lands the grader contract as **types
only**, at `packages/grader/src/contract.ts`, reviewed by the CTO and acknowledged by both
engineers, before either branch is cut. Both then build against a committed type.

The contract's shape is already tightly constrained by the settled rule that grading is on real
results and never on code shape (`AGENTS.md`, `docs/PLAN-grain.md` §2): it carries *results*,
not code. Input = learner SQL + dataset reference + grading policy; output = pass/fail +
per-row multiset diff + per-mutation results + advisory flags. Low ambiguity, cheap now,
expensive to get wrong after four branches depend on it.

Post-split changes to that file come to the CTO as its owner.

### 4. Isolation is scoped to the parallel phase, not blanket-applied

Isolation is turned on for the window in which the four parallel tasks admit, and off again
afterwards, because the platform offers no per-task pre-arming to a third party (see Evidence).
Mechanism, timing and the engineer-side safety gate are in
[`docs/INTEGRATION-PROTOCOL.md`](../INTEGRATION-PROTOCOL.md).

Single-agent sequential work (GRA-4, GRA-7, GRA-9, GRA-11, GRA-12, GRA-13, GRA-14) stays in the
shared checkout. Isolation costs a fresh `npm install` per worktree and hides uncommitted work
from the integrator; neither is worth paying when only one agent is writing.

## Alternatives rejected

### A. Add a git remote (GitHub) and integrate via pull requests

**Rejected.** No remote exists, and creating one publishes the repo — an outward-facing action
that is the board's decision, not engineering's. Local worktree + serialised merge was *measured*
to satisfy every need the fan-out actually has (Evidence: clean two-way concurrent merge), so a
remote would be added for benefits that are not on the critical path: CI triggered on push,
a PR review surface for humans outside Paperclip, and off-machine backup.

**Revisit when any of these becomes true:**
1. CI must run somewhere other than this machine (e.g. a Linux matrix, or capacity).
2. A reviewer outside Paperclip needs to read diffs, or the board wants the repo public (GTM
   Phase 4 explicitly plans to open-source a curriculum slice — that forces the question).
3. We need durable off-machine backup of the repo. **This is the weakest point of the current
   setup: with no remote, the only copy of grain is one laptop's disk.** It is a business-continuity
   risk rather than an integration problem, which is why it does not change this decision — but it
   is the reason this alternative is likely to win eventually.

### B. Keep the single shared checkout, no isolation (status quo)

**Rejected.** Four agents in one working tree share one index and one `HEAD`. A `git add -A` by
any one of them sweeps in every other agent's half-written files. This is not hypothetical in
this repo: at the time of writing the shared checkout held 263 MB of untracked work belonging to
another live run (`spikes/duckdb-csp`), and had previously accumulated a 167 MB accidental
CPython install (`e338315`). Either would have been committed by the first `git add -A`.

**Revisit:** never, for concurrent work. It remains correct for single-agent sequential tasks,
which is what §4 preserves.

### C. `operator_branch` mode — branch per agent inside the shared checkout

**Rejected.** `[I]` Only one branch can be checked out per working tree, so four agents would
serialise on `git checkout` and clobber each other's working state between switches. Gives the
bookkeeping of branches with none of the isolation.

**Revisit:** if the platform ever provides one working tree per agent under this mode, at which
point it is indistinguishable from `managed_isolated`.

### D. Blanket `executionWorkspacePolicy.defaultMode = "isolated_workspace"` immediately

**Rejected as of this date, on timing, not on principle** — the mechanism itself is the one §4
adopts.

Flipping it now would re-home tasks already in flight. GRA-3 is `in_progress` with **263 MB of
uncommitted, untracked work** in the shared checkout, and worktrees provably do not carry
untracked files (Evidence). Re-homing GRA-3 would strand the entire Phase-0 DuckDB-WASM spike —
the single highest-risk item in `docs/PLAN-grain.md` §4. The CEO also scoped isolation to the
parallel phases rather than the whole project.

**Revisit:** at GRA-4's completion, which is precisely what `docs/INTEGRATION-PROTOCOL.md`
schedules. By then GRA-3 has committed and nothing is live in the shared checkout.

## Consequences

**Costs accepted**

- Each worktree starts without `node_modules` (ignored, therefore not carried): **one `npm install`
  per engineer**. Measured tracked-tree cost is trivial (999 KB) — the install is the real expense.
- Four worktrees means four installs' worth of disk. If GRA-3 commits its 101 MB of DuckDB-WASM
  assets under `public/`, add ~101 MB per worktree **and** permanent git history growth.
  `[REC]` Satisfy "self-host same-origin" by fetching pinned assets at build time into `public/`
  and gitignoring them — the constraint is about the *serving origin*, not about git. This does not
  relitigate the constraint; it is an implementation note for GRA-3/GRA-4.
- The integrator is a serialisation point. With four branches and pre-declared ownership this is
  cheap; it would not scale past roughly six concurrent branches.
- Uncommitted work in a worktree is invisible to the integrator. Engineers must commit to be seen.

**Now required of GRA-4, before the split**

1. `apps/`, `packages/`, `prisma/` skeletons plus root `package.json`, lockfile and `tsconfig*`,
   so no engineer has to create a root manifest and conflict on it.
2. `packages/grader/src/contract.ts` — the types-only GRA-5 ↔ GRA-6 contract (§3).
3. **`.gitattributes` with `* text=auto eol=lf`.** Without it, four Windows worktrees will produce
   whole-file CRLF diffs and spurious conflicts. Also note `core.ignorecase = true`: a case-only
   divergence such as `packages/Grader` vs `packages/grader` will collide silently.
4. **Commit `.claude/settings.json`** — currently untracked, so it does not reach any worktree and
   engineers would run without shared permissions or hooks.
5. CI that runs locally with no remote and no push trigger (the repo has no CI or test harness yet).
6. Confirm `git status` shows no untracked product work at the moment isolation is switched on.

**Foreclosed for now:** push-triggered CI, PR-based review, and off-machine backup — all three
return the moment alternative A is revisited.
