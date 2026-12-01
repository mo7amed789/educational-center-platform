import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {describe,expect,it} from 'vitest';
const html=readFileSync('center-admin-v2.html','utf8');
function fixture(){const requests:any[]=[];const nodes:any={backfillMonth:{value:'2026-11'},backfillMessage:{textContent:''},backfillConfirmBtn:{style:{},disabled:false}};const ctx:any={STATE:{sessionEpoch:1},document:{getElementById:(id:string)=>nodes[id]},api:()=>new Promise((resolve,reject)=>requests.push({resolve,reject}))};vm.createContext(ctx);vm.runInContext(html.slice(html.indexOf('var BACKFILL ='),html.indexOf('/* Billing list:')),ctx);return {ctx,requests,nodes};}
describe('backfill preview identity',()=>{
 it('ignores an old-month preview after the month changes',async()=>{const f=fixture();const p=f.ctx.backfillPreview();f.nodes.backfillMonth.value='2026-12';f.ctx.backfillReset();f.requests[0].resolve({count:3,totalAmount:100});await p;expect(f.ctx.BACKFILL.count).toBeNull();f.ctx.backfillConfirm();expect(f.requests).toHaveLength(1);});
 it('ignores a preview from a prior session',async()=>{const f=fixture();const p=f.ctx.backfillPreview();f.ctx.STATE.sessionEpoch++;f.requests[0].resolve({count:3,totalAmount:100});await p;expect(f.ctx.BACKFILL.count).toBeNull();});
 it('requires the confirmed month to match preview and suppresses duplicate confirmation',async()=>{const f=fixture();const p=f.ctx.backfillPreview();f.requests[0].resolve({count:3,totalAmount:100});await p;const first=f.ctx.backfillConfirm();f.ctx.backfillConfirm();expect(f.requests).toHaveLength(2);f.requests[1].resolve({count:3,totalAmount:100});await first;expect(f.ctx.BACKFILL.busy).toBe(false);});
});
