import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
const html=readFileSync('center-admin-v2.html','utf8');
const source=html.slice(html.indexOf('var BILLING ='),html.indexOf('/* 8. FINTECH'));
function fixture(){const requests:any[]=[];const ctx:any={STATE:{currentUser:{id:'one'},sessionEpoch:1,activeView:'subscriptions'},canNavigate:()=>true,setTimeout,clearTimeout,document:{getElementById:()=>null},api:()=>new Promise((resolve,reject)=>requests.push({resolve,reject}))};vm.createContext(ctx);vm.runInContext(source,ctx);return {ctx,requests};}
describe('billing request lifetime and pagination',()=>{
 it('ignores a response from a prior session even for the same user',async()=>{const {ctx,requests}=fixture();const pending=ctx.loadBilling();ctx.STATE.sessionEpoch++;requests[0].resolve({items:[{private:true}],total:1});await pending;expect(ctx.BILLING.items).toEqual([]);});
 it('keeps only the latest search response',async()=>{const {ctx,requests}=fixture();const first=ctx.loadBilling();ctx.BILLING.q='new';const second=ctx.loadBilling();requests[1].resolve({items:[{id:'new'}],total:1});await second;requests[0].resolve({items:[{id:'old'}],total:99});await first;expect(ctx.BILLING.items[0].id).toBe('new');expect(ctx.BILLING.total).toBe(1);});
 it('moves an out-of-range page back to the real last page',async()=>{const {ctx,requests}=fixture();ctx.BILLING.page=10;const p=ctx.loadBilling();requests[0].resolve({items:[],total:1});await new Promise(r=>setTimeout(r,0));expect(ctx.BILLING.page).toBe(1);requests[1].resolve({items:[{id:'one'}],total:1});await p;expect(ctx.BILLING.items[0].id).toBe('one');expect(ctx.BILLING.loading).toBe(false);});
 it('does not fetch after authorization or login is gone',async()=>{const {ctx,requests}=fixture();ctx.STATE.currentUser=null;await ctx.loadBilling();expect(requests).toHaveLength(0);});
});
