import { expect, it } from 'vitest';
import { Store } from './store.ts';
import { executionHistory } from './execution-history.ts';
it('keeps execution history private and excludes signed credentials and bytes', () => {
  const store=new Store({path:':memory:',mode:'simulation'});
  try {
    store.db.prepare('INSERT INTO theses(id,owner,definition,state,created_at,updated_at) VALUES (?,?,?,?,?,?)').run('thesis','alice','{}','ENTRY_PENDING',1,1);
    store.db.prepare('INSERT INTO attempts(id,thesis_id,account,policy_version,rule_id,status,signed_bytes,transaction_id,created_at,updated_at,action,expected_position_lots,proposed_base_lots) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').run('attempt','thesis','account',1,'entry','UNCERTAIN',Buffer.from('secret signed bytes'),'local-only',1,1,'entry','0','2');
    expect(executionHistory(store,'bob')).toEqual([]);
    const result=executionHistory(store,'alice');
    expect(result).toMatchObject([{status:'UNCERTAIN',mode:'simulation',explorerUrl:null,fills:[],evidence:null}]);
    expect(JSON.stringify(result)).not.toContain('secret');
  } finally {store.close();}
});
