import {describe,expect,it} from 'vitest';
import {arabicSearchVariants,studentSearchWhere} from '../src/studentSearch.js';

const names=(where:any)=>((where.OR||[]) as any[]).flatMap((row)=>row.name?[row.name.contains]:[]);

describe('Arabic-aware student search',()=>{
 it('finds a name written with a hamza when staff type it without one',()=>{
   expect(names(studentSearchWhere('احمد'))).toEqual(expect.arrayContaining(['أحمد','إحمد','آحمد']));
   expect(names(studentSearchWhere('أحمد'))).toEqual(expect.arrayContaining(['احمد']));
 });
 it('treats alef maqsura and ya as the same letter',()=>{
   expect(names(studentSearchWhere('علي'))).toEqual(expect.arrayContaining(['على']));
   expect(names(studentSearchWhere('مصطفي'))).toEqual(expect.arrayContaining(['مصطفى']));
 });
 it('treats ta marbuta and ha as the same letter',()=>{
   expect(names(studentSearchWhere('فاطمه'))).toEqual(expect.arrayContaining(['فاطمة']));
 });
 it('drops diacritics and tatweel before matching',()=>{
   expect(arabicSearchVariants('أَحْمَد')).toEqual(expect.arrayContaining(['أحمد','احمد']));
   expect(arabicSearchVariants('محـــمد')).toContain('محمد');
 });
 it('keeps the typed term itself in the query',()=>{
   expect(names(studentSearchWhere('سارة'))).toContain('سارة');
 });
 it('does not explode into an unbounded list of variants',()=>{
   expect(arabicSearchVariants('أحمد إبراهيم آدم على فاطمة').length).toBeLessThanOrEqual(25);
 });
 it('leaves code and phone searches working',()=>{
   expect(studentSearchWhere('STUDENT:1001')).toEqual({id:1001});
   expect(studentSearchWhere('1001')).toEqual({OR:expect.arrayContaining([{id:1001}])});
   expect(JSON.stringify(studentSearchWhere('01012345678'))).toContain('01012345678');
 });
 it('still returns nothing for an empty search',()=>{
   expect(studentSearchWhere('   ')).toEqual({});
 });
});
