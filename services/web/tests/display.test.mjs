import { test } from "node:test";
import assert from "node:assert/strict";
import { watchDisplay } from "../app/display.ts";
import { displayTime } from "../app/catalog.ts";

function fixture(t, first) {
  let time = 0;
  const doc = Object.assign(new EventTarget(), { hidden: false });
  const timers = new Map();
  let key = 0;
  const win = Object.assign(new EventTarget(), {
    setTimeout(fn, ms) { timers.set(++key, { fn, due: time + ms }); return key; },
    clearTimeout(key) { timers.delete(key); }
  });
  const clock = () => time;
  t.mock.method(Date, "now", clock);
  t.mock.method(performance, "now", clock);
  const requests = [], updates = [];
  const saved = { window: globalThis.window, document: globalThis.document };
  Object.assign(globalThis, { window: win, document: doc });
  const start = () => watchDisplay(signal => {
    const pending = Promise.withResolvers();
    requests.push({ ...pending, signal });
    return pending.promise;
  }, page => updates.push(page?.id ?? null), first);
  const stop = start();
  t.after(() => {
    stop();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  });
  return {
    requests, updates, stop,
    hide: () => win.dispatchEvent(new Event("pagehide")),
    show: () => win.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })),
    visibility(hidden) { doc.hidden = hidden; doc.dispatchEvent(new Event("visibilitychange")); },
    advance(ms) {
      time += ms;
      for (const [key, timer] of timers) if (timer.due <= time && timers.delete(key)) timer.fn();
    },
    async reply(i, id, remaining = 60_000) {
      requests[i].resolve({ id, remaining });
      await requests[i].promise;
    }
  };
}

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
  f.requests[2].reject(new Error("Local interruption"));
  await Promise.resolve();
  assert.deepEqual(f.updates, ["with-photo", "no-photo", null]);
  f.advance(15000);
  await f.reply(3, "restored");
  assert.equal(f.updates.at(-1), "restored");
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
  if (type === "history") f.hide(); else f.visibility(true);
  assert.deepEqual(f.updates, ["shown", null]);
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
