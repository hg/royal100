import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {decode,nonce} from "../src/online/protocol.ts";
test("wire examples and request IDs",()=>{
  const read=(name:string)=>readFileSync(new URL(`../../server/testdata/protocol/${name}.json`,import.meta.url),"utf8");
  const outcome=decode(read("outcome"));
  assert.ok(outcome.type==="outcome");
  assert.deepEqual(outcome.outcome.id,JSON.parse(read("command")).id);
  assert.equal(JSON.parse(read("view")).view.gameId,null);
  assert.equal(JSON.parse(read("error")).code,"reload_required");
  assert.match(nonce(),/^[\w-]{22}$/);
});
