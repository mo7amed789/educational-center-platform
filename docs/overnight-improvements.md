# Local improvement bundle, December 1, 2026

## Implemented, not deployed

- Search, month/group/status filters, stable 50-row paging and total in billing. Stored and date-derived overdue fees are included.
- Mobile billing cards, net fee after discount, clear empty state, request-lifetime guards and retry.
- Monthly collection dashboard: actual recorded payments, partial-fee count and overdue count with filtered billing links. No invented outstanding-balance total.
- Parent and student absence/late panel from their existing authorized report. Latest six explicit records plus totals for selected month up to selected date. Refresh on opening or manual refresh. No inferred absence, persistent notification or external message.
- Verified SQLite snapshots and restore, with a real disposable WAL-mode restore test and corrupt-backup refusal.
- Opt-in local daily snapshots through the managed launcher. Disabled by default, independent of automatic updates. Runs only while launcher is running. Backups stay local and are retained. See automatic-updates.md.
- Payment form: new payment amount starts blank, pending duplicate-click guard, current selected pupil labels, server-confirmed receipt identity, audit note/reference retention. No claim of server-side idempotency.
- Receipt-only printing, verified as a one-page PDF from a local preview. Browser Print can save as PDF where supported.
- Owner-only first-run guidance for a center with zero pupils. Does not create sample data or change account settings.
- Test tooling updated to Vitest 5.1.2 after full audit found development-only critical advisories. Full npm audit is clean after upgrade. Running tests now requires Node 22.12+ (supported 22.x, 24.x or 26+), matching the Node 22 CI line; the deployed application runtime was not upgraded by this change. Explicit test include patterns prevent compiled dist tests from running twice.
- Finance inputs now reject impossible months/due dates and discounts larger than the fee before writing. Daily browser workflow regression checks are included in CI.
- Read-only recorded-payment history per pupil/group with paging. Clearly states rows are monthly aggregates, not individual historical receipts. Does not invent transaction dates or offer reprinting from incomplete history.
- Removed 1000-fee preload from each dashboard refresh.
- Clear failure feedback in the browser: a wrong email or password, an ended session and a refused permission now read as Arabic sentences instead of raw server codes. When the local app is stopped or cannot be reached, one banner appears over the login page and the app with a retry button, and clears itself as soon as a request reaches the server again. Nine regression tests cover the message map, the connection banner and the layout offset.

## Decisions and larger work still open

- Refund and expense rules, storage and UI. No new refund operation is implemented or executed.
- Per-session attendance needs a schema decision and migration plan. Current records remain per group/day; the report states this limitation.
- Persistent attendance notifications and their read/unread state need a storage decision. WhatsApp/SMS costs and consent need approval.
- Payment import from Excel needs validation, duplicate handling and historical reconciliation decisions.
- Overpayment, zero-due and imported-paid correction policy remains unchanged. Review recorded payments before retrying after a network failure.
- Daily snapshots are not off-device disaster recovery. Native Windows restore and printer validation remains necessary.

## Safety and delivery

No real database, deployment, financial operation or account setting was changed during development. All database tests use disposable fixtures. UI screenshots use local demo fixtures or explicitly labeled previews.

The bundle is based on main commit c219c38. GitHub publication is blocked by the available write route. These changes are not in main and a normal git pull will not retrieve them until reviewed publication and CI complete.

Apply the cumulative patch to a clean checkout of that base using git apply --check before git apply, then install existing dependencies and run npm run build, npm test and node --test tests/daily-ux.node.cjs. Do not apply it to a folder with uncommitted edits, reset a database, or run schema commands against a real database as part of patch application. No schema change is included.
