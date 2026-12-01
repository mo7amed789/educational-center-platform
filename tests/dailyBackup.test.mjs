import { describe, expect, it } from 'vitest';
import { createDailyBackup } from '../scripts/daily-backup.mjs';
describe('opt-in daily local backup cadence',()=>{
 function fixture(options={}) {let time=Date.parse('2026-12-01T00:00:00Z'),calls=0,patches=[];const check=createDailyBackup({enabled:true,backup:async()=>{calls++;},status:async p=>patches.push(p),now:()=>time,...options});return {check,advance:ms=>time+=ms,calls:()=>calls,patches};}
 it('does nothing until explicitly enabled',async()=>{const f=fixture({enabled:false});await f.check();expect(f.calls()).toBe(0);expect(f.patches).toEqual([]);});
 it('backs up immediately, no more than once a day after success',async()=>{const f=fixture();await f.check();await f.check();f.advance(86399999);await f.check();expect(f.calls()).toBe(1);f.advance(1);await f.check();expect(f.calls()).toBe(2);expect(f.patches[0].backupState).toBe('ready');});
 it('honors the persisted last success after restart',async()=>{const f=fixture({lastBackupAt:'2026-11-30T23:59:59Z'});await f.check();expect(f.calls()).toBe(0);});
 it('reports failure, without throwing or claiming a successful backup',async()=>{const f=fixture({backup:async()=>{throw Error('disk full');}});await expect(f.check()).resolves.toBeUndefined();expect(f.patches).toEqual([{backupState:'failed'}]);});
 it('does not overlap two snapshots',async()=>{let done;const f=fixture({backup:()=>new Promise(r=>{done=r;})});const first=f.check();await f.check();expect(f.patches).toEqual([]);done();await first;expect(f.patches).toHaveLength(1);});
});
