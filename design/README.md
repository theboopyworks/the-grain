# grain — Design

Design system, screens, and prototypes for **grain**: a runnable, graded, always-current
data-engineering learning platform built on CustomCrawl ingestion. Visual language is the
**internals.build-inspired** system (electric blue, Geist, hard offset shadows).

## What's here

| File | What it is |
|---|---|
| `DESIGN-SYSTEM.md` | Source of truth — tokens (color, type, spacing, radius, shadow), components, motion, accessibility rules. |
| `SCREENS.md` | Screen inventory — all 17 frames, their purpose, states, and prototype flows. |
| `tokens.css` | Copy-paste CSS custom properties for the build (same values as DESIGN-SYSTEM.md). |
| `design-board.html` | The full **Figma-style board** (all screens as frames), locked locally from the artifact. |
| `prototype/index.html` | The **live prototype** — real DuckDB-WASM runs the SQL in-browser. |

## Viewing it locally

```sh
npm run design          # http://localhost:8099
PORT=8100 npm run design # if 8099 is taken
```

- Prototype → `/prototype/` (needs internet: duckdb-wasm and the Geist fonts load from jsDelivr)
- Design board → `/design-board.html`

Use `npm run design`, not `python -m http.server` — a bare `python` on this machine
installs CPython into the checkout.

## Published artifacts

- **Live prototype:** https://claude.ai/artifact/5X8Z6MMGiW7uipciVudNuy
- **Design board (all screens):** https://claude.ai/artifact/3HdxSurCjdUk6M1fPqfvTi

> Owner-private until shared from the artifact's **Share** menu on claude.ai.

## Getting it into Figma

No native `.fig` export exists here. To convert the board to editable Figma layers, use the free
**html.to.design** Figma plugin and paste the board artifact URL (or import `design-board.html`).

## Principles

1. **Read on paper, run on the machine** - prose is light; anything executable is a dark panel or a race.
2. **Proof over promise** - the hero *runs* the comparison; numbers are measured live, never asserted.
3. **Cited & current** - every claim links to a primary doc; CustomCrawl re-crawls to flag drift.
4. **One accent, earned** - electric blue carries brand/CTA/active; hot-orange and green are *semantic only*.
