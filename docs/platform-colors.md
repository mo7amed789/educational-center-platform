# Platform colors in both themes

This visual slice replaces the final dark-only styling block with one same-origin theme stylesheet. It changes the light and dark palettes together, without changing permissions, records or workflows.

## Design
- Deep indigo primary (`#4c2fa3` light, `#5b4bc4` action fill in dark) with a teal secondary accent, on warm ivory neutrals in light mode and deep navy-charcoal (`#10131c`) in dark mode. Violet/teal/blue/amber metric accents, tinted cards and table headers, stronger selected navigation, and softer shadows.
- An indigo-to-deep-teal hero; the landing book illustration keeps its original drawing with its lime accents softened to mint. No copied artwork.
- Typography is IBM Plex Sans Arabic first in every font token, embedded in `assets/fonts.css` as data URIs (Arabic + Latin subsets, weights 400/500/600/700, SIL OFL 1.1 in `assets/fonts/OFL.txt`) and served by a fixed same-origin route, so Arabic renders identically offline and on Windows instead of falling back to Segoe UI/Tahoma. No Google Fonts or other external font request remains. Arabic headings and labels use `letter-spacing: normal` so joined letters stay connected; body line-height is 1.7 and small UI text was raised to a comfortable reading size.
- Green still means present/success; red means absent/error; amber means late/warning; blue means excused/information. Teacher attendance summary cards use their actual named status, not their position.
- KPI colors now use theme-aware tokens. Text and number contrast is checked against both neutral and tinted backgrounds.
- Visible keyboard focus, hover states, reduced-motion support and forced-color borders. Existing RTL layout, breakpoints and saved theme choice are preserved.
- The dashboard currently uses metrics and tables, not a real chart component. This change does not add fake charts or data.

## Implementation
`assets/platform-theme.css` loads after the base layout styles. A fixed GET route serves this file as CSS before authentication, including on the login page. `assets/fonts.css` and the eight font files are served the same way from a fixed file list. No arbitrary asset path or file lookup endpoint was introduced.

The old dark-theme test file now checks both final theme palettes, CSS delivery, filled controls, semantic labels, metric text and accessibility hooks. The old light-unchanged constraint no longer applies to this slice.

## Checks
- Build and 526 tests passed locally.
- Before/after screenshots: real login, owner dashboard and teacher attendance page in both themes, using a fresh disposable seeded database.
- Both themes checked at 1440px desktop and 390px mobile. No page errors, unexpected HTTP errors or horizontal overflow.
- Computed solid-surface text checks on the captured pages were at least 5.05:1. These are targeted checks, not a claim of full WCAG conformance. Gradient endpoint colors and button fills are checked separately in tests.
- Theme toggle and persistence, visible 3px keyboard focus, and reduced-motion behavior checked in a real browser.
- Existing unauthenticated auth checks and teacher finance API denials remain expected, not visual errors.

No database schema, dependency or business-logic change. The only attendance markup change is a named data attribute for status-aware styling.
