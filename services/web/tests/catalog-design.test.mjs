import { test } from "node:test";
import assert from "node:assert/strict";
import { createAccount } from "../app/account.ts";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, facts, radio, wired, photos, detailUrl, browseUrl, cardAnchor, findCard, label, parts, placeName } from "../app/catalogDesign.ts";

// The build finds the pictures by their folders. Here the same pattern reads the disk, and a picture stands for its own address.
const globbed = `import { globSync } from "node:fs"; import { sep } from "node:path";
import.meta.glob = pattern => Object.fromEntries(globSync(pattern,{ cwd:import.meta.dirname }).map(path => "./"+path.replaceAll(sep,"/")).map(path => [path,new URL(path,import.meta.url).href]));
`;
registerHooks({ load:(url,context,next) => {
  const loaded = next(url,context);
  return url.endsWith("/illustrations.ts") ? { ...loaded,source:globbed+Buffer.from(loaded.source) } : loaded;
} });
const { drawingOf, features, models } = await import("../app/illustrations.ts");
const { models:listed } = JSON.parse(readFileSync(new URL("../../ingestion/approved-models.json",import.meta.url),"utf8"));

test("the market and the delivery are told in words, and one name stands for both when they are the same", () => {
  assert.deepEqual([true, false].flatMap(tr => [placeName({ market:"TR", shipTo:"TR" }, tr), placeName({ market:"DE", shipTo:"FR" }, tr)]),
    ["Türkiye", "Almanya pazarı, teslimat Fransa", "Türkiye", "Germany, delivered to France"]);
});

test("Every model of the first catalog finds exactly its own drawing, and a code with one digit more or less finds none", () => {
  const { records } = JSON.parse(readFileSync(new URL("../../ingestion/approved-content.json",import.meta.url),"utf8"));
  const drawings = [...models,...features], shown = new Set(), named = records.filter(({ id }) => drawings.some(item => item.cards?.includes(id)));
  assert.equal(named.length,28);
  for (const { id, brand, model } of named) {
    // One drawing alone carries the code, and it is a drawing of this very model.
    const [art,...others] = drawings.filter(item => item.cards?.includes(id));
    assert.deepEqual([art.brand,art.model,drawingOf(id),others],[brand,model,art.src,[]],id);
    // The picture comes from the folder that carries the name of the drawing.
    assert.ok(existsSync(fileURLToPath(art.src)) && art.src.endsWith("/"+art.key.replace("sky-","sky/")+"/hero.webp"),id+" "+art.src);
    shown.add(art.src);
    // The code of a neighbour may be the code of another model, which has its own picture.
    for (const near of [id+"0",id.slice(0,-1),id.toUpperCase()].filter(near => !listed.some(model => model.id === near))) assert.equal(drawingOf(near),undefined,near);
  }
  // No two models share a picture.
  assert.equal(shown.size,28);
  assert.equal(drawingOf(""),undefined);
});

test("Every model of the full list finds its own picture, and each folder of a cover answers to the id of its model alone", () => {
  assert.ok(listed.length >= 337,String(listed.length));
  const shown = listed.map(({ id }) => [id,drawingOf(id)]);
  assert.deepEqual(shown.filter(([,src]) => !src || !existsSync(fileURLToPath(src))),[]);
  assert.equal(new Set(shown.map(([,src]) => src)).size,listed.length);
  const bound = new Set([...models,...features].map(item => item.key)), folders = readdirSync(new URL("../app/assets/collection/",import.meta.url),{ withFileTypes:true }).filter(entry => entry.isDirectory()).map(entry => entry.name).filter(folder => !bound.has(folder));
  assert.ok(folders.length >= 309,String(folders.length));
  for (const folder of folders) {
    assert.ok(drawingOf(folder)?.endsWith("/collection/"+folder+"/hero.webp"),folder);
    for (const near of [folder+"-",folder+"/","../collection/"+folder,folder.toUpperCase()]) assert.equal(drawingOf(near),undefined,near);
  }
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

test("A plug on either end makes a wired model, and only a single earbud weighs itself", () => {
  const value = (kind, unit, number, name) => ({ value:{ kind,unit,number,label:name } }), weight = value("weight","g",5.55,null);
  for (const [kind, name] of [["device-plug","3.5mm"],["headphone-plug","mmcx"]])
    assert.deepEqual([true,false].map(tr => facts([value(kind,"category",null,name)],tr)),[["Kablolu"],["Wired"]],kind);
  assert.deepEqual(facts([value("driver","category",null,"dynamic")],true),["Dinamik"]);
  // A word about a radio leaves the plug without its meaning, and a battery does not.
  assert.deepEqual([["device-plug"],["headphone-plug","cable"],["device-plug","battery"],["cable"],["battery"],[],...radio.map(kind => ["device-plug","headphone-plug",kind])].map(wired),
    [true,true,true,false,false,false,false,false,false]);
  assert.deepEqual(facts([value("headphone-plug","category",null,"mmcx"),value("battery","h",30,null),weight],true),["Kablolu · 5,55 g"]);
  // Every listed model is either wired or names its radio.
  const kinds = listed.map(({ specs }) => specs.map(spec => spec.kind)), cabled = kinds.filter(wired);
  assert.ok(cabled.length >= 200 && kinds.length-cabled.length >= 90,[cabled.length,kinds.length].join());
  assert.deepEqual(listed.filter((_, i) => wired(kinds[i]) === kinds[i].includes("wireless")).map(model => model.id),[]);
  assert.deepEqual([true,false].map(tr => describe(weight,tr,"wireless-in-ear").value),["2\u00a0×\u00a05,55\u00a0g","2\u00a0×\u00a05.55\u00a0g"]);
  assert.deepEqual(["in-ear","over-ear",undefined].map(form => describe(weight,true,form).value),Array(3).fill("5,55 g"));
  assert.deepEqual(facts([value("wireless","category",null,"bluetooth"),weight],false,"wireless-in-ear"),["Bluetooth · 2\u00a0×\u00a05.55\u00a0g"]);
  // The name of a model says which of them are pairs of earbuds. The others hang on a neckband.
  const weighed = listed.filter(({ form, specs }) => form === "wireless-in-ear" && specs.some(spec => spec.kind === "weight"));
  const pairs = weighed.filter(({ model }) => /^(WF-|INZONE|LinkBuds|AirPods)|TW/.test(model));
  assert.ok(pairs.length >= 30 && weighed.length-pairs.length >= 10,[pairs.length,weighed.length].join());
  assert.deepEqual(weighed.filter(({ form, specs }) => describe({ value:specs.find(spec => spec.kind === "weight") },false,form).value.startsWith("2\u00a0×")),pairs);
});

test("Describe the values of a maker in both languages", () => {
  const field = (kind, unit, value, tr = true) => describe({ value:{ kind,unit,number:typeof value === "number" ? value : null,
    label:typeof value === "string" ? value : null } },tr);
  for (const [kind, unit, value, turkish, english] of [["driver-size","mm",49.5,"49,5 mm","49.5 mm"],["cable","m",1.2,"1,2 m","1.2 m"],
    ["battery","h",30,"30 saat","30 h"],["sensitivity","dB",96,"96 dB","96 dB"],["frequency-range","Hz","4.5-40000","4,5-40.000 Hz","4.5-40,000 Hz"],
    ["bluetooth","version","5.3","5.3","5.3"],["codecs","category","aac+aptx-hd+sbc","AAC / aptX HD / SBC","AAC / aptX HD / SBC"]]) {
    assert.deepEqual([field(kind,unit,value).value,field(kind,unit,value,false).value],[turkish,english],kind);
    assert.notEqual(field(kind,unit,value).title,kind);
    assert.equal(field(kind,"g",value),null,kind);
  }
  for (const [kind, unit, value] of [["codecs","category","aac+mp3"],["codecs","category",null],["bluetooth","version",null],["frequency-range","Hz","40000-5"],
    ["frequency-range","Hz","5"],["frequency-range","Hz",null],["battery","h",0],["cable","m",null]]) assert.equal(field(kind,unit,value),null,kind + value);
});

test("Preserve a literal plus and the market while resetting pagination", () => {
  const url = new URL(browseUrl({...choice, after:"expired"},{q:"ATH-CKS30TW+"}),"https://catalog.example");
  assert.equal(url.searchParams.get("q"),"ATH-CKS30TW+");
  assert.equal(url.searchParams.has("after"),false);
  // A changed list opens at its first page. A page is kept or chosen only by its name.
  const page = changes => new URL(browseUrl({...choice,page:3},changes),"https://catalog.example").searchParams.get("page");
  assert.deepEqual([{},{brand:["acme"]},{sort:"price-asc"},{lang:"en"},{lang:"en",page:3},{page:4},{page:undefined}].map(page),[null,null,null,null,"3","4",null]);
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

  const { id, href } = await find([...others, variant(card)]);
  assert.equal(id, card);
  const url = new URL(href, "https://catalog.example");
  assert.equal(url.pathname, "/tr/catalog");
  assert.equal(url.hash, "#" + cardAnchor(card));
  const opened = Object.fromEntries(url.searchParams);
  assert.deepEqual(opened, { market:"TR", shipTo:"TR", currency:"TRY", q:"beyerdynamic DT 770 PRO" });
  assert.deepEqual(asked, [[{ ...opened, lang:"tr" }, signal]]);

  const regional = await find([...others, variant(region)]);
  assert.ok(regional.id === region && regional.href.endsWith("#" + cardAnchor(region)), "a regional barcode leads to its own card");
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
  },state=>panels.push(state),1);
  assert.equal(await api.refresh(),false);
  assert.equal(panels.at(-1).kind,"member");
  assert.equal(panels.at(-1).collection,null);
  available=true;
  assert.equal(await api.refresh(),true);
  assert.deepEqual(panels.at(-1).collection,[]);
  available=false;
  const views = panels.length;
  assert.equal(await api.setCollected("test",true),true);
  assert.deepEqual(panels.slice(views).map(view => [view.kind,view.collection]),[["member",[{variantId:"test",available:true}]]]);
  assert.deepEqual([...new Set(paths)],["/api/v1/me","/api/v1/collection","/api/v1/collection/test"]);
});
