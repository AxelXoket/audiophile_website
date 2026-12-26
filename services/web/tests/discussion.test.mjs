import { test } from "node:test";
import assert from "node:assert/strict";
import { discussion, readThread } from "../app/discussion.ts";

const headers = { "Cache-Control":"private, no-store", "X-Session-Scope":"A".repeat(64) };
const json = data => Response.json(data, { headers });
const id = "019f2868-2100-7001-9000-0123456789ab";
const row = { id, text:"Good fit", likes:2, replies:1, createdAt:"2026-12-20T01:01:01Z", parent:null };
const guest = { items:[row], next:null };
const member = { items:[{ ...row, name:"Audio", mine:false, liked:true }], next:null, myName:null, remainingMs:60000 };
const me = () => json({ plan:"Free", csrfToken:"test" });

test("public pages reject names, account hints and vote history", () => {
  assert.equal(readThread(guest, false, null), guest);
  for (const field of ["name","liked","mine","email","accountId"])
    assert.throws(() => readThread({ ...guest, items:[{ ...row,[field]:true }] }, false, null));
  assert.throws(() => readThread({ ...guest, myName:null },false,null));
});
test("reply pages reject the wrong parent, duplicate IDs and unstable counts", () => {
  assert.equal(readThread(member,true,null), member);
  assert.throws(() => readThread(guest,false,id));
  const parent = "019f2868-2100-7001-9000-0123456789ac";
  assert.throws(() => readThread(guest,false,parent));
  const correct = { ...guest,items:[{ ...row,parent }] };
  assert.equal(readThread(correct,false,parent),correct);
  assert.throws(() => readThread({ ...guest,items:[row,row] },false,null));
  for (const likes of [true,-1,0.5])
    assert.throws(() => readThread({ ...guest,items:[{ ...row,likes }] },false,null));
});
test("a removed comment keeps its place and carries nothing of its author", () => {
  const empty = { ...row, text:null, likes:0 }, seen = { ...empty, name:null, mine:false, liked:false };
  const thread = more => ({ ...member, items:[{ ...seen, ...more }] });
  const open = { items:[empty], next:null };
  assert.equal(readThread(open,false,null),open);
  assert.equal(readThread(thread(),true,null).items[0].text,null);
  for (const more of [{ name:"Audio" },{ mine:true },{ text:"" },{ text:"Good fit" }]) assert.throws(() => readThread(thread(more),true,null));
  assert.throws(() => readThread({ ...open, items:[{ ...empty, name:null }] },false,null));
});
test("guests can read but cannot send a comment or like", async () => {
  const requests = [];
  const client = discussion("fixture", async url => {
    requests.push(url);
    return url.endsWith("/me") ? new Response(null,{status:401,headers}) : json(guest);
  }, new AbortController().signal);
  assert.equal(await client.begin(),null,"a guest has no session tag");
  assert.deepEqual(await client.list(null,null),guest);
  await assert.rejects(client.write({ method:"POST",body:{ text:"test" } }));
  await assert.rejects(client.write({ method:"PUT",id,like:true }));
  assert.deepEqual(requests,["/api/v1/me","/api/v1/comments/fixture"]);
});
test("a denied like invalidates an older successful member read", async () => {
  const late = Promise.withResolvers();
  const client = discussion("fixture", async (url, init) => {
    if (url.endsWith("/me")) return me();
    assert.equal(init.headers.get("X-Session-Scope"), headers["X-Session-Scope"]);
    if (init.method === "GET") return late.promise;
    assert.equal(init.headers.get("X-CSRF-Token"), "test");
    return new Response(null, {status:401, headers});
  },new AbortController().signal);
  await client.begin();
  const pending = client.list(null,null);
  await assert.rejects(client.write({ method:"PUT",id,like:true }));
  late.resolve(json(member));
  await assert.rejects(pending);
});
test("account changes stop both draft writes and stale private responses", async () => {
  const lifetime = new AbortController();
  const late = Promise.withResolvers();
  let writes = 0;
  const client = discussion("fixture", async (url, init) => {
    if (url.endsWith("/me")) return me();
    if (init.method !== "GET") writes++;
    return late.promise;
  }, lifetime.signal);
  await client.begin();
  const pending = client.list(null,null);
  lifetime.abort();
  late.resolve(json(member));
  await assert.rejects(pending);
  await assert.rejects(client.write({ method:"POST",body:{ text:"draft" } }));
  assert.equal(writes,0);
});
test("a late poll distinguishes a temporary outage from a closed session", async () => {
  for (const status of [503,401]) {
    const delayed = Promise.withResolvers();
    let reads = 0;
    const client = discussion("fixture", async (url, init) => {
      if (url.endsWith("/me")) return me();
      if (init.method === "PUT") return new Response(null,{status:204,headers});
      return ++reads === 1 ? delayed.promise : json(member);
    }, new AbortController().signal);
    await client.begin();
    const old = client.list(null,null);
    await client.write({method:"PUT",id,like:true});
    assert.deepEqual(await client.list(null,null),member);
    delayed.resolve(new Response(null,{status,headers}));
    await assert.rejects(old);
    assert.equal(client.closed,status === 401);
    if (status === 401) await assert.rejects(client.list(null,null));
    else assert.deepEqual(await client.list(null,null),member);
  }
});

test("member pages expire and reports use the active session", async () => {
  for (const remainingMs of [0, -1, 1.5, 60001, null, "50"]) {
    assert.throws(() => readThread({ ...member, remainingMs },true,null));
  }
  const client = discussion("sample", async (url,init) => {
    if (url.endsWith("/me")) return me();
    assert.equal(url, "/api/v1/comments/sample/" + id + "/report");
    assert.equal(init.headers.get("X-Session-Scope"), headers["X-Session-Scope"]);
    assert.equal(init.headers.get("X-CSRF-Token"), "test");
    assert.equal(init.method, "PUT");
    return new Response(null,{status:204,headers});
  },new AbortController().signal);
  assert.equal(await client.begin(),headers["X-Session-Scope"],"a member is known by the tag of the session");
  assert.equal(await client.write({method:"PUT",id,like:false,report:true}),"done");
  client.close();
});

test("a session that cannot be read is an outage, neither a member nor a guest", async () => {
  const client = discussion("sample", async () => new Response(null,{status:503,headers}),new AbortController().signal);
  await assert.rejects(client.begin());
  assert.equal(client.signedOut,false);
});
test("a refused write names its reason and keeps the session", async () => {
  let status = 0;
  const client = discussion("fixture", async (url,init) => url.endsWith("/me") ? me() :
    init.method === "GET" ? json(member) : new Response(null,{status,headers}),new AbortController().signal);
  await client.begin();
  for (const [code,reason] of [[201,"done"],[404,"gone"],[409,"name"],[429,"wait"]]) {
    status = code;
    assert.equal(await client.write({ method:"POST",body:{ text:"Draft" } }),reason);
  }
  // A comment answers 201 and every other write 204. Neither may pass for the other.
  status = 204;
  await assert.rejects(client.write({ method:"POST",body:{ text:"Draft" } }));
  assert.equal(await client.write({ method:"DELETE",id,like:false }),"done");
  status = 503;
  await assert.rejects(client.write({ method:"POST",body:{ text:"Draft" } }));
  assert.equal(client.closed,false);
  assert.deepEqual(await client.list(null,null),member);
});
test("a deleted parent or cursor is not an outage", async () => {
  let status = 404;
  const client = discussion("fixture", async url => new Response(null,{status:url.endsWith("/me") ? 401 : status,headers}),
    new AbortController().signal);
  await client.begin();
  for (status of [404,409]) {
    assert.equal(await client.list(id,null),null);
    assert.equal(await client.list(null,id),null);
    await assert.rejects(client.list(null,null));
  }
  status = 503;
  await assert.rejects(client.list(id,null));
  assert.equal(client.closed,false);
});
