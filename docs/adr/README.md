# Architecture Decision Records

A decision belongs here when reversing it later would cost more than writing it down now:
repo/integration topology, data model boundaries, execution and isolation model, the four
settled constraints in `AGENTS.md`, or anything a future engineer would otherwise rediscover
by archaeology.

A decision does **not** belong here if it is a preference, a naming choice, or something the
code already states plainly. Those go in the code or in `docs/PLAN-grain.md`.

## Format

One file per decision, `NNNN-kebab-case-title.md`, numbered sequentially and never renumbered.
Sections, in order:

| Section | Contains |
|---|---|
| Front matter | `Status`, `Date`, `Deciders`, `Supersedes`/`Superseded by` |
| **Context** | The forcing question. What breaks if we do not decide. |
| **Evidence** | Measurements, with the command that produced them. Label `[F]` sourced/measured, `[I]` inference, `[REC]` recommendation — same convention as the research docs. Never silently promote `[I]` to `[F]`. |
| **Decision** | The rule, stated so it can be followed without reading the rest. |
| **Alternatives rejected** | Each one named, with why, and **what would make us revisit it**. This is the part that makes an ADR revisitable rather than folklore. |
| **Consequences** | What this costs, what it forecloses, what now needs doing. |

Rules:

- **Never edit a decision after it is `Accepted`.** Supersede it with a new ADR and set
  `Superseded by` on the old one. The old file stays, wrong and dated — that is the point.
- **Evidence is reproducible or it is not evidence.** Paste the command, not the conclusion.
- An ADR that does not name a rejected alternative is incomplete. If there was no alternative,
  there was no decision.

`Status` is one of `Proposed` · `Accepted` · `Superseded` · `Rejected`.

## Index

| # | Title | Status | Date |
|---|---|---|---|
| [0001](0001-local-serialised-integration-and-worktree-isolation.md) | Local serialised integration through a single integrator, with per-task worktree isolation | Accepted | 2026-12-05 |
