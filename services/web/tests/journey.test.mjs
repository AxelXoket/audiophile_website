import test from "node:test";
import assert from "node:assert/strict";
import { evidenceLifetime } from "../app/research.ts";
import { arrival, entryTarget, entryUrl, googleSelection, pageHead, siteLead, homeAddress, linkTarget, ownAddress, topPlace, sections, workspace, workspaceUrl, homeMarket, keepList, lastList, publicId } from "../app/journey.ts";
import { displayTime } from "../app/catalog.ts";
import { browseUrl, detailUrl } from "../app/catalogDesign.ts";

const page = {lang:"tr", market:"DE", shipTo:"TR", currency:"TRY"};
test("The home page, the catalog of a market and a product name their plainest address in both languages", () => {
  const place = { market:"DE", shipTo:"FR", currency:"EUR" }, words = "?market=DE&shipTo=FR&currency=EUR";
  const both = write => ({ tr:write("tr"), en:write("en") });
  assert.deepEqual([pageHead("/", "", true), pageHead("/en", "", false), pageHead("/tr", "?campaign=x", true)].map(head => head.addresses),
    Array(3).fill({ tr:"/tr", en:"/en" }));
  assert.deepEqual([pageHead("/", "", true).description, pageHead("/en", "", false).description], [siteLead(true), siteLead(false)]);
  // A filter and a sort lead back to the whole catalog of the market.
  const list = pageHead("/en/catalog", words + "&sort=name&brand=studio", false);
  assert.deepEqual(list.addresses, both(lang => browseUrl({ lang, ...place }, {})));
  assert.deepEqual(list.addresses.en, "/en/catalog?currency=EUR&market=DE&shipTo=FR");
  assert.deepEqual(pageHead("/EN/Catalog", words, false), list);
  assert.notEqual(list.description, siteLead(false));
  // The currency a price is read in is the reader's own choice, so the product names its market alone. Its code is read as written in the address.
  const model = pageHead("/tr/products/one", words + "&sourceCurrency=USD", true, "Studio Reference 01");
  assert.deepEqual(model.addresses, both(lang => detailUrl({ lang, ...place }, "one")));
  assert.ok(model.description.startsWith("Studio Reference 01: "), model.description);
  assert.deepEqual(pageHead("/en/products/a%2Eb", words, false, "Studio Reference 01").addresses, both(lang => detailUrl({ lang, ...place }, "a.b")));
});
test("A page with nothing of its own, a search, a later page, a refused address and every page that is not for search have no address", () => {
  const words = "?market=DE&shipTo=FR&currency=EUR";
  for (const [path, search, name, failed] of [["/en/catalog", words, undefined, true], ["/tr/products/one", words, "Studio Reference 01", true],
    ["/tr/products/one", words, undefined, false], ["/en/catalog", words + "&q=open", undefined, false], ["/en/catalog", words + "&after=cursor", undefined, false], ["/en/catalog", words + "&page=2", undefined, false],
    ["/en/catalog", "?market=DE", undefined, false], ["/en/catalog", words + "&sort=best", undefined, false],
    ["/en/catalog/extra", words, undefined, false], ["/tr/products/one/two", words, "Studio Reference 01", false],
    ["/tr/compare", words + "&id=one&id=two", undefined, false], ["/tr/login", "", undefined, false], ["/en/register", "", undefined, false],
    ["/tr/collection", "", undefined, false], ["/account", "", undefined, false], ["/de/catalog", words, undefined, false], ["/none", "", undefined, false]])
    assert.deepEqual(pageHead(path, search, path.startsWith("/tr"), name, failed), { description:siteLead(path.startsWith("/tr")), addresses:null }, path + search);
});
test("An address that names no market opens in the home market, and any other stays as written", () => {
  const at = link => homeAddress(new URL(link, "https://local.test"));
  const { market, shipTo, currency } = homeMarket("tr"), place = String(new URLSearchParams({ market, shipTo, currency }));
  // A word in another case is not one of the three names, so it travels on and the page judges it.
  assert.deepEqual(["/tr/catalog", "/en/catalog?q=open+back&sort=name", "/en/products/one", "/tr/compare?id=one&id=two", "/tr/catalog?Market=DE"].map(at),
    ["/tr/catalog?" + place, "/en/catalog?q=open+back&sort=name&" + place, "/en/products/one?" + place, "/tr/compare?id=one&id=two&" + place,
      "/tr/catalog?Market=DE&" + place]);
  for (const link of ["/tr/catalog?market=DE", "/tr/catalog?shipTo=TR&q=open", "/en/catalog?currency=", "/en/products/one?market=TR&shipTo=TR&currency=TRY",
    "/de/catalog", "/tr", "/account", "/tr/collection", "/tr/catalog/", "/tr/products/one/two", "https://local.test//tr/catalog"])
    assert.equal(at(link), null, link);
});
const route = (area, ids) => new URL(workspaceUrl(area, {...page, q:"private", sourceCurrency:"GBP"}, ids), "https://local.test");
for (const [area, ids] of [["research", ["a","b-2","c","d","e"]],["assistant",["a.2"]],["watches",["h.2"]],["collection",[]]]) {
  test("Carry public destination and selection into " + area, () => {
    const url = route(area, ids);
    assert.equal(url.search,"");
    assert.ok(!url.href.includes("private") && !url.href.includes("GBP"));
    assert.deepEqual(workspace(url.pathname,url.hash), {area,page,ids});
  });
}
test("Reject an entire unsupported or oversized research selection", () => {
  for (const ids of [["a",".x"],[".."],["a","a"],["a/b"],["x".repeat(81)],["a","b","c","d","e","f"]]) {
    assert.equal(workspaceUrl("research", page, ids),null);
    assert.equal(workspace("/en/research",route("research",[]).hash + ids.map(id=>"&id="+id).join("")).invalid,true);
  }
  assert.equal(publicId("x.2"),"x.2");
  assert.equal(publicId("../x"),null);
  assert.equal(workspaceUrl("watches", page, ["a","b"]),null);
});
test("Ignore login fragments and block untrusted draft fields",()=>{
  assert.deepEqual(workspace("/account","#signed-in"),{area:"account",page:homeMarket("en"),ids:[]});
  for(const extra of ["&question=x","&market=US","&job=y","&budget=7","&id=.."])
    assert.equal(workspace("/tr/assistant",route("assistant",[]).hash+extra).invalid,true);
});
const envelope = synthetic => ({ synthetic,publicationVersion:1, rightsVersion:2,
  asOf:"2026-01-01T00:00:00Z",displayUntil:"2026-01-01T00:01:00Z" });
for(const flag of [true,false]) test("Reject mixed catalog provenance " + flag,()=>{
  assert.throws(()=>displayTime(envelope(flag),null,envelope(!flag)),{status:409});
  assert.equal(displayTime(envelope(flag),envelope(flag),null),60000);
});

test("Sign-in keeps a chosen section and otherwise opens the home page",()=>{
  for(const lang of ["tr","en"]) {
    const link = (area,ids) => workspaceUrl(area,{...page,lang},ids);
    assert.equal(arrival(link("watches",["h.2"])),link("watches",["h.2"]));
    assert.equal(arrival(link("collection")),link("collection"));
    assert.equal(arrival(link("account")),"/"+lang);
    assert.equal(arrival("/"+lang),"/"+lang);
    assert.equal(arrival(link("watches",["h.2"])+"&next=//example.org"),"/"+lang);
  }
  assert.equal(arrival(null),"/");
  for (const outside of ["/\\example.org/premium","//example.org/tr/premium","https://example.org/tr/premium"])
    assert.match(arrival(outside),/^\/en(\/premium#[\w=&-]+)?$/);
});
test("Every section belongs to exactly one header item",()=>{
  const groups = Object.groupBy(Object.keys(sections),topPlace);
  assert.deepEqual({...groups},{collection:["collection"],research:["premium","research","assistant","watches","notifications"],
    account:["account","history","privacy","security"]});
});

function fakeTab() {
  const tab = new Map();
  return {setItem:(k,v)=>tab.set(k,v),getItem:k=>tab.get(k)??null,removeItem:k=>tab.delete(k)};
}
const start = 1_770_000_000_000;
const selected = route("research",["a.1","b"]);
const pick = (mode,store,now=start,source=selected)=>googleSelection(mode,source,store,now);
const slot = "catalog.google.selection";
test("Return a Google selection only once, in this tab and before the deadline",()=>{
  const tab = fakeTab();
  pick("save",tab);
  const data = JSON.parse(tab.getItem(slot));
  assert.deepEqual(data,{area:"research",...page,ids:["a.1","b"],time:start});
  assert.equal(pick("consume",fakeTab()),null);
  assert.equal(pick("consume",tab,start+299999),selected.pathname+selected.hash);
  assert.equal(pick("consume",tab),null);
  for(const time of [start+300000,start-1]){
    pick("save",tab);
    assert.equal(pick("consume",tab,time),null);
    assert.equal(tab.getItem(slot),null);
  }
});
test("A cancelled or invalid destination cannot resume an older selection",()=>{
  const tab=fakeTab();
  for(const bad of [
    {pathname:"/account",hash:"#signed-in"},
    {pathname:"/tr/other",hash:selected.hash},
    {pathname:"/tr/research/suffix",hash:selected.hash},
    {pathname:selected.pathname,hash:selected.hash+"&return=https://example.org"},
    {pathname:selected.pathname,hash:selected.hash+"&id=b"},
    {pathname:selected.pathname,hash:selected.hash+"&job=1"}
  ]) {
    pick("save",tab);
    pick("save",tab,start,bad);
    assert.equal(pick("consume",tab),null);
  }
  pick("save",tab);
  pick("clear",tab);
  assert.equal(pick("consume",tab),null);
  assert.equal(pick("consume",{getItem(){throw new Error("disabled")}}),null);
});
test("Malformed, external and privately extended tab records are discarded",()=>{
  const tab=fakeTab();
  pick("save",tab);
  const valid=JSON.parse(tab.getItem(slot));
  for (const changed of [{area:"//example.org"},{lang:"//example.org"},{ids:[".."]},
    {ids:["a","a"]},{market:"TR&next=x"},{shipTo:null},{currency:"USD/EUR"},
    {question:"private"},{redirect:"//example.org"},{time:"1"},{area:"__proto__"}]) {
    tab.setItem(slot,JSON.stringify({...valid,...changed}));
    assert.equal(pick("consume",tab),null);
    assert.equal(tab.getItem(slot),null);
  }
});
const catalogPlace = "/tr/catalog?brand=acme&currency=EUR&inStock=true&market=DE&shipTo=FR";
const productPlace = "/tr/products/x.2?currency=EUR&market=DE&shipTo=FR";
// What is not this site's catalog or one of its products, in the forms an address from outside can take.
const outside = ["//example.org"+catalogPlace,"/\\example.org"+catalogPlace,"https://example.org"+catalogPlace,"javascript:alert(1)",
  "example.org"+catalogPlace," "+catalogPlace,"/tr/catalog","/tr/catalog?","/tr/catalog?market=DE","/tr/premium#market=DE&shipTo=FR&currency=EUR",
  "/de"+catalogPlace.slice(3),"/tr/../en"+catalogPlace.slice(3),catalogPlace+"&next=//example.org",catalogPlace+"#top",
  catalogPlace+"#card-../x",catalogPlace+"#card-a#card-b",catalogPlace.replace("catalog","catalog/x"),
  "/tr/products/..%2Fx?currency=EUR&market=DE&shipTo=FR","/tr/products/%zz?currency=EUR&market=DE&shipTo=FR",
  "/tr/products/?currency=EUR&market=DE&shipTo=FR",productPlace+"&q=private",productPlace+"&sourceCurrency=gbp",
  productPlace+"&sourceCurrency=GBP&sourceCurrency=USD","/tr/compare?currency=EUR&market=DE&shipTo=FR&id=a&id=b",
  catalogPlace+"&q="+"x".repeat(1400),null,5,""];
test("A place to return to is this site's catalog or product address, written again",()=>{
  for (const own of [catalogPlace,catalogPlace+"#card-x.2",productPlace,productPlace+"&sourceCurrency=GBP"]) {
    assert.equal(ownAddress(own),own);
    assert.equal(ownAddress(own,"en"),own.replace("/tr/","/en/"));
  }
  // The address comes back in the site's own order and case, whatever was typed.
  assert.equal(ownAddress("/tr/catalog?shipTo=fr&market=de&currency=eur&brand=Zeta&brand=acme&brand=zeta"),
    "/tr/catalog?brand=acme&brand=zeta&currency=EUR&market=DE&shipTo=FR");
  // Search words stay behind. With a card named, the page of its model is the place; without one, the list without the words.
  assert.deepEqual([ownAddress(catalogPlace+"&q=open+back&after=abc#card-x.2"),ownAddress(catalogPlace+"&q=open+back&after=abc")],
    [productPlace,catalogPlace]);
  // A cursor is kept for its own list. In the other language it goes, and a card named with it leads to its model.
  const paged = catalogPlace.replace("?","?after=abc&");
  assert.deepEqual([ownAddress(paged+"#card-x.2"),ownAddress(paged,"tr"),ownAddress(paged,"en"),ownAddress(paged+"#card-x.2","en")],
    [paged+"#card-x.2",paged,catalogPlace.replace("/tr/","/en/"),productPlace.replace("/tr/","/en/")]);
  // A number is the same page in both languages. It goes with the search words, since the list without them has other pages.
  const numbered = catalogPlace.replace("&shipTo","&page=3&shipTo");
  assert.deepEqual([ownAddress(numbered+"#card-x.2"),ownAddress(numbered+"#card-x.2","en"),ownAddress(numbered+"&q=open"),ownAddress(numbered+"&q=open#card-x.2")],
    [numbered+"#card-x.2",numbered.replace("/tr/","/en/")+"#card-x.2",catalogPlace,productPlace]);
  // An address longer than a fragment may be is no place, and the same one under that length is.
  const shape = cursor => "/tr/catalog?after="+"a".repeat(cursor)+"&brand=acme&currency=EUR"+
    ["d","e","f","g"].map(letter => "&driver="+letter.repeat(100)).join("")+"&inStock=true&market=DE&shipTo=FR";
  assert.deepEqual([shape(800).length <= 1400,shape(1024).length > 1400,ownAddress(shape(800)),ownAddress(shape(1024))],[true,true,shape(800),null]);
  // A number that the catalog writes in a form it does not read back makes no place.
  const priced = total => "/tr/catalog?currency=EUR&market=DE&maxTotal="+total+"&shipTo=FR";
  assert.deepEqual([ownAddress(priced("250")),ownAddress(priced("0.0000001"))],[priced("250"),null]);
  // A product page has no cards, so the card is left behind.
  assert.equal(ownAddress(productPlace+"#card-x.2"),productPlace);
  // A slash before the question mark opens the same page. It comes back without the slash, and two of them are no page.
  for (const place of [catalogPlace,productPlace])
    assert.deepEqual([ownAddress(place.replace("?","/?")),ownAddress(place.replace("?","//?"))],[place,null]);
  assert.equal(outside.length,28);
  for (const link of [...outside,undefined]) for (const lang of [undefined,"tr","en"]) assert.equal(ownAddress(link,lang),null,String(link));
});
test("A model leads back to the list that this tab showed last, at its card",()=>{
  const memory = new Map(), tab = { setItem:(key,value) => memory.set(key,value), getItem:key => memory.get(key) ?? null };
  const whole = "/tr/catalog?currency=EUR&market=DE&shipTo=FR", list = catalogPlace.replace("&shipTo","&page=3&q=open+back&shipTo"), ids = ["a","x.2"];
  assert.equal(lastList(whole,"x.2",tab),whole);
  keepList(list,ids,tab);
  assert.deepEqual([lastList(whole,"x.2",tab),lastList(whole,undefined,tab),lastList(whole.replace("/tr/","/en/"),"x.2",tab)],
    [list+"#card-x.2",list,list.replace("/tr/","/en/")+"#card-x.2"]);
  // A model that came another way leads to the whole catalog, and so does a list without a model.
  assert.equal(lastList(whole,"x",tab),whole);
  // A list of another market is not the way back, and neither is an address that the catalog does not read.
  for (const other of [whole.replace("DE","TR"),whole.replace("FR","TR"),whole.replace("EUR","TRY")]) assert.equal(lastList(other,"x.2",tab),other);
  keepList(list,[],tab);
  assert.equal(lastList(whole,undefined,tab),whole);
  keepList("/tr/catalog?after=abc&currency=EUR&market=DE&shipTo=FR",ids,tab);
  assert.equal(lastList(whole,undefined,tab),whole);
  for (const link of ["//example.org"+list,"https://example.org"+list,"/tr/catalog",list+"&next=1",list.replace("page=3","page=0"),productPlace,"",list+"&q=again"]) {
    keepList(link,ids,tab);
    assert.equal(lastList(whole,"x.2",tab),whole,link);
  }
  for (const text of ["","{}","null","5",list]) { memory.set("catalog.list",text); assert.equal(lastList(whole,"x.2",tab),whole,text); }
  assert.equal(memory.size,1);
});
test("A tab that may keep nothing shows the catalog and leads back to all of it",()=>{
  // Some browsers refuse the store itself and not only its use.
  const own = Object.getOwnPropertyDescriptor(globalThis,"sessionStorage"), whole = "/tr/catalog?currency=EUR&market=DE&shipTo=FR";
  Object.defineProperty(globalThis,"sessionStorage",{configurable:true,get() { throw new Error("denied"); }});
  try {
    assert.throws(() => sessionStorage,/denied/);
    keepList(whole,["a"]);
    assert.equal(lastList(whole,"a"),whole);
  } finally { if (own) Object.defineProperty(globalThis,"sessionStorage",own); else delete globalThis.sessionStorage; }
});
test("Sign-in carries a place to return to only when it is this site's own",()=>{
  for (const lang of ["tr","en"]) for (const mode of ["login","register"]) {
    const home = {area:"account",page:homeMarket(lang),ids:[]}, plain = entryUrl(mode,home);
    const there = (catalogPlace+"#card-x.2").replace("/tr/","/"+lang+"/");
    const link = new URL(entryUrl(mode,{...home,back:catalogPlace+"#card-x.2"}),"https://example.invalid");
    assert.equal(link.search,"");
    // The place follows the language of the sign-in page, and a section beside it is kept.
    assert.deepEqual(entryTarget(link.pathname,link.hash),{...home,back:there});
    const watch = workspace("/"+lang+"/watches","#market=DE&shipTo=FR&currency=EUR&id=a");
    const both = new URL(entryUrl(mode,{...watch,back:productPlace}),"https://example.invalid");
    assert.deepEqual(entryTarget(both.pathname,both.hash),{...watch,back:productPlace.replace("/tr/","/"+lang+"/")});
    // An address from outside is never written, and one that arrives spoils the whole target.
    const bare = new URL(plain,"https://example.invalid");
    for (const place of outside) {
      assert.equal(entryUrl(mode,{...home,back:place}),plain,String(place));
      assert.equal(entryTarget(bare.pathname,bare.hash+"&back="+encodeURIComponent(place)).invalid,true,String(place));
    }
    assert.equal(entryTarget(link.pathname,link.hash+"&back="+encodeURIComponent(there)).invalid,true);
    assert.equal(entryUrl(mode,{...home,invalid:true,back:catalogPlace}),"/"+lang+"/"+mode);
    // A place that would outgrow the fragment is left out, and sign-in leads where it leads without one.
    const long = "/"+lang+"/catalog?after="+"a".repeat(1024)+"&brand="+encodeURIComponent("\u015f".repeat(40))+"&currency=EUR&market=DE&shipTo=FR";
    assert.equal(ownAddress(long),long);
    assert.equal(entryUrl(mode,{...home,back:long}),plain);
  }
});
test("Sign-in returns to a kept catalog address and to nothing outside the site",()=>{
  for (const own of [catalogPlace+"#card-x.2",productPlace]) {
    assert.equal(arrival(own),own);
    // The sign-in page that keeps the place keeps its market too.
    assert.deepEqual(linkTarget(own),{area:"account",page:{lang:"tr",market:"DE",shipTo:"FR",currency:"EUR"},ids:[],back:own});
  }
  assert.deepEqual(linkTarget(selected.pathname+selected.hash),workspace(selected.pathname,selected.hash));
  for (const link of outside.filter(link => typeof link === "string" && link)) {
    // A section of the site is still a place to arrive at. Everything else opens a home page.
    assert.match(arrival(link),/^\/(tr|en)(\/premium#[\w=&-]+)?$/,link);
    assert.equal(linkTarget(link).back,undefined,link);
  }
});
test("A place kept before Google comes back once, and only as this site's own",()=>{
  const tab = fakeTab(), home = new URL(workspaceUrl("account",page),"https://local.test"), there = catalogPlace+"#card-x.2";
  const keep = back => googleSelection("save",{pathname:home.pathname,hash:home.hash,back},tab,start);
  keep(there);
  assert.deepEqual(JSON.parse(tab.getItem(slot)),{area:"account",...page,ids:[],time:start,back:there});
  assert.equal(pick("consume",tab),there);
  assert.equal(pick("consume",tab),null);
  // An address from outside saves nothing and takes an older place with it.
  for (const place of outside) {
    pick("save",tab);
    keep(place);
    assert.equal(tab.getItem(slot),null,String(place));
  }
  // A record changed in the tab is judged again when it is read.
  keep(there);
  const valid = JSON.parse(tab.getItem(slot));
  for (const back of outside) {
    tab.setItem(slot,JSON.stringify({...valid,back}));
    assert.equal(pick("consume",tab),null,String(back));
    assert.equal(tab.getItem(slot),null);
  }
});
test("Both current proof and saved report stop at the earliest live boundary",()=>{
  const at = n=>new Date(start+n).toISOString();
  const paid = {report:{choices:[{offer:{validUntil:at(8000)}}],brief:{preferences:[{expiresAt:at(6000)}]}}};
  const current = {reassessment:{items:[{facts:[{proofs:[{expiresAt:at(5200)}]}],
    measurements:{series:[{proofs:[{expiresAt:at(5000)}]}]},
    opinions:{groups:[{references:[{expiresAt:at(5100)}]}]}}]}};
  for(const [document,end] of [[paid,6000],[current,5000]]) {
    assert.equal(evidenceLifetime(document,start),end);
    assert.equal(evidenceLifetime(document,start+end-1),1);
    assert.equal(evidenceLifetime(document,start+end),0);
    assert.equal(evidenceLifetime(document,start+end+1),0);
  }
  assert.equal(evidenceLifetime({report:null},start),30000);
  assert.equal(evidenceLifetime({report:{choices:[{offer:{validUntil:"bad"}}]}},start),0);
});
