import { test } from "node:test";
import assert from "node:assert/strict";
import { accountMemory, createAccount, premiumVisible } from "../app/account.ts";

const headers = { "Cache-Control": "private, no-store" };
const ok = data => Response.json(data, {
  headers: data?.csrfToken ? { ...headers, "X-Session-Scope": "A".repeat(64) } : headers
});
const status = code => new Response(null, { status: code, headers });
const base = "/api/v1";
const tagged = (data, tag) => Response.json(data, { headers: { ...headers, "X-Session-Scope": tag.repeat(64) } });
/** An answer that the test gives when it is time, and the moment its request came. */
function slow() {
  const answer = Promise.withResolvers(), started = Promise.withResolvers();
  return { give: answer.resolve, lose: answer.reject, started: started.promise, reply: () => { started.resolve(); return answer.promise; } };
}
const time = Date.parse("2026-12-05T00:00:00Z");

/** One panel. A second panel of the same page takes the memory of the first. */
function fixture(memory = accountMemory()) {
  const calls = [];
  const state = {
    me: { plan: "free", csrfToken: "first" },
    membership: { plan: "free", state: "none", cadence: null, paidUntil: null },
    "membership/sales": { available: false, prices: [] },
    collection: [],
    "preferences/chat-history": { save: false }
  };
  const history = [];
  const api = createAccount(async (path, init) => {
    const name = path.slice(base.length + 1);
    calls.push({ path, ...init });
    const answer = state[name];
    if (typeof answer === "function") return answer(init);
    return ok(answer);
  }, view => history.push(view), 4, memory);
  return { api, calls, state, history, memory, view: () => history.at(-1) };
}

test("an anonymous visit requests no private sections", async () => {
  const f = fixture();
  f.state.me = () => status(401);
  await f.api.refresh();
  assert.deepEqual(f.history, [{ kind: "loading" }, { kind: "signed-out" }]);
  assert.deepEqual(f.calls.map(c => c.path), [base + "/me"]);
  assert.equal(await f.api.setCollected("first", true), false);
});

test("a member whose session the server closed is told so once", async () => {
  const page = accountMemory(), gone = f => { f.state.me = () => status(401); return f; };
  const first = fixture(page);
  await first.api.refresh();
  assert.equal(first.view().kind, "member");
  // The reader returns to the tab. The page builds a new panel, and the server no longer knows the session.
  const back = gone(fixture(page));
  await back.api.refresh();
  assert.deepEqual(back.view(), { kind: "signed-out", ended: true });
  // From here on the reader is a guest like any other, on this panel and on the next.
  await back.api.refresh();
  assert.deepEqual(back.view(), { kind: "signed-out" });
  const later = gone(fixture(page));
  await later.api.refresh();
  assert.deepEqual(later.view(), { kind: "signed-out" });
  // An outage in between does not hide the reason.
  await fixture(page).api.refresh();
  const down = fixture(page);
  down.state.me = () => status(503);
  await down.api.refresh();
  assert.deepEqual(down.view(), { kind: "unavailable" });
  const after = gone(fixture(page));
  await after.api.refresh();
  assert.deepEqual(after.view(), { kind: "signed-out", ended: true });
  // Another page has its own memory.
  await fixture(page).api.refresh();
  const other = gone(fixture());
  await other.api.refresh();
  assert.deepEqual(other.view(), { kind: "signed-out" });
});

test("a session refused before any member was shown is not an ended session", async () => {
  const f = fixture();
  f.state.collection = () => status(401);
  await f.api.refresh();
  assert.deepEqual(f.history.map(view => view.kind), ["loading", "signed-out"]);
  assert.deepEqual(f.view(), { kind: "signed-out" });
});

test("an exit or a sign-in in another tab is no news on this page", async () => {
  const name = "account-change-test-" + process.pid;
  const here = new BroadcastChannel(name), elsewhere = new BroadcastChannel(name);
  try {
    const page = accountMemory(here);
    await fixture(page).api.refresh();
    const heard = new Promise(done => here.addEventListener("message", done, { once: true }));
    elsewhere.postMessage("refresh");
    await heard;
    const back = fixture(page);
    back.state.me = () => status(401);
    await back.api.refresh();
    assert.deepEqual(back.view(), { kind: "signed-out" });
  } finally { here.close(); elsewhere.close(); }
});

test("a reader who asked to leave gets no notice of an ended session", async () => {
  {
    const f = fixture();
    await f.api.refresh();
    const session = f.api.session();
    session.leaving(true);
    session.end();
    session.leaving(false);
    assert.deepEqual(f.view(), { kind: "signed-out" });
    // The next session on this page is a new one. Its end is news again.
    await f.api.refresh();
    assert.equal(f.view().kind, "member");
    f.state.me = () => status(401);
    await f.api.refresh();
    assert.deepEqual(f.view(), { kind: "signed-out", ended: true });
  }
  {
    // The server may answer the exit itself with a refusal. That is no news to this reader either.
    const f = fixture();
    await f.api.refresh();
    f.api.session().leaving(true);
    f.state.export = () => status(401);
    await assert.rejects(f.api.exportPage("collection"), {status:401});
    assert.deepEqual(f.view(), { kind: "signed-out" });
  }
  {
    // The panel reloads while the exit is on its way, and the reload is refused. The reader still chose to leave.
    const f = fixture();
    await f.api.refresh();
    const session = f.api.session();
    session.leaving(true);
    f.state.me = () => status(401);
    await session.recheck();
    assert.deepEqual(f.view(), { kind: "signed-out" });
    session.leaving(false);
    assert.equal(f.memory.parting, false);
  }
  // A failed exit leaves the session open. A later refusal is then an ended session again.
  const f = fixture();
  await f.api.refresh();
  const session = f.api.session();
  session.leaving(true);
  session.leaving(false);
  session.end();
  assert.deepEqual(f.view(), { kind: "signed-out", ended: true });
});

test("an impossible date cannot extend a paid period", async () => {
  const f = fixture();
  f.state.me.plan = "premium";
  for (const paidUntil of ["2027-02-30T00:00:00Z", "0000-02-28T00:00:00Z", "2027-01-01T00:00:00+00:60"]) {
    f.state.membership = { plan: "premium", state: "paid", cadence: "monthly", paidUntil };
    await f.api.refresh();
    assert.equal(f.view().period, null);
  }
});

function attachment(page) {
  return new Response(JSON.stringify(page, null, 2), { headers: {
    ...headers, "Content-Type": "application/json; charset=utf-8",
    "Content-Disposition": "attachment; filename=account.json"
  } });
}

test("export preserves attachment bytes and resets just the conflicting section", async () => {
  const f = fixture();
  await f.api.refresh();
  const first = { version: 1, section: "collection", items: [{ id: "a" }], next: "a" };
  const cursor = "01234567-89ab-4def-8222-000000000001";
  const other = { version: 1, section: "requests", items: [], next: cursor };
  const requests = [];
  f.state.export = ({method, body, headers}) => {
    assert.equal(method, "POST");
    assert.equal(headers.get("X-CSRF-Token"), "first");
    const input = JSON.parse(body);
    requests.push(input);
    if (input.section === "collection") return input.after ? status(409) : attachment(first);
    return attachment(input.after ? {...other, next:null} : other);
  };
  const part = await f.api.exportPage("collection");
  assert.equal(await part.file.text(), JSON.stringify(first, null, 2));
  assert.equal(part.more, true);
  await f.api.exportPage("requests");
  await assert.rejects(f.api.exportPage("collection"), { status:409 });
  assert.equal((await f.api.exportPage("requests")).more, false);
  await f.api.exportPage("collection");
  assert.deepEqual(requests, [{section:"collection"},{section:"requests"},{section:"collection", after:"a"},
    {section:"requests", after:cursor},{section:"collection"}]);
});

test("private export refuses unsafe or malformed pages", async () => {
  const f = fixture();
  await f.api.refresh();
  const page = {version: 1, items: [], next: null, section: "collection"};
  for (const make of [
    () => ok(page),
    () => { const r = attachment(page); r.headers.delete("Cache-Control"); return r; },
    () => { const r = attachment(page); r.headers.set("Content-Type","text/plain"); return r; },
    () => attachment({...page, section:"profile"}),
    () => attachment({...page, next:"bad\0id"}),
    () => attachment({...page, items:Array(26).fill({ id: "a" })})
  ]) {
    f.state.export = make;
    await assert.rejects(f.api.exportPage("collection"), {status:503});
  }
});

test("a refused export keeps an open session and reads its write token again", async () => {
  const f = fixture();
  await f.api.refresh();
  f.state.export = () => status(403);
  f.state.me.csrfToken = "new";
  await assert.rejects(f.api.exportPage("collection"), {status:403});
  // The server still knows the session. The page stays a member page and is not told that the session ended.
  assert.equal(f.view().kind, "member");
  assert.deepEqual(f.history.map(view => view.kind), ["loading", "member", "member"], "the page stays while the account is read again");
  assert.equal(f.calls.filter(call => call.path === base + "/export").length, 1);
  f.state.export = () => attachment({version:1, items:[], next:null, section:"collection"});
  await f.api.exportPage("collection");
  assert.equal(f.calls.at(-1).headers.get("X-CSRF-Token"), "new");
  // A refusal from a session the server closed signs the page out and says so.
  f.state.export = () => status(403);
  f.state.me = () => status(401);
  await assert.rejects(f.api.exportPage("collection"), {status:403});
  assert.deepEqual(f.view(), { kind: "signed-out", ended: true });
  await assert.rejects(f.api.exportPage("collection"), {status:401});
});

test("a refused export asks the server again while another request holds the page", async () => {
  const f = fixture();
  await f.api.refresh();
  f.api.session().reserve(true);
  f.state.export = () => status(403);
  const reads = () => f.calls.filter(call => call.path === base + "/me").length, before = reads();
  await assert.rejects(f.api.exportPage("collection"), {status:403});
  assert.equal(reads(), before + 1);
  assert.equal(f.view().kind, "member");
});

test("free membership shows the real empty collection without a billing offer", async () => {
  const f = fixture();
  await f.api.refresh();
  assert.deepEqual(f.view(), { kind: "member", period: f.state.membership, collection: [], save: false, sales: "closed" });
  assert.equal(premiumVisible(f.view(), time), false);
  assert.ok(!JSON.stringify(f.history).includes("first"));
  assert.equal(f.calls.length, 5);
  for (const call of f.calls) {
    assert.equal(call.redirect, "error");
    assert.equal(call.credentials, "same-origin");
    assert.equal(call.mode, "same-origin");
    assert.equal(call.cache, "no-store");
    assert.equal(call.headers.has("X-CSRF-Token"), false);
  }
});

test("a prior grant needs no checkout or invented billing period", async () => {
  const f = fixture();
  f.state.me.plan = "premium";
  Object.assign(f.state.membership, { plan: "premium", state: "active" });
  await f.api.refresh();
  assert.equal(premiumVisible(f.view(), time), true);
  assert.equal(f.view().period.cadence, null);
  assert.equal(f.view().sales, "closed");
  assert.equal("prices" in f.view(), false);
});

for (const state of ["ending", "paid", "past_due"]) {
  test(state + " stops at the confirmed deadline", async () => {
    const f = fixture();
    f.state.me.plan = "premium";
    f.state.membership = { plan: "premium", state, cadence: "yearly", paidUntil: "2026-12-05T03:00:00+03:00" };
    await f.api.refresh();
    assert.equal(premiumVisible(f.view(), time - 1), true);
    assert.equal(premiumVisible(f.view(), time), false);
    assert.equal(premiumVisible(f.view(), time + 1), false);
  });
}

test("a mismatch excludes Premium without erasing saved items", async () => {
  const f = fixture();
  f.state.collection = [{ variantId: "a", available: false }];
  f.state.membership = { plan: "premium", state: "active", paidUntil: null, cadence: null };
  await f.api.refresh();
  assert.equal(f.view().period, null);
  assert.equal(premiumVisible(f.view(), time), false);
  assert.deepEqual(f.view().collection, f.state.collection);
});

test("closed and unknown storefronts both omit checkout", async () => {
  const f = fixture();
  f.state["membership/sales"] = { available: true, prices: [{ amount: 123 }] };
  await f.api.refresh();
  assert.equal(f.view().sales, "unavailable");
  assert.ok(!JSON.stringify(f.history).includes("123"));
  f.state["membership/sales"] = () => status(503);
  await f.api.refresh();
  assert.equal(f.view().sales, "unavailable");
  // A closed storefront stays known when the next read of it fails.
  f.state["membership/sales"] = { available: false, prices: [] };
  await f.api.refresh();
  f.state["membership/sales"] = () => status(503);
  await f.api.renew();
  assert.equal(f.view().sales, "closed");
});

test("an unavailable or ambiguous collection is never reported as empty", async () => {
  const f = fixture();
  for (const invalid of [
    () => status(503), () => Response.json([]), () => new Response("[]", { headers }),
    () => ok([{variantId:"a",available:true},{variantId:"a",available:false}])
  ]) {
    f.state.collection = invalid;
    await f.api.refresh();
    assert.equal(f.view().collection, null);
    assert.equal(f.view().period.plan, "free");
  }
});

test("a late previous account cannot replace the visible account", async () => {
  const f = fixture();
  const pending = Promise.withResolvers(), started = Promise.withResolvers();
  f.state.collection = () => { started.resolve(); return pending.promise; };
  const previous = f.api.refresh();
  await started.promise;
  f.state.me.csrfToken = "second";
  f.state.collection = [{ variantId: "new", available: true }];
  await f.api.refresh();
  pending.resolve(ok([{ variantId: "previous", available: false }]));
  await previous;
  assert.deepEqual(f.view().collection, f.state.collection);
  assert.equal(f.history.filter(v => v.kind === "member").length, 1);
  assert.ok(!JSON.stringify(f.history).includes("previous"));
});

test("a 401 in any private response clears the whole panel", async () => {
  const f = fixture();
  await f.api.refresh();
  f.state["preferences/chat-history"] = () => status(401);
  await f.api.refresh();
  assert.deepEqual(f.view(), { kind: "signed-out", ended: true });
  assert.equal(await f.api.setHistory(true), false);
});

test("a delisted product is removed in place, by one request", async () => {
  const f = fixture(), hold = slow();
  f.state.collection = [{ variantId: "old", available: false }, { variantId: "other", available: true }];
  f.state["collection/old"] = hold.reply;
  await f.api.refresh();
  const calls = f.calls.length, views = f.history.length;
  const write = f.api.setCollected("old", false), again = f.api.setCollected("old", false);
  await hold.started;
  assert.equal(f.view().collection.length, 2);
  // The server would answer another list by now. Nobody asks it.
  f.state.collection = [];
  hold.give(status(204));
  assert.deepEqual([await write, await again], [true, true]);
  assert.deepEqual(f.calls.slice(calls).map(c => [c.method, c.path, c.keepalive, c.headers.get("X-CSRF-Token"), c.headers.get("X-Session-Scope")]),
    [["DELETE", base + "/collection/old", true, "first", "A".repeat(64)]]);
  assert.deepEqual(f.history.slice(views), [{ ...f.history[views - 1], collection: [{ variantId: "other", available: true }] }]);
});

test("a confirmed choice changes the view once, without a loading step or another read", async () => {
  const f = fixture();
  await f.api.refresh();
  const calls = f.calls.length, views = f.history.length, before = f.view();
  f.state["collection/a"] = () => status(204);
  f.state["preferences/chat-history"] = ({ body }) => ok(JSON.parse(body));
  assert.equal(await f.api.setCollected("a", true), true);
  assert.equal(await f.api.setCollected("a", true), true);
  assert.equal(await f.api.setHistory(true), true);
  assert.deepEqual(f.calls.slice(calls).map(c => c.method + " " + c.path),
    ["PUT " + base + "/collection/a", "PUT " + base + "/collection/a", "PUT " + base + "/preferences/chat-history"]);
  const collection = [{ variantId: "a", available: true }];
  assert.deepEqual(f.history.slice(views), [{ ...before, collection }, { ...before, collection }, { ...before, collection, save: true }]);
});

test("changes to different models run side by side and none is lost", async () => {
  const f = fixture(), a = slow(), b = slow(), c = slow();
  f.state.collection = [{ variantId: "c", available: true }];
  Object.assign(f.state, { "collection/a": a.reply, "collection/b": b.reply, "collection/c": c.reply });
  await f.api.refresh();
  const writes = [f.api.setCollected("a", true), f.api.setCollected("b", true), f.api.setCollected("c", false)];
  const refused = assert.rejects(writes[1], { status: 404 });
  await Promise.all([a.started, b.started, c.started]);
  // The answers come in another order than the presses, and the one in the middle is a refusal.
  c.give(status(204));
  assert.equal(await writes[2], true);
  assert.deepEqual(f.view().collection, []);
  b.give(status(404));
  await refused;
  a.give(status(204));
  assert.equal(await writes[0], true);
  assert.deepEqual(f.view().collection, [{ variantId: "a", available: true }]);
});

test("of quick presses on one model only the last one follows the first", async () => {
  // The server is asked one after the other, so its order is the order of the presses.
  for (const [presses, sent, left] of [[[true, false], ["PUT", "DELETE"], []], [[true, false, true], ["PUT"], ["a"]],
    [[true, false, true, false], ["PUT", "DELETE"], []]]) {
    const f = fixture(), first = slow();
    let asked = 0;
    f.state["collection/a"] = () => asked++ ? status(204) : first.reply();
    await f.api.refresh();
    const writes = presses.map(saved => f.api.setCollected("a", saved));
    await first.started;
    assert.deepEqual(f.calls.filter(c => c.method !== "GET").map(c => c.method), ["PUT"]);
    first.give(status(204));
    assert.deepEqual(await Promise.all(writes), presses.map(() => true));
    assert.deepEqual(f.calls.filter(c => c.method !== "GET").map(c => c.method), sent);
    assert.deepEqual(f.view().collection.map(item => item.variantId), left);
  }
  // A failure in the middle settles nothing: the last press is still sent, and it alone decides.
  const f = fixture(), first = slow();
  let asked = 0;
  f.state["collection/a"] = () => asked++ ? status(204) : first.reply();
  await f.api.refresh();
  const writes = [f.api.setCollected("a", true), f.api.setCollected("a", false)];
  await first.started;
  first.lose(new TypeError("network"));
  assert.deepEqual(await Promise.all(writes), [true, true]);
  assert.deepEqual(f.calls.filter(c => c.method !== "GET").map(c => c.method), ["PUT", "DELETE"]);
  // The next press on that model starts afresh.
  assert.equal(await f.api.setCollected("a", true), true);
  assert.deepEqual(f.view().collection, [{ variantId: "a", available: true }]);
});

test("a lost connection leaves the view and the next press as they were", async () => {
  const f = fixture();
  await f.api.refresh();
  const views = f.history.length;
  f.state["collection/a"] = () => { throw new TypeError("network"); };
  await assert.rejects(f.api.setCollected("a", true), TypeError);
  assert.equal(f.history.length, views);
  f.state["collection/a"] = () => status(204);
  assert.equal(await f.api.setCollected("a", true), true);
});

test("a change goes on when the page leaves, and its answer changes nothing there", async () => {
  const f = fixture(), hold = slow();
  f.state["collection/a"] = hold.reply;
  await f.api.refresh();
  const write = f.api.setCollected("a", true);
  await hold.started;
  const call = f.calls.at(-1);
  f.api.clear();
  assert.deepEqual([call.signal.aborted, call.keepalive], [false, true]);
  // A read of the same page is stopped, so the open signal above is no accident.
  const read = f.api.refresh();
  const { signal } = f.calls.at(-1);
  f.api.clear();
  assert.equal(signal.aborted, true);
  hold.give(status(204));
  assert.deepEqual([await write, await read], [false, false]);
  assert.deepEqual(f.view(), { kind: "loading" });
});

test("a quiet read keeps the view until its answer and longer when none comes", async () => {
  const f = fixture(), hold = slow();
  f.state.collection = [{ variantId: "a", available: true }];
  await f.api.refresh();
  const views = f.history.length;
  f.state.me = hold.reply;
  f.state.collection = [{ variantId: "b", available: true }];
  const read = f.api.renew();
  await hold.started;
  assert.equal(f.calls.at(-1).headers.get("X-Session-Scope"), null, "the question who is here names nobody");
  assert.equal(f.history.length, views);
  hold.give(ok({ plan: "free", csrfToken: "second" }));
  assert.equal(await read, true);
  assert.deepEqual(f.history.slice(views).map(view => [view.kind, view.collection]), [["member", [{ variantId: "b", available: true }]]]);
  f.state["collection/c"] = () => status(204);
  await f.api.setCollected("c", true);
  assert.deepEqual(["X-CSRF-Token", "X-Session-Scope"].map(name => f.calls.at(-1).headers.get(name)), ["second", "A".repeat(64)]);
  // Neither an account nor a list that cannot be read takes the known list away.
  f.state.me = () => status(503);
  const known = f.view();
  assert.equal(await f.api.renew(), false);
  assert.equal(f.view(), known);
  f.state.me = { plan: "free", csrfToken: "third" };
  f.state.collection = () => status(503);
  await f.api.renew();
  assert.deepEqual(f.view().collection, known.collection);
  // The same goes for the membership and the choice about chats, as long as the server names the same plan.
  f.state.me = { plan: "premium", csrfToken: "third" };
  Object.assign(f.state.membership, { plan: "premium", state: "active" });
  await f.api.renew();
  const { period, save } = f.view(), kept = { membership: f.state.membership, "preferences/chat-history": f.state["preferences/chat-history"] };
  assert.deepEqual([period.plan, save], ["premium", false]);
  for (const path of Object.keys(kept)) f.state[path] = () => status(503);
  await f.api.renew();
  assert.deepEqual([f.view().period, f.view().save], [period, save]);
  f.state.me = { plan: "free", csrfToken: "third" };
  await f.api.renew();
  assert.equal(f.view().period, null);
  Object.assign(f.state, kept);
  // Without anything on the screen the same failures are told.
  const first = fixture();
  first.state.me = () => status(503);
  assert.equal(await first.api.renew(), false);
  assert.deepEqual(first.view(), { kind: "unavailable" });
});

test("a quiet read takes the view of an ended session or another login away at once", async () => {
  const f = fixture();
  f.state.collection = [{ variantId: "a", available: true }];
  await f.api.refresh();
  let views = f.history.length;
  const hold = slow();
  f.state.me = () => tagged({ plan: "free", csrfToken: "other" }, "B");
  f.state.collection = hold.reply;
  const read = f.api.renew();
  await hold.started;
  assert.deepEqual(f.history.slice(views), [{ kind: "loading" }]);
  assert.equal(f.calls.at(-1).headers.get("X-Session-Scope"), "B".repeat(64));
  hold.give(ok([]));
  assert.equal(await read, true);
  assert.deepEqual(f.view().collection, []);
  f.state.me = () => status(401);
  views = f.history.length;
  assert.equal(await f.api.renew(), false);
  assert.deepEqual(f.history.slice(views), [{ kind: "signed-out", ended: true }]);
  // A guest who comes back to the tab sees no step in between either.
  assert.equal(await f.api.renew(), false);
  assert.deepEqual(f.history.slice(views + 1), [{ kind: "signed-out", ended: true }]);
});

test("a read that was overtaken by a change or a later read cannot undo it", async () => {
  const f = fixture(), list = slow();
  await f.api.refresh();
  f.state.collection = list.reply;
  f.state["collection/a"] = () => status(204);
  const read = f.api.renew();
  await list.started;
  assert.equal(await f.api.setCollected("a", true), true);
  // This list was made before the change.
  list.give(ok([{ variantId: "z", available: true }]));
  assert.equal(await read, true);
  assert.deepEqual(f.view().collection.map(item => item.variantId), ["z", "a"]);
  // A read that starts after the change is believed.
  f.state.collection = [];
  await f.api.renew();
  assert.deepEqual(f.view().collection, []);
  const early = slow();
  f.state.collection = early.reply;
  const old = f.api.renew();
  await early.started;
  f.state.collection = [{ variantId: "new", available: true }];
  assert.equal(await f.api.renew(), true);
  early.give(ok([{ variantId: "old", available: true }]));
  assert.equal(await old, true, "it ends as the read that overtook it");
  assert.deepEqual(f.view().collection, [{ variantId: "new", available: true }]);
});

test("saving uses the latest token and never promotes a missing item", async () => {
  const f = fixture();
  await f.api.refresh();
  f.state.me.csrfToken = "replacement";
  f.state["collection/two%20parts"] = () => status(404);
  await f.api.refresh();
  await assert.rejects(f.api.setCollected("two parts", true), { status: 404 });
  assert.equal(f.calls.at(-1).headers.get("X-CSRF-Token"), "replacement");
  assert.equal(f.calls.at(-1).method, "PUT");
  assert.deepEqual(f.view().collection, []);
  for (const bad of [".","..","a/b","a\\b",""]) assert.throws(() => f.api.setCollected(bad, true), { status: 422 });
});

test("403 rechecks access but never retries a write automatically", async () => {
  const f = fixture();
  f.state.me.plan = "premium";
  Object.assign(f.state.membership, { plan: "premium", state: "active" });
  await f.api.refresh();
  assert.equal(premiumVisible(f.view(), time), true);
  f.state.me.plan = "free";
  Object.assign(f.state.membership, { plan: "free", state: "expired" });
  f.state["collection/a"] = () => status(403);
  await assert.rejects(f.api.setCollected("a", true), { status: 403 });
  assert.deepEqual(f.calls.filter(c => c.method !== "GET").map(c => c.method), ["PUT"]);
  assert.equal(premiumVisible(f.view(), time), false);
  assert.deepEqual(f.view().collection, []);
  // The refusal belongs to one press. The page keeps its view while the account is read again.
  assert.equal(f.history.filter(view => view.kind === "loading").length, 1);
});

test("a refusal that comes from another login ends the view of the old one", async () => {
  const f = fixture(), hold = slow();
  f.state.collection = [{ variantId: "old", available: true }];
  await f.api.refresh();
  let asked = 0;
  f.state["collection/a"] = () => asked++ ? status(204) : status(403);
  f.state.me = () => tagged({ plan: "free", csrfToken: "other" }, "B");
  f.state.collection = hold.reply;
  const views = f.history.length, first = f.api.setCollected("a", true), second = f.api.setCollected("a", false);
  await hold.started;
  assert.deepEqual(f.history.slice(views), [{ kind: "loading" }]);
  hold.give(ok([]));
  // The second press was meant for the old account. It must not reach the new one.
  assert.deepEqual([await first, await second], [false, false]);
  assert.deepEqual(f.calls.filter(c => c.method !== "GET").map(c => c.method), ["PUT"]);
});

test("chat retention changes only after a confirmed choice", async () => {
  const f = fixture();
  let save = false;
  f.state["preferences/chat-history"] = ({ method, body }) => {
    if (method === "PUT") save = JSON.parse(body).save;
    return ok({ save });
  };
  await f.api.refresh();
  for (const choice of [true, false]) {
    assert.equal(await f.api.setHistory(choice), true);
    assert.equal(f.view().save, choice);
    assert.equal(f.calls.filter(c => c.method === "PUT").at(-1).headers.get("Content-Type"), "application/json");
  }
});

test("a delayed or conflicting preference acknowledgement cannot switch the setting", async () => {
  const f = fixture(), hold = slow();
  await f.api.refresh();
  f.state["preferences/chat-history"] = hold.reply;
  const changes = [f.api.setHistory(true), f.api.setHistory(true)].map(change => assert.rejects(change, { status: 503 }));
  await hold.started;
  assert.equal(f.view().save, false);
  hold.give(ok({ save: false }));
  await Promise.all(changes);
  assert.equal(f.view().save, false);
  assert.equal(f.history.length, 2);
  assert.equal(f.calls.filter(c => c.method === "PUT").length, 1);
});

const id = "01234567-89ab-4def-8222-000000000001";
const destination = { market: "US", shipTo: "CA", currency: "USD" };
const membership = { plan: "free", state: "none", cadence: null, paidUntil: null };
const profile = { signIn: "password", authenticator: false, membership };
const watch = { id, topic: "restock", variantId: "a", seller: null, alternative: null, maximum: null, destination };
const request = { id, operation: "assistant", createdAt: "2026-12-05T00:00:00Z", lang: "en", topics: [],
  variantIds: [], destination: null, maximum: null, preferences: [] };

async function checkItems(section, valid, invalid) {
  const f = fixture();
  await f.api.refresh();
  const page = { version: 1, section, items: valid, next: null };
  f.state.export = () => attachment(page);
  assert.equal(await (await f.api.exportPage(section)).file.text(), JSON.stringify(page, null, 2));
  for (const items of invalid) {
    f.state.export = () => attachment({ ...page, items });
    await assert.rejects(f.api.exportPage(section), { status: 503 });
  }
}

test("profile export requires exactly one private profile with a valid membership", async () => {
  await checkItems("profile", [profile], [[], [profile, profile], [null], [{ ...profile, signIn: "other" }],
    [{ ...profile, authenticator: 1 }], [{ ...profile, membership: { ...membership, plan: "other" } }],
    [{ ...profile, membership: { ...membership, extra: true } }], [{ ...profile, extra: true }]]);
});

test("collection export checks item fields and counts Unicode code points", async () => {
  const long = "𝟔".repeat(128);
  await checkItems("collection", [{ id: long }], [[{ id: "" }], [{ id: long + "a" }],
    [{ id: "a", extra: true }], [{ id: "a" }, { id: 1 }]]);
});

test("watch export checks destinations and the limits for each topic", async () => {
  const price = { ...watch, topic: "price", maximum: 1.2345 };
  await checkItems("watches", [watch, price, { ...price, maximum: 0.0003 }, { ...watch, topic: "alternative", alternative: "b" }], [
    [{ ...watch, maximum: undefined }], [{ ...watch, seller: undefined }], [{ ...watch, alternative: undefined }],
    [{ id: "invalid" }], [{ ...watch, seller: "bad seller" }], [{ ...watch, topic: "unknown" }],
    [{ ...watch, id: "invalid" }], [{ ...watch, alternative: "b" }], [{ ...watch, maximum: 1 }],
    [{ ...watch, topic: "alternative" }], [{ ...watch, destination: { ...destination, currency: "usd" } }],
    [{ ...watch, extra: true }], [{ ...price, maximum: 1.23456 }], [{ ...price, maximum: null }],
    [{ ...price, maximum: 0 }], [{ ...price, maximum: 1000000001 }]
  ]);
});

test("request export checks time, language, budget, unique topics and variants", async () => {
  const paid = { ...request, operation: "research", lang: "tr", maximum: 100000000, destination,
    variantIds: ["a", "b"], topics: ["bass", "price"] };
  await checkItems("requests", [request, paid], [
    [{ id: "invalid" }], [{ ...request, createdAt: "2027-02-30T00:00:00Z" }],
    [{ ...request, lang: "unknown" }], [{ ...request, topics: ["other"] }],
    [{ ...request, variantIds: null }], [{ ...request, preferences: null }],
    [{ ...request, topics: ["bass","bass"] }], [{ ...request, variantIds: ["a", "a"] }],
    [{ ...request, variantIds: ["a", "b", "c", "d", "e", "f"] }], [{ ...request, variantIds: ["?"] }],
    [{ ...paid, maximum: 100000001 }], [{ ...paid, destination: null }],
    [{ ...paid, destination: { ...destination, extra: true } }], [{ ...paid, extra: true }]
  ]);
});

test("request export validates preferences by field and importance", async () => {
  const form = { field: "form", importance: "prefer", value: "over-ear" };
  const weight = { field: "weight", importance: "must", maximumGrams: 5000 };
  const ignore = { field: "isolation", importance: "ignore" };
  const choices = [form, weight, ignore, { field: "fit", importance: "prefer", value: "glasses" }];
  const invalid = [[form, { importance: "prefer", value: form.value, field: "form" }],
    [{ ...form, value: "unlisted" }], [{ ...weight, maximumGrams: 0 }], [{ ...weight, value: "a" }],
    [{ ...weight, maximumGrams: 5001 }], [{ ...ignore, value: "studio" }], [{ ...form, extra: true }],
    [{ ...form, field: "other" }], [{ ...form, importance: "other" }]];
  await checkItems("requests", [{ ...request, preferences: choices }],
    invalid.map(preferences => [{ ...request, preferences }]));
});

test("an unexpected export envelope never advances the section cursor", async () => {
  const f = fixture();
  await f.api.refresh();
  const page = { version: 1, section: "collection", items: [{id:"a"}], next: "a" };
  f.state.export = () => attachment({ ...page, extra: true });
  await assert.rejects(f.api.exportPage("collection"), { status: 503 });
  f.state.export = () => attachment(page);
  assert.equal((await f.api.exportPage("collection")).more, true);
  assert.deepEqual(JSON.parse(f.calls.at(-1).body), { section:"collection" });
});

test("sign-out during a change suppresses its success", async () => {
  const f = fixture(), hold = slow();
  await f.api.refresh();
  f.state["collection/a"] = hold.reply;
  const write = f.api.setCollected("a", true);
  await hold.started;
  f.api.clear("signed-out");
  hold.give(status(204));
  assert.equal(await write, false);
  assert.deepEqual(f.view(), { kind: "signed-out", ended: true });
  assert.equal(await f.api.setCollected("b", true), false);
});

test("a change that meets an ended session signs the page out", async () => {
  const f = fixture();
  await f.api.refresh();
  f.state["collection/a"] = () => status(401);
  assert.equal(await f.api.setCollected("a", true), false);
  assert.deepEqual(f.view(), { kind: "signed-out", ended: true });
});

test("the last of quick presses leaves with the page, and only the last", async () => {
  for (const [presses, sent] of [[[true, false], ["PUT", "DELETE"]], [[true, false, true], ["PUT"]]]) {
    const f = fixture(), hold = slow();
    f.state["collection/a"] = hold.reply;
    await f.api.refresh();
    const writes = presses.map(saved => f.api.setCollected("a", saved));
    await hold.started;
    f.api.clear();
    const edits = f.calls.filter(c => c.method !== "GET");
    assert.deepEqual(edits.map(c => [c.method, c.keepalive, c.signal.aborted, c.headers.get("X-CSRF-Token"), c.headers.get("X-Session-Scope")]),
      sent.map(method => [method, true, false, "first", "A".repeat(64)]));
    hold.give(status(204));
    assert.deepEqual(await Promise.all(writes), presses.map(() => false));
    assert.equal(f.calls.filter(c => c.method !== "GET").length, sent.length);
  }
});

test("a change of the old login is not shown to the next one", async () => {
  const f = fixture(), change = slow(), who = slow();
  await f.api.refresh();
  f.state["collection/secret"] = change.reply;
  const write = f.api.setCollected("secret", true);
  await change.started;
  f.state.me = who.reply;
  f.state.collection = [{ variantId: "own", available: true }];
  const read = f.api.renew();
  await who.started;
  // The change is confirmed while the server is asked who is here, and somebody else is.
  change.give(status(204));
  assert.equal(await write, true);
  who.give(tagged({ plan: "free", csrfToken: "other" }, "B"));
  assert.equal(await read, true);
  assert.deepEqual(f.view().collection, [{ variantId: "own", available: true }]);
});

test("a sign-in after a guest starts from an empty screen", async () => {
  const f = fixture(), me = f.state.me;
  f.state.me = () => status(401);
  await f.api.refresh();
  const views = f.history.length;
  f.state.me = me;
  assert.equal(await f.api.renew(), true);
  assert.deepEqual(f.history.slice(views).map(view => view.kind), ["loading", "member"]);
});

test("a change that the server never answers is refused after its time", async t => {
  const limits = [];
  t.mock.method(AbortSignal, "timeout", ms => { const limit = new AbortController(); limits.push([ms, limit]); return limit.signal; });
  const f = fixture();
  await f.api.refresh();
  f.state["collection/a"] = ({ signal }) => new Promise((_, lose) => signal.addEventListener("abort", () => lose(signal.reason)));
  const write = f.api.setCollected("a", true), refused = assert.rejects(write, { name: "TimeoutError" });
  const [ms, limit] = limits.at(-1);
  assert.equal(ms, 12000);
  limit.abort(new DOMException("late", "TimeoutError"));
  await refused;
  assert.deepEqual(f.view().collection, []);
});

test("an acknowledgement that is still arriving when the login ends changes nothing", async () => {
  const f = fixture(), body = Promise.withResolvers();
  await f.api.refresh();
  f.state["preferences/chat-history"] = () => new Response(new ReadableStream({ start(stream) { body.resolve(stream); } }),
    { headers: { ...headers, "Content-Type": "application/json" } });
  const change = f.api.setHistory(true), stream = await body.promise;
  await new Promise(done => setTimeout(done));
  f.api.clear();
  stream.enqueue(new TextEncoder().encode('{"save":true}'));
  stream.close();
  assert.equal(await change, false);
  assert.deepEqual(f.view(), { kind: "loading" });
});

test("two parts are downloaded side by side, and one part only once at a time", async () => {
  const f = fixture(), hold = slow();
  await f.api.refresh();
  let held = true;
  f.state.export = async call => {
    const { section } = JSON.parse(call.body);
    if (held) { held = false; await hold.reply(call); }
    return attachment({ version: 1, section, items: [], next: null });
  };
  const first = f.api.exportPage("collection"), session = f.api.session();
  await hold.started;
  assert.equal((await f.api.exportPage("watches")).more, false);
  await assert.rejects(f.api.exportPage("collection"), { status: 429 });
  assert.throws(() => session.reserve(true), { status: 409 });
  hold.give(status(204));
  assert.equal((await first).more, false);
  assert.equal((await f.api.exportPage("collection")).more, false);
  session.reserve(true);
});

test("a paid request does not start while a change is on its way", async () => {
  const f = fixture(), hold = slow();
  await f.api.refresh();
  f.state["collection/a"] = hold.reply;
  const write = f.api.setCollected("a", true), session = f.api.session();
  await hold.started;
  assert.throws(() => session.reserve(true), { status: 409 });
  hold.give(status(204));
  await write;
  session.reserve(true);
  assert.equal(await f.api.setCollected("b", true), false);
});

test("a change leaves a download of several pages where it stands", async () => {
  const f = fixture(), next = "saved-7";
  await f.api.refresh();
  f.state.export = () => attachment({ version: 1, section: "collection", items: [], next });
  assert.equal((await f.api.exportPage("collection")).more, true);
  f.state["collection/a"] = () => status(204);
  await f.api.setCollected("a", true);
  f.state.export = () => attachment({ version: 1, section: "collection", items: [], next: null });
  await f.api.exportPage("collection");
  assert.equal(JSON.parse(f.calls.at(-1).body).after, next);
});

test("an interrupted access check suppresses the previous write failure", async () => {
  const f = fixture();
  await f.api.refresh();
  const pending = Promise.withResolvers(), started = Promise.withResolvers();
  f.state["collection/a"] = () => status(403);
  f.state.me = () => { started.resolve(); return pending.promise; };
  const write = f.api.setCollected("a", true);
  await started.promise;
  f.api.clear("signed-out");
  pending.resolve(ok({plan:"free", csrfToken:"old"}));
  assert.equal(await write, false);
  assert.deepEqual(f.view(), { kind: "signed-out", ended: true });
});

test("a previous export abort cannot sign out the next session", async () => {
  const f = fixture();
  await f.api.refresh();
  const pending = Promise.withResolvers(), started = Promise.withResolvers();
  f.state.export = () => { started.resolve(); return pending.promise; };
  const download = f.api.exportPage("collection");
  await started.promise;
  f.state.me.csrfToken = "fresh";
  await f.api.refresh();
  pending.resolve(status(401));
  await assert.rejects(download, { name:"AbortError" });
  assert.equal(f.view().kind,"member");
  f.state.export = () => status(401);
  await assert.rejects(f.api.exportPage("collection"), {status:401});
  assert.deepEqual(f.view(), { kind: "signed-out", ended: true });
});

test("a repeated export position is refused across intervening pages", async () => {
  const f = fixture();
  await f.api.refresh();
  const pages = ["a","b","a","c",null,"a"];
  f.state.export = () => attachment({ version:1, section:"collection", next:pages.shift(), items:[] });
  const read = () => f.api.exportPage("collection");
  await read();
  await read();
  await assert.rejects(read(), {status:503});
  assert.equal((await read()).more,true);
  assert.equal(JSON.parse(f.calls.at(-1).body).after, "b");
  assert.equal((await read()).more,false);
  assert.equal((await read()).more,true);
});

test("a download cannot carry a second hidden value for an item field", async () => {
  const f = fixture();
  await f.api.refresh();
  const special = { version:1, section:"collection", items:[{id:'a"b\\:c'}], next:null };
  f.state.export = () => attachment(special);
  const valid = await f.api.exportPage("collection");
  const text = await valid.file.text();
  assert.deepEqual(JSON.parse(text), special);
  f.state.export = () => new Response(text.replace('"id":', '"i\\u0064": "other", "id":'),
    {headers:attachment(special).headers});
  await assert.rejects(f.api.exportPage("collection"), {status:503});
});
