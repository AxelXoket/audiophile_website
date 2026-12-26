import { test } from "node:test";
import assert from "node:assert/strict";
import { accountMemory, createAccount } from "../app/account.ts";
import { actions, providerNames, questionFrom } from "../app/actions.ts";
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
  const history = [], calls = [], server = { closed: false };
  const controller = createAccount(async (path, init) => {
    const headers = new Headers(init.headers);
    if (path === "/api/v1/me" && init.method === "GET")
      return server.closed ? new Response(null, { status: 401, headers: cache }) :
        json({ plan: "premium", csrfToken: "bound" }, 200, { "X-Session-Scope": scope });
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
  }, state => history.push(state), false, accountMemory());
  assert.equal(await controller.refresh(), true);
  return { api:actions(controller.session()), calls, controller, history, server };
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
    assert.deepEqual(history.at(-1),{kind:"signed-out"});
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
// Sign-out, account removal, a history row and the two-step steps are not Premium paths.
for (const [name,act,parting] of [["history deletion",api => api.eraseHistory(id)],["sign-out",api => api.leave("current"),true],
    ["sign-out everywhere",api => api.leave("all"),true],["account removal",api => api.leave("erase"),true],
    ["two-step setup",api => api.setup()],["two-step state",api => api.twoStep()]])
  for (const closed of [false,true])
    test("a refused " + name + (closed ? " from a closed session signs the page out" : " keeps an open session"), async () => {
      const {api,history,server,calls} = await session(() => { server.closed = closed; return json({},403); });
      await assert.rejects(act(api),{status:403});
      assert.equal(calls.length,1);
      // A reader on the way out is not told that the session ended.
      if (closed) assert.deepEqual(history.at(-1),parting ? {kind:"signed-out"} : {kind:"signed-out",ended:true});
      else {
        // The page is a member page again, and nothing told the reader that the session ended.
        assert.equal(history.at(-1).kind,"member");
        assert.equal(history.filter(view => view.kind === "signed-out").length,0);
      }
      // The refused closure sends nothing more.
      await assert.rejects(api.notifications(),{name:"AbortError"});
    });
test("the two-step state is one boolean and nothing else", async () => {
  const {api,calls} = await session(json({enabled:true}),json({enabled:false}),json({enabled:"yes"}),
    json({enabled:true,secret:"A"}),json({}));
  assert.equal(await api.twoStep(),true);
  assert.equal(await api.twoStep(),false);
  assert.deepEqual(calls.map(call => [call.method,call.path]),Array(2).fill(["GET","/api/v1/authenticator"]));
  for (let i = 0; i < 3; i++) await assert.rejects(api.twoStep(),{status:502});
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
test("same variant with a different offer cannot enter a reassessment twice", async t => {
  t.mock.method(Date,"now",()=>Date.parse(time));
  const item = {variantId:"test",facts:[],opinions:{truncated:false,groups:[]},measurements:{truncated:false,series:[]},issueGroups:[],
    offer:{source:"test",destination,total:120,observedAt:time,validUntil:"2027-01-01T00:00:00Z"}};
  const job = {id,operation:"research",sequence:5,state:"Completed",report:null,events:null,
    cost:{state:"Settled",spentMicros:12,ceilingMicros:100}};
  const state = items => json({...job,reassessment:{basis:"current-evidence",items}},200,{Date:header});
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
    }, view => views.push(view), false, accountMemory());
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
  assert.deepEqual(history.at(-1),{kind:"signed-out",ended:true});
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

for (const provider of ["openrouter", "claude", "openai", "gemini", "deepseek"]) {
  test("research pins " + provider + " across a lost receipt", async () => {
    const form = new FormData();
    form.set("question", "Comfort");
    form.set("provider", provider);
    const body = questionFrom(form);
    assert.equal(body.provider, provider);
    const { api, calls } = await session(() => { throw new TypeError("lost"); }, accepted("research", 200));
    await assert.rejects(api.start("research", body), TypeError);
    delete body.provider;
    await api.retry();
    assert.equal(JSON.parse(calls[0].body).provider, provider);
    assert.equal(calls[1].body, calls[0].body);
    assert.equal(calls[1].headers.get("Idempotency-Key"), calls[0].headers.get("Idempotency-Key"));
  });
}

test("provider selection stays out of chat and active listening rules", async () => {
  const { api, calls } = await session(accepted("research"));
  const body = { ...question, provider: "claude" };
  assert.throws(() => api.start("assistant", body), {status:422});
  assert.throws(() => api.start("research", { ...body, preferences: [
    { field:"form", importance:"prefer", value:"over-ear" }] }), {status:422});
  for (const provider of ["local", "Claude", "openai ", null, "https://example.invalid", ""]) {
    assert.throws(() => api.start("research", { ...body, provider }), {status:422});
  }
  assert.equal(calls.length, 0);
  await api.start("research", question);
  assert.equal(Object.hasOwn(JSON.parse(calls[0].body), "provider"), false);
});

test("the library only offers distinct, known research providers", async () => {
  const page = providers => json({ items: [], next: null, allowance: { asOf: time,
    dailyRemainingMicros: 100, monthlyRemainingMicros: 200, openSlots: 1, researchCeilingMicros: 12, providers } });
  const { api } = await session(page(["openai", "openai"]), page(["unknown"]), page(null), page(["gemini"]));
  for (let i = 0; i < 3; i++) await assert.rejects(api.library(), {status:502});
  assert.deepEqual((await api.library()).allowance.providers, ["gemini"]);
});

test("a retired selection releases the key but an ambiguous 503 keeps it", async () => {
  const { api, calls } = await session(json({},409), json({},503), accepted("research",200));
  await assert.rejects(api.start("research", { ...question, provider: "claude" }), {status:409});
  assert.equal(api.canRetry(), false);
  await assert.rejects(api.start("research", { ...question, provider: "openai" }), {status:503});
  assert.equal(api.canRetry(), true);
  await api.retry();
  const keys = calls.map(c => c.headers.get("Idempotency-Key"));
  assert.notEqual(keys[0], keys[1]);
  assert.equal(keys[1], keys[2]);
  assert.deepEqual(calls.map(c => JSON.parse(c.body).provider), ["claude","openai","openai"]);
});

const allowance = { defaultProvider: "local", assistantCeilingMicros: 20, researchCeilingMicros: 100,
  dailyRemainingMicros: 200, monthlyRemainingMicros: 500, openSlots: 2, asOf: time, providers: ["gemini"] };

test("research retries carry the exact confirmed price and selected route", async () => {
  const { api, calls } = await session(json({},503), accepted("research",200));
  const body = { ...question, provider: "gemini" };
  const offer = structuredClone(allowance);
  const confirmed = api.quote("research", body, offer);
  assert.deepEqual(confirmed.confirmation, { route:"gemini", ceilingMicros:100 });
  await assert.rejects(api.start("research", confirmed), {status:503});
  offer.researchCeilingMicros++;
  confirmed.confirmation.ceilingMicros = 1;
  await api.retry();
  assert.equal(calls[0].body, calls[1].body);
  assert.deepEqual(JSON.parse(calls[1].body).confirmation, { route:"gemini", ceilingMicros:100 });
  assert.equal(calls[0].headers.get("Idempotency-Key"), calls[1].headers.get("Idempotency-Key"));
});

test("a changed default releases the pending request before a new choice", async () => {
  const { api, calls } = await session(json({},409), accepted("assistant"));
  await assert.rejects(api.start("research", api.quote("research", question, allowance)), {status:409});
  assert.equal(api.canRetry(), false);
  const next = api.quote("assistant", question, { ...allowance, defaultProvider:"openrouter" });
  await api.start("assistant", next);
  assert.deepEqual(calls.map(row => JSON.parse(row.body).confirmation), [
    { route:"local", ceilingMicros:100 }, { route:"openrouter", ceilingMicros:20 }
  ]);
  assert.notEqual(calls[0].headers.get("Idempotency-Key"), calls[1].headers.get("Idempotency-Key"));
});

test("private preferences require local processing before confirmation", async () => {
  const { api, calls } = await session();
  const rule = { field:"form", importance:"must", value:"over-ear" };
  const body = { ...question, preferences:[rule] };
  const remote = { ...allowance, defaultProvider:"openrouter" };
  assert.throws(() => api.quote("research", body, remote), {status:409});
  assert.equal(api.quote("research", body, allowance).confirmation.route, "local");
  assert.throws(() => api.quote("research", { ...question, provider:"claude" }, allowance), {status:409});
  assert.equal(calls.length, 0);
  assert.equal(api.canRetry(), false);
});

test("unrepresentable or incomplete reservation offers cannot be confirmed", async () => {
  const { api, calls } = await session();
  const limit = Number.MAX_SAFE_INTEGER;
  assert.equal(api.quote("research", question, { ...allowance, researchCeilingMicros:limit }).confirmation.ceilingMicros, limit);
  for (const offer of [{ researchCeilingMicros:limit+1 }, { defaultProvider:"other" }, { defaultProvider:undefined }])
    assert.throws(() => api.quote("research", question, { ...allowance, ...offer }), {status:409});
  assert.throws(() => api.start("research", { ...question, confirmation:{route:"local",ceilingMicros:limit+1} }), {status:422});
  assert.equal(calls.length, 0);
});

test("the allowance rejects malformed confirmation terms before submission", async () => {
  const page = patch => json({ items:[], next:null, allowance:{ ...allowance, ...patch } });
  const { api } = await session(page({defaultProvider:"other"}),page({assistantCeilingMicros:0}),
    page({assistantCeilingMicros:undefined}),page({assistantCeilingMicros:101}),page({}));
  for (let i = 0; i < 4; i++) await assert.rejects(api.library(), {status:502});
  assert.deepEqual((await api.library()).allowance, allowance);
});

const declined = { status:503, type:"/problems/reservation-declined" };
const problem = (body = declined, extra = {}) => json(body,503,{"Content-Type":"application/problem+json",...extra});

test("a definitive refresh refusal releases the account and permits a new request", async () => {
  const {controller,calls} = await session(problem(), accepted("research"), empty());
  const locks = [], memory = {};
  const api = actions(controller.session(), flag => locks.push(flag), memory);
  await assert.rejects(api.renew(id,100), {status:503});
  assert.equal(api.canRetry(),false);
  assert.equal(memory.saved,undefined);
  assert.deepEqual(locks,[true,false]);
  await api.start("research",api.quote("research",question,allowance));
  assert.notEqual(calls[0].headers.get("Idempotency-Key"),calls[1].headers.get("Idempotency-Key"));
  assert.equal(await controller.setCollected("saved",true),true);
  assert.equal(calls[2].path,"/api/v1/collection/saved");
});

test("only a private, typed 503 refusal can release a pending refresh", async () => {
  for (const reply of [problem({status:503}), problem({...declined,status:500}),
    problem({...declined,type:declined.type+"-other"}), json(declined,503),
    problem(declined,{"Cache-Control":"private"}),
    problem(declined,{"Cache-Control":"no-store"}),
    problem(declined,{"Cache-Control":"public, no-store"}),
    problem(declined,{"Cache-Control":"private, PUBLIC, no-store"}),
    problem(declined,{"Cache-Control":"public"}), new Response("{",{status:503,
      headers:{...cache,"Content-Type":"application/problem+json"}}),
    json(declined,502,{"Content-Type":"application/problem+json"})]) {
    const {api,controller,calls} = await session(reply,accepted("research",200));
    await assert.rejects(api.renew(id,100));
    assert.equal(api.canRetry(),true);
    assert.equal(await controller.setCollected("saved",true),false);
    await api.retry();
    assert.equal(calls[0].headers.get("Idempotency-Key"),calls[1].headers.get("Idempotency-Key"));
    assert.equal(calls[0].body,calls[1].body);
  }
});

test("a quota retry uses the same confirmation until a conflict releases it", async () => {
  for (const change of [{defaultProvider:"openrouter"},{researchCeilingMicros:101}]) {
    const {api,calls} = await session(json({},429,{"Retry-After":"60"}),json({},409),accepted("research"));
    const first = api.quote("research",question,allowance);
    await assert.rejects(api.start("research",first),{status:429,retryAfter:60});
    const next = api.quote("research",question,{...allowance,...change});
    assert.throws(() => api.start("research",next),{status:409});
    await assert.rejects(api.retry(),{status:409});
    assert.equal(api.canRetry(),false);
    await api.start("research",next);
    const keys = calls.map(c => c.headers.get("Idempotency-Key"));
    assert.equal(calls.length,3);
    assert.equal(keys[0],keys[1]);
    assert.notEqual(keys[1],keys[2]);
    assert.equal(calls[0].body,calls[1].body);
    assert.deepEqual(JSON.parse(calls[1].body).confirmation,first.confirmation);
    assert.deepEqual(JSON.parse(calls[2].body).confirmation,next.confirmation);
    assert.notDeepEqual(first.confirmation,next.confirmation);
  }
});

test("named providers must match the confirmed route", async () => {
  const names = Object.keys(providerNames);
  assert.equal(names.length,5);
  for (const provider of names) {
    const body = {...question,provider};
    const {api,calls} = await session(accepted("research"),accepted("research"));
    await api.start("research",body);
    for (const route of [...names,"local"]) {
      const confirmed = {...body,confirmation:{route,ceilingMicros:100}};
      if (route === provider) await api.start("research",confirmed);
      else assert.throws(() => api.start("research",confirmed), {status:422});
    }
    assert.equal(calls.length,2);
    assert.equal(JSON.parse(calls[1].body).confirmation.route,provider);
  }
});

const refusalJson = JSON.stringify(declined);
for (const [field, bytes] of [
  ["duplicate status", '{"status":500,' + refusalJson.slice(1)],
  ["duplicate type", '{"type":"about:blank",' + refusalJson.slice(1)],
  ["escaped duplicate", '{"\\u0074ype":"about:blank",' + refusalJson.slice(1)],
  ["invalid UTF-8", Uint8Array.from([...new TextEncoder().encode('{"title":"'), 255,
    ...new TextEncoder().encode('",' + refusalJson.slice(1))])]
]) {
  test("a refusal with " + field + " preserves the original request", async () => {
    const reply = new Response(bytes,{status:503,headers:{...cache,"Content-Type":"application/problem+json"}});
    const {controller,calls} = await session(reply,accepted("research",200));
    const locks = [], memory = {};
    const api = actions(controller.session(), flag => locks.push(flag), memory);
    await assert.rejects(api.renew(id,100),{status:503});
    assert.equal(api.canRetry(),true);
    assert.equal(memory.saved.attempt.key,calls[0].headers.get("Idempotency-Key"));
    assert.deepEqual(locks,[true]);
    assert.equal(await controller.setCollected("saved",true),false);
    await api.retry();
    assert.equal(calls[0].body,calls[1].body);
    assert.equal(calls[0].headers.get("Idempotency-Key"),calls[1].headers.get("Idempotency-Key"));
    assert.deepEqual(locks,[true,false]);
    assert.equal(memory.saved,undefined);
  });
}

test("private quotes keep the condition and link together in notifications and advice", async t => {
  t.mock.method(Date,"now",()=>Date.parse(time));
  const quote = { source: "shop", condition: "used", url: "https://shop.example/used", total: 100,
    destination, observedAt: time, validUntil: "2027-01-01T00:00:00Z" };
  const alert = details => json([{ id, watchId: other, read: false, topic: "alternative", destination,
    occurredAt: time, variantId: "item", alternative: "second", details: { ...quote, alternativeCondition: "new",
      alternativeUrl: "https://shop.example/new", alternativeSource: "shop", alternativeTotal: 90, ...details } }]);
  const result = offer => json({ id, operation:"research", sequence:5, state:"Completed", events:null,
    cost:{state:"Settled",spentMicros:12,ceilingMicros:100}, report: { lang:"en", gaps:[],
      choices:[{ variantId:"item", reason:"within-budget", offer }] } },200,{Date:header});
  const {api} = await session(alert({}), result(quote), alert({condition:"mint"}), alert({url:"http://shop.example"}),
    alert({alternativeUrl:"https://wrong@shop.example"}), alert({alternativeCondition:"untested"}),
    result({...quote,condition:"mint"}),result({...quote,url:"http://shop.example"}));
  const details = (await api.notifications())[0].details;
  assert.equal(details.condition, "used");
  assert.equal(details.alternativeUrl, "https://shop.example/new");
  assert.deepEqual((await api.job(id)).report.choices[0].offer, quote);
  for (let i = 0; i < 4; i++) await assert.rejects(api.notifications(), {status:502});
  for (let i = 0; i < 2; i++) await assert.rejects(api.job(id), {status:502});
});

const clock = Date.parse(time);
const header = new Date(clock).toUTCString();
const reading = {
  id,operation:"research",sequence:5,state:"Completed",events:null,
  cost:{state:"Settled",spentMicros:12,ceilingMicros:100},report:null
};
const timedOffer = {source:"shop",destination,total:120,observedAt:time,validUntil:new Date(clock+10_000).toISOString()};
const ranked = {...reading,report:{lang:"en",gaps:[],choices:[{variantId:"item",reason:"wireless",offer:timedOffer}]}};
const update = {...reading,reassessment:{basis:"current-evidence",items:[{
  variantId:"item",offer:null,opinions:{truncated:false,groups:[]},measurements:{truncated:false,series:[]},issueGroups:[],
  facts:[{kind:"weight",label:null,number:204,unit:"g",proofs:[{source:"lab",url:"https://example.org/lab",
    observedAt:time,expiresAt:timedOffer.validUntil}]}]
}]}};
for (const [label,stamp] of [
  ["missing",null],["invalid","invalid"],["numeric","0"],["local",time],
  ["duplicate",header+", "+header],["calendar","Mon, 31 Feb 2025 00:00:00 GMT"],
  ["weekday",header.replace(/^\w+/,header.startsWith("Tue")?"Wed":"Tue")]
]) test("Hide both kinds of evidence for a " + label + " server date", async t => {
  t.mock.method(Date,"now",()=>clock-60000);
  const headers=stamp===null?{}:{Date:stamp};
  const {api,calls}=await session(json(ranked,200,headers),json(update,200,headers),json(reading,200,headers));
  for(let i=0;i<2;i++){
    const view=await api.readJob(id);
    assert.equal(view.remaining,0);
    assert.deepEqual(view.job,reading);
  }
  const status=await api.readJob(id);
  assert.ok(status.remaining>0);
  assert.deepEqual(status.job,reading);
  assert.deepEqual(calls.map(c=>c.method),["GET","GET","GET"]);
});
for(const [name,skew,progress,remaining] of [
  ["slow with a current server clock",-60000,0,9000],
  ["slow at server expiry",-60000,10000,0],
  ["ahead before expiry",9999,0,1],
  ["ahead at expiry",10000,0,0]
]) test("Limit evidence when the device is "+name,async t=>{
  t.mock.method(Date,"now",()=>clock+skew);
  const date={Date:new Date(clock+progress).toUTCString()};
  const {api}=await session(json(ranked,200,date),json(update,200,date));
  for (const row of [ranked,update]) {
    const result=await api.readJob(id);
    assert.equal(result.remaining,remaining);
    assert.deepEqual(result.job,remaining?row:reading);
  }
});
