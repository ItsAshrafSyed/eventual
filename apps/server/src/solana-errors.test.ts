import {expect,it} from 'vitest';
import {validateTransactionError} from './solana-errors.ts';
it('accepts supported native failures and rejects provider errors and nonexistent instruction indices',()=>{
 expect(validateTransactionError(null,1)).toBeNull();
 expect(validateTransactionError({InstructionError:[0,{Custom:6000}]},1)).toEqual({InstructionError:[0,{Custom:6000n}]});
 expect(validateTransactionError('InsufficientFundsForFee',1)).toBe('InsufficientFundsForFee');
 for(const error of [false,0,[],{},'provider temporarily unavailable',{providerError:'try again'},{InstructionError:[2,'InvalidArgument']},{InstructionError:[0,'UnknownFailure']},{InstructionError:[0,{Custom:0x100000000}]}])expect(()=>validateTransactionError(error,1)).toThrow();
});
