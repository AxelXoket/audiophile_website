import { test } from "node:test";
import assert from "node:assert/strict";
import { createAccount } from "../app/account.ts";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, photos, detailUrl, browseUrl, cardAnchor, findCard, label, parts, placeName } from "../app/catalogDesign.ts";

// A picture stands for its own address here, as it does in the build.
registerHooks({ load:(url,context,next) => url.endsWith(".webp") ? { format:"module",shortCircuit:true,source:"export default "+JSON.stringify(url) } : next(url,context) });
const { drawingOf, features, models } = await import("../app/illustrations.ts");

test("the market and the delivery are told in words, and one name stands for both when they are the same", () => {
  assert.deepEqual([true, false].flatMap(tr => [placeName({ market:"TR", shipTo:"TR" }, tr), placeName({ market:"DE", shipTo:"FR" }, tr)]),
    ["Türkiye", "Almanya pazarı, teslimat Fransa", "Türkiye", "Germany, delivered to France"]);
});

test("Every model of the first catalog finds exactly its own drawing, and a code with one digit more or less finds none", () => {
  const { records } = JSON.parse(readFileSync(new URL("../../ingestion/approved-content.json",import.meta.url),"utf8"));
  assert.equal(records.length,28);
  const drawings = [...models,...features], shown = new Set();
  for (const { id, brand, model } of records) {
    // One drawing alone carries the code, and it is a drawing of this very model.
    assert.equal(drawings.filter(item => item.cards?.includes(id)).length,1,id);
    const art = drawingOf(id);
    assert.deepEqual([art.brand,art.model],[brand,model],id);
    // The picture comes from the folder that carries the name of the drawing.
    assert.ok(existsSync(fileURLToPath(art.src)) && art.src.endsWith("/"+art.key.replace("sky-","sky/")+"/hero.webp"),id+" "+art.src);
    shown.add(art.src);
    for (const near of [id+"0",id.slice(0,-1),id.toUpperCase()]) assert.equal(drawingOf(near),undefined,near);
  }
  // No two models share a picture.
  assert.equal(shown.size,28);
  assert.equal(drawingOf(""),undefined);
});

test("A description in five labelled parts splits at the names that the contract lists", () => {
  const contract = readFileSync(new URL("../../../contracts/public-api.yaml",import.meta.url),"utf8");
  const [, en, tr] = /x-parts: \{ en: \[([^\]]+)\], tr: \[([^\]]+)\] \}/.exec(contract);
  const listed = { en:en.split(", "), tr:tr.split(", ") };
  assert.deepEqual([listed.en.length,listed.tr.length],[5,5]);
  // A colon inside a part belongs to its words.
  const words = ["A closed model.","Opinions split: some find it sharp.","Light.","Studio work.","Maker data: 80 ohms. Independent measurement: 91 ohms."];
  for (const lang of ["en","tr"]) {
    const body = listed[lang].map((name,i) => name + ": " + words[i]).join(" ");
    assert.deepEqual(parts(body,lang),listed[lang].map((name,i) => [name,words[i]]),lang);
    // The same words under the names of the other language are plain text here.
    assert.equal(parts(body,lang === "en" ? "tr" : "en"),undefined);
    const part = n => listed[lang][n] + ": " + words[n];
    for (const other of [words.join(" "),body + "\n",body.replace(part(1) + " ",""),body.replace(part(1) + " " + part(2),part(2) + " " + part(1)),
      body.replace(listed[lang][4] + ": ",listed[lang][4] + " "),"Note. " + body,
      // A name that comes twice, or early, leaves more than one way to cut the line.
      body.replace(words[1],"Firm. " + listed[lang][1] + ": Thin."),body.replace(words[0],"Warm. " + listed[lang][2] + ": Early."),
      body.replace(words[0],listed[lang][1] + ":")])
      assert.equal(parts(other,lang),undefined,other);
  }
});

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

test("A drawing opens only the exact variant that the linked result page contains", async () => {
  const drawing = { brand:"beyerdynamic", model:"DT 770 PRO", cards:["gtin-04010118474743","gtin-00000000000017"] };
  const [card, region] = drawing.cards;
  const signal = new AbortController().signal;
  const variant = (id, model = "DT 770 PRO", brand = "beyerdynamic") => ({ variant:{ id, brand, model, form:"over-ear" } });
  const others = [variant("gtin-04010118483660"), variant("gtin-04010118459047")];
  const asked = [];
  const reader = rows => ({ browse:async (...args) => { asked.push(args); return { data:rows }; } });
  const find = (rows, item = drawing) => findCard(reader(rows), {...choice, after:"cursor", form:["in-ear"]}, item, signal);

  const href = await find([...others, variant(card)]);
  const url = new URL(href, "https://catalog.example");
  assert.equal(url.pathname, "/tr/catalog");
  assert.equal(url.hash, "#" + cardAnchor(card));
  const opened = Object.fromEntries(url.searchParams);
  assert.deepEqual(opened, { market:"TR", shipTo:"TR", currency:"TRY", q:"beyerdynamic DT 770 PRO" });
  assert.deepEqual(asked, [[{ ...opened, lang:"tr" }, signal]]);

  assert.ok((await find([...others, variant(region)])).endsWith("#" + cardAnchor(region)), "a regional barcode leads to its own card");
  assert.equal(await find(others), null, "32 and 250 ohm are different products");
  assert.equal(await find([]), null);
  assert.equal(await find([variant(card, "DT 770 PRO X")]), null, "a wrong barcode must not open another model");
  assert.equal(await find([variant(card, "DT 770 PRO", "Other")]), null);
  assert.ok(await find([variant(card, "DT-770 Pro")]), "spacing and case do not change the model");
  asked.length = 0;
  assert.equal(await find([variant(card)], { ...drawing, cards:undefined }), null);
  assert.equal(asked.length, 0, "an unidentified drawing sends no request");
  await assert.rejects(findCard({ browse:async () => { throw new Error("offline"); } }, choice, drawing, signal), /offline/);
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
