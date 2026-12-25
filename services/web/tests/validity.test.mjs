import { test } from "node:test";
import assert from "node:assert/strict";
import { createAccount } from "../app/account.ts";
import { validateJob, watchJob } from "../app/research.ts";

const headers = { "Cache-Control":"no-store" };
for (const tag of [null, "", "A".repeat(63), "A".repeat(65)]) {
  test("no private section is read with a session tag of length " + (tag?.length ?? "missing"), async () => {
    const calls = [];
    let view;
    const panel = createAccount(async path => {
      calls.push(path);
      const reply = Response.json({ plan:"free", csrfToken:"fixture" }, {headers});
      if (tag !== null) reply.headers.set("X-Session-Scope", tag);
      return reply;
    }, next => { view = next; });
    assert.equal(await panel.refresh(), false);
    assert.deepEqual(calls, ["/api/v1/me"]);
    assert.equal(view.kind, "unavailable");
    assert.throws(() => panel.session(), {status:401});
  });
}

const id = "dddddddd-dddd-dddd-dddd-dddddddddddd";
const snapshot = { id, operation:"research", state:"Queued", sequence:3, events:null, report:null,
  cost: { state:"Reserved", ceilingMicros:100, spentMicros:null } };
for (const [label, changes] of Object.entries({
  created:{state:"Created"}, authorized:{state:"Authorized"}, sequence:{sequence:2}, cost:{cost:undefined},
  ceiling:{cost:{...snapshot.cost, ceilingMicros:0}}, operation:{operation:"other"}, events:{events:[]},
  report:{report:undefined}, missingSpend:{cost:{...snapshot.cost, spentMicros:undefined}}
})) {
  test("reject a malformed persisted status before delivery: " + label, async () => {
    const received = [];
    const queue = [new Response(null,{status:410,headers}), Response.json({...snapshot,...changes},{headers}),
      new Response(null,{status:204,headers})];
    await assert.rejects(watchJob(id, new AbortController().signal, item => received.push(item),
      async () => queue.shift(), 0, async () => {}), {status:502});
    assert.deepEqual(received, []);
    assert.equal(queue.length, 1);
  });
}

const finished = { ...snapshot, sequence:5, state:"Completed", cost:{...snapshot.cost,state:"Settled",spentMicros:10} };
const item = {
  variantId:"example", facts:[], issueGroups:[],
  opinions:{truncated:false,groups:[]}, measurements:{truncated:false,series:[]},
  offer:{source:"fixture",total:100,destination:{market:"DE",shipTo:"FR",currency:"EUR"},
    observedAt:"2026-12-01T00:00:00Z", validUntil:"2026-12-02T00:00:00Z"}
};
const assessed = (row, extra = {}) => ({...finished, reassessment:{basis:"current-evidence",items:[row], ...extra}});
const report = count => ({...finished, report:{lang:"en",gaps:Array(count).fill("evidence"),choices:[]}});

async function recover(row, observed) {
  const queue = [new Response(null, {status:410, headers}), Response.json(row, {headers})];
  await watchJob(id, new AbortController().signal, e => observed.push(e.state), async () => queue.shift(), 0, async () => {});
}
const proofs=[{source:"fixture",url:"https://example.org/proof",observedAt:"2026-12-01T00:00:00Z",expiresAt:"2026-12-02T00:00:00Z"}];
const opinions={truncated:false,groups:[{field:"comfort",topic:"fit",setting:"home",
  positive:0,negative:1,mixed:0,references:proofs}]};
const evidence=assessed({...item,opinions,issueGroups:[0],
  facts:[{kind:"weight",unit:"g",label:null,number:250,proofs}],
  measurements:{truncated:false,series:[{kind:"response",unit:"dB",uncertainty:null,
    setup:{rig:"fixture",method:"sample",methodVersion:"1",channel:"left"},
    samples:[{hz:200,value:2}],incompatibleWith:[],proofs}]}});

test("a delivered offer and twelve report gaps remain readable after recovery", async () => {
  for (const row of [assessed(item),evidence,report(12)]) {
    assert.equal(validateJob(row,id),row);
    const observed = [];
    await recover(row,observed);
    assert.deepEqual(observed,["Completed"]);
  }
});

for (const [name, row] of Object.entries({
  identity:assessed({variantId:item.variantId}), unexpected:assessed({...item, extra:false}),
  wrapper:assessed(item,{extra:false}), empty:assessed({...item,offer:null}),
  invalidId:assessed({...item,variantId:"two words"}), invalidPrice:assessed({...item,offer:{...item.offer,total:-1}}),
  missingFacts:assessed({...item,facts:undefined}), missingGroups:assessed({...item,opinions:{truncated:false}}),
  missingSeries:assessed({...item,measurements:{truncated:false}}),
  missingIssues:assessed({...item,issueGroups:undefined}), duplicateIssue:assessed({...item,issueGroups:[1,1]}),
  offByOneIssue:assessed({...item,opinions,issueGroups:[1]}),
  danglingIssue:assessed({...item,issueGroups:[0]}),
  excessiveIndex:assessed({...item,issueGroups:[120]}), excessGaps:report(13)
})) {
  test("reject invalid evidence on direct and recovered reads: " + name, async () => {
    assert.throws(() => validateJob(row,id), {status:502});
    const observed = [];
    await assert.rejects(recover(row,observed), {status:502});
    assert.deepEqual(observed, []);
  });
}

test("an unexpected event field never reaches a listener", async () => {
  const event = {id, sequence:1, eventId:id+":1", type:"status", time:"2026-12-01T00:00:00Z",
    data:{state:"Created"}, privateData:true};
  const stream = new Response("event: status\nid: "+event.eventId+"\ndata: "+JSON.stringify(event)+"\n\n",
    {headers:{...headers,"Content-Type":"text/event-stream"}});
  const queue = [stream, new Response(null, {status:204, headers})];
  const observed = [];
  await assert.rejects(watchJob(id,new AbortController().signal,e => observed.push(e),async()=>queue.shift(),
    0,async()=>{}),{status:502});
  assert.deepEqual(observed,[]);
});
