import assert from "node:assert/strict";
import { test } from "node:test";
import { accountMemory, createAccount } from "../app/account.ts";
import { actions } from "../app/actions.ts";

for (const expired of [true,false]) test("exit stays bound to the displayed account, expired=" + expired, async () => {
  const headers = { "Cache-Control": "private, no-store" };
  let state, changed = false;
  const writes = [];
  const send = async (path, init) => {
    const status = code => new Response(null, { status: code, headers });
    if (path === "/api/v1/me") return expired && changed ? status(401) :
      Response.json({ plan: "free", csrfToken: changed ? "new" : "first" }, {headers: { ...headers, "X-Session-Scope": (changed ? "B" : "A").repeat(64) }});
    if (path === "/api/v1/logout") {
      writes.push(new Headers(init.headers).get("X-CSRF-Token"));
      return status(expired ? 401 : writes.at(-1) === "first" ? 403 : 204);
    }
    return Response.json(path === "/api/v1/collection" ? [{variantId:"item", available:true}] : {}, {headers});
  };
  const controller = createAccount(send, next => state = next, false, accountMemory());
  await controller.refresh();
  assert.equal(state.collection.length, 1);
  changed = true;
  const api = actions(controller.session());
  await assert.rejects(api.leave("current"), { status: expired ? 401 : 403 });
  // A refused exit is no exit. The page shows the session this browser still has, and says nothing of an ending.
  if (expired) assert.deepEqual(state, { kind: "signed-out" });
  else assert.equal(state.kind, "member");
  // The exit was asked of the displayed account. It is never sent again with the write token of another one.
  await assert.rejects(api.leave("current"), { name: "AbortError" });
  assert.deepEqual(writes, ["first"]);
});

test("a failed exit keeps the notice for a session that ends later", async () => {
  const headers = { "Cache-Control": "private, no-store" };
  let state, over = false;
  const send = async path => {
    const status = code => new Response(null, { status: code, headers });
    if (path === "/api/v1/logout") return status(503);
    if (over) return status(401);
    if (path === "/api/v1/me") return Response.json({ plan: "free", csrfToken: "first" }, {headers: { ...headers, "X-Session-Scope": "A".repeat(64) }});
    return Response.json(path === "/api/v1/collection" ? [] : {}, {headers});
  };
  const controller = createAccount(send, next => state = next, false, accountMemory());
  await controller.refresh();
  await assert.rejects(actions(controller.session()).leave("current"), {status:503});
  assert.equal(state.kind, "member");
  // The next refusal arrives on the same panel, with no reload in between.
  over = true;
  await assert.rejects(controller.exportPage("collection"), {status:401});
  assert.deepEqual(state, { kind: "signed-out", ended: true });
});
