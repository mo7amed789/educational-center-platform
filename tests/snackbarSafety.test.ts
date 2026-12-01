import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {describe,expect,it} from 'vitest';
const html=readFileSync('center-admin-v2.html','utf8');
describe('notification text safety',()=>{it('renders messages as text instead of executable markup',()=>{const container:any={children:[],appendChild(e:any){this.children.push(e);}};const make=()=>({children:[] as any[],textContent:'',className:'',appendChild(e:any){this.children.push(e);}});const ctx:any={document:{getElementById:()=>container,createElement:make},setTimeout:()=>{}};vm.createContext(ctx);vm.runInContext(html.slice(html.indexOf('function snack('),html.indexOf('function ',html.indexOf('function snack(')+10)),ctx);const payload='<img src=x onerror=alert(1)>';ctx.snack(payload,'error');expect(container.children[0].children[1].textContent).toBe(payload);expect(container.children[0]).not.toHaveProperty('innerHTML');});});
