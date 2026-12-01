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
- Activity log view (سجل النشاط) for owner and center admins: newest-first audit records with the actor's name and role, Arabic action labels, the affected record, and a metadata summary. Filters by center-local date range and action group, 50-row paging, and a read-only API that now returns the real total, the page it served and the actor. See activity-log.md.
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

The bundle was based on main commit c219c38 and is now in main: pull request #41 merged as e5277ea after both CI checks passed. A normal git pull on main gets all of it. No schema change is included, so no db:push is needed.

## Merged after this bundle

Each of these is in main and needs no schema change, so one git pull gets them all.

- #42: the activity log (سجل النشاط) itself, with Arabic action labels, date and action filters and 50-row paging.
- #43: quick ranges (اليوم، آخر 7 أيام، آخر 30 يوماً) and a recent-activity panel on the dashboard.
- #44: one record's history from the pupil card, with an entity/entityId filter on the log API and a chip back to the whole log.
- #45: fix for the pupil card's history button, which never ran because of how its handler was built.
- #46: the same record history one click from any log row, with Arabic record names.
- #47: staff-entered text (teacher names, grades, times, rooms) is escaped before it reaches the page.

If you apply a saved patch instead, use a clean checkout of that base, run git apply --check before git apply, then install existing dependencies and run npm run build, npm test and node --test tests/daily-ux.node.cjs. Do not apply it to a folder with uncommitted edits, reset a database, or run schema commands against a real database as part of patch application.
