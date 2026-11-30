# Repairing attendance imported from old workbooks

Old Excel/legacy imports stored attendance status as `p`, `a`, `l`, `e`. Since
the import fix, new imports store `PRESENT`, `ABSENT`, `LATE`, `EXCUSED`. Rows
imported earlier keep the short values and are not counted by summaries.

One-time repair (run on the machine that holds `prisma/dev.db`):

1. Stop the server. Copy `prisma/dev.db` somewhere safe.
2. `npm run db:fix-attendance-status` prints how many rows would change. It changes nothing.
3. `npm run db:fix-attendance-status -- --apply` makes the change and prints the result.

Re-running is safe: rows that already use full words are never touched.

## Paid fees and the "collected" total

`collected` in the reports summary is the sum of real payment records. Paid
fees that came from an Excel import have no payment record, so the summary also
returns `unrecordedPaid`: how many paid fees in that month have no payment
record. No payment records are created automatically. A re-imported sheet never
turns an already paid fee back into pending or overdue; the import reports
`keptPaidFees` for those rows.
