# Chief Brand Guidelines

## Brand idea

**Chief is the sharp local operator.** It is a private, direct coding agent that stays on your machine, reads the project, makes precise changes, and proves its work. The identity should feel engineered rather than decorative: angular, high-contrast, monochrome, and quietly confident.

## The mark

The Chief mark is a bot head with zero curves:

- an octagonal/chamfered head silhouette with sharp 45° corners
- square negative-space eyes and a rectangular mouth
- a square antenna stem topped by a **Signal Green** status light

It reads as a terminal operator badge at small sizes and as a friendly-but-serious local bot at large sizes. The hard edges are intentional: no rounded corners, capsules, gradients, outlines, or soft shadows.

### Files

| File | Purpose |
| --- | --- |
| `chief-mark.svg` | Primary mark for dark surfaces |
| `chief-mark-light.svg` | Mark for light surfaces |
| `chief-mark-mono.svg` | Single-color mark for stamps, embeds, and restricted color |
| `chief-logo.svg` | Horizontal lockup for dark surfaces |
| `chief-logo-light.svg` | Horizontal lockup for light surfaces |
| `chief-favicon.svg` | Square app/favicon asset (`public/chief-favicon.svg` is the runtime copy) |
| `index.html` | Visual brand sheet preview |

## Construction

The mark is drawn on a **64 × 64** grid.

- Head envelope: 48 × 44, chamfered 10 units on each corner
- Eyes: two 8 × 8 squares, 6-unit gap
- Mouth: 16 × 4 rectangle
- Antenna: 4 × 6 stem with a 10 × 4 signal cap
- All geometry uses straight edges and integer coordinates

Do not redraw, trace, or re-proportion the mark. Use the SVG files as the source of truth.

## Clear space

Keep clear space around the mark equal to **one quarter of its height** (about 16 units on the 64-unit grid). For the horizontal lockup, keep the same clear space around the full lockup and never place text closer than 10 units to the mark.

## Minimum sizes

- Mark: **16 px** minimum (favicon); **24 px** preferred in UI
- Horizontal lockup: **128 px** minimum width
- Below 16 px, do not use the lockup; use the square favicon or mark only

## Color

Chief is primarily monochrome. Green is a signal, not a background.

| Token | Hex | Use |
| --- | --- | --- |
| Chief Black | `#0B0B0B` | Sidebar, favicon tile, deepest surfaces |
| Chief Surface | `#141414` | App background |
| Chief Panel | `#1B1B1B` | Cards, panels, elevated surfaces |
| Chief Ink | `#F2F2F2` | Primary text, primary mark on dark |
| Chief Muted | `#8A8A8A` | Secondary text, metadata |
| Chief Line | `#2E2E2E` | Borders, dividers |
| Signal Green | `#4ADE80` | Antenna cap on dark surfaces, live/active status |
| Signal Green Ink | `#16A34A` | Antenna cap on light surfaces |
| Chief Error | `#E06C75` | Errors, destructive states |

Suggested balance: **90% neutrals, 9% ink/text, 1% Signal Green**. Do not flood large areas with green or introduce extra accent colors for the logo.

## Typography

- UI and wordmark: **Inter**
- Wordmark: lowercase `chief`, weight **600**, tight tracking (`-0.03em`)
- Code and technical labels: system monospace stack
- Never set the wordmark in all caps, a serif, a script, or a novelty font

The mark can stand alone. When paired with the wordmark, keep the mark left of the text and vertically centered.

## Logo variants and usage

### Dark surfaces (default)
Use `chief-logo.svg` or `chief-mark.svg` on Chief Black / Chief Surface. Keep the antenna cap Signal Green `#4ADE80`.

### Light surfaces
Use `chief-logo-light.svg` or `chief-mark-light.svg`. Use Signal Green Ink `#16A34A` for contrast.

### Single color
Use `chief-mark-mono.svg` (or recolor the head with `currentColor`) when color reproduction is limited. The antenna cap may become the same color as the head; do not replace it with a different color.

### Do not
- Do not round the corners or add pill shapes
- Do not rotate, skew, outline, emboss, or add drop shadows
- Do not stretch or squash the mark
- Do not change the eyes to circles, ovals, or glow effects
- Do not use gradients, bevels, or neon glows on the mark
- Do not place the mark on busy photography or low-contrast backgrounds
- Do not recreate the bot with an emoji or icon-library glyph
- Do not add a mouth expression or change the antenna geometry

## Voice

Chief speaks like a competent teammate at the keyboard:

- Direct and concise
- Technical and exact
- Honest about verification and limits
- Local-first and privacy-minded
- No hype, no filler, no anthropomorphic fluff

Examples:

- “Ran `npm test`: 47 passed. `go build ./...` passed.”
- “Blocked: `write_file` permission was denied.”
- “Found `proxy/server.py`. Reading it now.”

## UI application

- Sidebar header: 24 px mark + lowercase `chief` wordmark
- Favicon: `chief-favicon.svg` on a sharp square Chief Black tile
- Keep the mark square and aligned; do not put it inside a rounded avatar badge
- Motion, when used at all, should be a brief signal-light blink or status pulse — never a bounce or spin
