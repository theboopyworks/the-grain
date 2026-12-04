# Data-Engineering learning platforms: competitive teardown + a richer blueprint

_Date: 2026-12-04. Sources: the live platform pages listed per section, read by web-fetch agents.
Figures are "as reported" on that date (several sites showed time-limited promo pricing)._

Goal: build a data-engineering learning product **richer than** DataCamp, DataVidhya, internals.build
and fanout.sh — on top of CustomCrawl (self-hosted scraper + Rust distributed crawl engine +
search/extract/parse) as the ingestion/freshness layer.

---

## 1. The four competitors, side by side

| | **DataCamp** (DE track) | **DataVidhya** | **internals.build** (DE course) | **fanout.sh** |
|---|---|---|---|---|
| **Shape** | Broad beginner library; 2 stacked career tracks | Self-serve DE subscription + interview prep | Paid structured DE course | AI/inference explainer site + courses |
| **DE depth** | **Thin** — SQL+Python+1 Airflow intro | **Broadest** — full stack + 3 clouds + system design + AI-for-data | **Deepest editorial** — 19 modules / 214 lessons | Shallow for DE (AI-focused) |
| **Stack coverage** | SQL, Python, pandas, Git, Airflow (1), Snowflake (1). **No Spark/dbt/Kafka/Databricks in track** | SQL, Python, PySpark, Airflow×3, dbt, Kafka×3, Snowflake, Databricks, AWS/GCP/Azure, modeling, DWH, system design | Spark, Kafka, **Flink**, Airflow, dbt, Snowflake/BigQuery/Redshift, **Iceberg/Delta/Hudi**, **ClickHouse/Druid/Pinot/DuckDB**, CDC/Debezium, observability, governance. **No Databricks** | n/a |
| **Format** | Short video + in-browser fill-in-the-blank exercises; auto-graded cert | Video + article lessons; browser code editor; **cloud labs (no account needed)**; AI tutor/code review | Narrative lessons (fictional "Kartly" co.), video, static diagrams, **"Check yourself" reveal quizzes**, local DuckDB "try it" | SEO explainer blog + reading-order paper tracks + knowledge graph |
| **Interactivity** | Sandboxed exercises (not real infra) | Code editor + labs; lessons themselves not runnable | **None** — static diagrams + reveal quizzes only | Minimal |
| **Projects** | Toy-scale (1 Walmart pipeline) | 12 DE projects w/ GitHub repos; **walkthrough-style, not auto-graded** | "Design:" lessons; Indian-company case studies | n/a |
| **Freshness** | Pages refreshed 11/2026 | Manual; single instructor; "added regularly" = claim | Manual | Manual |
| **Pricing (reported)** | Premium ~₹1,163/mo billed annually; free = 1st chapter only | Pro yearly $279 (from $349); free tier | Annual ₹291/mo (₹3,499/yr) or lifetime ₹4,499 (promo) | Pro gating |
| **Moat** | Brand (20M+ learners), low friction, bundled cert | Founder brand (Darshil Parmar), breadth, cloud labs, interview DB (850+ problems) | Editorial quality, depth, case studies | SEO + knowledge graph |

Source pages: DataCamp `/tracks/data-engineer(-in-python)`, `/certification/data-engineer`, `/pricing`;
DataVidhya `/`, `/learn/tracks/data-engineer/`, `/premium/`; internals.build `/data-engineering` +
sample lessons; fanout.sh `/`, `/blog`, `/papers`.

---

## 2. What nobody does well (the openings)

Cross-cutting gaps — these are where a new product wins, because **all four share them**:

1. **No genuinely runnable, verifiable lessons.** Every platform is video + reading + (at best)
   a separate code editor. internals.build's "simulations" are static diagrams; DataVidhya's labs
   are separate from the lesson prose. **Nobody lets you mutate a live model inside the lesson and
   see the result** (change partition count → watch the shuffle; change a window → watch late events drop).
2. **Projects aren't graded.** DataVidhya's 12 projects replicate a video; internals has "Design:"
   prose. **Nobody auto-grades a pipeline against hidden tests.** "You built it" ≠ "it's correct."
3. **Content goes stale.** All freshness is manual. Spark 4.0, Kafka share groups, Iceberg v3,
   dbt Fusion, Airflow 3 — these move fast and courses rot. **Nobody re-ingests upstream docs.**
4. **Not citation-first.** Claims aren't linked to the primary doc/release note they came from.
5. **Breadth vs depth split:** DataVidhya has breadth but uneven depth (stub lessons); internals has
   depth but gates 205/214 lessons and has no cloud labs or Databricks. **Nobody has both.**

---

## 3. The wedge: combine the three strengths + add the missing fourth

```
internals.build editorial depth  (narrative, case studies, "Design:" lessons, trade-offs)
          +
DataVidhya hands-on breadth      (full stack, 3 clouds, labs with no account, interview DB)
          +
REAL interactivity + grading     (runnable lessons, auto-graded projects)   <- nobody has this
          +
always-current via CustomCrawl   (re-crawl upstream, changeTracking flags drift)  <- your unique moat
```

Your crawler is the only structural advantage none of them have: **a pipeline that keeps the whole
curriculum current and cited.** Lead with that.

---

## 4. Differentiators — each tied to something actually buildable

| Differentiator | How, concretely | Beats |
|---|---|---|
| **Runnable-by-default lessons** | SQL + Python run in-browser via **DuckDB-WASM / Pyodide**; Spark via a sandboxed **Spark Connect** backend; dbt against a seeded DuckDB/warehouse. Reader edits the code in the lesson and re-runs. | All four (none are runnable in-lesson) |
| **DE-specific interactive sims** | Shuffle/partition visualizer; join-strategy cost estimator; Kafka consumer-group rebalance animation; watermark/windowing timeline (late events); SCD type-1/2/3 simulator; warehouse cost calculator; small-files vs compaction. | internals' static diagrams |
| **Auto-graded projects** | "One dataset, many architectures" (DataVidhya's Spotify idea) but each stage graded against **hidden tests** (row counts, idempotency, schema, SLA). Submit a repo or run in-sandbox. | DataVidhya walkthroughs |
| **Always-current** | CustomCrawl re-crawls Spark/dbt/Airflow/Kafka/Snowflake/Databricks/Iceberg docs + release notes on a schedule; `changeTracking` flags lessons whose upstream API changed → badge "Updated for Spark 4.0 (3 Dec)". | Everyone (manual) |
| **Citation-first** | Every claim links to the primary doc/release note ingested. A "sources" rail per lesson. | Everyone |
| **System-design-for-data, interactive** | internals teaches it as prose; make it a **drag-and-drop pipeline designer** with cost/throughput/SLA feedback and a rubric. | All four |
| **Databricks + lakehouse depth** | internals skips Databricks; DataVidhya has it shallow. Go deep: Delta internals, Unity Catalog, Photon, DLT, liquid clustering — runnable where possible. | Both |
| **Verifiable benchmarks** | Reproducible "X vs Y with numbers" (Parquet vs ORC, broadcast vs shuffle join) the reader re-runs. | fanout's static "with numbers" |

---

## 5. Curriculum blueprint (richer than all four)

A superset of internals' 19 modules + DataVidhya's cloud/Databricks breadth, every module ending in a
**runnable lab + graded checkpoint**, every lesson **cited + freshness-tracked**.

0. **Foundations & the data lifecycle** — warehouses/lakes/lakehouse, undercurrents, file formats (Parquet/Avro/ORC) _[runnable: inspect a Parquet file in DuckDB-WASM]_
1. **SQL for DE** — windows, sessionization, MERGE, JSON, query plans _[runnable + 100+ graded problems]_
2. **Python for DE** — pandas vs Polars, APIs, typing, pytest, packaging, Docker _[runnable]_
3. **Data modeling** — star/snowflake, grain, SCD 1/2/3, data vault, semantic layer _[sim: SCD simulator]_
4. **Warehousing** — Snowflake, BigQuery, Redshift; micro-partitions, clustering, cost _[sim: cost calculator]_
5. **dbt** — models, materializations, tests, snapshots, exposures, CI, dbt Fusion _[runnable against seeded DW]_
6. **Batch with Spark** — lazy eval, shuffles, skew, AQE, broadcast joins, Spark UI _[sim: shuffle/partition viz; runnable Spark Connect]_
7. **Databricks & lakehouse** — Delta internals, Unity Catalog, Photon, DLT, liquid clustering _[labs, no account]_
8. **Table formats** — Iceberg / Delta / Hudi; medallion, time travel, compaction, maintenance
9. **Streaming with Kafka** — delivery guarantees, consumer groups, share groups, Connect, Schema Registry _[sim: rebalance animation]_
10. **Stream processing** — Flink / Spark Structured Streaming; event time, windows, watermarks, checkpoints _[sim: watermark timeline]_
11. **CDC** — Debezium, snapshots, log-based vs query-based
12. **Orchestration** — Airflow 3 (assets, data-aware), Dagster, Prefect; backfills, idempotency _[graded DAG]_
13. **OLAP / real-time** — ClickHouse, Druid, Pinot, DuckDB
14. **Data quality & observability** — Great Expectations, contracts, lineage, freshness SLAs
15. **Governance, privacy, security** — GDPR, India DPDP, crypto-shredding, access control
16. **Scale, performance & cost** — spot, DR, Lambda/Kappa, Terraform/IaC, data mesh
17. **Cloud tracks** — AWS (S3/Glue/Athena/Redshift/Kinesis), Azure (ADF/ADLS/Synapse/Event Hubs), GCP (BigQuery/Dataflow) _[labs, no account]_
18. **AI for data** — vector DBs, RAG infra, feature stores, embeddings pipelines
19. **System design for data** — interactive pipeline designer + rubric _[graded]_
20. **Capstones** — one dataset, 5 architectures (batch, streaming, lakehouse, multi-cloud), each **auto-graded**
21. **Interview prep** — company-tagged problems, mock design rounds, behavioral

**Per-lesson template** (beats internals' already-good one): hook (a real failure) → concept → **runnable
model you mutate** → trade-off with verdict → **named case study** → **graded check** → cited sources rail
→ freshness badge.

---

## 6. Build order (what sits on CustomCrawl)

1. **Ingestion & freshness (have it)** — schedule re-crawls of the official docs/release notes for each
   tool; `changeTracking` → drift alerts feeding "update this lesson" tasks.
2. **Corpus + RAG** — pgvector/Qdrant over ingested markdown so drafts are grounded + citable.
3. **Authoring pipeline** — doc/paper → outline → draft → **human edit** (original prose, never republished).
4. **Lesson runtime** — Next.js + MDX + DuckDB-WASM/Pyodide + a Spark Connect / warehouse sandbox.
5. **Interactive sims** — the DE-specific widgets in §4 (React).
6. **Grading** — hidden-test runner for projects/DAGs/SQL.
7. **Platform** — auth, Stripe, progress, knowledge graph, interview DB.

MVP = **one track (Spark or SQL), done to the full template** — runnable, graded, cited, current — beats
cloning 900 shallow lessons. Narrow and deep.

---

## 7. Pricing posture (reported competitors)

- DataCamp ~₹1,163/mo (annual), free = 1st chapters. DataVidhya $279/yr. internals ₹3,499/yr or ₹4,499
  lifetime (promo). Takeaway: the market anchors **₹3,000–4,000/yr or ~$279/yr**, with lifetime options.
  A runnable/graded/always-current product can price at or above the top of that and justify it on
  outcomes (verifiable skills, current content) — and should offer **INR + multi-currency** (DataVidhya's
  USD-only is a stated friction point for Indian learners).

---

## 8. Caveats & related docs

- All figures are as-reported on 2026-12-04; several pages showed time-limited promos. Re-verify prices
  and lesson/module counts before quoting them publicly.
- Teardown agents read overview/track/pricing pages, not every lesson body (internals/DataVidhya gate most
  content). Depth claims about individual lessons are from samples.
- The general (non-DE) stack research — CMS, vector DB, MDX, Stripe, graph DB choices with primary-source
  citations — is in `docs/RESEARCH-content-platform.md`.
