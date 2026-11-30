import {expect,it,vi} from 'vitest';
import {ApiError} from '../src/api';
import {recoverVerifierReadiness,waitForRecovery} from '../src/generator/verifierRecovery';
it('recovers temporary readiness failures with bounded backoff',async()=>{
 const read=vi.fn().mockRejectedValueOnce(new ApiError(503,'VERIFIER_OVERLOADED')).mockRejectedValueOnce(new ApiError(503,'VERIFIER_OFFLINE')).mockResolvedValue({ready:true});
 const wait=vi.fn().mockResolvedValue(undefined);const notify=vi.fn();const signal=new AbortController().signal;
 expect(await recoverVerifierReadiness(read,signal,notify,wait)).toEqual({ready:true});
 expect(wait.mock.calls.map(args=>args[0])).toEqual([5000,15000]);expect(read).toHaveBeenCalledTimes(3);
});
it.each(['VERIFIER_RATE_LIMITED','VERIFIER_API_KEY_INVALID','VERIFIER_EVIDENCE_MISMATCH'])('does not retry %s',async code=>{
 const read=vi.fn().mockRejectedValue(new ApiError(503,code));const wait=vi.fn();
 await expect(recoverVerifierReadiness(read,new AbortController().signal,vi.fn(),wait)).rejects.toMatchObject({code});
 expect(read).toHaveBeenCalledTimes(1);expect(wait).not.toHaveBeenCalled();
});
it('stops after two readiness retries and honors a longer provider wait',async()=>{
 const read=vi.fn().mockRejectedValue(new ApiError(503,'VERIFIER_OVERLOADED',undefined,25));const wait=vi.fn().mockResolvedValue(undefined);
 await expect(recoverVerifierReadiness(read,new AbortController().signal,vi.fn(),wait)).rejects.toMatchObject({code:'VERIFIER_OVERLOADED'});
 expect(read).toHaveBeenCalledTimes(3);expect(wait.mock.calls.map(args=>args[0])).toEqual([25000,25000]);
});
it('cancels waits immediately on navigation without another request',async()=>{
 const controller=new AbortController();const read=vi.fn().mockRejectedValue(new ApiError(503,'VERIFIER_OVERLOADED'));
 const promise=recoverVerifierReadiness(read,controller.signal,()=>controller.abort());
 await expect(promise).rejects.toMatchObject({name:'AbortError'});expect(read).toHaveBeenCalledTimes(1);
 const waiting=new AbortController();const pending=waitForRecovery(60000,waiting.signal);waiting.abort();
 await expect(pending).rejects.toMatchObject({name:'AbortError'});
});
