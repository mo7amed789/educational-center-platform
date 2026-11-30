# Room (lab) booking conflicts

A classroom is a physical room: one room hosts at most one lesson per time slot.
Two weekly slots clash when they share a `classroomId` on the same `dayOfWeek` and
their time ranges intersect.

## Rule

`src/scheduleConflicts.ts` is the single source of truth:

- `scheduleTimeToMinutes` parses `3:00 م`, `1:00 ص`, `16:00` and Arabic-Indic digits.
- `slotBounds` makes each slot a half-open range `[startsAt, endsAt)`. A missing,
  unparsable or backwards `endsAt` is lengthened to at least `MIN_SLOT_MINUTES`
  (45), so two lessons that merely both "start at 3:00" still collide instead of
  silently passing a naive equality check.
- `findRoomConflicts` returns one entry per clashing pair, tagged `SAME_START` or
  `OVERLAP`. Slots with no room or no parsable start cannot clash.
- `takeFreeRoom` allocates the next free room for a weekday/time range, which is
  how the demo seed and the repair script avoid double booking.

Back-to-back lessons are explicitly allowed: `3:00–4:30` then `4:30–6:00` in the
same room is not a conflict.

## API

`GET /api/center/schedule/conflicts` (`groups.view`) returns, scoped to the caller
(center, branch, and a teacher's own groups):

```json
{ "checkedSlots": 80, "conflictCount": 0, "conflicts": [], "classrooms": [], "groups": [] }
```

`conflicts[]` carries `dayOfWeek`, `classroomId`, `reason`, and both sides as
`{ scheduleId, groupId, startsAt, endsAt }`, so a caller can name the groups and
rooms involved.

## Timetable UI

The weekly grid (`renderScheduleView` in `center-admin-v2.html`) applies the same
rule client-side: a clashing card gets a red border and a `⚠ تعارض بالقاعة` badge
whose tooltip names the groups sharing the room, the day header adds the number of
clashes, and the view header shows either `⚠ n حصة متعارضة في القاعات` or
`✓ لا يوجد تعارض في القاعات`.

## Data

- `prisma/seed.ts` reserves a free room inside the group's own branch for every
  slot instead of `classrooms[index % 8]`, which used to book one lab for up to
  four groups at the same time (and across branches).
- `npm run db:fix-rooms` (`scripts/fix-room-conflicts.ts`) repairs an existing
  database: the later slot of each clashing pair moves to a free room of the same
  branch, and its lesson occurrences follow the new room. It is idempotent and
  exits non-zero if any conflict survives.

## Tests

`tests/scheduleConflicts.test.ts` covers time parsing, the minimum-length rule,
same-start and overlapping detection, back-to-back acceptance, room/day isolation,
and the endpoint's scoping (a teacher sees only their own group).
