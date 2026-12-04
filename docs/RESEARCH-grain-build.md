# grain — Build Research (primary-source synthesis)

**Date:** 2026-12-05 · **Method:** 4 parallel primary-source research passes (in-browser execution, auto-grading, content pipeline/knowledge-graph/freshness, market/GTM). Claims labeled **[F]** sourced fact, **[I]** inference/design judgment, **[REC]** recommendation. Every non-obvious claim carries its source URL. Companion docs: `RESEARCH-de-platform-teardown.md`, `RESEARCH-content-platform.md`.

---

## 0. Executive synthesis — what the research changes

1. **The wedge is real and unoccupied.** [I] No competitor combines *browser-runnable DE pipelines* + *auto-grading of the output artifact* + *per-lesson "last verified against vX on <date>"* + *per-claim primary-doc citations*. internals.build (closest UX analog) has **no runnable code** ([F] internals.build, fetched 2026-12-05). One-line positioning: *"Every lesson runs in your browser, your pipeline is auto-graded against real output, and every claim is dated and cited to the primary docs."*
2. **In-browser is viable for SQL + Python today; Spark is not.** DuckDB-WASM 2.0.1 (MIT) and Pyodide 314.0 with pandas 3.0.2 / Polars 1.33.1 / PyArrow 22.0.0 / duckdb 1.5.1 wheels run real data code client-side. Spark has **no official browser client**; teach Spark *semantics* via DuckDB/Polars, reserve real Spark for a pooled Spark Connect backend only where genuinely needed.
3. **Grade on results, not code.** Multiset result-diff against hidden/mutated datasets is the backbone; formal SQL-equivalence tools are too immature to gate. Code checks are the gate; LLM-judge is advisory only.
4. **Freshness is buildable now.** Firecrawl-style `changeTracking` + SHA-256 over normalized Markdown + release feeds (Databricks RSS confirmed; Spark/dbt via GitHub release Atom) → flag exact lessons via a claim→source provenance store.
5. **Price in the DataVidhya/Educative band, not DataExpert.** ~₹4,999–7,999/yr (₹699–999/mo) India; ~$129–179/yr ($15–19/mo) global. Free runnable+graded lessons are the SEO/lead engine.

---

## 1. In-browser & sandboxed execution

### DuckDB-WASM — best fit for SQL/analytics lessons
- [F] Current stable **2.0.1**, npm `@duckdb/duckdb-wasm`, **MIT** (https://duckdb.org/docs/2.0/clients/wasm/overview.html ; https://github.com/duckdb/duckdb-wasm). **Pin an exact version** — a `next` tag tracks main; jsDelivr also serves dev builds.
- [F] Load path: `selectBundle(getJsDelivrBundles())` → Worker **from a Blob URL** (worker scripts must be same-origin) → `new AsyncDuckDB` → `db.instantiate(...)`.
- [F] Bundles `mvp`/`eh`/`coi`; `coi` = threaded, needs COOP/COEP + SharedArrayBuffer. **Single-thread by default**; multithreading experimental.
- [F] **4 GB WASM memory ceiling**; intermediate data spills to temp. Parquet/CSV from URLs via `registerFileURL` / httpfs / `registerFileBuffer` — subject to CORS. **Known limit:** httpfs HTTP range reads unreliable → may download whole file (duckdb-wasm #2153). OPFS persistence via `opfs://` path.
- **Verdict [I]:** Ideal for SQL/joins/windows/Parquet lessons fully client-side. Caveats: single-thread, 4 GB, whole-file download.

### Pyodide + pandas/Polars/PyArrow — real in-browser Python
- [F] **Pyodide 314.0** (2026-06-09; version now tracks CPython 3.14). Bundled wheels: **pandas 3.0.2, numpy 2.4.6, pyarrow 22.0.0, polars 1.33.1, scipy 1.18.0, duckdb 1.5.1** (https://pyodide.org/en/stable/usage/packages-in-pyodide.html). PyArrow now available (was not in ~2024).
- [F] **duckdb Python API runs under Pyodide** (https://duckdb.org/2024/10/02/pyodide); single-thread limitation.
- [I] Heavy wheels = tens of MB each; Pyodide + a few packages ≈ 50–100 MB download → cache aggressively; no full SIMD yet → teaching-scale data only.

### Spark / Spark Connect — no real in-browser Spark
- [F] Spark Connect = gRPC + protobuf logical plans, Arrow result batches; Python since Spark 3.4, latest docs Spark 4.3.0 (`pyspark-client==4.3.0`) (https://spark.apache.org/docs/latest/spark-connect-overview.html). **No built-in auth** — proxy owns it.
- [F] No official browser/JS client; browsers can't speak native gRPC → need grpc-web + Envoy proxy; only an unofficial PoC exists (hyukjinkwon/pyspark-client-wasm).
- [REC] (a) Teach Spark **semantics with DuckDB/Polars** (zero cluster cost, in-browser); (b) pooled Spark Connect backend behind grpc-web/Envoy only for lessons that must show genuine Spark behavior; (c) per-user cluster only for cluster-ops lessons.

### Sandboxing hosted execution (dbt/Airflow/Spark backends)
- [F] Isolation ladder containers < gVisor < Firecracker. Firecracker: own guest kernel, <5 MiB overhead, <125 ms boot, needs `/dev/kvm` (https://fly.io/learn/firecracker-vs-gvisor/); Vercel Sandbox = managed Firecracker. gVisor: userspace kernel, no KVM, per-syscall cost (Modal).
- [REC] Default to in-browser WASM (no backend to secure). For real backends use ephemeral per-session Firecracker microVMs (or Vercel Sandbox / Modal), not long-lived shared containers.

### Strict-CSP / Claude-Artifact constraints
- [F] Blob-URL workers need `worker-src 'self' blob:`; WASM compile needs `'wasm-unsafe-eval'` in `script-src`; cross-origin CDN `importScripts` can hit redirect refusals (emscripten #21937). Threaded builds need COOP/COEP.
- [REC] **Self-host all WASM/worker assets same-origin**, avoid `coi` unless you control headers, and empirically test the DuckDB/Pyodide load inside the real target CSP before relying on CDN loading. (Matches what we already hit in the artifact — sample-timings fallback.)

---

## 2. Auto-grading

### SQL
- [F] DataCamp grades via `sqlwhat` SCTs; `check_correct()` checks **result first**, falls back to AST — different SQL passes if output matches (https://github.com/datacamp/sqlwhat). StrataScratch compares values to the official solution, puts edge cases in datasets (Reddit rep, secondary).
- [F] Formal equivalence (Cosette; VeriEQL, VLDB vol17 p4437) is undecidable in general and immature — VeriEQL reports Cosette/SPES cover 0.2%/1.2% of its benchmark and don't handle ORDER BY. **Not a grader.**
- [REC] **Grading design:** run reference + learner SQL on the same DuckDB engine (read-only, timeout) → compare as **multiset** (`EXCEPT ALL` both directions), order only when the exercise says "ordered", canonicalize (float tolerance, NULL policy, type/column alignment). **Hidden + mutated datasets** (shuffled values, extra rows, NULLs, ties, empty groups, boundary dates) defeat hardcoding/overfitting. Optional sqlglot AST check for "must use a window function" style rules.

### Pipelines / transforms
- [F] dbt **unit tests** mock `given` inputs + `expect` rows (dict/CSV/SQL fixtures), run `dbt test --select test_type:unit` (https://docs.getdbt.com/docs/build/unit-tests); no `expect` for incremental final state; local DuckDB execution beta. pandas `assert_frame_equal(check_like=True)` ignores index/col order; PySpark equality helpers documented by Databricks. Hypothesis = property-based standard.
- [REC] Inject learner transform into grader harness with hidden fixtures → compare schema then rows as sorted multiset on declared keys with tolerances. **Idempotency:** run twice / on prior output, assert unchanged. **Nondeterminism:** inject fixed `now`, exclude/relax audit columns, compare on business keys not random surrogate keys. Properties: row-count conservation, key uniqueness, no orphan FKs, totals preserved.

### Orchestration / streaming
- [F] Airflow: load `DagBag`, assert no `import_errors` + expected `dag_id`; `dag.test()` runs one-process (astronomer.io/docs/learn/airflow-3/testing-airflow). Dagster: `materialize()` → `.success` (docs.dagster.io/guides/test). Spark watermarks are **approximate** — only guaranteed ≥ delay behind event time (spark.apache.org withWatermark). Kafka exactly-once = idempotent producer + transactions + `read_committed` (Confluent; KIP-98).
- [REC] Grade DAG structure/edges/retries/schedule + in-process run outputs (no live scheduler). For streaming **don't assert exact late-event drops** (watermark approximate) — assert within-lateness counted, far-beyond excluded, windows correct post-watermark. Kafka: config assertions + crash-replay dup/loss check. Reasoning ("why exactly-once") needs rubric/LLM-judge.

### LLM-as-judge + integrity
- [F] Anthropic: prefer code grading; use LLM only for complex judgment with detailed rubric, binary/numeric output, reason-then-discard, calibrate vs humans (https://platform.claude.com/docs/en/test-and-evaluate/develop-tests). Judges have position/verbosity/self-enhancement bias (arXiv 2306.05685); robustness varies ±40% across templates (2506.09443); prompt injection demonstrated (2403.17710).
- [REC] 3–6 binary criteria w/ anchor examples, JSON-only, run 2–3× take majority/min, no tools, wrap learner text as untrusted data, fail closed. **Deterministic code check is the gate — LLM never overrides a failed code check.** Keep a human-labeled calibration set.
- [REC] **Anti-cheat:** per-learner seeded dataset variants (shared answer hardcodes wrong numbers), hidden datasets server-side only, attempt caps/logging, sqlglot/normalized-text similarity as a *review flag* not auto-penalty. Treat integrity as risk-based for low-stakes learning.

---

## 3. Content pipeline, knowledge graph & freshness

### Ingest → draft → editorial → publish
- [F] Firecrawl `/crawl` (respects robots.txt, "best for documentation") + `/extract` (Pydantic/JSON schema or prompt) — crawl to clean Markdown first, schema-extract only pages destined to be lessons (LLM extraction costs more per page).
- [F] **Anthropic Citations API** grounds answers in source docs: chunks to sentences, each response block carries claim + citation (incl. 1-indexed PDF page ranges); GA on Anthropic API/Vertex, on Bedrock since 2025-06-30 (https://www.anthropic.com/news/introducing-citations-api). **Boundary:** it does **not** do retrieval — you own chunking/indexing/retrieval; the model handles span-level attribution. Source docs cacheable; generated citation blocks not.
- [F] SOTA: ReClaim (NAACL 2025) interleaves reference+claim ~90% citation accuracy; generate-citations-during-decoding > retrieve-after (arXiv 2503.10677); **"citation drift"** = cited span doesn't support the claim; most evals only check at passage not span level (2026.fnp-1.4) — this is the editorial gate's target.
- [REC] Pipeline: crawl→Markdown → schema-extract concepts/claims → LLM draft w/ citations → **automated entailment gate rejects any claim whose cited span fails "does-this-support"** → human editor approves → publish stores claim→source-URL+anchor+content-hash provenance. Only crawl/extract/citation primitive are off-the-shelf; gate + provenance store are build.

### Freshness / change detection
- [F] Firecrawl `changeTracking` format (needs `markdown`): `changeStatus`, `previousScrapeAt`, `git-diff` line-level diff; basic+git-diff free. Standard pattern = sitemap `lastmod` to *prioritize* → **SHA-256 over normalized Markdown** to *confirm* (Apify Website Change Monitor; webscraper.io). `lastmod` is a pre-filter, not proof of no-change.
- [F] **Databricks has official per-cloud RSS** (docs.databricks.com/aws/en/feed.xml, .../gcp/en/feed.xml). **Spark has no official RSS** (news page only). dbt RSS unconfirmed → GitHub `releases.atom` is the usual watch (verify URL).
- [REC] Mix per-source signals: RSS where it exists, GitHub release Atom feeds, scheduled hash-based re-crawl + changeTracking everywhere else → provenance store flags exact lessons touched.

### Knowledge graph
- [F] Model as **two linked DAGs** (arXiv 2504.16966): a **Skill Tree** (nodes = skills, "what you can do") + a separate **Concept Tree**; skills can require concepts, concepts cannot require skills. Granularity: split a skill into ~3 steps until elementary; skill ≈ 15–20 min; ~50 concepts/~100 skills per 5-credit course. Most course graphs wrongly model theory not skills.
- [F] Learning science: **mastery learning** (Bloom 1968) needs a rule for when a skill is mastered; **FSRS** (MIT-ish, Anki since 23.10, py-fsrs/fsrs-rs) = current spaced-repetition standard, embeddable; Skycak FIRe spaces reps over a hierarchy so advanced reps trickle down to prerequisites; Bloom's taxonomy weights higher-order KCs more.
- [REC] For grain's scale (100s–1000s of skill nodes) a Postgres adjacency-list (`concepts`, `skills`, `lessons`, `prerequisites`) + recursive CTE for topo-order/mastery-propagation + **pgvector** for retrieval covers it; reach for Neo4j/Memgraph only if traversals get deep/analytical.

### CMS build-vs-buy + copyright
- [F] Common serious stack: **Next.js + MDX** (lessons embed interactive React), **Postgres (Prisma)** for hierarchy/progress, next-auth. cmi5 is an xAPI Profile requiring an LRS + launch flow — adopt only if selling to corporate LMSes.
- [REC] Since the *content pipeline + freshness are the moat*, keep content in Git/MDX alongside crawl provenance; Postgres for progress/auth; Stripe-class payments; skip LMS standards until a B2B buyer requires them.
- [F] Copyright: protects expression not facts (17 U.S.C. §102(b)); facts aren't property. Apache-2.0 docs → NOTICE attribution; CC-BY → keep notices + author/title/URL + mark changes.
- [REC] Teach facts/behavior in **original prose with visible citation + deep link**; keep verbatim excerpts short/marked/attributed; record author/title/URL/license/changed-flag for any reproduced snippet; never mirror whole doc pages. "Fair use" = per-use risk assessment, not a license.

---

## 4. Market, competitors & go-to-market
*(Competitor sites fetched live 2026-12-05; some rendered INR due to India geolocation; USD from cited third parties — re-verify before publishing prices.)*

### Competitor snapshot
| Platform | Format | Price | Main weakness |
|---|---|---|---|
| **internals.build** | video+notes+interactive "model"+quiz; no runnable code | ₹3,499/yr, ₹4,499 lifetime (50% promo) | **no runnable code**; DE is 1 of 4 tracks; anonymous; freshness asserted not shown |
| **fanout.sh** | AI-research/ML-math | no DE course, opaque price | not a DE competitor |
| **DataExpert.io** (Z. Wilson) | gauntlets, Discord live, cloud labs | **$1,150/yr** + $3,000 bootcamp | expensive, cohort/timezone-bound, AI pivot |
| **DataTalks.Club** | free zoomcamps, GitHub syllabus | free (cert cohort-gated) | volunteer support, lags between editions |
| **DataCamp** | guided interactive | ~$14/mo annual (~$168/yr) | **too easy/fill-in-the-blank**, plateaus, completion≠job |
| **Educative** | text + in-browser code + cloud labs | ~$199–299/yr | **no DE track** |
| **DataLemur / StrataScratch** | SQL/DS interview prep | $0 / $104/yr / $289 lifetime | interview-prep, not DE infra |
| **DataVidhya** (D. Parmar) | video+articles+coding+cloud labs+projects | **$279/yr** | closest on topic; creator-led, freshness/grading shallow |
| **Analytics Vidhya** | GenAI/ML cohorts | ₹59,999–69,999 | not DE anymore |

### Whitespace [I]
- **Runnable-by-default DE pipelines + auto-grading of the output artifact** = unoccupied. **Per-lesson "last verified against vX on <date>"** = nobody exposes it. **Citation-first** = nobody does it, and it doubles as the SEO moat.

### Demand [F]
- US DE avg base ≈ $136,700 (Indeed, 2026-09); India ≈ ₹9.8–10 LPA. ~1.3M new data&AI roles in 2025 (Kubrick); DE sector 150k+ pros, 20k+ new jobs/yr (365DS/StartUs). Entry-level hiring −6% YoY → premium on **provable, project-based** skill over certificates. Databricks DE Associate ≈ $200 (most respected); SnowPro Core ≈ $175; dbt cert often free; no reliable cert salary premium found.

### Pricing [REC]
- **Free tier:** 1–2 fully runnable auto-graded lessons/track + free SQL/dbt "gauntlet" — the SEO/top-of-funnel engine.
- **Pro:** ₹699–999/mo or **₹4,999–7,999/yr** (India, PPP-priced) · $15–19/mo or **$129–179/yr** (global). DataVidhya/Educative band, not DataExpert.
- **Lifetime:** $199–289 launch-cohort perk only. **Teams/B2B:** $20–35/user/mo (auto-graded labs = measurable ROI). **Cohort:** $300–800 optional add-on.

### GTM [REC]
1. **SEO via freshness+citation** — free runnable lessons showing "verified against Spark 4.x / dbt 1.x on <date>" + primary-doc citations; target high-intent queries competitors answer with stale posts.
2. **Free runnable+graded lesson = the ad**; gate track/certificate/capstone.
3. **Community (DataTalks model)** — Discord + open-source part of curriculum on GitHub; crowdsource stale-lesson flags.
4. **Cheap cohort launch (DataExpert model)** for testimonials/case studies; keep it an add-on.
5. **Creator short-form** showing a pipeline auto-graded live in-browser (more shareable than talking-head).
6. **B2B upskilling** = highest LTV: "verifiable skill, not completion certificates."

---

## 5. Open gaps to close before building on them
- Empirically test DuckDB/Pyodide load inside the real target CSP (artifact vs self-hosted) — don't assume CDN works.
- Confirm exact dbt/Spark release-feed URLs (GitHub `releases.atom`).
- EvaSQL and how LeetCode/SQLZoo/Mode grade — unverified.
- DataCamp/Educative USD prices came via third parties — re-verify on-site before publishing.
- No clean public job-posting share by tool (Spark/dbt/…) — source LinkedIn Economic Graph if precision needed.
- Sanity vs Contentlayer for MDX — unpinned.
