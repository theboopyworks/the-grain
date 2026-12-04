# grain - Design System

> Source of truth. Visual language: internals.build-inspired - electric blue, Geist,
> hard offset shadows, dotted grid, uppercase mono micro-labels, numbered blue badges.
> All tokens verified against the shipped prototype (`prototype/index.html`).

## 1. Brand idea

**"Read on paper, run on the machine."** Lesson prose sits on white; anything you can
*execute* (the hero race, code cells, labs) is a dark panel or a live bar chart. The split
is the product. Proof over promise: the hero measures the query difference live, in-browser.

## 2. Color tokens

| Token | Hex | Use |
|---|---|---|
| `--blue` | `#0562EF` | Brand, primary CTA, active, links, progress. The one accent. |
| `--blue-deep` | `#021A4A` | Hard-shadow color on blue surfaces, deep fills. |
| `--blue-mid` | `#0A49C9` | Hover/pressed blue, text-on-pale. |
| `--pale` | `#EEF4FE` | Tinted panels, chips, selected rows. |
| `--pale-2` | `#E3ECFB` | Pale borders. |
| `--ink` | `#05070D` | Primary text, dark code panels, hard shadow. |
| `--mute` | `#54657C` | Secondary text (>= 4.5:1 on white). |
| `--mute-2` | `#687890` | Tertiary/meta text (>= 4.5:1 on white). |
| `--paper` | `#FFFFFF` | Page background. |
| `--off` | `#FAFBFD` | Section/well background. |
| `--line` | `#E3E9F2` | Hairlines, card borders. |
| `--line-2` | `#CED9EA` | Input borders, stronger dividers. |
| `--dim` | `#F4F8FF` | Near-white text/fills on blue. |
| `--hot` / `--hot-ink` | `#FF5A3C` / `#E0481F` | **Semantic only** - slow/cost/error. Striped fills, "avoid". |
| `--green` | `#17946B` | **Semantic only** - pass/verified/current. |

**Accent discipline:** blue is the only brand accent. Hot-orange and green are reserved for
*meaning* (slow vs fast, fail vs pass), never decoration. No second decorative hue.

### Contrast (WCAG AA)
- Body text `--ink` on white: ~17:1. Secondary `--mute`: ~5.3:1. Meta `--mute-2`: ~4.6:1. All pass 4.5:1.
- On blue `#0562EF`: `--dim`/white text passes; body copy uses >= rgba(244,248,255,.86).
- Dark code panel `--ink`: code `#DCE6F5` ~13:1, muted `#7F8EA6` ~6:1.

## 3. Typography

- **Display / UI:** Geist (variable). Headlines 500-600 weight, tight negative tracking.
- **Mono / labels / code:** Geist Mono (variable). Micro-labels are UPPERCASE, letter-spacing ~.08em.
- Load via `@fontsource-variable/geist` + `@fontsource-variable/geist-mono` (CSP-allowed on jsDelivr).

### Type scale
| Role | Size / weight / tracking |
|---|---|
| Hero display | 72-78px / 560 / -3px |
| Page title (H1) | 30px / 600 / -.6px |
| Section head (H2) | 30px / 600 / -1px |
| Lesson step (H3) | 29px / 600 / -.7px |
| Card title (H4) | 17-21px / 600 / -.3px |
| Body | 16px / 400 / 1.5 line-height, <= 66ch measure |
| Lede | 18px / 400 |
| Micro-label / code | 11-13px mono, UPPERCASE for labels |

**Heading order is enforced:** H1 (hero/page) -> H2 (section heads) -> H3 (lesson steps) -> H4 (cards). Never skip levels.

## 4. Spacing, radius, shadow

- **Spacing scale:** 4 / 8 / 12 / 16 / 20 / 24 / 32 / 40 / 48 / 64 / 72 px.
- **Radius:** inputs/buttons 7-8px (`--r`), cards 12px, panels 14-16px, pills 999px.
- **Shadows (signature):** hard *offset* shadows, no blur.
  - `--hard: 5px 5px 0 var(--ink)` (cards, code cells)
  - `--hard-blue: 5px 5px 0 var(--blue-deep)` (white buttons/chips on blue)
  - Depth comes from hairlines + hard shadows, not soft blur.
- Max content width: 1200px marketing, 1280px app.

## 5. Components

- **Buttons:** `blue` (primary), `dark`, `white` (on-blue, hard-blue shadow), `ghost` (hairline). Mono UPPERCASE label, 7-8px radius, min tap target ~40px.
- **Chips/badges:** pill, mono uppercase; variants `b` (blue/current), `h` (hot/you're here), `g` (green/graded), neutral. `badge` = pill with filled count token (e.g. "NEW").
- **Inputs:** 1px `--line-2` border, 9px radius; focus = blue border + 3px rgba(5,98,239,.15) ring. Visible label above, helper/error below the field.
- **Cards:** 1px `--line`, 12px radius, white; hover lifts with `--hard` + translate(-2px,-2px).
- **Code cell:** dark `--ink` panel, mono, `--hard` shadow; top bar with filename + blue Run; result bar shows real ms + row work; green = fast, hot = slow.
- **Race lanes:** hot striped fill (self-join) vs solid blue (window); bar width proportional to measured ms; big ratio readout.
- **Nav:** white, hairline bottom, pixel-grid logo, mono "Search / Cmd-K" chip, blue Sign in.
- **App shell:** left sidebar (grouped nav, active = blue), top app bar (search, streak, avatar), content.
- **Dotted grid:** `radial-gradient(circle, rgba(244,248,255,.2) 1px, transparent 1.5px)` at 22px on blue surfaces.

## 6. Motion

- One orchestrated moment per view (e.g. the lab card rises in on load); not per-section fade-ups.
- Motion that answers an action (Run, reveal) is welcome. Easing `cubic-bezier(.2,.8,.2,1)`.
- **Respect `prefers-reduced-motion`:** disable rise-in, pulses, and bar transitions.

## 7. Accessibility (must-have)

- Visible `:focus-visible` ring (2px blue, 3px offset) on every interactive control; light variant on blue/dark panels; `focus-within` ring on code cells.
- Semantic landmarks: `header`/`nav[aria-label]`/`main#main`/`footer`. Skip-to-content link.
- `role="status" aria-live="polite"` on the engine/status pill; `aria-label` on icon-ish buttons and editable code fields; `aria-hidden` on decorative marks.
- `scroll-padding-top` so the sticky nav never hides a focused anchor target (WCAG 2.2 focus-not-obscured).
- No horizontal overflow at 390px; nav collapses, grids stack, hero scales.
