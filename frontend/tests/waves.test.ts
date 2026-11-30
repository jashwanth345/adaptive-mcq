import { afterEach, describe, expect, it, vi } from 'vitest';
import { runWaves } from '../src/generator/waves';

afterEach(() => vi.useRealTimers());
function deferred() { let resolve!: () => void; let reject!: (error: Error) => void; const promise = new Promise<void>((yes,no) => {resolve=yes;reject=no;}); return {promise,resolve,reject}; }

describe('bounded cloud waves', () => {
  it('drains the active wave on failure, preserves other saves and never starts later requests', async () => {
    const pending = [deferred(),deferred(),deferred()]; const started: number[]=[]; const saved: number[]=[]; const failed=vi.fn();
    const work=runWaves([0,1,2,3,4],3,async i=>{started.push(i);await pending[i].promise;saved.push(i);},()=>false,failed);
    const outcome=work.catch(error=>error);
    expect(started).toEqual([0,1,2]);
    const error=new Error('quota');pending[1].reject(error); await Promise.resolve();
    expect(failed).not.toHaveBeenCalled();
    pending[2].resolve();pending[0].resolve();
    expect(await outcome).toBe(error);expect(failed).toHaveBeenCalledWith(1);
    expect(saved.sort()).toEqual([0,2]);expect(started).toEqual([0,1,2]);
  });
  it('stops after draining the current wave when paused', async () => {
    const pending=deferred();const started:number[]=[];let stop=false;
    const work=runWaves([0,1,2,3],3,async i=>{started.push(i);await pending.promise;},()=>stop,()=>{});
    stop=true;pending.resolve();await work;expect(started).toEqual([0,1,2]);
  });
  it.each([[1,200000],[3,80000]])('bounds concurrency to %s under simulated twenty-second requests',async(width,expected)=>{
    vi.useFakeTimers();const began=Date.now();let active=0;let peak=0;
    const work=runWaves(Array.from({length:10},(_,i)=>i),width,async()=>{active++;peak=Math.max(peak,active);await new Promise(resolve=>setTimeout(resolve,20000));active--;},()=>false,()=>{});
    await vi.runAllTimersAsync();await work;expect(peak).toBe(width);expect(Date.now()-began).toBe(expected);
  });
});
