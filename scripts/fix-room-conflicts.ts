// Repairs double-booked rooms: whenever two weekly slots share the same lab at
// the same time, the later slot is moved to a free room of the same branch.
// Lesson occurrences that belong to a moved slot follow their new room.
// Safe to re-run: with no conflicts left it changes nothing.

import { prisma } from '../src/prisma.js';
import { findRoomConflicts, slotBounds } from '../src/scheduleConflicts.js';

type Slot = {
  id: string;
  groupId: number;
  dayOfWeek: string;
  startsAt: string;
  endsAt: string | null;
  classroomId: string | null;
  branchId: string;
};

async function main() {
  const schedules = await prisma.schedule.findMany({
    select: {
      id: true,
      groupId: true,
      dayOfWeek: true,
      startsAt: true,
      endsAt: true,
      classroomId: true,
      group: { select: { branchId: true } },
      classroom: { select: { name: true } },
    },
  });
  const slots: Slot[] = schedules.map((row) => ({
    id: row.id,
    groupId: row.groupId,
    dayOfWeek: row.dayOfWeek,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    classroomId: row.classroomId,
    branchId: row.group.branchId,
  }));

  const before = findRoomConflicts(slots);
  const roomName = new Map(schedules.map((row) => [row.id, row.classroom?.name || '—']));
  console.log(`slots=${slots.length} conflicts=${before.length}`);
  if (!before.length) {
    console.log('nothing to repair');
    return;
  }

  const rooms = await prisma.classroom.findMany({ select: { id: true, name: true, branchId: true }, orderBy: { name: 'asc' } });
  const occupancy = new Map<string, Array<{ start: number; end: number; scheduleId: string }>>();
  const moved: Array<{ scheduleId: string; from: string | null; to: string; groupId: number; dayOfWeek: string; startsAt: string }> = [];

  // Deterministic pass: widest days first so a moved slot cannot steal a room
  // from a slot that has not been placed yet.
  for (const slot of slots) {
    const bounds = slotBounds(slot);
    if (!bounds) continue;
    const sameBranch = rooms.filter((room) => room.branchId === slot.branchId);
    const candidates = (sameBranch.length ? sameBranch : rooms).map((room) => room.id);
    const preferred = slot.classroomId && candidates.includes(slot.classroomId) ? slot.classroomId : candidates[0];
    const ordered = [preferred, ...candidates.filter((id) => id !== preferred)];

    let assigned: string | null = null;
    for (const roomId of ordered) {
      const key = `${slot.dayOfWeek}|${roomId}`;
      const booked = occupancy.get(key) || [];
      const clashes = booked.some((other) => bounds.start < other.end && other.start < bounds.end);
      if (clashes) continue;
      booked.push({ start: bounds.start, end: bounds.end, scheduleId: slot.id });
      occupancy.set(key, booked);
      assigned = roomId;
      break;
    }

    if (!assigned) {
      console.warn(`no free room for schedule ${slot.id} (group ${slot.groupId}, ${slot.dayOfWeek} ${slot.startsAt})`);
      continue;
    }
    if (assigned !== slot.classroomId) {
      moved.push({ scheduleId: slot.id, from: slot.classroomId, to: assigned, groupId: slot.groupId, dayOfWeek: slot.dayOfWeek, startsAt: slot.startsAt });
    }
  }

  for (const change of moved) {
    await prisma.$transaction([
      prisma.schedule.update({ where: { id: change.scheduleId }, data: { classroomId: change.to } }),
      prisma.lessonSession.updateMany({ where: { scheduleId: change.scheduleId }, data: { classroomId: change.to } }),
    ]);
  }

  const after = await prisma.schedule.findMany({
    select: { id: true, groupId: true, dayOfWeek: true, startsAt: true, endsAt: true, classroomId: true },
  });
  const remaining = findRoomConflicts(after);
  console.log(`moved=${moved.length}`);
  for (const change of moved) {
    const target = rooms.find((room) => room.id === change.to);
    console.log(`  group #${change.groupId} ${change.dayOfWeek} ${change.startsAt}: ${roomName.get(change.scheduleId)} -> ${target?.name || change.to}`);
  }
  console.log(`conflicts now=${remaining.length}`);
  if (remaining.length) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
