import assert from "node:assert/strict";
import {connect,normalized,random,side960} from "./engine.mjs";
import {start,live} from "./positions.mjs";

const [reference,candidate]=process.argv.slice(2);
const rng=random(100960);
const workers=[];
let fen,actions,total=0;
try {
  for(const path of [reference,candidate]) workers.push(await connect(path,1,true));
  async function compare(body){
    const [a,b]=await Promise.all(workers.map(w=>w.request(body)));
    if(a.code) assert.deepEqual(b,a);
    else if(a.states) assert.deepEqual(b.states.map(normalized),a.states.map(normalized));
    else assert.deepEqual(normalized(b.state),normalized(a.state));
    return a.state;
  }
  for(let i=0;i<24;i++){
    fen=i<live.length?live[i][0]:i%2?start:
      `${side960(rng)}/pppppppppp/55/55/55/55/55/55/PPPPPPPPPP/${side960(rng).toUpperCase()} w KQkq Ss - 0 1`;
    actions=[];
    let state=await compare({op:"inspect",position:{fen}});
    for(let j=0;j<128 && !state.result;j++){
      const position={fen:state.fen,pending:state.pending};
      const legal=state.legal.toSorted();
      const action=live[i]?.[1][j] ?? legal[Math.floor(rng()*legal.length)];
      await compare({op:"apply",position,action:state.pending?"a1a2":"decline"});
      actions.push(action);
      state=await compare({op:"apply",position,action});
      ++total;
    }
    await compare({op:"replay",position:{fen},actions});
  }
  console.log(`${total} matching transitions (seed 100960)`);
} catch(error){
  console.error(JSON.stringify({fen,actions}));
  throw error;
} finally {
  for(const worker of workers) await worker.close();
}
