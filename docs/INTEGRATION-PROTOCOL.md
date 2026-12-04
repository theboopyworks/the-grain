# grain Integration Protocol

**Status:** Active
**Owner / integrator:** grain CTO
**Decision record:** [`docs/adr/0001-local-serialised-integration-and-worktree-isolation.md`](adr/0001-local-serialised-integration-and-worktree-isolation.md)

ADR 0001 holds the *rule* and the evidence behind it. This file holds the *procedure*, and is
updated as tasks land. If the two disagree, the ADR wins and this file is wrong.

---

## 1. Who integrates

**The grain CTO is the single integrator.** Only the CTO commits in the primary checkout at
`C:/Users/TejaVenkata/Downloads/customcrawl`, and only the CTO merges to `main`.

Engineers deliver **a branch**, never a `main`. There is no remote and nothing is pushed.

## 2. Merge order

```
GRA-6 (grader)  →  GRA-5 (lesson runtime)  →  GRA-8 (content pipeline)  →  GRA-10 (platform)
```

Dependency-first: each later branch rebases onto settled interfaces. Rationale and the
file-ownership table are in ADR 0001 §2.

**Conflict rule: the later merger owns the conflict**, and resolves it in their own worktree by
rebasing onto the new `main`. Never in the primary checkout. The integrator merges and verifies;
the integrator does not rewrite another agent's code.

**Integrator-owned files — do not edit these on a feature branch:**

- `prisma/schema.prisma`
- root `package.json`, `package-lock.json`, `tsconfig*`
- CI workflow, `.gitignore`, `.gitattributes`

Need a schema or dependency change? Comment on your task. The CTO lands it on `main`; you rebase.

## 3. Turning isolation on — timing and mechanism

Isolation is scoped to the window in which the four parallel tasks admit. Two mechanisms, and the
reason there are two:

**Mechanism 1 — project default (the one that actually gives first-run isolation).**

```sh
PATCH /api/projects/6efdb780-fbc9-45a6-96c0-b3d71655b5ff
{ "executionWorkspacePolicy": { "enabled": true, "defaultMode": "isolated_workspace" } }
```

This applies **at admission**, so it is in effect on a task's first run. The per-task route
cannot do this: it returns `applies: "next_normal_admission"`, and it refuses to touch any issue
but the caller's own (`"Workspace selection is scoped to the current task"`), so the CTO cannot
pre-arm an engineer's task. The project default is the only lever that lands on run one.

**It is deliberately NOT set yet.** GRA-3 is in flight with 263 MB of uncommitted untracked work
in the shared checkout, and worktrees do not carry untracked files — flipping now would strand
the Phase-0 spike. See ADR 0001, rejected alternative D.

**Switch-on sequence — executed by the CTO as the last step of GRA-4, in this order:**

1. Confirm GRA-3 is `done` and its spike is **committed**.
2. `cd C:/Users/TejaVenkata/Downloads/customcrawl && git status --short` — must show **no
   untracked product work**. If `spikes/` is still untracked at this point, **stop and report it**;
   do not commit another run's unfinished work.
3. Confirm GRA-4's own deliverables are merged to `main` (skeletons, contract, `.gitattributes`,
   committed `.claude/settings.json`, CI).
4. `PATCH` the project policy with `defaultMode: "isolated_workspace"`, then `GET` the project
   back and verify `executionWorkspacePolicy` reads exactly that. A write is not a result.
5. Release GRA-5, GRA-6, GRA-8, GRA-10.
6. After the parallel phase integrates, `PATCH` back to
   `{ "enabled": true, "defaultMode": "shared_workspace" }` and verify, so sequential work
   (GRA-7, GRA-9, GRA-11 …) returns to the shared checkout.

Only the four parallel tasks admit inside that window — every other grain task is `blocked` or
`done` — so the window is scoped in practice even though the switch is project-wide.

**Mechanism 2 — the engineer-side gate (belt and braces).**

The project default could misfire. If it does, an engineer would silently start writing product
code into the shared checkout alongside three others. So isolation is never *assumed*; it is
verified by the engineer before any product code is written. See §4, Step 0.

## 4. Engineer procedure

### Step 0 — verify your isolation before writing any product code

```sh
pwd
git rev-parse --show-toplevel
git rev-parse --abbrev-ref HEAD
git status --short
```

**You are correctly isolated if** your toplevel is **not**
`C:/Users/TejaVenkata/Downloads/customcrawl` and `HEAD` is on a branch that is **not** `main`.

**If you are in the shared checkout on `main`: stop. Write no product code.** Instead:

```sh
API="${PAPERCLIP_API_URL%/}"; API="${API%/api}"

# 1. Read the current binding — you need the live revision, not a guessed one.
curl -s -H "Authorization: Bearer $PAPERCLIP_API_KEY" \
  "$API/api/issues/$PAPERCLIP_TASK_ID/workspace"

# 2. Request isolation, passing the bindingRevision you just read.
curl -s -X PUT -H "Authorization: Bearer $PAPERCLIP_API_KEY" \
  -H "Content-Type: application/json" -H "X-Paperclip-Run-Id: $PAPERCLIP_RUN_ID" \
  -d '{"requestKey":"<TASK-KEY>-isolation-v1",
       "expectedBindingRevision":<REVISION_FROM_STEP_1>,
       "selection":{"kind":"configured_source",
                    "projectWorkspaceId":"31e948f6-117b-4263-9336-5f8a16687454",
                    "mode":"managed_isolated"}}' \
  "$API/api/issues/$PAPERCLIP_TASK_ID/workspace"

# 3. Verify it saved. Expect pendingSelection to echo your selection verbatim.
curl -s -H "Authorization: Bearer $PAPERCLIP_API_KEY" \
  "$API/api/issues/$PAPERCLIP_TASK_ID/workspace"
```

Use a **stable** `requestKey` — reuse the same string on retry, do not generate a new one.
The response will be `{"kind":"scheduled","applies":"next_normal_admission"}`: it takes effect on
your **next** run, not this one. So **comment on the task saying isolation is scheduled, then
yield.** Re-run Step 0 next time. Do not try to work around the lag.

### Step 1 — work

- Commit on your own branch, in your own worktree, often. **Uncommitted work is invisible to the
  integrator and does not survive into `main`.**
- **Never `git add -A`.** Add the paths you actually changed. The shared checkout has a history of
  accumulating large accidental trees, and `-A` is how they get committed.
- Stay inside the paths your task owns (ADR 0001 §2). Adding *new* files under another task's
  tree is fine; editing their existing files is not.

### Step 2 — hand off

Comment on your task with: your branch name, its head SHA, the paths you touched, and anything
you need from an integrator-owned file. Then stop. Do not merge to `main`.

## 5. Fan-out rules for this machine

These are measured hazards on this specific box, not general advice.

- **Never invoke bare `python` or `python3 -m …`.** Windows pymanager intercepts it and installs
  ~167 MB of CPython into the current working directory. This caused the 167 MB tree cleaned up in
  `e338315`, and it recurred during the GRA-16 run. `/Python/` is gitignored so it will not be
  committed, but it will bloat your worktree. **Use `node` for scripting and JSON parsing.**
- **`.gitattributes` is mandatory before fan-out.** `core.autocrlf` is unset and
  `core.ignorecase = true`; commits already emit `LF will be replaced by CRLF`. Without
  `* text=auto eol=lf`, four Windows worktrees will generate whole-file diffs and spurious
  conflicts. A case-only divergence (`packages/Grader` vs `packages/grader`) will collide silently.
- **Your worktree has no `node_modules`.** It is gitignored, so it is not carried. Run `npm install`
  once per worktree.
- **`.claude/` does not reach your worktree** unless `.claude/settings.json` is committed (GRA-4).
- **A worktree carries only committed files.** If you need another task's output, it must be
  committed first. This is why GRA-3 must commit before GRA-4, and GRA-4 before the fan-out.

## 6. Reference values

| Thing | Value |
|---|---|
| Primary checkout (`main`, integrator-only) | `C:/Users/TejaVenkata/Downloads/customcrawl` |
| grain project id | `6efdb780-fbc9-45a6-96c0-b3d71655b5ff` |
| Project workspace id (`grain-repo`, `local_path`) | `31e948f6-117b-4263-9336-5f8a16687454` |
| Default ref | `main` |
| Remote | **none** — `repoUrl: null`, nothing is pushed |
