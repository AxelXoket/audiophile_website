import test from "node:test";
import assert from "node:assert/strict";
import { evidenceLifetime } from "../app/research.ts";
import { arrival, googleSelection, topPlace, sections, workspace, workspaceUrl, homeMarket, publicId } from "../app/journey.ts";
import { displayTime } from "../app/catalog.ts";

const page = {lang:"tr", market:"DE", shipTo:"TR", currency:"TRY"};
const route = (area, ids) => new URL(workspaceUrl(area, {...page, q:"private", sourceCurrency:"GBP"}, ids), "https://local.test");
for (const [area, ids] of [["research", ["a","b-2","c","d","e"]],["assistant",["a.2"]],["watches",["h.2"]],["collection",[]]]) {
  test("Carry public destination and selection into " + area, () => {
    const url = route(area, ids);
    assert.equal(url.search,"");
    assert.ok(!url.href.includes("private") && !url.href.includes("GBP"));
    assert.deepEqual(workspace(url.pathname,url.hash), {area,page,ids});
  });
}
test("Reject an entire unsupported or oversized research selection", () => {
  for (const ids of [["a",".x"],[".."],["a","a"],["a/b"],["x".repeat(81)],["a","b","c","d","e","f"]]) {
    assert.equal(workspaceUrl("research", page, ids),null);
    assert.equal(workspace("/en/research",route("research",[]).hash + ids.map(id=>"&id="+id).join("")).invalid,true);
  }
  assert.equal(publicId("x.2"),"x.2");
  assert.equal(publicId("../x"),null);
  assert.equal(workspaceUrl("watches", page, ["a","b"]),null);
});
test("Ignore login fragments and block untrusted draft fields",()=>{
  assert.deepEqual(workspace("/account","#signed-in"),{area:"account",page:homeMarket("en"),ids:[]});
  for(const extra of ["&question=x","&market=US","&job=y","&budget=7","&id=.."])
    assert.equal(workspace("/tr/assistant",route("assistant",[]).hash+extra).invalid,true);
});
const envelope = synthetic => ({ synthetic,publicationVersion:1, rightsVersion:2,
  asOf:"2026-01-01T00:00:00Z",displayUntil:"2026-01-01T00:01:00Z" });
for(const flag of [true,false]) test("Reject mixed catalog provenance " + flag,()=>{
  assert.throws(()=>displayTime(envelope(flag),null,envelope(!flag)),{status:409});
  assert.equal(displayTime(envelope(flag),envelope(flag),null),60000);
});

test("Sign-in keeps a chosen section and otherwise opens the home page",()=>{
  for(const lang of ["tr","en"]) {
    const link = (area,ids) => workspaceUrl(area,{...page,lang},ids);
    assert.equal(arrival(link("watches",["h.2"])),link("watches",["h.2"]));
    assert.equal(arrival(link("collection")),link("collection"));
    assert.equal(arrival(link("account")),"/"+lang);
    assert.equal(arrival("/"+lang),"/"+lang);
    assert.equal(arrival(link("watches",["h.2"])+"&next=//example.org"),"/"+lang);
  }
  assert.equal(arrival(null),"/");
  for (const outside of ["/\\example.org/premium","//example.org/tr/premium","https://example.org/tr/premium"])
    assert.match(arrival(outside),/^\/en(\/premium#[\w=&-]+)?$/);
});
test("Every section belongs to exactly one header item",()=>{
  const groups = Object.groupBy(Object.keys(sections),topPlace);
  assert.deepEqual({...groups},{collection:["collection"],premium:["premium","research","assistant","watches","notifications"],
    account:["account","history","privacy","security"]});
});

function fakeTab() {
  const tab = new Map();
  return {setItem:(k,v)=>tab.set(k,v),getItem:k=>tab.get(k)??null,removeItem:k=>tab.delete(k)};
}
const start = 1_770_000_000_000;
const selected = route("research",["a.1","b"]);
const pick = (mode,store,now=start,source=selected)=>googleSelection(mode,source,store,now);
const slot = "catalog.google.selection";
test("Return a Google selection only once, in this tab and before the deadline",()=>{
  const tab = fakeTab();
  pick("save",tab);
  const data = JSON.parse(tab.getItem(slot));
  assert.deepEqual(data,{area:"research",...page,ids:["a.1","b"],time:start});
  assert.equal(pick("consume",fakeTab()),null);
  assert.equal(pick("consume",tab,start+299999),selected.pathname+selected.hash);
  assert.equal(pick("consume",tab),null);
  for(const time of [start+300000,start-1]){
    pick("save",tab);
    assert.equal(pick("consume",tab,time),null);
    assert.equal(tab.getItem(slot),null);
  }
});
test("A cancelled or invalid destination cannot resume an older selection",()=>{
  const tab=fakeTab();
  for(const bad of [
    {pathname:"/account",hash:"#signed-in"},
    {pathname:"/tr/other",hash:selected.hash},
    {pathname:"/tr/research/suffix",hash:selected.hash},
    {pathname:selected.pathname,hash:selected.hash+"&return=https://example.org"},
    {pathname:selected.pathname,hash:selected.hash+"&id=b"},
    {pathname:selected.pathname,hash:selected.hash+"&job=1"}
  ]) {
    pick("save",tab);
    pick("save",tab,start,bad);
    assert.equal(pick("consume",tab),null);
  }
  pick("save",tab);
  pick("clear",tab);
  assert.equal(pick("consume",tab),null);
  assert.equal(pick("consume",{getItem(){throw new Error("disabled")}}),null);
});
test("Malformed, external and privately extended tab records are discarded",()=>{
  const tab=fakeTab();
  pick("save",tab);
  const valid=JSON.parse(tab.getItem(slot));
  for (const changed of [{area:"//example.org"},{lang:"//example.org"},{ids:[".."]},
    {ids:["a","a"]},{market:"TR&next=x"},{shipTo:null},{currency:"USD/EUR"},
    {question:"private"},{redirect:"//example.org"},{time:"1"},{area:"__proto__"}]) {
    tab.setItem(slot,JSON.stringify({...valid,...changed}));
    assert.equal(pick("consume",tab),null);
    assert.equal(tab.getItem(slot),null);
  }
});
test("Both current proof and saved report stop at the earliest live boundary",()=>{
  const at = n=>new Date(start+n).toISOString();
  const paid = {report:{choices:[{offer:{validUntil:at(8000)}}],brief:{preferences:[{expiresAt:at(6000)}]}}};
  const current = {reassessment:{items:[{facts:[{proofs:[{expiresAt:at(5200)}]}],
    measurements:{series:[{proofs:[{expiresAt:at(5000)}]}]},
    opinions:{groups:[{references:[{expiresAt:at(5100)}]}]}}]}};
  for(const [document,end] of [[paid,6000],[current,5000]]) {
    assert.equal(evidenceLifetime(document,start),end);
    assert.equal(evidenceLifetime(document,start+end-1),1);
    assert.equal(evidenceLifetime(document,start+end),0);
    assert.equal(evidenceLifetime(document,start+end+1),0);
  }
  assert.equal(evidenceLifetime({report:null},start),30000);
  assert.equal(evidenceLifetime({report:{choices:[{offer:{validUntil:"bad"}}]}},start),0);
});
