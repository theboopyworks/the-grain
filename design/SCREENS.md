# grain - Screens

17 frames, grouped as in the design board (`design-board.html` / the artifact). Each lists
purpose, key components, and states. Sizes are desktop 1280px unless noted; mobile 390px.

## 1. Foundations
| Frame | Purpose |
|---|---|
| **Cover** | Board title / brand statement on the blue dotted hero. |
| **Color & Type** | All color swatches + the Geist type scale. |
| **Components** | Buttons, badges/chips, inputs (incl. focus), cards, code cell. |

## 2. Marketing
| Frame | Purpose | Key components / states |
|---|---|---|
| **Landing / Home** | Acquisition. Hero *races* the two queries live. | Nav, hero (badge, highlight headline, CTAs), LIVE lab card (overlap), proof stat strip. Runnable. |
| **Pricing** | Convert. Free / Pro / Teams. | 3 price cards, Pro featured (blue border + hard shadow + "Most popular"). INR anchor Rs 4,499/yr. |

## 3. App (signed-in)
| Frame | Purpose | Key components / states |
|---|---|---|
| **Course catalog** | Browse tracks. | App shell, track cards with progress + status chips (in-progress / not-started / updated). |
| **Track overview** | One track's modules. | Progress bar, module rows: done (green check), current (blue, Resume), locked. |
| **Lesson** | The core teaching unit. | 3-col: step rail / prose + code cell (real run, O(n^2) result) + sources & "keep current" rail. Runnable. |
| **Live lab - watermarks** | Interactive sim. | Draggable watermark timeline; events in-window (blue) vs dropped/late (grey); live in/dropped counts. |
| **Dashboard** | Returning learner home. | Stat tiles (lessons, projects, streak), Continue card, "Updated for you" feed with NEW chips. |
| **Project - graded** | Auto-grading result. | Hidden-tests list (pass/fail), feedback card, Fix & resubmit. 11/12 passed state shown. |
| **Command palette** | Cmd-K search. | Scrim over blurred app; input + ranked results (Lesson/Lab/Doc/Action) with key hints; selected row. |

## 4. Account & states
| Frame | Purpose | Key components / states |
|---|---|---|
| **Sign up** | Create account. | Split layout: form (GitHub SSO, email focus state, password hint) + blue proof panel with mini live lab. |
| **Checkout** | Payment. | Stripe-style card form (focused field) + order summary; secure chip; Rs 4,499 total. |
| **Empty / 404** | Error/empty. | "This query returned no rows." Big blue 404, two recovery actions. |
| **Mobile - Landing** | 390px. | Collapsed nav, scaled hero + highlight, stacked LIVE lab, no horizontal overflow. |
| **Mobile - Lesson** | 390px. | Single column, full-width code cell + Run, condensed case card. |

## Prototype flows (to wire)
- Landing -> Sign up -> Checkout -> Dashboard
- Dashboard -> Track overview -> Lesson -> (Run) -> Project -> graded result
- Any screen -> Cmd-K palette -> Lesson / Lab / Doc
- Catalog -> Live lab (watermarks)

## Build status
- **Landing + Lesson**: built for real in `prototype/index.html` (DuckDB-WASM runs the SQL live).
- All others: designed in the board; not yet built. Recommended build order: Lesson template (done) ->
  Catalog/Track (shell) -> Dashboard -> one real Live lab -> Auth/Checkout -> graded Project runner.
