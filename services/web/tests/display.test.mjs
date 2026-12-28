import { test } from "node:test";
import assert from "node:assert/strict";
import { share, watchDisplay } from "../app/display.ts";
import { catalog, CatalogError, displayTime, unchanged } from "../app/catalog.ts";

/** `tagged` answers carry tags, and the fake server answers the short questions about them from `f.standing`. */
function fixture(t, first, { tagged = false, hidden = false, strict } = {}) {
  let time = 0;
  const doc = Object.assign(new EventTarget(), { hidden });
  const timers = new Map();
  let key = 0;
  const win = Object.assign(new EventTarget(), {
    setTimeout(fn, ms) { timers.set(++key, { fn, due: time + ms }); return key; },
    clearTimeout(key) { timers.delete(key); }
  });
  const clock = () => time;
  t.mock.method(Date, "now", clock);
  t.mock.method(performance, "now", clock);
  const requests = [], updates = [], errors = [], questions = [], standing = { status: 304 };
  const saved = { window: globalThis.window, document: globalThis.document };
  Object.assign(globalThis, { window: win, document: doc });
  t.mock.method(globalThis, "fetch", async (path, { headers, signal }) => {
    questions.push({ path, tag: headers["If-None-Match"], signal });
    if (standing.wait) await standing.wait;
    signal.throwIfAborted();
    if (standing.lost) throw new TypeError("Local interruption");
    return new Response(null, { status: standing.status });
  });
  const start = () => watchDisplay(signal => {
    const pending = Promise.withResolvers();
    requests.push({ ...pending, signal });
    return pending.promise;
  }, (page, error) => { updates.push(page?.id ?? null); errors.push(error); }, first, strict);
  const stop = start();
  t.after(() => {
    stop();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  });
  return {
    requests, updates, errors, questions, standing, stop,
    hide: () => win.dispatchEvent(new Event("pagehide")),
    show: () => win.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })),
    visibility(hidden) { doc.hidden = hidden; doc.dispatchEvent(new Event("visibilitychange")); },
    advance(ms) {
      time += ms;
      for (const [key, timer] of timers) if (timer.due <= time && timers.delete(key)) timer.fn();
    },
    async reply(i, id, remaining = 60_000, more = {}) {
      requests[i].resolve({ id, remaining, ...more, ...tagged && { asked: [{ path: "/api/v1/products", tag: "W/" + id }] } });
      await requests[i].promise;
    },
    async fail(i, error = new Error("Local interruption")) {
      requests[i].reject(error);
      await settle();
    }
  };
}
/** Lets every answer that is there already reach the clock. */
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

test("the shortest confirmed display interval wins across independent clocks", () => {
  const row = (minute, seconds) => ({ rightsVersion: 2, publicationVersion: 4,
    asOf: "2026-01-01T10:0" + minute + ":00Z", displayUntil: "2026-01-01T10:0" + minute + ":" + seconds + "Z" });
  assert.equal(displayTime(row(0, 54), row(2, 12), null, row(3, 24)), 12000);
});

test("an open page hides at expiry including time in transit", async t => {
  const f = fixture(t);
  f.advance(40);
  await f.reply(0, "first", 100);
  f.advance(59);
  assert.deepEqual(f.updates, ["first"]);
  f.advance(1);
  assert.deepEqual(f.updates, ["first", null]);
  await f.reply(1, "second");
  assert.deepEqual(f.updates, ["first", null, "second"]);
});

test("what came with the document counts as the first answer, from the time it was asked for", async t => {
  const f = fixture(t, { page: { id: "sent", remaining: 60_000 }, spent: 400 });
  assert.deepEqual([f.updates, f.requests.length], [["sent"], 0]);
  f.advance(14_599);
  assert.equal(f.requests.length, 0);
  f.advance(1);
  assert.equal(f.requests.length, 1);
  await f.reply(0, "read");
  assert.deepEqual(f.updates, ["sent", "read"]);
  f.advance(14_999);
  assert.equal(f.requests.length, 1);
  f.advance(1);
  assert.equal(f.requests.length, 2);
});

test("what came with the document leaves at its own deadline", t => {
  const f = fixture(t, { page: { id: "sent", remaining: 9000 }, spent: 1000 });
  f.advance(7999);
  assert.deepEqual([f.updates, f.requests.length], [["sent"], 0]);
  f.advance(1);
  assert.deepEqual([f.updates, f.requests.length], [["sent", null], 1]);
});

for (const [spent, remaining] of [[500, 500], [500.4, 501], [900, 400]]) test("a document that came too late waits for a read, " + spent + " of " + remaining, t => {
  const f = fixture(t, { page: { id: "sent", remaining }, spent });
  assert.deepEqual([f.updates, f.requests.length], [[], 1]);
});

test("what came with a document stands in a tab that opened behind this one, and is checked on return", async t => {
  const f = fixture(t, { page: { id: "first", remaining: 60_000 }, spent: 2000 }, { hidden: true });
  assert.deepEqual(f.updates, ["first"]);
  f.advance(40_000);
  assert.equal(f.requests.length, 0, "a hidden page asks nothing");
  f.visibility(false);
  assert.equal(f.requests.length, 1);
  await f.reply(0, "first"); await settle();
  assert.deepEqual(f.updates, ["first"]);
  // It leaves at its own time as anywhere else.
  f.visibility(true);
  f.advance(60_000);
  assert.deepEqual(f.updates, ["first", null]);
});
test("what came with a document leaves with the page and is read again on return", async t => {
  const f = fixture(t, { page: { id: "sent", remaining: 60_000 }, spent: 100 });
  f.hide();
  assert.deepEqual([f.updates, f.requests.length], [["sent", null], 0]);
  f.advance(20_000);
  assert.equal(f.requests.length, 0);
  f.show();
  await f.reply(0, "fresh");
  assert.deepEqual(f.updates, ["sent", null, "fresh"]);
});

test("never display a response already expired in transit", async t => {
  const f = fixture(t);
  f.advance(100);
  await f.reply(0, "expired", 100);
  assert.deepEqual(f.updates, [null]);
  f.advance(15000);
  await f.reply(1, "current");
  assert.deepEqual(f.updates, [null, "current"]);
});

test("withdraw early, retry a lost read, and never keep a previous offer", async t => {
  const f = fixture(t);
  await f.reply(0, "with-photo");
  f.advance(15000);
  await f.reply(1, "no-photo");
  assert.deepEqual(f.updates, ["with-photo", "no-photo"]);
  f.advance(15000);
  await f.fail(2);
  assert.deepEqual(f.updates, ["with-photo", "no-photo"]);
  f.advance(15000);
  await f.reply(3, "restored");
  assert.deepEqual(f.updates, ["with-photo", "no-photo", "restored"]);
});

test("an answer that says the same again changes nothing, and moves the deadline", async t => {
  const f = fixture(t);
  await f.reply(0, "list");
  for (let i = 1; i < 6; i++) { f.advance(15000); await f.reply(i, "list"); }
  assert.deepEqual(f.updates, ["list"]);
  // Without the later answers the content would have left at one minute.
  f.advance(59_999);
  assert.deepEqual(f.updates, ["list"]);
  f.advance(1);
  assert.deepEqual(f.updates, ["list", null]);
});

test("content stays through an outage until its own deadline, and then the outage is told", async t => {
  const f = fixture(t);
  await f.reply(0, "list");
  for (const i of [1, 2, 3]) { f.advance(15000); await f.fail(i); }
  assert.deepEqual(f.updates, ["list"]);
  f.advance(15000);
  assert.deepEqual([f.updates, f.requests.length], [["list", null], 5]);
  const outage = new CatalogError(503);
  await f.fail(4, outage);
  assert.deepEqual([f.updates, f.errors.at(-1)], [["list", null, null], outage]);
  f.advance(15000);
  await f.reply(5, "back");
  assert.equal(f.updates.at(-1), "back");
});

test("a catalog that changed between the parts of one read is read again at once", async t => {
  const f = fixture(t);
  await f.reply(0, "old");
  f.advance(15000);
  await f.fail(1, new CatalogError(409));
  assert.deepEqual([f.updates, f.requests.length], [["old"], 3]);
  await f.reply(2, "new");
  assert.deepEqual(f.updates, ["old", "new"]);
  // A second refusal is about the content itself.
  f.advance(15000);
  await f.fail(3, new CatalogError(409));
  await f.fail(4, new CatalogError(409));
  assert.deepEqual([f.updates, f.requests.length], [["old", "new", null], 5]);
});

for (const [status, stays] of [[400, false], [404, false], [422, false], [429, true], [500, true], [503, true]])
  test("an answer " + status + (stays ? " says nothing of the content" : " takes the content back at once"), async t => {
    const f = fixture(t);
    await f.reply(0, "list");
    f.advance(15000);
    await f.fail(1, new CatalogError(status));
    assert.deepEqual(f.updates, stays ? ["list"] : ["list", null]);
  });

test("a short question stands for the read while the content is far from its deadline", async t => {
  const f = fixture(t, undefined, { tagged: true });
  await f.reply(0, "list", 300_000);
  for (let i = 1; i <= 15; i++) { f.advance(15000); await settle(); }
  assert.deepEqual([f.requests.length, f.questions.length, f.questions[14].tag], [1, 15, "W/list"]);
  // One minute before the end the whole answer is read again, so an outage has time to pass.
  f.advance(15000);
  await settle();
  assert.deepEqual([f.requests.length, f.questions.length], [2, 15]);
  await f.reply(1, "list", 300_000);
  f.advance(15000);
  await settle();
  assert.deepEqual([f.requests.length, f.questions.length, f.updates], [2, 16, ["list"]]);
});

test("a changed catalog is read at once, and what it took back does not outlive a second failed read", async t => {
  const f = fixture(t, undefined, { tagged: true });
  await f.reply(0, "old", 300_000);
  f.standing.status = 200;
  f.advance(15000);
  await settle();
  assert.deepEqual([f.requests.length, f.updates], [2, ["old"]]);
  await f.reply(1, "new", 300_000);
  assert.deepEqual(f.updates, ["old", "new"]);
  f.advance(15000);
  await settle();
  // One lost answer is asked for again at once. A page that has just changed does not leave for it.
  await f.fail(2, new CatalogError(503));
  assert.deepEqual([f.requests.length, f.updates], [4, ["old", "new"]]);
  await f.fail(3, new CatalogError(503));
  assert.deepEqual([f.requests.length, f.updates], [4, ["old", "new", null]]);
});

test("content that the changed catalog no longer has leaves with the first answer", async t => {
  const f = fixture(t, undefined, { tagged: true });
  await f.reply(0, "old", 300_000);
  f.standing.status = 200;
  f.advance(15000);
  await settle();
  await f.fail(1, new CatalogError(404));
  assert.deepEqual([f.requests.length, f.updates], [2, ["old", null]]);
});

test("a part that is lost after a small change waits too, but not on a page that asks for something else", async t => {
  const f = fixture(t, undefined, { tagged: true }), whole = { snapshot: "1:1", partial: false }, less = { snapshot: "1:1", partial: true };
  await f.reply(0, "whole", 300_000, whole);
  // An offer changed its hour, not the state of the catalog.
  f.standing.status = 412;
  f.advance(15000);
  await settle();
  await f.reply(1, "without prices", 300_000, less);
  await settle();
  assert.deepEqual(f.updates, ["whole"]);
  f.stop.again(true);
  await settle();
  await f.reply(2, "another choice", 300_000, less);
  await settle();
  assert.deepEqual(f.updates, ["whole", "another choice"]);
});
test("content that another part of the page has outdated leaves at once, and one lost answer is asked for again", async t => {
  const f = fixture(t);
  await f.reply(0, "old", 300_000);
  f.stop.drop();
  assert.deepEqual(f.updates, ["old", null]);
  assert.equal(f.errors.at(-1), undefined);
  await f.fail(1);
  assert.deepEqual(f.updates, ["old", null]);
  await f.reply(2, "new", 300_000);
  await settle();
  assert.deepEqual(f.updates, ["old", null, "new"]);
  assert.equal(f.requests.length, 3);
});
test("an answer without one of its parts waits while the shown content has it, and stands in once that ends", async t => {
  const f = fixture(t), whole = { snapshot: "1:1", partial: false }, less = { snapshot: "1:1", partial: true };
  await f.reply(0, "whole", 60_000, whole);
  f.advance(15000);
  await f.reply(1, "without prices", 300_000, less);
  assert.deepEqual(f.updates, ["whole"]);
  // Half a minute is left. The next answer could come too late, so this one stands in.
  f.advance(15000);
  await f.reply(2, "without prices", 300_000, less);
  assert.deepEqual(f.updates, ["whole", "without prices"]);
  f.advance(15000);
  await f.reply(3, "whole", 300_000, whole);
  // Another state of the catalog is shown as it came.
  f.advance(15000);
  await f.reply(4, "changed", 300_000, { ...less, snapshot: "1:2" });
  assert.deepEqual(f.updates, ["whole", "without prices", "whole", "changed"]);
});

for (const [name, standing] of [["an outage", { status: 503 }], ["a busy server", { status: 429 }], ["a lost connection", { lost: true }]])
  test(name + " during the short question keeps the content and asks for nothing else", async t => {
    const f = fixture(t, undefined, { tagged: true });
    await f.reply(0, "list", 300_000);
    Object.assign(f.standing, standing);
    f.advance(15000);
    await settle();
    assert.deepEqual([f.requests.length, f.questions.length, f.updates], [1, 1, ["list"]]);
    f.advance(15000);
    await settle();
    assert.equal(f.questions.length, 2);
  });

test("content stays in a hidden tab without a request, and a return asks quietly", async t => {
  const f = fixture(t);
  await f.reply(0, "list", 300_000);
  f.visibility(true);
  f.advance(120_000);
  assert.deepEqual([f.updates, f.requests.length], [["list"], 1]);
  f.visibility(false);
  assert.equal(f.requests.length, 2);
  await f.reply(1, "list", 300_000);
  assert.deepEqual(f.updates, ["list"]);
});

test("a private report leaves with its tab and with any failed check", async t => {
  const f = fixture(t, undefined, { strict: true });
  await f.reply(0, "first");
  f.advance(15_000);
  await f.fail(1);
  assert.deepEqual(f.updates, ["first", null]);
  f.advance(15_000);
  await f.reply(2, "first");
  f.visibility(true);
  assert.deepEqual(f.updates, ["first", null, "first", null]);
  f.visibility(false);
  await f.reply(3, "first");
  assert.equal(f.updates.at(-1), "first");
});
test("content leaves a hidden tab at its deadline and is read again on return", async t => {
  const f = fixture(t);
  await f.reply(0, "list");
  f.visibility(true);
  f.advance(59_999);
  assert.deepEqual(f.updates, ["list"]);
  f.advance(1);
  assert.deepEqual([f.updates, f.requests.length], [["list", null], 1]);
  f.visibility(false);
  await f.reply(1, "fresh");
  assert.deepEqual(f.updates, ["list", null, "fresh"]);
});

for (const [name, clock] of [["wall clock", Date], ["page clock", performance]]) test("a computer that slept past the deadline shows nothing old by the " + name, async t => {
  const f = fixture(t);
  await f.reply(0, "list");
  f.visibility(true);
  const now = clock.now();
  clock.now.mock.mockImplementation(() => now + 60_000);
  f.visibility(false);
  assert.deepEqual([f.updates, f.requests.length], [["list", null], 2]);
});

test("news of a change asks at once, drops the question that was on its way and doubts the old content", async t => {
  const f = fixture(t);
  await f.reply(0, "old", 300_000);
  f.advance(15000);
  f.stop.again();
  assert.deepEqual([f.requests.length, f.requests[1].signal.aborted], [3, true]);
  await f.fail(2);
  assert.deepEqual(f.updates, ["old"]);
  f.stop.again(true);
  await f.fail(3);
  assert.deepEqual(f.updates, ["old"]);
  await f.fail(4);
  assert.deepEqual(f.updates, ["old", null]);
  f.visibility(true);
  f.stop.again();
  assert.equal(f.requests.length, 5);
});

test("a value keeps the parts it had, and equal values are one", () => {
  const old = { items: [{ id: "a", price: null }, { id: "b", price: 4 }], total: 2 };
  assert.equal(share(old, structuredClone(old)), old);
  const next = share(old, { items: [{ id: "a", price: null }, { id: "b", price: 5 }], total: 2 });
  assert.deepEqual([next.items[0] === old.items[0], next.items[1], next !== old], [true, { id: "b", price: 5 }, true]);
  // A part that came, left or changed its kind is a change.
  for (const other of [{ ...old, more: undefined }, { items: old.items }, { ...old, items: { ...old.items } }, { ...old, items: old.items.slice(1) }, { ...old, total: null }, null])
    assert.deepEqual([share(old, other), share(old, other) === old], [other, false]);
});

test("a row that left, came or moved leaves the other rows as they were", () => {
  const rows = ids => ids.map(id => ({ variant: { id, model: "M " + id }, facts: [id] })), old = rows(["a", "b", "c", "d"]);
  for (const ids of [["b", "c", "d"], ["a", "x", "b", "c", "d"], ["d", "c", "b", "a"]]) {
    const next = share(old, rows(ids));
    assert.deepEqual([next, next.filter(row => old.includes(row)).length], [rows(ids), ids.filter(id => id !== "x").length]);
  }
  // Two rows that share one code are not the same row.
  const twins = [{ id: "a", price: 1 }, { id: "a", price: 2 }];
  assert.equal(share(twins, structuredClone(twins)).length, 2);
  assert.deepEqual(share(twins, structuredClone(twins)), twins);
});

test("a reader keeps the tag of each answer, and the short question needs all of them", async () => {
  const signal = new AbortController().signal, context = { lang: "tr", market: "TR", shipTo: "TR", currency: "TRY" };
  const pack = data => ({ synthetic: false, publicationVersion: 1, rightsVersion: 1, asOf: "2026-12-28T10:00:00Z",
    displayUntil: "2026-12-28T10:05:00Z", context, data, nextCursor: null });
  const seen = [];
  const server = (answers = {}) => async (request, init) => {
    const post = (request.method ?? init.method) === "POST";
    seen.push([typeof request === "string" ? request : new URL(request.url).pathname, init?.headers?.["If-None-Match"] ?? null, post]);
    const { status = 200, tag = 'W/"a"', data } = answers[seen.at(-1)[0].split("?")[0]] ?? {};
    return status === 200 ? Response.json(pack(data ?? { brands: [], forms: [] }), { headers: tag ? { ETag: tag } : {} }) : new Response(null, { status });
  };
  const reader = catalog("https://catalog.example", server({ "/api/v1/products": { status: 503 } }));
  await reader.filters({ ...context, sort: "name" }, signal);
  assert.deepEqual(reader.asked, [{ path: "/api/v1/filters?currency=TRY&lang=tr&market=TR&shipTo=TR&sort=name", tag: 'W/"a"' }]);
  await assert.rejects(reader.browse(context, signal));
  assert.equal(reader.asked[1].tag, null);
  // A section that brought no answer is asked for again with the whole read.
  seen.length = 0;
  assert.deepEqual([await unchanged(reader.asked, signal, server()), await unchanged([], signal, server()), seen], [undefined, undefined, []]);

  const two = [{ path: "/a", tag: 'W/"a"' }, { path: "/b", tag: 'W/"b"', body: '{"ids":[]}' }];
  const said = (a, b) => unchanged(two, signal, server({ "/a": { status: a }, "/b": { status: b } }));
  assert.deepEqual([await said(304, 412), await said(200, 412), await said(304, 200), await said(304, 304), await said(404, 412)], [true, false, false, false, false]);
  assert.deepEqual(seen.slice(0, 2), [["/a", 'W/"a"', false], ["/b", 'W/"b"', true]]);
  await assert.rejects(said(304, 503), { status: 503 });
});

test("a pending poll cannot extend the original deadline", async t => {
  const f = fixture(t);
  await f.reply(0, "old", 16000);
  f.advance(15000);
  f.advance(1000);
  assert.equal(f.requests.length, 2);
  assert.deepEqual(f.updates, ["old", null]);
  await f.reply(1, "fresh");
  assert.equal(f.updates.at(-1), "fresh");
});

for (const type of ["history", "visibility"]) test(type + " restoration rejects late results", async t => {
  const f = fixture(t);
  await f.reply(0, "shown");
  f.advance(15000);
  // A frozen page keeps nothing. A hidden one keeps its content for the rest of its time.
  if (type === "history") f.hide(); else f.visibility(true);
  assert.deepEqual(f.updates, type === "history" ? ["shown", null] : ["shown"]);
  assert.equal(f.requests[1].signal.aborted, true);
  f.advance(60000);
  assert.equal(f.requests.length, 2);
  if (type === "history") f.show(); else f.visibility(false);
  await f.reply(2, "fresh");
  await f.reply(1, "late");
  assert.deepEqual(f.updates, ["shown", null, "fresh"]);
  f.stop();
  f.hide();
  f.show();
  f.advance(65000);
  assert.equal(f.requests.length, 3);
  assert.equal(f.updates.at(-1), "fresh");
});

test("display deadlines round fractional milliseconds down", () => {
  const asOf = "2026-12-19T00:00:00.0000009Z";
  assert.equal(displayTime({ asOf, displayUntil: "2026-12-19T00:00:01.0000001Z" }), 999);
  assert.equal(displayTime({ asOf, displayUntil: "2026-12-19T00:00:01.0000009Z" }), 1000);
});
