import { test } from "node:test";
import assert from "node:assert/strict";
import { either } from "../app/account.ts";
import { catalog, parsePage } from "../app/catalog.ts";
import { watchJob } from "../app/research.ts";

const id = "dddddddd-dddd-dddd-dddd-dddddddddddd";
const signal = new AbortController().signal;
const headers = { "Cache-Control": "no-store" };
const json = body => Response.json(body, { headers });
const stream = (sequence, time = "2026-12-19T00:00:00Z") => {
  const eventId = id + ":" + sequence;
  return new Response("event: status\nid: " + eventId + "\ndata: " + JSON.stringify({
    id, eventId, sequence, type: "status", time, data: { state: "Running" }
  }) + "\n\n", { headers: { ...headers, "Content-Type": "text/event-stream" } });
};
const gone = () => new Response(null, { status: 410, headers });
const done = () => new Response(null, { status: 204, headers });
const instant = () => Promise.resolve();

test("without AbortSignal.any a request still ends with the first of its signals, for the reason of that one", () => {
  const { any } = AbortSignal, page = new AbortController(), limit = new AbortController();
  delete AbortSignal.any;
  try {
    const both = either(page.signal, limit.signal);
    assert.equal(both.aborted, false);
    limit.abort("too late");
    page.abort("left");
    assert.deepEqual([both.aborted, both.reason, either(new AbortController().signal, page.signal).reason], [true, "too late", "left"]);
  } finally { AbortSignal.any = any; }
});

test("resume waits five times without resubmitting work", async () => {
  const waits = [], methods = [];
  await assert.rejects(watchJob(id, signal, assert.fail, async (_, init) => {
    methods.push(init.method);
    throw new TypeError("disconnected");
  }, 0, async ms => waits.push(ms)), { status: 503 });
  assert.deepEqual(waits, [1000, 2000, 4000, 8000, 16000]);
  assert.deepEqual(methods, Array(6).fill("GET"));
});
const snapshot = (sequence, state) => json({ id, sequence, state, operation: "research",
  events: null, report: null, cost: state === "Completed"
    ? { state:"Settled", ceilingMicros:100, spentMicros:12 }
    : { state:"Reserved", ceilingMicros:100, spentMicros:null } });

for (const offset of [1, 2]) test("ignore snapshot behind or at accepted sequence " + offset, async () => {
  const received = [], requests = [], queue = [stream(4), gone(), snapshot(offset + 2, offset === 1 ? "Queued" : "Running"), done()];
  await watchJob(id, signal, x => received.push(x.sequence), async (_, init) => {
    requests.push(init.headers.get("Last-Event-ID"));
    return queue.shift();
  }, 3, instant);
  assert.deepEqual(received, [4]);
  assert.equal(requests.at(-1), id + ":4");
});
test("recover an invalid initial future cursor", async () => {
  const received = [], queue = [gone(), snapshot(5, "Completed")];
  await watchJob(id, signal, x => received.push(x.sequence), async () => queue.shift(), 6, instant);
  assert.deepEqual(received, [5]);
});
test("a malformed event time cannot advance the cursor", async () => {
  await assert.rejects(watchJob(id, signal, assert.fail, async () => stream(1, "invalid"), 0, instant), { status: 502 });
});

const context = { lang: "en", market: "DE", shipTo: "TR", currency: "EUR" };
const variant = { id: "model", brand: "Demo", model: "Unit" };
const page = { variant, lowestTotal: null };
const api = (data, act = () => {}, displayUntil = "2026-12-19T00:01:00Z") => catalog("https://test.invalid", async req => {
  act(req);
  return json({ context, synthetic: true, publicationVersion: 1, rightsVersion: 1,
    asOf: "2026-12-19T00:00:00Z", displayUntil, data });
});
test("filter values match the normalized public query", async () => {
  const parsed = parsePage("en", new URLSearchParams("market=de&shipTo=TR&currency=EUR&brand=b&brand=A&brand=B&limit=2&after=old"));
  let url;
  await api([], req => url = new URL(req.url)).browse(parsed, signal);
  assert.deepEqual(url.searchParams.getAll("brand"), ["a", "b"]);
  assert.deepEqual([...url.searchParams.keys()], [...url.searchParams.keys()].sort());
  // The filter answer covers the market, whatever the list beside it is narrowed by.
  await api({ brands: [], forms: [] }, req => url = new URL(req.url)).filters(parsed, signal);
  assert.deepEqual([...url.searchParams.keys()], ["currency", "lang", "market", "shipTo"]);
});
test("an amount lies above zero and ends at a billion", () => {
  for (const name of ["maxWeight", "maxTotal"]) {
    const read = value => parsePage("en", new URLSearchParams("market=DE&shipTo=TR&currency=EUR&" + name + "=" + value))[name];
    assert.deepEqual(["0.01", "250", "1000000000"].map(read), [0.01, 250, 1e9]);
    for (const wrong of ["0", "0.0", "-1", "1e3", "1000000001", ""]) assert.throws(() => read(wrong), { status: 400 }, name + " " + wrong);
  }
});
test("a page has a number from 1 on, and the first one goes without it", async () => {
  const read = words => parsePage("en", new URLSearchParams("market=DE&shipTo=TR&currency=EUR&" + words)).page;
  assert.deepEqual(["", "page=1", "page=01", "page=2", "page=1000000"].map(read), [undefined, undefined, undefined, 2, 1000000]);
  for (const words of ["page=0", "page=-1", "page=1.5", "page=2e1", "page=1000001", "page=", "page=two", "page=2&page=3", "page=2&after=x", "page=1&after=x"])
    assert.throws(() => read(words), { status: 400 }, words);
  // The number is asked for as it is written, beside the number of models on a page.
  let url;
  await api([], req => url = new URL(req.url)).browse({ ...context, page: 3, limit: 36 }, signal);
  assert.deepEqual([url.searchParams.get("page"), url.searchParams.get("limit")], ["3", "36"]);
});
test("reject fractional integer spelling", () => {
  assert.throws(() => parsePage("en", new URLSearchParams("market=de&shipTo=tr&currency=eur&limit=1.0")), { status: 400 });
});
for (const [name, data, call] of [
  ["details", page, (c, s) => c.product(context, "model", s)],
  ["comparison", [page, { ...page, variant: { ...variant, id: "other" } }], (c,s) => c.compare(context, ["model","other"], s)],
  ["facets", { brands: [], forms: [] }, (c,s) => c.filters(context, s)],
  ["curve", [], (c,s) => c.measurements(context, "model", s)],
  ["offers", [], (c,s) => c.prices(context, "model", s)],
  ["converted quote", [], (c,s) => c.prices({...context,sourceCurrency:"TRY"}, "model", s)]
]) test("discard a late " + name + " response", async () => {
  const pending = new AbortController();
  await assert.rejects(call(api(data, () => pending.abort()), pending.signal), { name: "AbortError" });
});
test("incomplete measurement evidence is rejected", async () => {
  await assert.rejects(api([{}]).measurements(context, "model", signal), { status: 502 });
});
test("a missing tax cannot qualify for a price alert", async () => {
  const quote = { variantId: "model", destination: {market:"DE",shipTo:"TR",currency:"EUR"},
    price: 5, shipping: 0, tax: null, stock: 1, deliveryConfirmed: true };
  await assert.rejects(api([{ expiresAt: later, grantVersion: 1, total: null, quote, alertEligible: true }]).prices(context, "model", signal), { status: 502 });
});
test("a photo URL cannot switch products", async () => {
  const data = { ...page, photo: { url: "/media/products/other/" + "a".repeat(64) + ".jpg" } };
  await assert.rejects(api(data).product(context, "model", signal), { status: 502 });
});

test("same currency uses the original eligible offer", async () => {
  const quote = { variantId:"model",destination:{market:"DE",shipTo:"TR",currency:"EUR"},
    price:5,shipping:0,tax:1,stock:1,deliveryConfirmed:true };
  let url;
  const data = [{expiresAt:later,grantVersion:1,total:6,quote,alertEligible:true}];
  const offer = await api(data,r=>url=new URL(r.url)).prices({...context,sourceCurrency:"EUR"},"model",signal);
  assert.equal(offer.data[0].total,6);
  assert.equal(url.searchParams.has("sourceCurrency"),false);
  await assert.rejects(api(data).prices({...context,sourceCurrency:"TRY"},"model",signal),{status:502});
});

const now = "2026-12-19T00:00:00Z";
const later = "2026-12-20T00:00:00Z";
const proof = { source:"fixture", url:"https://example.invalid/evidence", license:"test",
  digest:"a".repeat(64), grantVersion:1, observedAt:now, expiresAt:later };
const curve = {method:"test",methodVersion:"1",rig:"fixture",channel:"mean",calibration:"test",
  software:"test",fit:"test",baseline:"test",uncertainty:null,points:[{hz:10,value:2},{hz:50,value:1}]};
test("measurement points keep an ordered frequency and current proof",async () => {
  const read = (points, p=proof) => api([{ value:{kind:"isolation",unit:"dB",revision:"1",curve:{...curve,points}},
    proofs:[p],incompatibleWith:[] }]).measurements(context,"model",signal);
  assert.equal((await read(curve.points)).data[0].value.curve.points[1].hz,50);
  await assert.rejects(read(curve.points.toReversed()),{status:502});
  await assert.rejects(read(curve.points,{...proof,expiresAt:now}),{status:502});
});
test("product evidence cannot be borrowed from another model or language",async () => {
  const item = {...proof, variantId:"model",lang:"en",kind:"description",body:"Fixture",revision:"1",reviewedAt:now};
  const read = override => api({...page,editorial:[{...item,...override}]}).product(context,"model",signal);
  assert.equal((await read({})).data.editorial.length,1);
  for (const change of [{lang:"tr"},{variantId:"other"},{expiresAt:now},{url:"http://example.invalid"}])
    await assert.rejects(read(change),{status:502});
});
test("a list price names its country, money, day and page",async () => {
  const price = { country:"DE", currency:"EUR", amount:199.9, taxIncluded:null, seller:"Demo",
    url:"https://example.invalid/unit?ref=page", seen:"2026-12-19", status:"available" };
  const read = async listPrice => (await api({...page,listPrice}).product(context,"model",signal)).data.listPrice;
  assert.deepEqual(await read(price),price);
  assert.equal((await read({...price,status:null,taxIncluded:true})).status,null);
  const unpriced = {...price,amount:null,currency:null,status:"unpublished"};
  for (const good of [unpriced,{...unpriced,status:"discontinued"},{...price,status:"discontinued"},{...price,country:"EU"}]) assert.deepEqual(await read(good),good);
  assert.equal(await read(null),null);
  assert.equal(await read(undefined),undefined);
  for (const change of [{country:"Germany"},{country:undefined},{currency:"eur"},{amount:0},{amount:"199.9"},{taxIncluded:"yes"},
    {seller:" "},{url:"http://example.invalid/unit"},{seen:"2026-13-19"},{seen:"19.12.2026"},{status:"sale"},{status:undefined},
    {url:"https://name:word@example.invalid/unit"},{amount:null},{currency:null},{status:"unpublished"},{...unpriced,status:"available"},{...unpriced,status:null},
    {...unpriced,currency:"EUR"},{...unpriced,taxIncluded:false}])
    await assert.rejects(read({...price,...change}),{status:502},JSON.stringify(change));
});
test("original and enhanced images preserve source identity and aspect ratio",async () => {
  const url = "/media/products/model/";
  const original = {width:640,height:400,sha256:"b".repeat(64)};
  const photo = {original, url:url+original.sha256+".jpg", kind:"original", width:640, height:400,
    source:proof.url,license:proof.url,credit:"Fixture"};
  const enhanced = { ...photo,url:url+"c".repeat(64)+".jpg",kind:"enhanced",processing:"soft-luma-v1",
    width:1280,height:800 };
  const read = data => api({...page,photo:data}).product(context,"model",signal);
  assert.equal((await read(photo)).data.photo.kind,"original");
  assert.equal((await read(enhanced)).data.photo.original.width,640);
  for (const change of [{height:600},{url:photo.url},{processing:null},{original:{...original,width:1920,height:1080}}])
    await assert.rejects(read({...enhanced,...change}),{status:502});
});
test("an offer uses a rate valid at display time even when its observation was earlier",async () => {
  const foreign = {...context,sourceCurrency:"TRY"};
  const quote = {variantId:"model",destination:{market:"DE",shipTo:"TR",currency:"TRY"},
    price:20,shipping:0,tax:0,stock:1,deliveryConfirmed:true,observedAt:"2026-12-18T06:00:00Z"};
  const rate = {...proof,fromCurrency:"TRY",toCurrency:"EUR",multiplier:0.5,digits:2,
    publishedAt:"2026-12-18T06:00:00+03:00",validUntil:"2026-12-18T20:00:00Z"};
  const read = extra => catalog("https://test.invalid",async () => json({
    context:foreign, synthetic:true, publicationVersion:1,rightsVersion:1,asOf:now,displayUntil:later,
    data:[{expiresAt:later,grantVersion:1,quote,total:20,alertEligible:false,estimate:{currency:"EUR",price:10,total:10,rate:{...rate,...extra}}}]
  })).prices(foreign,"model",signal);
  const result = read({publishedAt:now, validUntil:later});
  await assert.doesNotReject(result);
  assert.equal((await result).data[0].estimate.total,10);
  await assert.rejects(read({}),{status:502});
  for(const delta of [{expiresAt:now},{publishedAt:later},{validUntil:quote.observedAt},{digits:5},
    {grantVersion:0},{publishedAt:"2026-02-30T00:00:00Z"},{toCurrency:"TRY"}])
    await assert.rejects(read({publishedAt:now,validUntil:later,...delta}),{status:502});
});

for (const scope of ["new", "used"]) {
  const quote = { variantId:"model",destination:{market:"DE",shipTo:"TR",currency:"EUR"},
    price:5,shipping:0,tax:1,stock:1,deliveryConfirmed:true,observedAt:now,condition:scope };
  function read(expiresAt, deadline) {
    return api([{ expiresAt, grantVersion: 1, total: 6, quote, alertEligible: false }], undefined, deadline)
      .prices(context, "model", signal);
  }
  test(scope + " offer may expire at the display deadline", async () => {
    const result = read("2026-12-19T00:01:00Z");
    await assert.doesNotReject(result);
    assert.equal((await result).data[0].total, 6);
  });
  test(scope + " offer checks the final fractional digit across offsets", async () => {
    const deadline = "2026-12-19T03:01:00.0000002+03:00";
    await assert.rejects(read("2026-12-19T00:01:00.0000001Z", deadline), { status: 502 });
    await assert.doesNotReject(read("2026-12-19T00:01:00.0000002Z", deadline));
    await assert.doesNotReject(read("2026-12-19T00:01:00.0000003Z", deadline));
  });
  for (const [label, expiry] of Object.entries({ past: "2026-12-18T23:59:59Z", equal: now,
      malformed: "invalid", earlier: "2026-12-19T00:00:59Z" }))
    test(scope + " offer rejects " + label + " grant", async () => {
      await assert.rejects(read(expiry), { status: 502 });
    });
}
