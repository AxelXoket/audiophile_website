import { test } from "node:test";
import assert from "node:assert/strict";
import { createAccount } from "../app/account.ts";
import { actions } from "../app/actions.ts";

const id = "55555555-5555-4555-8555-555555555555";
const body = { question: "Bass?", variantIds: ["test"] };
const same = "A".repeat(64);

async function attach(memory, sent, tag, deny = false) {
  const controller = createAccount(async (path, init) => {
    const headers = { "Cache-Control":"no-store" };
    const rows = {
      me: {plan:"premium", csrfToken:"bound"},
      membership: {plan:"premium", state:"active", paidUntil:null, cadence:null},
      collection: [], "membership/sales": {available:false, prices:[]},
      "preferences/chat-history": {save:false}
    };
    if (path === "/api/v1/me") headers["X-Session-Scope"] = tag ?? same;
    if (path === "/api/v1/watchlist") return new Response(null, {status:403});
    if (path === "/api/v1/research") {
      sent.push([init.body, new Headers(init.headers).get("Idempotency-Key")]);
      if (deny) return new Response(null, {status:403});
      if (sent.length === 1) throw new TypeError("lost");
      headers.Location = "/api/v1/research/" + id;
      return Response.json({ id, operation:"research" }, {headers});
    }
    return Response.json(rows[path.slice(8)], {headers});
  }, () => {});
  assert.ok(await controller.refresh());
  // Also exercise the retry guard independently of the controller's header check.
  const session = controller.session();
  if (tag == null) session.scopeTag = "";
  return { controller, api: actions(session, undefined, memory) };
}

test("an uncertain request survives a panel reset only for the same confirmed session", async () => {
  const memory = {}, sent = [];
  const first = await attach(memory, sent, same);
  await assert.rejects(first.api.start("research", body), TypeError);
  first.controller.clear();
  assert.equal(first.api.canRetry(), false);
  const second = await attach(memory, sent, same);
  assert.equal(second.api.canRetry(), true);
  assert.equal(await second.controller.refresh(), false);
  assert.throws(() => second.api.start("research", body), {status:409});
  assert.equal(sent.length, 1);
  assert.equal((await second.api.retry()).id, id);
  assert.deepEqual(sent[0], sent[1]);
  second.controller.clear();
  assert.equal((await attach(memory, sent, same)).api.canRetry(), false);
});

for (const [label, tag] of [["changed", "B".repeat(64)], ["missing", undefined]]) {
  test("a " + label + " session tag discards the previous manual retry", async () => {
    const memory = {}, sent = [];
    const first = await attach(memory, sent, same);
    await assert.rejects(first.api.start("research", body), TypeError);
    first.controller.clear();
    const next = await attach(memory, sent, tag);
    assert.equal(next.api.canRetry(), false);
    await assert.rejects(next.api.retry(), {status:409});
    next.controller.clear();
    assert.equal((await attach(memory, sent, same)).api.canRetry(), false);
    assert.equal(sent.length, 1);
  });
}

test("a rejected submission is forgotten before restoring the same Premium session", async () => {
  const memory = {}, sent = [];
  const first = await attach(memory, sent, same, true);
  await assert.rejects(first.api.start("research", body), {status:403});
  assert.equal(first.api.signal.aborted, true);
  const next = actions(first.controller.session(), undefined, memory);
  assert.equal(next.canRetry(), false);
  assert.equal(await first.controller.refresh(), true);
  assert.equal(sent.length, 1);
});

test("a watch rejection cannot erase a different pending request", async () => {
  const memory = {}, sent = [];
  const first = await attach(memory, sent, same);
  await assert.rejects(first.api.start("research", body), TypeError);
  await assert.rejects(first.api.watches(), {status:403});
  const next = actions(first.controller.session(), undefined, memory);
  assert.equal(next.canRetry(), true);
  assert.equal(sent.length, 1);
  assert.equal((await next.retry()).id, id);
  assert.deepEqual(sent[0], sent[1]);
});
