# Activity log (سجل النشاط)

An owner/admin view of the audit records the server already writes for every
change. It answers "who did this, when, and to which record" without touching
any data.

## Who sees it

- Menu entry `سجل النشاط` for `SUPER_ADMIN`, `CENTER_OWNER` and `CENTER_ADMIN`.
- The endpoint requires the `audit.view` permission and a center session.
  `BRANCH_ADMIN` holds `audit.view` but the log is center-wide, so the branch
  route gate keeps returning 403 for it and the tab is not offered.
- Every other role sees no tab and receives 403 from `/api/center/audit-logs`.

## What it shows

- Newest first: time, actor name and role, a plain Arabic label for the action,
  the record type and id, and a short summary of the stored metadata. Known
  metadata keys and values are shown in Arabic (`المبلغ: 300 · طريقة الدفع: نقدي`);
  an unknown key keeps its own name so nothing is guessed.
- Action labels cover the actions the server currently writes (`auth.*`,
  `students.*`, `teachers.*`, `groups.*`, `classrooms.create`, `sessions.update`,
  `attendance.*`, `subscription.record`, `finance.*`, `exams.*`, `grades.record`,
  `excel.*`, `legacy.import`). An unknown action falls back to its raw name with
  dots replaced by spaces, so nothing is hidden or invented.
- A deleted user still shows the record as `مستخدم محذوف`; a record without a
  user shows `النظام`.
- Metadata is parsed only when it is a JSON object. Nested values and empty
  values are skipped rather than printed as `[object Object]`. Bad JSON shows an
  empty details cell instead of an error.

## One record's history

From a pupil's detail card, "سجل التغييرات على هذا الطالب" opens the log narrowed
to that record (`entity=Student&entityId=<id>`). The page shows a chip naming the
pupil and a button back to the whole log. The record filter survives date and
action filters, and clearing returns to everything.

Every row that names a record shows that record as a button (`طالب #1042`,
`دفعة #8817`), so the same history is one click from the log itself, not only
from the pupil card. Rows with no record stay plain text.

## Filters and paging

- `من تاريخ` / `إلى تاريخ` and an action group (prefix such as `students.`).
- Dates are calendar days in the center's time zone (`CENTER_TIME_ZONE`,
  default `Africa/Cairo`), not UTC. A record at 01:30 Cairo on 1 December
  belongs to 1 December even though it is 30 November in UTC.
- 50 rows per page, previous/next, and the page the server actually returned is
  the page the client shows, so an out-of-range page falls back to the last one.
- A reversed or impossible range is refused with `INVALID_DATE_RANGE` instead of
  silently returning nothing.
- The list is read-only. There is no delete, edit or export, so the log cannot
  be rewritten from the browser.

## API

`GET /api/center/audit-logs?page=1&pageSize=50&action=students.&from=2026-12-01&to=2026-12-01`

Returns `{ items, total, page, pageSize, lastPage }`. `items[]` carries
`id, action, entity, entityId, metadata, createdAt, userId, user { name, role }`.
`pageSize` is capped at 200 and `limit` still works for older callers.

## Limits

- The log keeps whatever the server already records. It is not a full change
  history: it stores the action, the affected record id and the metadata the
  route chose to write, not before/after values.
- Retention follows the audit table. Nothing here adds pruning, archiving or
  off-device storage.
