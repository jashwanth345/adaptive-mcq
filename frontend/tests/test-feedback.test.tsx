import {render,screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach,expect,it,vi} from 'vitest';
import {TestFeedback,criteria} from '../src/feedback/TestFeedback';
import {ApiError} from '../src/api';
const call=vi.fn();const complete=vi.fn();const id='11111111-1111-4111-8111-111111111111';
vi.mock('../src/auth',()=>({useAuth:()=>({authenticated:call})}));
beforeEach(()=>{call.mockReset();complete.mockReset();});
it('requires all six ratings, keeps suggestions optional, and retains input and key after a failed save',async()=>{
 let fail=true;const keys:string[]=[];
 call.mockImplementation(async(_path,options)=>{
  if(!options?.body)return {required:true,submitted:false,ratings:null,suggestions:null};
  keys.push(options.body.idempotency_key);
  if(fail)throw new ApiError(0,'UNREACHABLE');
  return {required:true,submitted:true,ratings:options.body.ratings,suggestions:options.body.suggestions};
 });
 render(<TestFeedback attemptId={id} onComplete={complete}/>);
 await screen.findByRole('form',{name:'Rate your completed test'});
 const button=screen.getByRole('button',{name:'Submit test feedback'});
 expect(button).toBeDisabled();expect(screen.getByRole('heading',{name:'Rate your test'})).toHaveFocus();
 for(const [,label] of criteria.slice(0,5))await userEvent.click(screen.getByRole('radio',{name:`${label}: 4 — Good`}));
 expect(button).toBeDisabled();
 await userEvent.click(screen.getByRole('radio',{name:'Overall experience: 2 — Poor'}));
 await userEvent.type(screen.getByRole('textbox',{name:'Overall experience suggestions'}),'More examples please.');
 expect(button).toBeEnabled();await userEvent.click(button);await screen.findByRole('alert');
 expect(screen.getByRole('radio',{name:'Overall experience: 2 — Poor'})).toBeChecked();
 fail=false;await userEvent.click(button);await screen.findByText(/Thank you! Your feedback is saved/);
 expect(keys[0]).toBe(keys[1]);expect(complete).toHaveBeenLastCalledWith(true);
 expect(screen.getByText('More examples please.')).toBeVisible();
});
it('shows saved feedback after reload without prompting again',async()=>{
 call.mockResolvedValue({required:true,submitted:true,ratings:Object.fromEntries(criteria.map(([key])=>[key,5])),suggestions:{}});
 render(<TestFeedback attemptId={id} onComplete={complete}/>);
 await screen.findByText(/Your feedback is saved/);expect(screen.queryByRole('form')).not.toBeInTheDocument();expect(complete).toHaveBeenLastCalledWith(true);
});
