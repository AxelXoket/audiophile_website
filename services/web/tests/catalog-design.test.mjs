import { test } from "node:test";
import assert from "node:assert/strict";
import { createAccount } from "../app/account.ts";
import { describe, photos, detailUrl, browseUrl, label } from "../app/catalogDesign.ts";

test("On-ear and over-ear links select separate fits in both languages", () => {
  for (const [fit, tr, en] of [["over-ear","Kulak çevreleyen","Over-ear"],["on-ear","Kulak üzerine oturan","On-ear"]]) {
    assert.equal(label("form",fit,true),tr);
    assert.equal(label("form",fit,false),en);
    const link = new URL(browseUrl(choice, {form:[fit]}),"https://catalog.example");
    assert.deepEqual(link.searchParams.getAll("form"),[fit]);
    assert.equal(link.searchParams.get("market"),"TR");
  }
});

const photo = (url, sha256) => ({ url, original: { sha256 } });
const choice = { market:"TR", shipTo:"TR", currency:"TRY", lang:"tr" };

test("Keep one image per original and never count a repeated URL as a new angle", () => {
  const product = { photo:photo("/one","a"), gallery:[photo("/copy","a"),photo("/one","b"),
    photo("/two","c"),photo("/three","d")] };
  assert.deepEqual(photos(product).map(item=>item.url), ["/one","/two","/three"]);
  assert.deepEqual(photos({}), []);
});

test("Describe reviewed driver types and sensitivity with the measured unit", () => {
  const field = (kind, unit, number, name) => describe({ value:{ kind,unit,number,label:name } },true);
  assert.equal(field("driver","category",null,"armature").value,"Dengeli armatür");
  assert.equal(field("driver","category",null,"invented"),null);
  assert.equal(field("sensitivity","dB/V",102.5).value,"102,5 dB/V");
  assert.equal(field("sensitivity","dB/mW",112).value,"112 dB/mW");
  assert.equal(field("sensitivity","g",112),null);
  assert.equal(field("impedance","ohm",80).value,"80 Ω");
  assert.equal(field("impedance","ohm",0),null);
  assert.equal(label("condition","used",true),"İkinci el");
});

test("Preserve a literal plus and the market while resetting pagination", () => {
  const url = new URL(browseUrl({...choice, after:"expired"},{q:"ATH-CKS30TW+"}),"https://catalog.example");
  assert.equal(url.searchParams.get("q"),"ATH-CKS30TW+");
  assert.equal(url.searchParams.has("after"),false);
  assert.match(detailUrl({...choice, q:"demo"},"test"),/^\/tr\/products\/test\?.*currency=TRY/);
});

test("Catalog bookmarks isolate collection failures and fetch no other member data", async () => {
  const paths = [], panels = [];
  let available = false;
  const api = createAccount(async path => {
    paths.push(path);
    const headers={"Cache-Control":"private, no-store","X-Session-Scope":"A".repeat(64)};
    if (path === "/api/v1/me") return Response.json({plan:"free",csrfToken:"session"},{headers});
    if (path === "/api/v1/collection/test") return new Response(null,{status:204, headers});
    return available ? Response.json([],{headers}) : new Response(null,{status:503,headers});
  },state=>panels.push(state),true);
  assert.equal(await api.refresh(),false);
  assert.equal(panels.at(-1).kind,"member");
  assert.equal(panels.at(-1).collection,null);
  available=true;
  assert.equal(await api.refresh(),true);
  assert.deepEqual(panels.at(-1).collection,[]);
  available=false;
  assert.equal(await api.setCollected("test",true),false);
  assert.equal(panels.at(-1).collection,null);
  assert.deepEqual([...new Set(paths)],["/api/v1/me","/api/v1/collection","/api/v1/collection/test"]);
});
