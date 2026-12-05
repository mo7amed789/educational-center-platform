import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
const html=readFileSync('center-admin-v2.html','utf8');
function render(records:any[],date='2026-11-22') {
 const ctx:any={safeText:(s:string)=>s.replace(/[<>]/g,''),attendanceStatusBadge:(_:string,label:string)=>label};vm.createContext(ctx);
 vm.runInContext(html.slice(html.indexOf('var ARABIC_MONTH_NAMES'),html.indexOf('function arabicNumber')),ctx);
 vm.runInContext(html.slice(html.indexOf('function learnerAttendanceAlertsHtml'),html.indexOf('function learningTodayHtml')),ctx);
 return ctx.learnerAttendanceAlertsHtml({month:'2026-11',date,report:{attendance:{records}}});
}
const row=(status:string,date='2026-11-21',subject='رياضيات')=>({status,date,subject,group:'مجموعة 1',groupId:1});
describe('attendance alerts from authorized report records only',()=>{
 it('shows only explicit absence and late records up to selected date',()=>{const result=render([row('ABSENT'),row('LATE'),row('PRESENT'),row('EXCUSED'),row('UNKNOWN'),row('ABSENT','2026-11-23','Future private')]);expect(result).toContain('1 غياب مسجل');expect(result).toContain('1 تأخير');expect(result).not.toContain('Future private');});
 it('does not infer absences from an empty report',()=>{expect(render([])).toContain('لا يوجد غياب أو تأخير مسجل');expect(render([])).toContain('عدم التسجيل لا يعني الغياب');});
 it('limits visible alerts to six, newest first and gives the real total',()=>{const result=render(Array.from({length:9},(_,i)=>row('LATE','2026-11-'+String(i+10),'Subject'+i)));expect(result).toContain('أحدث 6 تنبيهات من 9');expect(result).not.toContain('Subject0');expect(result.indexOf('Subject8')).toBeLessThan(result.indexOf('Subject7'));});
 it('escapes labels and says the data is refreshed on opening, not sent externally',()=>{const result=render([row('LATE','2026-11-21','<script>')]);expect(result).not.toContain('<script>');expect(result).toContain('ليست رسائل WhatsApp أو SMS');});
});
