import { ApiError } from '../api';

const transient = new Set(['VERIFIER_OVERLOADED','VERIFIER_OFFLINE','VERIFIER_SERVICE_ERROR','VERIFIER_TIMEOUT','TIMEOUT','UNREACHABLE']);
export function waitForRecovery(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve,reject)=>{
    if(signal.aborted){reject(new DOMException('Cancelled','AbortError'));return;}
    const abort=()=>{clearTimeout(timer);reject(new DOMException('Cancelled','AbortError'));};
    const timer=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve();},milliseconds);
    signal.addEventListener('abort',abort,{once:true});
  });
}

// Readiness is read-only. Inference retries stay inside the server's review stage
// so a successful blind answer is not repeated when only critique fails.
export async function recoverVerifierReadiness<T>(
  read:()=>Promise<T>, signal:AbortSignal,
  notify:(seconds:number,attempt:number)=>void,
  wait=waitForRecovery,
):Promise<T>{
  for(let attempt=0;;attempt++){
    if(signal.aborted)throw new DOMException('Cancelled','AbortError');
    try{return await read();}catch(error){
      if(!(error instanceof ApiError)||!transient.has(error.code)||attempt>=2||signal.aborted)throw error;
      const seconds=Math.max(attempt===0?5:15,error.retryAfter??0);
      if(seconds>60)throw error;
      notify(seconds,attempt+1);await wait(seconds*1000,signal);
    }
  }
}
