import {readFileSync} from 'node:fs';
import {describe,expect,it} from 'vitest';
const html=readFileSync('center-admin-v2.html','utf8');
const block=html.slice(html.indexOf('var ROLE_LABELS'),html.indexOf('/* ROLE LABELS END */'));
const roleLabel=new Function(block+';return roleLabel;')() as (role:string)=>string;
const nav=html.slice(html.indexOf('var ALL_TABS'),html.indexOf('function buildNavigationForRole'));
const navRoles=[...nav.matchAll(/roles:\s*\[([^\]]+)\]/g)].flatMap((m)=>[...m[1].matchAll(/'([A-Z_]+)'/g)].map((r)=>r[1]));

describe('sidebar account role label',()=>{
 it('names every role in Arabic instead of showing the raw enum',()=>{
   expect(roleLabel('CENTER_OWNER')).toBe('مالك المركز');
   expect(roleLabel('RECEPTIONIST')).toBe('استقبال');
   expect(roleLabel('ACCOUNTANT')).toBe('محاسب');
   expect(roleLabel('TEACHER')).toBe('مدرس');
   expect(roleLabel('STUDENT')).toBe('طالب');
   expect(roleLabel('GUARDIAN')).toBe('ولي أمر');
 });
 it('covers every role the navigation knows about and keeps labels Arabic',()=>{
   expect(navRoles.length).toBeGreaterThanOrEqual(9);
   for (const role of navRoles) {
     const label=roleLabel(role);
     expect(label).not.toBe(role);
     expect(label).toMatch(/^[\u0600-\u06FF\s]+$/);
   }
 });
 it('falls back to the raw role only for an unknown role',()=>{
   expect(roleLabel('SOMETHING_NEW')).toBe('SOMETHING_NEW');
 });
 it('sets the sidebar label through roleLabel and ships no English placeholder',()=>{
   expect(html).toContain("document.getElementById('sidebarUserRole').textContent = roleLabel(role);");
   expect(html).not.toContain('>Center Owner<');
   expect(html).not.toContain("user.name ? user.name[0] : 'U'");
 });
 it('keeps the activity log role names on the same map',()=>{
   expect(html).toContain('var ACTIVITY_ROLES = ROLE_LABELS;');
 });
});
