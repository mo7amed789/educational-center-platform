import {readFileSync} from 'node:fs';
import {describe,expect,it} from 'vitest';
import {calendarDate,isCalendarDay} from '../src/dateInput.js';

const ok=(value:string)=>calendarDate.safeParse(value).success;
const server=readFileSync('src/server.ts','utf8');
const attendance=server.slice(server.indexOf("app.post('/api/center/attendance'"), server.indexOf("app.get('/api/center/subscriptions'"));
const attendanceRead=server.slice(server.indexOf("app.get('/api/center/attendance'"), server.indexOf("app.post('/api/center/attendance'"));

describe('calendar day input',()=>{
 it('accepts real days, including a leap day',()=>{
   for (const value of ['2026-12-01','2026-02-28','2024-02-29','1999-01-01']) expect(ok(value)).toBe(true);
 });
 it('rejects a day that does not exist instead of only checking the shape',()=>{
   for (const value of ['2026-02-31','2026-04-31','2026-13-01','2026-00-10','2025-02-29','1800-01-01','2026-1-1','01-12-2026','']) expect(ok(value)).toBe(false);
 });
 it('reports the reason through the shared helper',()=>{
   expect(isCalendarDay('2026-02-31')).toBe(false);
   expect(isCalendarDay('2026-02-28')).toBe(true);
 });
});

describe('attendance and schedule endpoints validate the day, not just the pattern',()=>{
 it('uses the shared calendar date on the attendance write',()=>{
   expect(attendance).toContain('date: calendarDate');
   expect(attendance).not.toContain('/^\\d{4}-\\d{2}-\\d{2}$/');
 });
 it('uses the shared calendar date on the attendance read',()=>{
   expect(attendanceRead).toContain('date: calendarDate.optional()');
 });
 it('keeps one validator across sessions, audit log and exams',()=>{
   for (const file of ['src/server.ts','src/monthlyReports.ts','src/exams.ts','src/selectedAttendance.ts']) {
     const text=readFileSync(file,'utf8');
     expect(text).toContain("from './dateInput.js'");
     expect(text).not.toMatch(/toISOString\(\)\.slice\(0, 10\) === value/);
   }
 });
});
