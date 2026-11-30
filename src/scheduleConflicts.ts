// Room (lab) booking rules.
// Two labs may never host two lessons in the same room at the same time, so any
// pair of weekly slots that share a classroom and whose time ranges intersect is
// a conflict. Slots are treated as half-open ranges [startsAt, endsAt); a missing
// or non-positive end time is normalised to a minimum lesson length so identical
// start times still collide instead of silently passing the check.

export type ScheduleSlot = {
  id?: string;
  groupId: number;
  dayOfWeek: string;
  startsAt: string;
  endsAt?: string | null;
  classroomId?: string | null;
};

export type RoomConflict = {
  dayOfWeek: string;
  classroomId: string;
  reason: 'SAME_START' | 'OVERLAP';
  first: { scheduleId: string; groupId: number; startsAt: string; endsAt: string | null };
  second: { scheduleId: string; groupId: number; startsAt: string; endsAt: string | null };
};

export const MIN_SLOT_MINUTES = 45;

const ARABIC_INDIC = /[\u0660-\u0669]/g;

/**
 * Parses a timetable label into minutes from midnight.
 * Accepts "3:00 م", "1:00 ص", "03:00PM", "16:00" and Arabic-Indic digits.
 * Returns null when the label carries no usable number.
 */
export function scheduleTimeToMinutes(value: string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const text = String(value)
    .replace(ARABIC_INDIC, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .trim();
  const match = text.match(/(\d{1,2})(?:\s*[:.]\s*(\d{1,2}))?/);
  if (!match) return null;
  let hours = Number.parseInt(match[1], 10);
  const minutes = match[2] ? Number.parseInt(match[2], 10) : 0;
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;
  const pm = text.includes('م') || /\bpm\b/i.test(text);
  const am = text.includes('ص') || /\bam\b/i.test(text);
  if (pm && !am && hours < 12) hours += 12;
  if (am && hours === 12) hours = 0;
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

export function slotBounds(slot: Pick<ScheduleSlot, 'startsAt' | 'endsAt'>): { start: number; end: number } | null {
  const start = scheduleTimeToMinutes(slot.startsAt);
  if (start === null) return null;
  const parsedEnd = scheduleTimeToMinutes(slot.endsAt ?? null);
  const end = parsedEnd !== null && parsedEnd > start ? parsedEnd : start + MIN_SLOT_MINUTES;
  return { start, end };
}

function sameStart(a: string, b: string): boolean {
  return scheduleTimeToMinutes(a) !== null && scheduleTimeToMinutes(a) === scheduleTimeToMinutes(b);
}

/**
 * Lists every pair of slots that claim the same room on the same weekday while
 * their time ranges intersect. Slots without a room or without a parsable start
 * time cannot clash and are skipped.
 */
export function findRoomConflicts(slots: ScheduleSlot[]): RoomConflict[] {
  const byRoom = new Map<string, ScheduleSlot[]>();
  for (const slot of slots) {
    if (!slot.classroomId) continue;
    if (slotBounds(slot) === null) continue;
    const key = `${String(slot.dayOfWeek || '').trim()}|${slot.classroomId}`;
    const bucket = byRoom.get(key);
    if (bucket) bucket.push(slot);
    else byRoom.set(key, [slot]);
  }

  const conflicts: RoomConflict[] = [];
  for (const bucket of byRoom.values()) {
    for (let i = 0; i < bucket.length; i += 1) {
      for (let j = i + 1; j < bucket.length; j += 1) {
        const first = bucket[i];
        const second = bucket[j];
        const a = slotBounds(first)!;
        const b = slotBounds(second)!;
        const intersects = a.start < b.end && b.start < a.end;
        if (!intersects) continue;
        conflicts.push({
          dayOfWeek: first.dayOfWeek,
          classroomId: String(first.classroomId),
          reason: sameStart(first.startsAt, second.startsAt) ? 'SAME_START' : 'OVERLAP',
          first: { scheduleId: first.id || '', groupId: first.groupId, startsAt: first.startsAt, endsAt: first.endsAt ?? null },
          second: { scheduleId: second.id || '', groupId: second.groupId, startsAt: second.startsAt, endsAt: second.endsAt ?? null },
        });
      }
    }
  }
  return conflicts;
}

/**
 * Picks a room that is still free for the given weekday and time range.
 * `taken` is the working occupancy map of the caller and is updated in place,
 * so a caller can allocate slot after slot without re-scanning every time.
 */
export function takeFreeRoom(input: {
  dayOfWeek: string;
  startsAt: string;
  endsAt?: string | null;
  roomIds: string[];
  taken: Map<string, GeneratedSlot[]>;
  preferredRoomIds?: string[];
}): string | null {
  const { dayOfWeek, roomIds, taken } = input;
  const candidate = { dayOfWeek, startsAt: input.startsAt, endsAt: input.endsAt ?? null };
  const bounds = slotBounds(candidate);
  if (!bounds) return null;
  const ordered = input.preferredRoomIds?.length
    ? [...input.preferredRoomIds.filter((id) => roomIds.includes(id)), ...roomIds.filter((id) => !input.preferredRoomIds!.includes(id))]
    : roomIds;
  for (const roomId of ordered) {
    const key = `${String(dayOfWeek).trim()}|${roomId}`;
    const bucket = taken.get(key) || [];
    const clashes = bucket.some((slot) => {
      const other = slotBounds(slot);
      return other !== null && bounds.start < other.end && other.start < bounds.end;
    });
    if (clashes) continue;
    bucket.push({ dayOfWeek, startsAt: input.startsAt, endsAt: input.endsAt ?? null, roomId });
    taken.set(key, bucket);
    return roomId;
  }
  return null;
}

export type GeneratedSlot = { dayOfWeek: string; startsAt: string; endsAt: string | null; roomId: string };
