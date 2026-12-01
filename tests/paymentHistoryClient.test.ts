import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {describe,expect,it} from 'vitest';
const html=readFileSync('center-admin-v2.html','utf8');
function fixture(){const requests:any[]=[];const holder={isConnected:true,innerHTML:'',textContent:''};const ctx:any={STATE:{sessionEpoch:1},document:{getElementById:()=>holder},safeText:(v:any)=>String(v).replace(/[<>]/g,''),api:()=>new Promise((resolve,reject)=>requests.push({resolve,reject}))};vm.createContext(ctx);vm.runInContext(html.slice(html.indexOf('var PAYMENT_HISTORY'),html.indexOf('var PAYMENT_BUSY')),ctx);return {ctx,requests,holder};}
describe('read-only payment history lifetime',()=>{
 it('ignores prior-account records after account reset',async()=>{const f=fixture();const p=f.ctx.loadPaymentHistory();f.ctx.STATE.sessionEpoch++;f.requests[0].resolve({payments:[{private:true}],total:1});await p;expect(f.holder.innerHTML).toBe('');});
 it('does not let an older pupil request replace the latest selection',async()=>{const f=fixture();const first=f.ctx.loadPaymentHistory();const second=f.ctx.loadPaymentHistory();f.requests[1].resolve({payments:[],total:0});await second;f.requests[0].resolve({payments:[{private:true}],total:1});await first;expect(f.holder.innerHTML).toContain('لا توجد مدفوعات');});
 it('reports failure rather than claiming the pupil has paid nothing',async()=>{const f=fixture();const p=f.ctx.loadPaymentHistory();f.requests[0].reject(Error('offline'));await p;expect(f.holder.innerHTML).toContain('لا تفترض عدم وجود دفعات');expect(f.holder.innerHTML).not.toContain('لا توجد مدفوعات');});
});
