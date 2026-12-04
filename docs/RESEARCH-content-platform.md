# Building (and out-doing) a technical-education content platform on top of CustomCrawl

> Research brief for a solo builder. Target: a product in the mold of **internals.build** and
> **fanout.sh** — paid self-paced courses, "daily paper" explainers, interactive tools/calculators,
> roadmaps, a concept knowledge graph ("Topography"), and a startups directory — sitting **on top of**
> the existing CustomCrawl ingestion layer (Firecrawl-v2-compatible scraper + Rust crawl engine +
> `/v2/search`, `/v2/extract`, `/v2/parse`, site adapters).
>
> **Citation rule:** every technical claim below links to the primary source (official docs, spec,
> or first-party repo) that owns it. Items I could **not** verify against a primary source in this
> pass are explicitly flagged **[UNVERIFIED]**.
>
> Date of research: 2026-12-04.

---

## 0. How CustomCrawl fits (the layer boundary)

CustomCrawl is the **ingestion layer**: it turns papers, docs, and repos into clean, LLM-ready
markdown and exposes `/v2/scrape`, `/v2/crawl`, `/v2/map`, `/v2/search`, `/v2/extract`, `/v2/parse`,
plus a `changeTracking` format with a line diff and a `maxAge` cache (per the repo README and
`docs/OBSERVATIONS.md`). Everything in this document is a layer that **consumes** that markdown and
diff stream. The two capabilities we lean on hardest downstream are:

1. **Clean markdown + structured `extract`** → feeds the content pipeline (section 2).
2. **`changeTracking` diffs on re-crawl** → feeds "always-current" differentiation (section 6).

Do not re-build ingestion. Build the editorial, storage, runtime, graph, and course layers.

---

## 1. Reference architecture (end to end)

The layers above ingestion, with a concrete recommended stack for one person and the realistic
alternatives.

### 1.1 Recommended stack (solo builder)

| Layer | Recommendation | Why | Primary source |
|---|---|---|---|
| **Web framework / delivery** | **Next.js (App Router)** | One framework for marketing pages, MDX lessons, API routes, auth, and Stripe webhooks; first-class MDX support including in Server Components. | [nextjs.org/docs/app/guides/mdx](https://nextjs.org/docs/app/guides/mdx) |
| **Authoring format** | **MDX** (prose + React components) | "A superset of markdown that lets you write JSX directly in your markdown files… embed React components within your content." | [nextjs.org/docs/app/guides/mdx](https://nextjs.org/docs/app/guides/mdx), [mdxjs.com](https://mdxjs.com/docs/what-is-mdx/) |
| **Relational store + search** | **Postgres** (users, courses, progress, payments, entities) + **pgvector** for embeddings | One database for both transactional data and vector search ("Open-source vector similarity search for Postgres"). | [github.com/pgvector/pgvector](https://github.com/pgvector/pgvector) |
| **Interactive code runtime** | **Sandpack** | "A component toolkit for creating live-running code editing experiences," powered by the CodeSandbox in-browser bundler. | [sandpack.codesandbox.io/docs](https://sandpack.codesandbox.io/docs) |
| **Math rendering** | **KaTeX** | "The fastest math typesetting library for the web"; no dependencies, server-side render to plain HTML. | [katex.org](https://katex.org/) |
| **Payments** | **Stripe Billing + Checkout + Customer Portal** | Hosted subscription flow (monthly/annual/one-time) with the least code; webhooks for provisioning. | [docs.stripe.com/billing/subscriptions/build-subscriptions](https://docs.stripe.com/billing/subscriptions/build-subscriptions) |
| **Hosting** | **Vercel** (native Next.js target) or any Node host | The MDX guide links the Vercel Portfolio Starter Kit as the canonical working example. | [nextjs.org/docs/app/guides/mdx](https://nextjs.org/docs/app/guides/mdx) |

This is the smallest stack that covers all seven product surfaces (courses, lessons, daily-paper
explainers, tools/calculators, roadmaps, knowledge graph, directory) with **one framework + one
database + one payment provider**.

### 1.2 Named alternatives per layer

- **Framework:** **Astro** instead of Next.js if the product is read-heavy and you want
  "zero JS by default" via the islands architecture, with content collections that "organize,
  validate, and type-check Markdown content" and an MDX integration — [docs.astro.build](https://docs.astro.build/en/concepts/why-astro/).
  Trade-off: Astro is excellent for the *content* surfaces but you'll still want a React-island
  runtime for the interactive widgets, and the course/auth/payments backend is less batteries-included
  than Next.js API routes.
- **Vector store:** **Qdrant** instead of (or alongside) pgvector when you outgrow a single
  Postgres — a vector search database with payload indexes that "extend the HNSW graph, allowing
  filtering criteria to be applied during the semantic search phase" and hybrid semantic+lexical
  retrieval — [qdrant.tech/documentation/overview](https://qdrant.tech/documentation/overview/).
- **Authoring format:** **Markdoc** (Stripe's own, "a content authoring system" that is "open-source
  and fully extensible," a syntactic extension of Markdown) instead of MDX when you want a safer,
  declarative tag model rather than arbitrary JSX execution — [markdoc.dev](https://markdoc.dev/).
- **CMS:** headless CMS (section 5) instead of file-based MDX if non-technical editors will write.

---

## 2. Content pipeline: source → draft → publish (without republishing copyrighted text)

Goal: go from CustomCrawl's clean markdown (a paper, a doc, a repo) to an **original** explainer draft,
grounded in sources and citing them, never reproducing their text.

### 2.1 Pipeline shape

```
CustomCrawl                     Your editorial layer
───────────                     ─────────────────────
/v2/scrape  ─► clean markdown ─► chunk + embed ─► pgvector/Qdrant  (the "corpus")
/v2/parse   ─► PDF/DOCX md   ─┘                       │
/v2/extract ─► structured JSON (claims, numbers, defs)│
                                                      ▼
                            RAG retrieval over YOUR corpus
                                                      ▼
                     LLM drafts an ORIGINAL explainer, grounded,
                     with inline citations back to source chunks
                                                      ▼
                     human editorial review  ─►  MDX file  ─►  publish
```

### 2.2 Structured extraction (already in CustomCrawl)

CustomCrawl's `/v2/extract` does LLM structured extraction over N URLs and `/v2/scrape` supports a
`json` format (schema/prompt extraction) and `summary` via any OpenAI-compatible endpoint (repo
README). Use this to pull **facts, not prose**: definitions, reported numbers, benchmark results,
equations, API signatures — the raw material an original explainer is built from. Extracting
structured claims (rather than copying paragraphs) is itself the first copyright-safety move.

### 2.3 RAG over the ingested corpus

Build a retrieval-augmented pipeline so the drafting LLM is grounded in **your own ingested corpus**,
not its parametric memory:

- **Store:** chunk each markdown doc, embed the chunks, store vectors + the source URL + offsets.
  - **pgvector**: supports exact and approximate nearest-neighbor search, HNSW and IVFFlat indexes,
    and cosine (`<=>`), L2 (`<->`), inner-product (`<#>`) distance operators — one Postgres,
    no extra infra ([github.com/pgvector/pgvector](https://github.com/pgvector/pgvector)).
  - **Qdrant**: when you need payload-filtered search at scale, hybrid semantic+lexical retrieval,
    and sharding/replication ([qdrant.tech/documentation/overview](https://qdrant.tech/documentation/overview/)).
- **Retrieve:** at draft time, pull the top-k chunks relevant to the lesson topic and pass them as
  context.
- **Ground + cite:** require the model to attach, for every sentence/claim, the source chunk id it
  came from; render those as footnote links in the final lesson. This is "citation-first" (section 6).

### 2.4 Copyright / fair-use boundary (primary-source guidance)

The U.S. Copyright Office's report **Copyright and Artificial Intelligence** is the first-party
guidance. Its published parts: Part 1 *Digital Replicas* (2024-07-31), Part 2 *Copyrightability*
(2025-01-29), Part 3 *Generative AI Training* (pre-publication 2025-05-09) —
[copyright.gov/ai](https://www.copyright.gov/ai/).

Two boundaries matter for this product, both from the Office's registration guidance
([copyright.gov/ai/ai_policy_guidance.pdf](https://www.copyright.gov/ai/ai_policy_guidance.pdf)):

1. **Don't republish source text.** Reproducing others' copyrighted prose is an infringement question
   independent of AI. The pipeline must emit *original* explanation plus *short, attributed* quotation —
   extract facts/numbers (not protectable as facts) and write new prose. (General copyright principle;
   facts and ideas are not themselves copyrightable — see the Office's copyrightability analysis in
   [Part 2](https://copyright.gov/ai/Copyright-and-Artificial-Intelligence-Part-2-Copyrightability-Report.pdf).)
2. **Your own AI-drafted output is only protectable where a human authored it.** Per the registration
   guidance, when an AI system produces the work from only a prompt, the system (not the user)
   determines the expressive elements, so that output must be disclaimed; a work **is** registrable
   where a human sufficiently selects, arranges, or modifies the AI material, and only the
   human-authored contributions are protected
   ([copyright.gov/ai/ai_policy_guidance.pdf](https://www.copyright.gov/ai/ai_policy_guidance.pdf)).
   Practical consequence: the **editorial/review step is not optional** — human selection, arrangement,
   and rewriting is both what makes the content good *and* what gives you a protectable work.

> **[UNVERIFIED]** Fair-use weighing for ingesting third-party pages to build a corpus is fact-specific
> and unsettled; Part 3 (training) is still pre-publication. Treat "extract facts, write original prose,
> link don't copy" as the safe default and get counsel before republishing substantial excerpts.

### 2.5 Editorial / review step

- Keep drafts in a **review state** (a `status` column: draft → in-review → published).
- The human editor checks: (a) every claim has a citation that resolves to a corpus chunk;
  (b) no verbatim passages over a short quotation; (c) the trade-off and quiz are correct.
- This step is what converts an AI draft into human-authored, protectable, trustworthy content.

---

## 3. Interactive components (live simulations, calculators, quizzes)

The reference sites embed an interactive model/simulation, a calculator, and a quiz in each lesson.
The realistic web stack:

### 3.1 The substrate: MDX for prose + components

MDX "lets you write JSX directly in your markdown files… a powerful way to add dynamic interactivity
and embed React components within your content"
([nextjs.org/docs/app/guides/mdx](https://nextjs.org/docs/app/guides/mdx)). In Next.js you register
global components in `mdx-components.tsx` (required for `@next/mdx` with the App Router), so any lesson
can drop `<Quiz/>`, `<Calculator/>`, or `<Simulation/>` into the prose with no per-lesson wiring
(same source). Markdoc is the safer alternative if lessons come from untrusted authors
([markdoc.dev](https://markdoc.dev/)).

### 3.2 Three concrete embedding patterns

**Pattern A — Parameterized calculator / "with numbers" widget (deterministic React).**
A pure React component that takes inputs and renders a result + chart. Example: an
"inference cost calculator" (tokens × price, KV-cache size, latency vs. batch). Build it as a normal
component, register it in `mdx-components.tsx`, and author `<InferenceCostCalc default={...}/>` inline.
Charts: use a React charting library (see 3.3). This is the backbone of fanout.sh-style
"X vs Y with numbers" explainers.

**Pattern B — Live-editable code / runnable model (Sandpack).**
For "live simulation" lessons where the reader edits code and sees it run, embed **Sandpack** — "a
component toolkit for creating live-running code editing experiences," which can "run any JavaScript
and Node.js app in any browser" via the CodeSandbox bundler
([sandpack.codesandbox.io/docs](https://sandpack.codesandbox.io/docs)). Author
`<Sandbox files={...}/>` in MDX; the reader mutates the model and the output re-renders in-browser,
no backend.

> **[UNVERIFIED]** For *Python/ML* runnable content (e.g. a tensor-shape or attention demo), the
> common primary tool is **Pyodide** (CPython compiled to WebAssembly, pyodide.org) to run Python in
> the browser; I did not fetch its docs this pass. **Monaco Editor** and **CodeMirror** are the usual
> embeddable code editors if you don't want Sandpack's full bundler.

**Pattern C — Simulation canvas + math (interactive viz).**
For animated/interactive models (a scheduler, a cache, a sampling distribution), render an SVG/Canvas
visualization driven by React state, with equations typeset by **KaTeX** — "the fastest math
typesetting library for the web," renderable server-side to plain HTML with no page reflow
([katex.org](https://katex.org/)). This is the pattern behind a "math decoder" surface: prose +
live-updating KaTeX + a draggable parameter.

**Quizzes** are the simplest: a React `<Quiz questions={[...]}/>` component storing answers in state
and (optionally) posting results to your progress API (section 5). No special library needed.

### 3.3 Charting libraries (primary docs to cite when you pick)

- **D3** — the low-level standard for data-driven SVG. (Primary: d3js.org) **[UNVERIFIED — not fetched this pass]**
- **Recharts** — composable React charting built on D3. (Primary: recharts.org) **[UNVERIFIED — page returned 404 on the subpath I tried; verify at the project home before relying on specifics]**
- **visx** (Airbnb) — low-level React + D3 primitives. **[UNVERIFIED — not fetched this pass]**
- **Observable Plot** — concise exploratory charts. **[UNVERIFIED — not fetched this pass]**

Recommendation: start with one composable React charting library for calculators (Pattern A) and drop
to raw D3/Canvas only for bespoke simulations (Pattern C).

---

## 4. Knowledge graph ("Topography")

A graph of concepts ↔ papers ↔ lessons ↔ startups, rendered as an explorable map.

### 4.1 Data model: Postgres vs. a graph DB

- **Start in Postgres.** Model entities and edges as two tables (`nodes`, `edges`) and traverse with
  **recursive CTEs**. You already run Postgres for everything else; no new service. (General Postgres
  capability; see the pgvector-hosting Postgres you're already running — [pgvector](https://github.com/pgvector/pgvector).)
  **[UNVERIFIED — I did not fetch the Postgres `WITH RECURSIVE` doc this pass; it is standard SQL and documented at postgresql.org/docs.]**
- **Apache AGE** keeps you on Postgres while adding real graph queries: "Apache AGE is a PostgreSQL
  that provides graph database functionality," installed as an extension, with a query language the
  project describes as "similar to Cypher" ([age.apache.org](https://age.apache.org/)). Good middle
  ground — graph traversal without leaving your database.
- **Neo4j** when traversal depth/complexity dominates. Its property-graph model stores "data as nodes,
  relationships, and properties instead of in tables or documents"; relationships each have a start
  node, end node, exactly one type, and a direction, and can carry properties; queried with **Cypher**
  ([neo4j.com/docs/getting-started/graph-database](https://neo4j.com/docs/getting-started/graph-database/)).
  Trade-off for a solo builder: a second datastore to operate and sync. Prefer Postgres/AGE until the
  graph is the product's center of gravity.

### 4.2 Entity/edge extraction from the ingested corpus

Reuse CustomCrawl's `/v2/extract` (structured LLM extraction) to pull entities (concepts, papers,
authors, systems, startups) and relations ("builds-on", "cites", "benchmarks-against",
"prerequisite-of") from each ingested doc, then upsert them into the `nodes`/`edges` tables. The same
embeddings from section 2 give you "related concept" edges for free via nearest-neighbor
(pgvector/Qdrant). This makes the graph a *by-product* of the content pipeline rather than separate work.

### 4.3 Client-side rendering libraries (all verified)

- **Cytoscape.js** — "an open-source graph theory (a.k.a. network) library written in JS," MIT
  licensed, with many layouts (CoSE/fCoSE, Cola, Dagre, ELK, circle, grid, concentric, breadthfirst)
  and full pan/zoom/select/drag interaction on desktop and touch
  ([js.cytoscape.org](https://js.cytoscape.org/)). Best default for a concept map.
- **Sigma.js** — "A WebGL-powered JavaScript library for interactive graph visualization, built on
  graphology," MIT licensed ([sigmajs.org](https://www.sigmajs.org/)). Best when the graph has
  thousands of nodes and you need WebGL performance.
- **react-force-graph** — "React component for 2D, 3D, VR and AR force directed graphs," using
  `d3-force-3d` physics, rendering via HTML Canvas (2D) or ThreeJS/WebGL (3D)
  ([github.com/vasturiano/react-force-graph](https://github.com/vasturiano/react-force-graph)). Best
  for the "floaty force-directed knowledge map" aesthetic, and trivial to drop into a React/Next app.

Recommendation: **Cytoscape.js** for a curated, laid-out topic map; **react-force-graph** if you want
the force-directed look; **Sigma.js** only once node counts hurt.

---

## 5. Course / CMS / learning platform

Course structure, lessons, progress, quizzes, payments. Three options with trade-offs.

### 5.1 Option A — Build your own on Next.js + Postgres + Stripe (recommended)

- **Structure & lessons:** MDX files (or DB rows) for lessons; Postgres tables for
  `courses`, `modules`, `lessons`, `enrollments`, `progress`, `quiz_attempts`.
- **Progress & quizzes:** Next.js API routes write progress/quiz results to Postgres per user.
- **Payments:** **Stripe** — create `Products` and recurring `Prices` (e.g. monthly/annual), add a
  checkout button that creates a **Checkout Session** (`mode: 'subscription'`) and redirects to the
  Stripe-hosted page; listen for the `checkout.session.completed` webhook to provision access, and
  continue provisioning on `invoice.paid` / revoke on `invoice.payment_failed`; use the hosted
  **Customer Portal** for self-serve plan management. Minimum events to monitor:
  `checkout.session.completed`, `invoice.paid`, `invoice.payment_failed`
  ([docs.stripe.com/billing/subscriptions/build-subscriptions](https://docs.stripe.com/billing/subscriptions/build-subscriptions.md?payment-ui=checkout&ui=stripe-hosted&platform=web)).
  For a **lifetime** tier, add a one-time `Price` (non-recurring) as a separate product/line item
  (same guide). INR pricing is a Stripe currency setting on the `Price`.
- **Trade-off:** most code, but total control over the lesson model (video + notes + interactive +
  trade-off + quiz), the cheapest at low volume, and no platform lock-in. This is the right default
  for a product whose *differentiation is the lesson format itself*.

### 5.2 Option B — Headless CMS for authoring

Use when non-technical editors will write, or you want structured content + media management without
building an admin UI:

- **Payload** — "the Next.js fullstack framework," an "all in one open-source TypeScript codebase you
  own and deploy anywhere," installing into your Next.js app, with an auto-generated admin panel,
  database layer with migrations, REST + GraphQL APIs, built-in auth, document/field/operation-level
  access control, and file uploads with image processing; works "across MongoDB and Postgres"
  ([payloadcms.com/docs/getting-started/what-is-payload](https://payloadcms.com/docs/getting-started/what-is-payload)).
  Best fit here because it's the *same stack* (Next.js + Postgres) and you self-host — it can double as
  your lesson store, auth, and access control.
- **Sanity** — a hosted structured-content backend: the **Content Lake** "stores your content as
  structured data" as JSON documents, queried with **GROQ** ("Sanity's powerful query language") or
  GraphQL ([sanity.io/docs/content-lake](https://www.sanity.io/docs/content-lake)). Best when you want
  a polished editor and managed infra and don't mind a hosted dependency.
- **Trade-off:** a CMS buys you an editor and media pipeline but adds a content model to maintain;
  interactive components still live in your frontend code regardless.

### 5.3 Option C — Existing course platforms (Teachable/Podia/Thinkific/Kajabi, etc.)

- **Trade-off:** fastest to revenue, but you **cannot** ship custom interactive lessons, a knowledge
  graph, or runnable code — which is the entire premise of this product. Only viable as a stopgap
  storefront while you build. **[UNVERIFIED — specific platform feature limits not checked against
  their docs this pass.]**

**Recommendation for a solo builder:** **Option A** (own it on Next.js + Postgres + Stripe), optionally
adopting **Payload** (Option B) later if you need an editor — it layers onto the same stack.

---

## 6. Differentiation — how to out-do both sites

Each idea is tied to a capability that is actually buildable on this stack.

1. **Always-current content via continuous re-crawl + change tracking.**
   CustomCrawl already emits a `changeTracking` format with a line diff and a `maxAge` cache (repo
   README). Re-crawl every source on a schedule; when a paper revision, repo README, or doc changes,
   the diff triggers a "this lesson may be stale" flag and drafts a proposed update for editorial
   review. **Neither reference site advertises automated staleness detection** — this is a structural
   moat you get nearly for free. (Capability: CustomCrawl `changeTracking`.)

2. **Citation-first, verifiable explainers.**
   Because drafting is RAG-grounded (section 2.3) with per-claim source chunk ids, every sentence can
   carry a resolvable citation back to the exact source span. Readers (and skeptical engineers) can
   verify each claim. (Capability: pgvector/Qdrant retrieval + grounded generation —
   [pgvector](https://github.com/pgvector/pgvector), [qdrant](https://qdrant.tech/documentation/overview/).)

3. **Runnable / reproducible by default.**
   Lessons ship with a Sandpack (JS) or Pyodide (Python) cell the reader can run and modify, and
   "with numbers" claims are backed by a live calculator rather than a static number. (Capability:
   Sandpack — [sandpack.codesandbox.io/docs](https://sandpack.codesandbox.io/docs).)

4. **Reproducible benchmarks surface.**
   For inference/ML-eng topics, publish benchmark harnesses whose numbers regenerate from a pinned
   method, and show the method inline (the repo already contains a `docker-compose.bench.yml`,
   suggesting a bench surface). Tie each benchmark chart to the exact config that produced it.
   (Capability: your bench compose + Pattern A/C widgets.)

5. **Interactive-by-default knowledge graph.**
   The "Topography" is generated from the pipeline's extracted entities/edges (section 4.2) and stays
   in sync as content grows, instead of being hand-curated. Render with Cytoscape.js / react-force-graph.
   (Capability: `/v2/extract` + graph render — [age.apache.org](https://age.apache.org/),
   [js.cytoscape.org](https://js.cytoscape.org/).)

6. **Human-authored where it counts (defensible + trusted).**
   The editorial step (section 2.5) makes content both protectable (per Copyright Office guidance —
   [copyright.gov/ai](https://www.copyright.gov/ai/)) and trustworthy, in contrast to pure-AI content
   farms. Market this explicitly.

---

## 7. Solo-builder upskilling path + 90-day plan

### 7.1 Skills to learn, in order (with official docs — not courses)

1. **TypeScript + React fundamentals** — you'll write every component in these.
   React docs: [react.dev/learn](https://react.dev/learn) **[UNVERIFIED — not fetched this pass; canonical primary source]**.
2. **Next.js App Router** (routing, Server Components, API routes, metadata) —
   [nextjs.org/docs](https://nextjs.org/docs/app/guides/mdx) (MDX guide verified; use it as the entry to the broader docs).
3. **MDX authoring + custom components** — [mdxjs.com](https://mdxjs.com/docs/what-is-mdx/) and the
   Next.js MDX guide ([nextjs.org/docs/app/guides/mdx](https://nextjs.org/docs/app/guides/mdx)).
4. **Postgres + pgvector** (schema design, recursive CTEs, vector search) —
   [github.com/pgvector/pgvector](https://github.com/pgvector/pgvector); Postgres docs at postgresql.org/docs **[UNVERIFIED — not fetched this pass]**.
5. **RAG / embeddings** (chunking, retrieval, grounding) — pgvector docs above; Qdrant docs
   ([qdrant.tech/documentation/overview](https://qdrant.tech/documentation/overview/)).
6. **Stripe Billing** (products/prices, Checkout, webhooks, Customer Portal) —
   [docs.stripe.com/billing/subscriptions/build-subscriptions](https://docs.stripe.com/billing/subscriptions/build-subscriptions).
7. **Interactive runtime** — Sandpack ([sandpack.codesandbox.io/docs](https://sandpack.codesandbox.io/docs))
   and KaTeX ([katex.org](https://katex.org/)); a charting lib of choice.
8. **Graph rendering** — Cytoscape.js ([js.cytoscape.org](https://js.cytoscape.org/)) and/or
   react-force-graph ([github.com/vasturiano/react-force-graph](https://github.com/vasturiano/react-force-graph)).

### 7.2 Phased 90-day plan

**Phase 0 — Foundations (week 1–2).**
- Scaffold Next.js (App Router) + Postgres + Tailwind; wire `@next/mdx` + `mdx-components.tsx`
  (verified setup: [nextjs.org/docs/app/guides/mdx](https://nextjs.org/docs/app/guides/mdx)).
- Ship one static MDX lesson page end-to-end (prose + one `<Quiz/>` + KaTeX).

**Phase 1 — MVP content pipeline (week 3–5).**
- Enable pgvector; build ingest → chunk → embed from CustomCrawl markdown.
- Build the **daily-paper pipeline**: `/v2/scrape` (arXiv-via-PDF adapter) → `/v2/extract` structured
  facts → RAG draft → review state → publish as an MDX explainer with citations. Target: 1 explainer/day,
  reviewed by you.

**Phase 2 — One full course track (week 6–9).**
- Model `courses/modules/lessons/progress` in Postgres; build progress + quiz APIs.
- Author **one track** (e.g. "AI inference") with ~10 lessons, each = short video link + notes +
  one interactive (Pattern A/B/C) + a trade-off + a quiz.
- Integrate **Stripe** (monthly/annual/lifetime; INR) with Checkout + Customer Portal + the three
  webhooks ([docs.stripe.com/billing/subscriptions/build-subscriptions](https://docs.stripe.com/billing/subscriptions/build-subscriptions)).

**Phase 3 — Differentiators (week 10–12).**
- Turn on scheduled re-crawl + `changeTracking` → stale-lesson flags (differentiator 1).
- Generate the **Topography** graph from extracted entities/edges; render with Cytoscape.js or
  react-force-graph (section 4).
- Add 2–3 free interactive tools/calculators and a seed startups directory from `/v2/extract`.

**After 90 days:** expand tracks, add more daily-paper reading-order tracks, and (if editors join)
adopt Payload for authoring. Keep the editorial review gate — it is both the quality bar and the
copyright basis (section 2.4).

---

## Verification summary

**Verified against primary sources (fetched this pass):** MDX ([mdxjs.com](https://mdxjs.com/docs/what-is-mdx/)),
Next.js MDX ([nextjs.org](https://nextjs.org/docs/app/guides/mdx)), Sandpack ([codesandbox](https://sandpack.codesandbox.io/docs)),
KaTeX ([katex.org](https://katex.org/)), pgvector ([github](https://github.com/pgvector/pgvector)),
Qdrant ([qdrant.tech](https://qdrant.tech/documentation/overview/)), Stripe subscriptions
([docs.stripe.com](https://docs.stripe.com/billing/subscriptions/build-subscriptions)), US Copyright
Office AI ([copyright.gov/ai](https://www.copyright.gov/ai/) + [guidance PDF](https://www.copyright.gov/ai/ai_policy_guidance.pdf)),
Neo4j ([neo4j.com](https://neo4j.com/docs/getting-started/graph-database/)), Apache AGE ([age.apache.org](https://age.apache.org/)),
Cytoscape.js ([js.cytoscape.org](https://js.cytoscape.org/)), Sigma.js ([sigmajs.org](https://www.sigmajs.org/)),
react-force-graph ([github](https://github.com/vasturiano/react-force-graph)), Payload ([payloadcms.com](https://payloadcms.com/docs/getting-started/what-is-payload)),
Sanity ([sanity.io](https://www.sanity.io/docs/content-lake)), Astro ([docs.astro.build](https://docs.astro.build/en/concepts/why-astro/)),
Markdoc ([markdoc.dev](https://markdoc.dev/)).

**Flagged [UNVERIFIED] (not fetched this pass or source not confirmed):** React docs page content;
Postgres `WITH RECURSIVE` docs; Recharts (subpath 404 — verify at project home), visx, Observable Plot,
D3 specifics; Pyodide, Monaco, CodeMirror; existing course-platform feature limits; fair-use weighing
for corpus ingestion (legally unsettled; Copyright Office Part 3 still pre-publication).

**Note on Qdrant:** the overview page did not state the license or implementation language; it presents
"Open Source" as a deployment option and links a GitHub repo. Treat "open-source, Rust" as widely known
but confirm license/language on the repo before relying on it.

---

*Saved to:* `C:\Users\TejaVenkata\Downloads\customcrawl\docs\RESEARCH-content-platform.md`
