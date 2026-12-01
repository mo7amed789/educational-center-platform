import {readFileSync} from 'node:fs';
import {describe,expect,it} from 'vitest';
const html=readFileSync('center-admin-v2.html','utf8');
const helpers=html.slice(html.indexOf('var ARABIC_MONTH_NAMES'),html.indexOf('/* ARABIC FORMATTING END */'));
const src=helpers+html.slice(html.indexOf('function renderDashboardView'),html.indexOf('function openBillingSummary'));
function render(role:string,count:number){const c={innerHTML:''};new Function('STATE','safeText','getSvgIcon','canNavigate','localReportDate','prioritizeTodaySessions','activityAllowed','activityRecentHtml','loadRecentActivity',src+';renderDashboardView(arguments[9]);')({currentRole:role,reports:{counts:{students:count},financialVisible:false},teachers:[],groups:[],sessions:[]},String,()=>'',()=>true,()=> '2026-12-01',()=>[],()=>false,()=>'',()=>{},c);return c.innerHTML;}
describe('daily dashboard onboarding and paged finance loading',()=>{
 it('shows new-center guidance to an empty owner account only',()=>{expect(render('CENTER_OWNER',0)).toContain('جهز أول مجموعة');expect(render('CENTER_OWNER',1)).not.toContain('جهز أول مجموعة');expect(render('RECEPTIONIST',0)).not.toContain('جهز أول مجموعة');});
 it('keeps the dashboard numbers and month in the page Arabic style',()=>{
   const c={innerHTML:'',insertAdjacentHTML(){}};
   new Function('STATE','safeText','getSvgIcon','canNavigate','localReportDate','prioritizeTodaySessions','activityAllowed','activityRecentHtml','loadRecentActivity',src+';renderDashboardView(arguments[9]);')(
     {currentRole:'CENTER_OWNER',reports:{month:'2026-11',financialVisible:true,revenue:{amount:12500},overdue:5,subscriptions:{partial:6},collected:9800,unrecordedPaid:0,counts:{students:42,teachers:3,groups:4}},teachers:[],groups:[],sessions:[]},
     String,()=>'',()=>true,()=> '2026-12-01',()=>[],()=>false,()=>'',()=>{},c);
   const html=c.innerHTML;
   expect(html).toContain('متابعة تحصيل شهر نوفمبر 2026');
   expect(html).not.toContain('2026-11');
   expect(html).toContain('١٢٬٥٠٠');
   expect(html).toContain('٩٬٨٠٠');
   expect(html).toContain('٤٢');
   expect(html).not.toContain('en-US');
   expect(html).not.toContain('12,500');
 });
 it('does not eagerly fetch 1000 subscriptions on every dashboard refresh',()=>{const loader=html.slice(html.indexOf('function loadAllCenterData'),html.indexOf('function renderActiveView'));expect(loader).not.toContain("api('/api/center/subscriptions')");});
 it('provides labeled responsive billing rows and displays the net fee',()=>{expect(html).toContain('billing-table');expect(html).toContain('data-label="الطالب"');expect(html).toContain('Math.max(0, s.amount - s.discount)');});
});
