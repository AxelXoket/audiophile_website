import { test } from "node:test";
import assert from "node:assert/strict";
import { catalog, matchedReadings, parsePage } from "../app/catalog.ts";
import { connectorLabel, isConnection } from "../app/connections.ts";
import { authenticate } from "../app/access.ts";
import { watchJob } from "../app/research.ts";

const context = { lang: "tr", market: "DE", shipTo: "TR", currency: "EUR" };
const variant = { id: "s12-pro", brand: "sample", model: "test" };
const product = { variant, lowestTotal: null };
const signal = new AbortController().signal;
const headers = { "Cache-Control": "private, no-store" };
const json = (data, status = 200) => Response.json(data, { status, headers });
const fixture = (override = {}, inspect = () => {}) => catalog("https://sample.invalid", async request => {
  inspect(request);
  return json({ context, publicationVersion: 4, rightsVersion: 1, synthetic: true,
    asOf: "2026-12-19T10:00:00Z", displayUntil: "2026-12-19T10:02:00Z", data: [product], ...override });
});

test("market, destination and repeated filters remain independent", async () => {
  const params = new URLSearchParams("market=de&shipTo=tr&currency=eur&brand=one&brand=two&q=Planar");
  const query = parsePage("tr", params);
  const requests = [];
  await fixture({}, req => requests.push(req)).browse(query, signal);
  assert.equal(requests.length, 1);
  const request = requests[0];
  const url = new URL(request.url);
  assert.equal(url.pathname, "/api/v1/search");
  assert.deepEqual(url.searchParams.getAll("brand"), ["one", "two"]);
  for (const [key, value] of Object.entries(context)) assert.equal(url.searchParams.get(key), value);
  assert.equal(request.credentials, "omit");
  assert.equal(request.redirect, "error");
  assert.equal(request.cache, "no-store");
});

for (const extra of ["&market=GB", "&token=x", "&limit=51", "&sort=random", "&inStock=maybe"])
  test("invalid page " + extra, () => {
    const params = new URLSearchParams("market=DE&shipTo=FR&currency=EUR" + extra);
    assert.throws(() => parsePage("en", params), { status: 400 });
  });

for (const [name, change] of Object.entries({
  otherMarket: { context: { ...context, market: "TR" } },
  otherDestination: { context: { ...context, shipTo: "FR" } },
  otherLanguage: { context: { ...context, lang: "en" } },
  otherCurrency: { context: { ...context, currency: "USD" } },
  noDeadline: { displayUntil: null },
  expired: { displayUntil: "2026-12-19T10:00:00Z" },
  malformedDeadline: { displayUntil: "2027-02-30T10:05:00Z" },
  wrongRights: { rightsVersion: 0 },
  invalidPublication: { publicationVersion: 0 },
  missingVersion: { publicationVersion: null },
  duplicate: { data: [product, product] },
  negativePrice: { data: [{ ...product, lowestTotal: -1 }] },
  invalidCursor: { nextCursor: "cursor" },
  smallTotal: { total: 0 },
  brokenTotal: { total: 1.5 },
  wordyTotal: { total: "337" }
})) test("reject " + name, async () => {
  await assert.rejects(fixture(change).browse({ ...context, after: "cursor" }, signal), { status: 502 });
});

test("a list may say how many models match on all of its pages", async () => {
  for (const total of [undefined, null, 1, 337]) assert.equal((await fixture({ total }).browse(context, signal)).total, total);
});

test("reject unrelated comparison order", async () => {
  const data = [product, { ...product, variant: { ...variant, id: "other" } }];
  await assert.rejects(fixture({ data }).compare(context, ["other", variant.id], signal), { status: 502 });
});

test("only the requested product may supply the detail", async () => {
  await assert.rejects(fixture({ data: product }).product(context, "other", signal), { status: 502 });
});

test("reject a price for another destination under a valid envelope", async () => {
  const data = [{ expiresAt: "2026-12-19T10:02:00Z", grantVersion: 1, total: 80, quote: { variantId: variant.id, deliveryConfirmed: true,
    price: 80, tax: 0, shipping: 0, destination: { market: "DE", shipTo: "FR", currency: "EUR" } } }];
  await assert.rejects(fixture({ data }).prices(context, variant.id, signal), { status: 502 });
});

test("a partial total cannot be shown as a delivered price", async () => {
  const data = [{ expiresAt: "2026-12-19T10:02:00Z", grantVersion: 1, total: 80, quote: { variantId: variant.id, deliveryConfirmed: false,
    price: 80, tax: null, shipping: null, destination: { market: "DE", shipTo: "TR", currency: "EUR" } } }];
  await assert.rejects(fixture({ data }).prices(context, variant.id, signal), { status: 502 });
});

test("only complete totals match the quoted amounts", async () => {
  const quote = { variantId: variant.id, deliveryConfirmed: true,
    stock: null, price: 77.1, tax: 1.1, shipping: 1.1, destination: { market: "DE", shipTo: "TR", currency: "EUR" } };
  const prices = total => fixture({ data: [{ quote, total, alertEligible: false, expiresAt: "2026-12-19T10:02:00Z", grantVersion: 1 }] }).prices(context, variant.id, signal);
  const valid = prices(79.3);
  await assert.doesNotReject(valid);
  assert.equal((await valid).data[0].total, 79.3);
  await assert.rejects(prices(79.31), { status: 502 });
  await assert.rejects(prices(null), { status: 502 });
});

test("stale catalog read cannot publish", async () => {
  const old = new AbortController();
  const api = fixture({}, () => old.abort());
  await assert.rejects(api.browse(context, old.signal), { name: "AbortError" });
});

const login = { path: "/auth/login", body: { identifier: "fixture", password: "synthetic", remember: true } };
function authFixture(reply, calls) {
  return async (path, opts) => {
    calls.push(path);
    assert.equal(opts.credentials, "same-origin");
    assert.equal(opts.cache, "no-store");
    assert.equal(opts.redirect, "error");
    if (path === "/auth/session") return json({ csrfToken: "before" });
    if (path === "/api/v1/me") return json({ csrfToken: "after", plan: "free" });
    assert.equal(opts.headers["X-CSRF-Token"], "before");
    assert.equal(JSON.parse(opts.body).remember, true);
    return reply();
  };
}
test("sign-in requires a new session read", async () => {
  const calls = [];
  const res = await authenticate(authFixture(() => new Response(null, { status: 204, headers }), calls), login, signal);
  assert.equal(res.next, "member");
  assert.deepEqual(calls, ["/auth/session", "/auth/login", "/api/v1/me"]);
});
test("a second factor is not a session", async () => {
  const calls = [];
  const result = await authenticate(authFixture(() => json({ next: "authenticator" }, 202), calls), login, signal);
  assert.equal(result.next, "authenticator");
  assert.equal(calls.length, 2);
});
test("captcha is scoped to the attempted action", async () => {
  const captcha = action => authFixture(() => Response.json({ action, siteKey: "fixture", code: "captcha_required" },
    { status: 403, headers: { ...headers, "Content-Type": "application/problem+json" } }), []);
  assert.equal((await authenticate(captcha("login"), login, signal)).next, "captcha");
  await assert.rejects(authenticate(captcha("register"), login, signal), { status: 403 });
});
test("a reset and a new code each have their own answer", async () => {
  const seen = [];
  const send = reply => async (path, opts) => {
    if (path === "/auth/session") return json({ csrfToken: "before" });
    seen.push([path, opts.body, opts.headers["Content-Type"], opts.headers["X-CSRF-Token"]]);
    return reply();
  };
  const empty = (status, more = {}) => () => new Response(null, { status, headers: { ...headers, ...more } });
  const forgot = { path: "/auth/password/forgot", body: { email: "listener@example.invalid", language: "tr" } };
  const reset = { path: "/auth/password/reset", body: { code: "ABCD2345", password: "synthetic", confirmation: "synthetic" } };
  assert.equal((await authenticate(send(empty(202)), forgot, signal)).next, "reset");
  assert.equal((await authenticate(send(empty(204)), reset, signal)).next, "login");
  // A new registration code is asked for without a body.
  assert.equal((await authenticate(send(empty(202)), { path: "/auth/register/resend" }, signal)).next, "email");
  assert.deepEqual(seen.map(([path, body, type]) => [path, body && JSON.parse(body), type]), [[forgot.path, forgot.body, "application/json"],
    [reset.path, reset.body, "application/json"], ["/auth/register/resend", undefined, undefined]]);
  assert.deepEqual(seen.map(item => item[3]), ["before", "before", "before"]);
  // The human check of a reset answers to its own name only.
  const challenge = action => send(() => Response.json({ action, siteKey: "fixture", code: "captcha_required" },
    { status: 403, headers: { ...headers, "Content-Type": "application/problem+json" } }));
  assert.deepEqual(await authenticate(challenge("forgot"), forgot, signal), { next: "captcha", action: "forgot", siteKey: "fixture" });
  await assert.rejects(authenticate(challenge("login"), forgot, signal), { status: 403 });
  await assert.rejects(authenticate(challenge("forgot"), { path: "/auth/register/resend" }, signal), { status: 403 });
  // The success of another address is no answer, and a wait reaches the page.
  await assert.rejects(authenticate(send(empty(204)), forgot, signal), { status: 503 });
  await assert.rejects(authenticate(send(empty(202)), reset, signal), { status: 503 });
  await assert.rejects(authenticate(send(empty(429, { "Retry-After": "45" })), forgot, signal), { status: 429, retryAfter: 45 });
});
test("a refusal carries the reason of the server, and only a known one", async () => {
  const refuse = (body, type = "application/problem+json") => authFixture(() => new Response(body, { status: 401, headers: { ...headers, "Content-Type": type } }), []);
  const code = value => JSON.stringify({ code: value });
  for (const [send, reason] of [[refuse(code("account_not_found")), "account_not_found"], [refuse(code("password_wrong")), "password_wrong"],
    [refuse(code("anything else")), undefined], [refuse(code("password_wrong"), "application/json"), undefined], [refuse("{"), undefined]])
    await assert.rejects(authenticate(send, login, signal), { status: 401, reason });
});
test("a request that sends a mail waits longer than any other", async t => {
  const waits = t.mock.method(AbortSignal, "timeout").mock;
  const send = async path => path === "/auth/session" ? json({ csrfToken: "before" }) : new Response(null, { status: 503, headers });
  for (const [path, wait] of [["/auth/register", 20000], ["/auth/register/resend", 20000], ["/auth/password/forgot", 20000],
    ["/auth/login", 12000], ["/auth/verify-email", 12000], ["/auth/password/reset", 12000]]) {
    waits.resetCalls();
    await assert.rejects(authenticate(send, { path, body: {} }, signal), { status: 503 });
    assert.deepEqual(waits.calls.map(call => call.arguments[0]), [12000, wait], path);
  }
});
test("temporary errors never replay credentials", async () => {
  const calls = [];
  await assert.rejects(authenticate(authFixture(() => json({}, 429), calls), login, signal), { status: 429 });
  assert.equal(calls.length, 2);
});
test("reject a cacheable guest token", async () => {
  let count = 0;
  await assert.rejects(authenticate(async () => { count++; return Response.json({ csrfToken: "x" }); }, login, signal));
  assert.equal(count, 1);
});

const job = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const record = (sequence, state, id = job) => "event: status\nid: " + id + ":" + sequence + "\ndata: " +
  JSON.stringify({ id, eventId: id + ":" + sequence, type: "status", sequence, time: "2026-01-01T00:00:00Z", data: { state } }) + "\n\n";
const stream = value => new Response(value, { headers: { ...headers, "Content-Type": "text/event-stream" } });
test("reconnect resumes complete events without another job", async () => {
  const received = [], sent = [];
  await watchJob(job, signal, e => received.push(e.sequence), async (path, options) => {
    assert.equal(path, "/api/v1/research/" + job + "/events");
    assert.equal(options.method, "GET");
    sent.push(options.headers.get("Last-Event-ID"));
    return sent.length === 1 ? stream(record(1, "Created") + record(2, "Running").slice(0, -1)) :
      stream(record(1, "Created") + record(2, "Completed") + record(3, "Failed"));
  });
  assert.deepEqual(received, [1, 2]);
  assert.deepEqual(sent, [null, job + ":1"]);
});
test("recover a gap from current state", async () => {
  const received = [], paths = [];
  await watchJob(job, signal, e => received.push(e.state), async path => {
    paths.push(path);
    return path.endsWith("/events") ? stream(record(3, "Running")) :
      json({ id: job, sequence: 4, state: "Completed", operation: "research", events: null, report: null,
        cost: { state: "Settled", ceilingMicros: 100, spentMicros: 12 } });
  });
  assert.deepEqual(received, ["Completed"]);
  assert.equal(paths.length, 2);
});
test("a different job cannot replace private state", async () => {
  const received = [];
  await assert.rejects(watchJob(job, signal, e => received.push(e), async () =>
    stream(record(1, "Completed", job.replaceAll("a", "b")))), { status: 502 });
  assert.equal(received.length, 0);
});
test("an expired session stops the stream", async () => {
  let calls = 0;
  await assert.rejects(watchJob(job, signal, () => assert.fail(), async () => {
    calls++;
    return json({}, 401);
  }), { status: 401 });
  assert.equal(calls, 1);
});
test("changing sessions cancels pending events", async () => {
  const scope = new AbortController();
  const received = [];
  await assert.rejects(watchJob(job, scope.signal, e => received.push(e), async () => {
    scope.abort();
    return stream(record(1, "Completed"));
  }), { name: "AbortError" });
  assert.equal(received.length, 0);
});

test("a real February date remains a valid display bound", async () => {
  const displayUntil = "2027-02-28T10:05:00Z";
  assert.equal((await fixture({ displayUntil }).browse(context, signal)).displayUntil, displayUntil);
});

for (const condition of ["new", "used", "refurbished", "damaged", "unknown"]) {
  test("seller links and " + condition + " condition survive the product and offer reads", async () => {
    const url = "https://shop.example/p/1";
    const lowestOffer = { source:"shop", currency:"EUR", observedAt:"2026-12-19T09:59:59Z", condition, url };
    const data = { ...product, lowestTotal:75, lowestOffer };
    const detail = await fixture({data}).product(context,variant.id,signal);
    assert.deepEqual(detail.data.lowestOffer,lowestOffer);
    const quote = { variantId:variant.id, destination:{market:"DE",shipTo:"TR",currency:"EUR"},
      price:75,tax:0,shipping:0,stock:1,deliveryConfirmed:true,condition,url };
    const offer = { source:"shop", grantVersion:1,expiresAt:"2026-12-19T10:02:00Z",quote,total:75,alertEligible:true };
    const page = await fixture({data:[offer]}).prices(context,variant.id,signal);
    assert.deepEqual(page.data[0].quote,quote);
  });
}

test("seller links reject insecure or credential-bearing destinations", async () => {
  for (const url of ["http://shop.example/item","https://me@shop.example/item","javascript:void(0)"]) {
    const lowestOffer = { source:"shop", currency:"EUR", observedAt:"2026-12-19T09:59:59Z",condition:"used",url };
    const data = { ...product,lowestTotal:75,lowestOffer };
    await assert.rejects(fixture({data}).product(context,variant.id,signal),{status:502});
  }
});

test("video approval binds playback to one market, variant and display window", async () => {
  const clip = { variantId: variant.id, revision:"v1", market:"DE", videoId:"abcdefghijk", channel:"Studio",
    lang:"en", publishedAt:"2025-10-03T00:00:00Z", checkedAt:"2026-12-19T09:59:00Z",
    expiresAt:"2026-12-19T10:02:00Z", method:"comparison", disclosure:"sample" };
  const read = fields => fixture({ data:{ ...product, reviewVideo:{ ...clip,...fields } } })
    .product(context, variant.id, signal);
  assert.deepEqual((await read({})).data.reviewVideo, clip);
  for (const invalid of [{ market:"TR" }, { variantId:"other" }, { revision:"" }, { videoId:"abcdefghij/" },
    { videoId:"abcdefghijk?autoplay=1" }, { channel:" " }, { method:"promo" }, { disclosure:null },
    { lang:"english" }, { url:"https://other.invalid" }, { checkedAt:"2026-12-19T10:00:01Z" },
    { expiresAt:"2026-12-19T10:01:59Z" }, { expiresAt:"2026-12-26T09:59:01Z" },
    { publishedAt:"2026-12-19T09:59:01Z" }]) await assert.rejects(read(invalid), { status:502 });
});

test("opinion counts match their live documents", async () => {
  const link = (path, fields) => ({ source:"forum", url:"https://forum.invalid/threads/"+path, license:"terms",
    observedAt:"2026-12-19T09:00:00Z", expiresAt:"2026-12-19T10:02:00Z", ...fields });
  const group = { variantId:variant.id, revision:"r.1", category:"community", topic:"comfort", setting:"glasses",
    positive:1, mixed:1, negative:0, references:[link(1,{summary:"é".repeat(256),posted:"2019-12-18"}),link(2)] };
  const read = change => fixture({ data:{ ...product, opinions:[{ ...group, ...change }] } }).product(context, variant.id, signal);
  assert.deepEqual((await read({})).data.opinions,[group]);
  // A document can be read on the day it was written. The record of that look may hold a day alone.
  for (const fields of [{posted:"2026-12-19"},{posted:"2026-12-19",observedAt:"2026-12-19T00:00:00Z"}])
    assert.equal((await read({references:[link(1,fields),link(2)]})).data.opinions[0].references[0].posted,"2026-12-19");
  assert.equal((await fixture({ data:product }).product(context, variant.id, signal)).data.opinions,undefined);
  for (const change of [{variantId:"other"},{topic:null},{setting:undefined},{positive:2},{positive:2,mixed:0,negative:-1,references:[link(1)]},
    {positive:0.5,mixed:1.5},{references:undefined},{positive:0,mixed:0,references:[]},
    ...[{url:"http://forum.invalid/threads/1"},{expiresAt:"2026-12-19T10:01:59Z"},{observedAt:"2026-12-19T10:00:01Z"},
      {summary:" "},{summary:"x".repeat(257)},{summary:null},{license:""},
      {posted:"2026-12-20"},{posted:"2026-02-30"},{posted:""},{posted:null},{posted:["2019-12-18"]},{posted:"2019-12-18T00:00:00Z"}].map(fields => ({references:[link(1,fields),link(2)]}))])
    await assert.rejects(read(change),{status:502},JSON.stringify(change).slice(0,120));
  await assert.rejects(fixture({ data:{ ...product, opinions:{} } }).product(context, variant.id, signal),{status:502});
  await assert.rejects(readLinks(connection()).then(() => fixture({ data:[{ ...product, fields:[connection()], opinions:[{ ...group, revision:"r.2" }] }] })
    .browse(context, signal)),{status:502});
});

function connection(kind = "device-plug", label = "3.5mm+4.4mm") {
  return { value: {kind, unit: "category", label, revision: "r.1", curve:null, number:null},
    proofs: ["a", "b"].map(source => ({
      source, license:"demo", url:"https://" + source + ".invalid/model", sourceVersion:1, fieldVersion:2,
      digest:source.repeat(64), observedAt:"2026-12-19T09:00:00Z", expiresAt:"2026-12-19T10:05:00Z"
    })), incompatibleWith: [] };
}
const readLinks = (...fields) => fixture({data:[{...product, fields}]}).browse(context, signal);

test("independent cable ends and wireless links can coexist", async () => {
  const fields = [connection(),connection("headphone-plug","dual-a2dc"),connection("wireless","bluetooth")];
  assert.deepEqual((await readLinks(...fields)).data[0].fields,fields);
  for (const field of fields) assert.deepEqual((await readLinks(field)).data[0].fields,[field]);
});

test("connection categories reject unknown, repeated and misdirected plugs", async () => {
  for (const label of ["",null,"4.4mm+3.5mm","3.5mm+3.5mm","3.5mm+","dual-a2dc","bluetooth","3.5mm\n"])
    await assert.rejects(readLinks(connection("device-plug",label)), {status:502});
  await assert.rejects(readLinks(connection("wireless","4.4mm")), {status:502});
  await assert.rejects(readLinks(connection("headphone-plug","bluetooth")), {status:502});
});

test("connection evidence stays current and on one hardware revision", async () => {
  for (const update of [
    f => f.proofs = [], f => f.proofs[1].digest = "a",
    f => f.proofs[1].source = "a", f => f.proofs[1].url = "javascript:alert(1)",
    f => f.proofs[1].fieldVersion = 0, f => f.proofs[0].sourceVersion = -1,
    f => f.proofs[1].observedAt = "2026-12-19T10:00:01Z",
    f => f.proofs[0].expiresAt = "2026-12-19T10:01:59Z",
    f => f.value.revision = "", f => f.value.unit = "g", f => f.value.number = 1
  ]) {
    const row = connection();
    update(row);
    await assert.rejects(readLinks(row), {status:502});
  }
  await assert.rejects(readLinks(connection(),connection()), {status:502});
  const other = connection("wireless","bluetooth");
  other.value.revision="r.2";
  await assert.rejects(readLinks(connection(),other), {status:502});
});

test("connections cannot mix with other hardware revisions", async () => {
  const impedance = connection();
  impedance.value = {kind:"impedance",revision:"r.1",unit:"ohm",number:32,label:null,curve:null};
  const compatibility = {variantId:variant.id,revision:"r.1",truncated:false,results:[
    {feature:"anc",supported:false,setup:{platform:"android",osVersion:"14",device:"phone",firmware:"1",
      region:"DE",app:"none",appVersion:"none",transport:"analog",setting:"not-applicable"},proofs:connection().proofs}
  ]};
  const read = data => fixture({data:{...product, ...data}}).product(context,variant.id,signal);
  const fields = [impedance, connection()];
  for (const invalid of [[null,connection()],{},[{...connection(),proofs:[null]}]])
    await assert.rejects(read({fields:invalid}), {status:502});
  assert.deepEqual((await read({fields,compatibility})).data.fields, fields);
  await assert.rejects(read({fields,compatibility:{...compatibility, revision:"r.3"}}), {status:502});
  impedance.value.revision = "r.2";
  await assert.rejects(read({fields}), {status:502});
  await assert.rejects(read({fields:[...fields].reverse()}), {status:502});
  delete impedance.value.revision;
  await assert.rejects(read({fields}), {status:502});
});

test("one source is enough for a connection", async () => {
  // The database decides whether a value needs a second document. A page that asked for one of its own would close the whole list.
  const field = connection();
  field.proofs.pop();
  assert.deepEqual((await readLinks(field)).data[0].fields,[field]);
});

test("connector codes must fit their physical end",async () => {
  for (const [kind, codes] of Object.entries({"headphone-plug": ["mini-xlr", "mini-xlr-3", "dual-mini-xlr-4", "lemo", "dual-3.5mm-lock", "2pin-0.78mm", "2pin-0.78mm-recessed", "ath-im-2pin", "sennheiser-ie-pro", "sennheiser-ie40-pro", "sony-ex-screw", "dual-sennheiser-2pin", "odu", "dual-2.5mm-lock"], "device-plug": ["walkman-5pole"]})) {
    for (const code of codes) {
      const field = connection(kind,code);
      assert.deepEqual((await readLinks(field)).data[0].fields,[field]);
      assert.ok(connectorLabel(kind,code,true));
      await assert.rejects(readLinks(connection(kind === "device-plug" ? "headphone-plug" : "device-plug",code)), {status:502});
    }
  }
});

test("connector lookup rejects coerced property keys",() => {
  for (const kind of [["wireless"],["device-plug"],["headphone-plug"]]) {
    assert.equal(isConnection(kind),false);
    assert.equal(connectorLabel(kind,"bluetooth",false),null);
  }
});

test("a non-string field kind rejects the complete malformed result",async () => {
  for (const kind of [["wireless"],["weight"],null,{}])
    await assert.rejects(readLinks(connection(kind,"bluetooth")), {status:502});
});

test("match every measurement to the corresponding hardware revision",async () => {
  const read = async revision => {
    const field = connection();
    field.value = {kind:"isolation",revision,unit:"dB",number:null,label:null,curve:{
      method:"sweep",methodVersion:"3",rig:"rig",calibration:"A",software:"R",fit:"flat",channel:"left",
      baseline:"raw",uncertainty:null,points:[{hz:100,value:1},{hz:200,value:2}]}};
    return (await fixture({data:[field]}).measurements(context,variant.id,signal)).data;
  };
  const rows = ["r.1","r.2"].map(revision => {
    const field = connection();
    field.value.revision = revision;
    return {...product,fields:[field]};
  });
  const one = await read("r.1"), two = await read("r.2");
  assert.equal(matchedReadings(rows[0],one),one);
  assert.equal(matchedReadings(rows[1],two),two);
  assert.equal(matchedReadings(rows[0],null),null);
  assert.deepEqual(matchedReadings(rows[1],[]),[]);
  for (const [index, data] of [[0,two],[1,one],[0,[...one,...two]],[1,[...two,...one]]])
    assert.throws(() => matchedReadings(rows[index],data),{status:409});
});

test("measurement checks continue after the last connection disappears",() => {
  const field=connection();
  field.value={kind:"impedance",revision:"r.1",number:32,unit:"ohm",curve:null,label:null};
  const readings=["r.1","r.2"].map(revision=>({value:{revision}}));
  const row={...product,fields:[field]};
  assert.deepEqual(matchedReadings(row,[readings[0]]),[readings[0]]);
  assert.throws(()=>matchedReadings(row,[readings[1]]),{status:409});
  assert.throws(()=>matchedReadings(product,readings),{status:409});
});

test("compatibility anchors measurements without connection fields",() => {
  const row={...product,fields:[],compatibility:{revision:"r.1"}};
  const same=[{value:{revision:"r.1"}}];
  assert.equal(matchedReadings(row,same),same);
  assert.equal(matchedReadings(row,null),null);
  assert.throws(()=>matchedReadings(row,[{value:{revision:"r.2"}}]),{status:409});
  assert.throws(()=>matchedReadings({...row,fields:same,compatibility:{revision:"r.2"}},same),{status:409});
});

test("other product evidence checks the same physical revision",() => {
  const same=[{value:{revision:"r.1"}}];
  const older={revision:"r.0"};
  for (const proof of [{reviewVideo:older},{editorial:[older]},{reviews:[older]},{opinions:[older]}]) {
    assert.throws(()=>matchedReadings({...product,...proof},same),{status:409});
  }
});

test("a catalog address is HTTPS, or a plain one on this computer",() => {
  for (const origin of ["https://shop.example","https://127.0.0.1:7443","http://127.0.0.1:5080"]) assert.ok(catalog(origin).browse);
  for (const origin of ["http://shop.example","http://localhost:5080","http://127.0.0.1.shop.example","http://127.0.0.2:5080",
    "http://127.0.0.1:5080/","https://shop.example/path"]) assert.throws(() => catalog(origin),{status:503},origin);
});
