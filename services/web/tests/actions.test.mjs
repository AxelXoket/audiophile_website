import { test } from "node:test";
import assert from "node:assert/strict";
import { createAccount } from "../app/account.ts";
import { actions } from "../app/actions.ts";
import { signInOptions } from "../app/access.ts";

const id = "55555555-5555-4555-8555-555555555555";
const other = "11111111-1111-4111-8111-111111111111";
const question = { question: "Bass?", variantIds: ["test"] };
const destination = { market: "DE", shipTo: "FR", currency: "EUR" };
const subscription = { variantId: "test", topic: "price", maximum: 0.0003, destination };
const time = "2026-12-19T00:00:00Z";
const cache = { "Cache-Control": "private, no-store" };
const json = (value, status = 200, extra = {}) => Response.json(value, { status, headers: { ...cache, ...extra } });
const accepted = (operation, status = 202) =>
  json({ id, operation }, status, { Location: "/api/v1/research/" + id });
const empty = () => new Response(null, { status: 204, headers: cache });
const scope = "A".repeat(64);

async function session(...replies) {
  const history = [], calls = [];
  const controller = createAccount(async (path, init) => {
    const headers = new Headers(init.headers);
    if (path === "/api/v1/me" && init.method === "GET")
      return json({ plan: "premium", csrfToken: "bound" }, 200, { "X-Session-Scope": scope });
    assert.equal(headers.get("X-Session-Scope"), scope);
    const seed = {
      membership: { plan: "premium", state: "active", paidUntil: null, cadence: null },
      collection: [], "membership/sales": { available:false, prices:[] }, "preferences/chat-history": {save:false}
    };
    if (Object.hasOwn(seed, path.slice(8))) return json(seed[path.slice(8)]);
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    assert.equal(init.credentials, "same-origin");
    if (init.method !== "GET") assert.equal(headers.get("X-CSRF-Token"), "bound");
    const item = { path, headers, method:init.method, body:init.body, signal:init.signal };
    calls.push(item);
    const reply = replies.shift();
    assert.ok(reply, "unexpected request");
    return typeof reply === "function" ? reply(item) : reply;
  }, state => history.push(state));
  assert.equal(await controller.refresh(), true);
  return { api:actions(controller.session()), calls, controller, history };
}

test("a failed transport retains one immutable submission for manual retry", async () => {
  const body = structuredClone(question);
  const { api, calls } = await session(() => { throw new TypeError("lost"); }, accepted("research", 200), accepted("assistant"));
  await assert.rejects(api.start("research", body), TypeError);
  assert.equal(calls.length, 1);
  assert.throws(() => api.start("assistant", body), {status:409});
  body.variantIds.push("other");
  assert.equal((await api.retry()).id, id);
  assert.equal(calls[1].body, calls[0].body);
  const keys = () => calls.map(x => x.headers.get("Idempotency-Key"));
  assert.match(keys()[0], /^[A-Za-z0-9_-]{16,128}$/);
  assert.equal(keys()[0], keys()[1]);
  assert.equal(api.canRetry(), false);
  await api.start("assistant", question);
  assert.notEqual(keys()[0], keys()[2]);
  assert.equal(calls[2].path, "/api/v1/assistant/messages");
});

test("a second click cannot duplicate a charge in flight", async () => {
  let release;
  const { api, calls } = await session(() => new Promise(resolve => release = resolve));
  const pending = api.start("research", question);
  await assert.rejects(api.retry(), {status:409});
  assert.equal(calls.length, 1);
  release(accepted("research"));
  await pending;
});
test("retry after is preserved and a changed ceiling cannot be replayed", async () => {
  const { api, calls } = await session(json({},429,{"Retry-After":"60"}), json({},409));
  await assert.rejects(api.renew(id, 100), {status:429,retryAfter:60});
  assert.equal(calls.length, 1);
  assert.equal(api.canRetry(), true);
  await assert.rejects(api.retry(), {status:409});
  assert.equal(calls.length, 2);
  assert.equal(calls[0].body, calls[1].body);
  assert.equal(calls[0].headers.get("Idempotency-Key"), calls[1].headers.get("Idempotency-Key"));
  assert.equal(api.canRetry(), false);
  assert.equal(calls[0].body, '{"ceilingMicros":100}');
  assert.equal(calls[0].path, "/api/v1/research/" + id + "/refresh");
});
test("an expired panel cannot submit or receive prior work", async () => {
  let finish;
  const { controller, api, calls } = await session(() => new Promise(resolve => finish = resolve));
  const pending = api.start("research", question);
  controller.clear();
  finish(accepted("research"));
  await assert.rejects(pending, {name:"AbortError"});
  assert.equal(api.canRetry(), false);
  await assert.rejects(api.sessions(), {name:"AbortError"});
  assert.equal(calls.length, 1);
});
test("receipt location must identify the accepted job", async () => {
  const {api} = await session(json({id,operation:"research"},202,{ Location:"/api/v1/research/" + other }));
  await assert.rejects(api.start("research",question),{status:502});
});
test("invalid requests never start a paid job", async () => {
  const {api,calls} = await session();
  const p = { field: "form", importance: "must", value: "in-ear" };
  for (const body of [{question:" "},{...question,variantIds:["a","a"]},{...question,maximum:12},
    {...question,preferences:[p,{...p,value:"over-ear"}]},{...question,extra:true}])
    await assert.rejects(async () => api.start("research",body), {status:422});
  for (const n of [0,-1,1.1,Number.MAX_SAFE_INTEGER + 1]) await assert.rejects(async () => api.renew(id,n), {status:422});
  assert.equal(calls.length,0);
});

test("watch creation and replay keep exact monetary precision", async () => {
  const {api,calls} = await session(json({id},201),json({id}),empty(),empty());
  for (const status of [201,200]) assert.equal(await api.saveWatch(subscription),id);
  for (const item of [{maximum:0},{maximum:0.00001},{seller:"a b"},{topic:"issue"},
    {topic:"alternative",alternative:"test",maximum:null},{destination:{...destination,market:"de"}}])
    await assert.rejects(api.saveWatch({...subscription,...item}), {status:422});
  await api.markRead(id);
  await api.removeWatch(id);
  assert.equal(calls.length,4);
  assert.deepEqual(calls.slice(2).map(c => [c.method,c.path]),[
    ["PUT","/api/v1/notifications/"+id+"/read"],["DELETE","/api/v1/watchlist/"+id]]);
});
test("session pages preserve legacy times and refuse invalid dates", async () => {
  const item = { current:true, issuedAt:null, expiresAt:time, mobile:null };
  const {api,calls} = await session(json({items:[item],hasMore:false}),
    json({items:[{...item,expiresAt:"10000-01-01T00:00:00Z"}],hasMore:false}));
  assert.deepEqual((await api.sessions(2)).items,[item]);
  assert.equal(calls[0].path,"/api/v1/sessions?page=2");
  await assert.rejects(api.sessions(),{status:502});
  await assert.rejects(api.sessions(0),{status:422});
});
for (const [mode,path] of [["all","sessions"],["erase","me"]])
  test("end private state after " + mode, async () => {
    const {api,history,calls} = await session(empty());
    await api.leave(mode);
    assert.deepEqual([calls[0].method,calls[0].path],["DELETE","/api/v1/"+path]);
    assert.equal(history.at(-1).kind,"signed-out");
    assert.equal(api.signal.aborted,true);
  });
test("history deletion closes its subscription before the next event", async () => {
  const {api,calls} = await session(({signal}) => new Promise((_,reject) =>
    signal.addEventListener("abort",()=>reject(signal.reason),{once:true})),empty());
  const following = api.follow(id,assert.fail);
  const rejected = assert.rejects(following,{name:"AbortError"});
  await api.eraseHistory(id);
  await rejected;
  assert.equal(calls[1].path,"/api/v1/history/"+id);
  assert.equal(calls[0].signal.aborted,true);
});
test("private history listing keeps the download cursor separate", async () => {
  const row = {id,operation:"research",createdAt:time,maximum:null,preferences:[],lang:"tr",destination:null,variantIds:[],topics:[]};
  const attachment = next => json({version:1,section:"requests",items:[row],next},200,
    {"Content-Disposition":"attachment; filename=account.json"});
  const {api,controller,calls} = await session(attachment(id),attachment(id),attachment(null));
  assert.deepEqual((await api.history(true)).items,[{id,operation:"research",createdAt:time}]);
  await controller.exportPage("requests");
  await api.history(false);
  assert.deepEqual(calls.map(c => JSON.parse(c.body).after),[undefined,undefined,id]);
});
test("a stale session cannot delete history and gets no more private events", async () => {
  const {api,history} = await session(json({},403));
  await assert.rejects(api.eraseHistory(id),{status:403});
  assert.equal(history.at(-1).kind,"signed-out");
  await assert.rejects(api.notifications(),{name:"AbortError"});
});
test("only one correctly scoped authenticator can release eight distinct codes", async () => {
  const setup = {uri:"otpauth://totp/local?secret="+"A".repeat(32)+"&algorithm=SHA1&digits=6&period=30",enrollment:"local"};
  const codes = Array.from({length:8},(_,i)=>i.toString().repeat(32));
  const {api} = await session(json({...setup,uri:"https://invalid.test/"}),json(setup),
    json({recoveryCodes:[...codes.slice(1),codes[1]]}),json(setup),json({recoveryCodes:codes}));
  await assert.rejects(api.setup(),{status:502});
  await assert.rejects(api.confirm("123456"),{status:422});
  assert.equal(await api.setup(),"A".repeat(32));
  await assert.rejects(api.confirm("123456"),{status:502});
  await api.setup();
  assert.deepEqual(await api.confirm("123456"),codes);
  await assert.rejects(api.confirm("123456"),{status:422});
});
test("Google availability requires the private session response", async () => {
  const opts = {google:false,csrfToken:"test"};
  const read = reply => signInOptions(async () => reply,new AbortController().signal);
  assert.equal((await read(json(opts))).google,false);
  await assert.rejects(read(json({...opts,google:1})),{status:503});
  await assert.rejects(read(Response.json(opts)),{status:503});
});
test("same variant with a different offer cannot enter a reassessment twice", async () => {
  const item = {variantId:"test",facts:[],opinions:{truncated:false,groups:[]},measurements:{truncated:false,series:[]},issueGroups:[],
    offer:{source:"test",destination,total:120,observedAt:time,validUntil:"2027-01-01T00:00:00Z"}};
  const job = {id,operation:"research",sequence:5,state:"Completed",report:null,events:null,
    cost:{state:"Settled",spentMicros:12,ceilingMicros:100}};
  const state = items => json({...job,reassessment:{basis:"current-evidence",items}});
  const {api} = await session(state([item]),state([item,{...item,offer:{...item.offer,total:125}}]),
    json({...job,id:other}),json({...job,cost:{...job.cost,spentMicros:101},report:{lang:"en",choices:[],gaps:[]}}));
  assert.equal((await api.job(id)).reassessment.items.length,1);
  for (let i=0;i<3;i++) await assert.rejects(api.job(id),{status:502});
});
test("library and notifications reject records that cannot be addressed",async () => {
  const row = {id,state:"Running",createdAt:time};
  const {api} = await session(json({items:[row],allowance:null,next:other}),
    json({items:[row,row],allowance:null,next:null}), json([{id}]), json([{}]));
  assert.equal((await api.library()).next,other);
  await assert.rejects(api.library(other),{status:502});
  await assert.rejects(api.notifications(),{status:502});
  await assert.rejects(api.watches(),{status:502});
});

for (const operation of ["stream", "submission", "watch"]) {
  test("Premium loss preserves the free collection after " + operation, async () => {
    let reads = 0, attempts = 0;
    const views = [];
    const controller = createAccount(async path => {
      const plan = reads === 0 ? "premium" : "free";
      if (path === "/api/v1/me") {
        reads++;
        return json({ plan, csrfToken: "token" }, 200, { "X-Session-Scope": scope });
      }
      if (path === "/api/v1/collection") return json([{variantId:"saved",available:true}]);
      if (path === "/api/v1/membership")
        return json({plan:reads === 1 ? "premium" : "free",state:"expired",cadence:null,paidUntil:null});
      if (/^\/api\/v1\/(research|watchlist)/.test(path)) {
        attempts++;
        return json({},403);
      }
      return json({});
    }, view => views.push(view));
    await controller.refresh();
    const api = actions(controller.session());
    const result = operation === "stream" ? api.follow(id, assert.fail) :
      operation === "watch" ? api.watches() : api.start("research", question);
    await assert.rejects(result, {status:403});
    assert.deepEqual([attempts, reads, api.signal.aborted, api.canRetry()], [1,2,true,false]);
    assert.equal(views.at(-1).period.plan, "free");
    assert.equal(views.at(-1).collection[0].variantId, "saved");
    assert.equal(views.filter(row => row.kind === "signed-out").length, 0);
  });
}
test("an unauthorized stream ends the session", async () => {
  const {api,history} = await session(json({},401));
  await assert.rejects(api.follow(id,assert.fail),{status:401});
  assert.equal(history.at(-1).kind,"signed-out");
});

test("unrelated refresh and collection changes cannot discard an uncertain reservation", async () => {
  let reject;
  const {api,controller,calls} = await session(() => new Promise((_, fail) => reject = fail), accepted("research",200));
  const sending = api.start("research", question);
  const failure = assert.rejects(sending, TypeError);
  const quiet = async () => {
    assert.equal(await controller.refresh(),false);
    assert.equal(await controller.setCollected("saved",true),false);
    assert.equal(await controller.setHistory(true),false);
    assert.equal(api.signal.aborted,false);
    assert.equal(calls.length,1);
  };
  await quiet();
  reject(new TypeError("receipt lost"));
  await failure;
  await quiet();
  await api.retry();
  assert.equal(calls[0].headers.get("Idempotency-Key"),calls[1].headers.get("Idempotency-Key"));
  assert.equal(await controller.refresh(),true);
});
