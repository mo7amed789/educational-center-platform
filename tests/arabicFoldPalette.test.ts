import {readFileSync} from 'node:fs';
import {describe,expect,it} from 'vitest';
const html=readFileSync('center-admin-v2.html','utf8');
const server=readFileSync('src/server.ts','utf8');
const block=html.slice(html.indexOf('/* ARABIC FOLD */'),html.indexOf('/* ARABIC FOLD END */'));
const fold=new Function(block+';return arabicFold;')() as (value:unknown)=>string;

describe('Arabic folding for quick search',()=>{
 it('matches a page title typed with a hamza against one written without it',()=>{
   expect(fold('الإشتراكات')).toBe(fold('الاشتراكات'));
   expect(fold('أحمد')).toBe(fold('احمد'));
 });
 it('folds alef maqsura, ta marbuta and diacritics',()=>{
   expect(fold('مصطفى')).toBe(fold('مصطفي'));
   expect(fold('فاطمة')).toBe(fold('فاطمه'));
   expect(fold('مُحَمَّد')).toBe('محمد');
   expect(fold('محـــمد')).toBe('محمد');
 });
 it('folds Arabic-Indic digits so a student code can be typed either way',()=>{
   expect(fold('١٢٣٤')).toBe('1234');
   expect(fold('۱۲۳۴')).toBe('1234');
 });
 it('is used by the quick search for both the query and the page titles',()=>{
   expect(html).toContain('var query = value.trim(), q = arabicFold(query)');
   expect(html).toContain('arabicFold(tab.title).includes(q)');
 });
});

describe('user-visible dates follow the center time zone',()=>{
 it('names the Excel export with the Cairo date, not the UTC date',()=>{
   const line=server.slice(server.indexOf("app.get('/api/export/excel'"), server.indexOf("app.get('/api/students'"));
   expect(line).toContain('center-export-${centerDate()}.xlsx');
   expect(line).not.toContain('toISOString().slice(0, 10)}.xlsx');
 });
 it('does not fall back to a UTC clock in the activity log time',()=>{
   const fn=html.slice(html.indexOf('function activityTime(value)'), html.indexOf('/* Known metadata keys'));
   expect(fn).not.toContain('toISOString()');
   expect(fn).toContain('date.getHours()');
 });
});
