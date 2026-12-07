import {expect,it} from 'vitest';
import {Store} from './store.ts';
it('atomically commits and rolls back nested commands while preserving outer work after a caught nested error',()=>{
 const store=new Store({path:':memory:'});
 try{
  expect(()=>store.transaction(()=>{store.audit({owner:'a',kind:'outer',detail:{}});store.transaction(()=>{store.audit({owner:'a',kind:'inner',detail:{}});});throw new Error('abort');})).toThrow('abort');
  expect(store.history('a')).toEqual([]);
  store.transaction(()=>{store.audit({owner:'a',kind:'outer',detail:{}});try{store.transaction(()=>{store.audit({owner:'a',kind:'inner',detail:{}});throw new Error('inner abort');});}catch(error){expect(error).toBeInstanceOf(Error);} });
  expect(store.history('a').map(item=>item.kind)).toEqual(['outer']);
 }finally{store.close();}
});
