import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
const html=readFileSync('center-admin-v2.html','utf8');
function fixture(){const nodes:any={};for(const id of ['pmSubmit','pmStudentId','pmGroupId','pmMonth','pmAmount','pmMethod','pmNote','pmDetails','paymentModal'])nodes[id]={value:'',textContent:'',disabled:false,showModal(){},close(){}};
 let resolve!:(v:unknown)=>void,calls=0,receipts=0;const pending=new Promise(r=>resolve=r);
 const ctx:any={STATE:{sessionEpoch:1,students:[],groups:[]},BILLING:{items:[{studentId:120,groupId:1,month:'2026-11',student:{name:'Latest Name'},group:{grade:'G'},amount:200,discount:20}]},document:{getElementById:(id:string)=>nodes[id]},api:()=>{calls++;return pending;},safeText:String,snack:()=>{},loadAllCenterData:()=>{},showElectronicReceipt:()=>{receipts++;}};
 vm.createContext(ctx);vm.runInContext(html.slice(html.indexOf('var PAYMENT_BUSY'),html.indexOf('function showElectronicReceipt')),ctx);return {ctx,nodes,resolve,calls:()=>calls,receipts:()=>receipts};}
describe('payment entry safety',()=>{
 it('uses the server-listed pupil outside the cached first page and never guesses a payment',()=>{const f=fixture();f.ctx.openPaymentForRecord(120,1,'2026-11',200);expect(f.nodes.pmDetails.innerHTML).toContain('Latest Name');expect(f.nodes.pmDetails.innerHTML).toContain('180');expect(f.nodes.pmAmount.value).toBe('');});
 it('suppresses a second click while the first request is pending',async()=>{const f=fixture();f.ctx.submitPaymentForm({preventDefault(){}});f.ctx.submitPaymentForm({preventDefault(){}});expect(f.calls()).toBe(1);expect(f.nodes.pmSubmit.disabled).toBe(true);f.resolve({receiptNumber:'R',receipt:{},remaining:0});await new Promise(r=>setTimeout(r,0));expect(f.nodes.pmSubmit.disabled).toBe(false);expect(f.receipts()).toBe(1);});
 it('does not show the prior account receipt after logout or account switch',async()=>{const f=fixture();f.ctx.submitPaymentForm({preventDefault(){}});f.ctx.STATE.sessionEpoch++;f.resolve({receiptNumber:'R',remaining:0});await new Promise(r=>setTimeout(r,0));expect(f.receipts()).toBe(0);});
});
