# Implementation Plan: grain

**Status:** DRAFT — awaiting confirmation (no code until approved)
**Date:** 2026-12-05
**Grounded in:** `docs/RESEARCH-grain-build.md`, `docs/RESEARCH-de-platform-teardown.md`, `docs/RESEARCH-content-platform.md`
**Built on:** CustomCrawl (Node, Firecrawl-compatible scraper + Rust crawl engine; `src/server.js`, `test/`)

---

## 1. Requirements (restated)

Build **grain**: a data-engineering learning platform (Spark/SQL → dbt/Airflow/Kafka/Snowflake/Databricks) that beats internals.build / DataVidhya / DataCamp on four axes nobody combines:

1. **Runnable-by-default** — every lesson executes real engines in the browser (DuckDB-WASM now; Pyodide later), no setup.
2. **Auto-graded** — the learner's SQL / pipeline output is graded against expected results on hidden + mutated datasets, not fill-in-the-blank.
3. **Always-current** — each lesson shows "verified against <engine vX> on <date>"; CustomCrawl re-crawl flags lessons when upstream docs change.
4. **Citation-first** — every claim deep-links to the primary doc; doubles as the SEO moat.

**MVP gate:** ONE Spark/SQL track authored to the full per-lesson template (hook → concept → runnable model → trade-off → case study → graded check → cited sources → freshness badge), runnable on DuckDB-WASM, auto-graded, with the freshness + citation layer live.

## 2. Key decisions (from research)

| Area | Decision | Why (source) |
|---|---|---|
| In-browser SQL | **DuckDB-WASM 2.0.1**, pinned, **self-hosted same-origin** | MIT, best SQL engine; CSP needs `wasm-unsafe-eval` + blob workers; CDN redirects break under strict CSP |
| In-browser Python | **Pyodide 314** + pandas/Polars/PyArrow/duckdb wheels (Phase 2) | Official wheels now exist; 50–100 MB → cache, teaching-scale only |
| Spark | Teach **semantics via DuckDB/Polars**; pooled **Spark Connect** backend only where real behavior is required | No official browser Spark client; gRPC needs Envoy proxy |
| Hosted exec (dbt/Airflow) | Ephemeral **Firecracker microVMs** (Vercel Sandbox/Modal), deferred | Strongest isolation for untrusted code |
| Grading | **Result multiset diff** (`EXCEPT ALL` both ways) on **hidden + mutated** datasets; code check is the gate; LLM-judge advisory | Formal SQL-equivalence immature (VeriEQL); DataCamp checks results first |
| Knowledge graph | **Postgres adjacency list** (concepts/skills/lessons/prerequisites) + recursive CTE + **pgvector**; FSRS for review | Skill-tree DAG (arXiv 2504.16966); scale doesn't need Neo4j |
| Content pipeline | crawl→Markdown→extract→LLM draft w/ **Citations API**→**entailment gate**→human editor→publish w/ provenance | Citations API does span attribution, not retrieval; guard "citation drift" |
| Freshness | CustomCrawl `changeTracking` + **SHA-256 over normalized Markdown** + RSS/GitHub Atom feeds → provenance store flags lessons | Databricks RSS confirmed; Spark/dbt via `releases.atom` |
| Platform | **Next.js + MDX** (content in Git) + **Postgres/Prisma** + **Stripe**; skip xAPI/cmi5 until B2B needs it | Content+freshness is the moat; keep it in Git alongside provenance |
| Pricing | Free runnable+graded taster; Pro ₹4,999–7,999/yr (₹699–999/mo) / $129–179/yr; Teams $20–35/seat; cohort add-on | DataVidhya/Educative band, not DataExpert's $1,150 |

## 3. Architecture

```
┌─ Learner browser ───────────────────────────────┐
│  Next.js app · MDX lessons · DuckDB-WASM worker  │
│  (self-hosted .wasm) · in-browser grader (diff)  │
└──────────────┬───────────────────────────────────┘
               │ progress, submissions, mastery
┌──────────────▼───────── grain-api (Node/Next route handlers) ─────────┐
│  Postgres (Prisma): users, progress, submissions, skills, concepts,   │
│   lessons, prerequisites, mastery, provenance  · pgvector (retrieval) │
│  Grader-verify (server re-run on hidden datasets) · Stripe · FSRS     │
└──────────────┬────────────────────────────────────────────────────────┘
               │ lesson content (Git/MDX) + provenance (claim→url#anchor+sha)
┌──────────────▼───────── content pipeline (offline, CustomCrawl) ──────┐
│  CustomCrawl /crawl → Markdown → /extract concepts/claims →            │
│  LLM draft (Citations API) → entailment gate → human editor → publish │
│  Freshness worker: changeTracking + RSS/Atom + sha → flag lessons     │
└───────────────────────────────────────────────────────────────────────┘
```

Repo layout (monorepo, add to existing CustomCrawl checkout):
```
/ (CustomCrawl root, existing: src/, rust-worker/, test/)
  apps/grain-web/      Next.js + MDX app (new)
  packages/grader/     TS result-diff + fixture/mutation engine (new)
  packages/content/    MDX lessons + provenance sidecars (Git-tracked) (new)
  packages/pipeline/   ingest→draft→gate→publish scripts, uses CustomCrawl (new)
  prisma/              schema + migrations (new)
```

## 4. Phased milestones

### Phase 0 — Foundations & the execution spike (de-risk first)
- **CSP execution spike (highest-risk-first):** prove DuckDB-WASM 2.0.1 loads **self-hosted same-origin** with blob worker under the target CSP; measure cold/warm load + a window-function query. Decide artifact-embed vs. standalone Next.js host. *(Research flagged this as must-verify-empirically.)*
- Monorepo scaffolding; Next.js app shell using the **existing design system** (`design/DESIGN-SYSTEM.md`, `tokens.css`); Postgres + Prisma + pgvector; CI.
- **Validate:** DuckDB-WASM runs a seeded query in the deployed app; `prisma migrate` green.

### Phase 1 — Lesson runtime + grading engine (the core moat)
- MDX lesson renderer with embedded `<RunnableCell>` (DuckDB-WASM) + `<GradedCheck>`.
- **Grader (`packages/grader`):** multiset diff (`EXCEPT ALL` both directions), canonicalization (float tolerance, NULL policy, column/type alignment), ordered-compare opt-in; **hidden + mutated datasets** (shuffle, extra rows, NULLs, ties, empty groups); hardcoding detection via mutation. Server-side **re-run verify** on hidden data (browser result is advisory).
- Port the existing hand-authored **Lesson 06 (running totals)** into the real runtime + grading as the reference lesson.
- **Validate:** correct SQL passes, hardcoded/overfit SQL fails on mutated data, server verify agrees with browser.

### Phase 2 — Content pipeline, provenance & freshness
- `packages/pipeline`: CustomCrawl `/crawl`→Markdown→`/extract` → LLM draft via **Citations API** → **entailment gate** (reject claims whose cited span fails support) → human-editor approval → publish MDX + provenance sidecar (`claim→source URL#anchor + SHA-256 + license`).
- **Freshness worker:** schedule CustomCrawl `changeTracking` + Databricks RSS + Spark/dbt `releases.atom`; on change, diff SHA over normalized Markdown → flag affected lessons; render per-lesson "verified against vX on <date>" badge.
- **Validate:** a second Spark/SQL lesson produced end-to-end through the pipeline (proves the loop); a simulated upstream change flags the right lesson.

### Phase 3 — Platform + full Spark/SQL track
- Auth, learner progress, **knowledge graph** (concepts/skills/lessons/prerequisites + recursive-CTE topo order + mastery propagation), **FSRS** review scheduling, graded **capstone project** (dbt-unit-test-style output grading).
- Author the **full 22-module Spark/SQL track** to the per-lesson template (MVP gate). Stripe billing + free tier gating.
- **Validate:** a learner can complete the track, pass graded checks + capstone, and see mastery + freshness.

### Phase 4 — GTM / launch
- Free runnable+graded taster lessons as SEO lead magnets (freshness+citation pages targeting high-intent queries); open-source a curriculum slice on GitHub; Discord; first cheap paid cohort for testimonials; creator short-form showing live auto-grading.
- **Validate:** instrument funnel (free lesson → signup → Pro); publish 10 cited, dated SEO lessons.

## 5. Risks

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| DuckDB-WASM blocked by strict/artifact CSP | Med | High | Phase-0 spike; self-host assets same-origin; standalone Next.js host (not artifact) for production |
| Grader passes wrong answers / fails right ones | Med | High | Hidden+mutated datasets; server re-run verify; per-exercise accepted-output lists; calibration set |
| LLM "citation drift" (cited span doesn't support claim) | Med | High | Automated entailment gate + mandatory human editor before publish |
| Content velocity (22 modules) too slow | High | Med | Pipeline assists drafting; ship track incrementally; reference lesson + template already exist |
| Spark can't run in-browser | Certain | Med | Teach semantics via DuckDB/Polars; Spark Connect backend only where essential (Phase 3+) |
| Pricing/positioning vs free incumbents | Med | Med | Free taster is the funnel; charge for track/cert/capstone + B2B "verifiable skill" |
| Copyright on crawled docs | Low | High | Original prose + citation/deep-link; short marked excerpts; provenance records license + changed-flag; never mirror pages |
| Working in shared checkout w/ other session | Known | Low | New files/dirs only; commit when repo has an initial commit |

## 6. Complexity: **LARGE** (multi-month). Phase 1 (runtime+grader) is the make-or-break; everything else compounds on it.

## 7. Acceptance (MVP gate)
- [ ] DuckDB-WASM runs lessons in the deployed app under its real CSP.
- [ ] Auto-grader: correct passes, hardcoded/overfit fails, server verify agrees.
- [ ] One Spark/SQL track (22 modules) authored to the full per-lesson template.
- [ ] Each lesson shows citations + "verified against vX on <date>"; re-crawl flags stale lessons.
- [ ] Free taster + Pro gating + Stripe live.

## 8. Immediate next steps (on approval)
1. Phase-0 **CSP execution spike** (prove DuckDB-WASM self-hosted load) — do this before any platform code.
2. Make the repo's **initial git commit** so worktrees/branches work (currently unborn HEAD).
3. Scaffold monorepo + Prisma schema (users, lessons, skills, concepts, prerequisites, submissions, provenance).
