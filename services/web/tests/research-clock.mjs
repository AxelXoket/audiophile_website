import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createRequestHandler } from "react-router";
import * as build from "../build/server/index.js";

const origin = "https://127.0.0.1:56431";
const pageUrl = origin + "/en/history";
const render = createRequestHandler(build,"production");
const document = await render(new Request(pageUrl,{ headers:{"X-Document-Nonce":"A".repeat(32)} }));
assert.equal(document.status,200);
const html = await document.text();
const id = "55555555-5555-4555-8555-555555555555";
const now = Date.parse("2026-12-20T18:00:00Z");
const iso = ms => new Date(now+ms).toISOString();
const responses = {
  me:{plan:"premium",csrfToken:"bound"},
  membership:{plan:"premium",state:"active",paidUntil:null,cadence:null},
  collection:[], "membership/sales":{available:false,prices:[]}, "preferences/chat-history":{save:false},
  notifications:[], research:{items:[{id,state:"Completed",createdAt:iso(-1000)}],allowance:null,next:null}
};
const result = {id,operation:"research",sequence:5,state:"Completed",events:null,
  cost:{state:"Settled",spentMicros:12,ceilingMicros:100},report:null};
const offer = {source:"Test offer",total:120,destination:{market:"DE",shipTo:"FR",currency:"EUR"},
  observedAt:iso(-1000),validUntil:iso(120000)};
const report = {...result,report:{lang:"en",gaps:[],choices:[{variantId:"item",reason:"wireless",offer}]}};
const update = {...result,reassessment:{basis:"current-evidence",items:[{
  variantId:"item",offer:null,opinions:{truncated:false,groups:[]},measurements:{truncated:false,series:[]},
  issueGroups:[],facts:[{kind:"weight",label:null,number:204,unit:"g",proofs:[
    {source:"Test lab",url:"https://example.org/lab",observedAt:iso(-1000),expiresAt:iso(120000)}]},
    // A driver the page has no word for.
    {kind:"driver",label:"unlisted",number:null,unit:"category",proofs:[
    {source:"Second bench",url:"https://example.org/second",observedAt:iso(-1000),expiresAt:iso(120000)}]},
    // A weight in a unit the page does not expect.
    {kind:"weight",label:null,number:7,unit:"ohm",proofs:[
    {source:"Third bench",url:"https://example.org/third",observedAt:iso(-1000),expiresAt:iso(120000)}]}]
}]}};
const date = ms => new Date(now+ms).toUTCString();
const sequence = [
  [date(0),report,"offer"],[null,report,"missing"],[date(30000),update,"proof"],
  ["0",update,"invalid"],[date(60000),report,"offer"],[date(120000),report,"expired"]
];
const browser = await chromium.launch({executablePath:process.env.WEB_TEST_BROWSER,headless:true,
  args:["--headless=new","--disable-gpu","--no-first-run","--disable-background-networking",
    "--disable-component-update","--disable-sync","--proxy-server=http://127.0.0.1:1",
    "--host-resolver-rules=MAP * ~NOTFOUND"]});
try {
  const context = await browser.newContext({serviceWorkers:"block",offline:true});
  const tab = await context.newPage();
  tab.setDefaultTimeout(3500);
  await tab.clock.install({time:now-2000});
  await tab.clock.pauseAt(now);
  const rejected = [];
  let reads = 0;
  tab.on("pageerror",e=>rejected.push(e.name));
  await tab.route("**/*",async route=>{
    const request = route.request(), url = new URL(request.url());
    if (url.origin === origin && request.method() === "GET") {
      if (url.href === pageUrl) return route.fulfill({contentType:"text/html",body:html});
      if (/^\/assets\/[\w.-]+$/.test(url.pathname))
        return route.fulfill({path:fileURLToPath(new URL("../build/client"+url.pathname,import.meta.url))});
      const key = url.pathname.slice("/api/v1/".length);
      const headers = {"Cache-Control":"private, no-store","X-Session-Scope":"A".repeat(64)};
      if (url.pathname.startsWith("/api/v1/") && Object.hasOwn(responses,key))
        return route.fulfill({headers,json:responses[key]});
      // The heading of a model asks the catalog for its name.
      if (url.pathname === "/api/v1/products/item") return route.fulfill({headers:{"Cache-Control":"private, no-store"},json:{
        asOf:iso(0),displayUntil:iso(240000),synthetic:true,rightsVersion:1,publicationVersion:1,
        context:Object.fromEntries(["market","shipTo","currency","lang"].map(key => [key,url.searchParams.get(key)])),
        data:{variant:{id:"item",brand:"Example",model:"Told",form:"over-ear"},lowestTotal:null}}});
      if (url.pathname === "/api/v1/research/"+id && reads < sequence.length) {
        const [stamp,json] = sequence[reads++];
        if (stamp) headers.Date=stamp;
        return route.fulfill({headers,json});
      }
    }
    rejected.push(request.method()+" "+url.pathname);
    return route.abort();
  });
  await tab.goto(pageUrl);
  const price = tab.getByText(/Test offer/);
  const proof = tab.getByText(/Test lab/);
  const hidden = tab.getByText("Current evidence unavailable.",{exact:true});
  for(const [i,[stamp,,stage]] of sequence.entries()) {
    const reading = tab.waitForResponse(r=>r.url()===origin+"/api/v1/research/"+id);
    if (i === 0) await tab.getByRole("button",{name:"Read research",exact:true}).click();
    else await tab.clock.fastForward(15100);
    const response = await reading;
    assert.equal(await response.headerValue("date"),stamp);
    console.log("received",i,stamp);
    try {
      await (stage==="offer"?price:stage==="proof"?proof:hidden).waitFor();
    } catch(error) {
      console.log("FAIL stage=%s price=%d proof=%d",stage,await price.count(),await proof.count());
      throw error;
    }
    assert.equal(await price.count(),Number(stage==="offer"));
    assert.equal(await proof.count(),Number(stage==="proof"));
    assert.equal(await tab.locator('a[href="https://example.org/lab"]').count(),Number(stage==="proof"));
    // A fact reads as on the catalog page: the name of the field in words, never its catalog code.
    if (stage==="proof") {
      const fact = (await tab.locator('p:has(a[href="https://example.org/lab"])').innerText()).replace(/\s+/g," ");
      assert.ok(fact.startsWith("Weight \u00b7 204 g "),fact);
      // A fact the page cannot name keeps its value and its source, without a name it would have to invent.
      const bare = (await tab.locator('p:has(a[href="https://example.org/second"])').innerText()).replace(/\s+/g," ");
      assert.ok(bare.startsWith("unlisted Second bench "),bare);
      const odd = (await tab.locator('p:has(a[href="https://example.org/third"])').innerText()).replace(/\s+/g," ");
      assert.ok(odd.startsWith("7 ohm Third bench "),odd);
    }
    // The model is named as in the catalog, and its name leads to its page.
    if (stage==="proof") {
      await tab.getByRole("heading",{name:"Example Told",exact:true}).waitFor();
      assert.match(await tab.locator("article h3 a").getAttribute("href"),/^\/en\/products\/item\?/);
    }
    await tab.getByText("Cost status \u00b7 Settled",{exact:true}).waitFor();
    await tab.getByText("Request status \u00b7 Completed",{exact:true}).waitFor();
    assert.equal(reads,i+1);
    console.log("PASS read=%d stage=%s price=%d proof=%d",reads,stage,await price.count(),await proof.count());
  }
  assert.deepEqual(rejected,[]);
  console.log("PASS offline SSR, no external requests or writes");
} finally {
  await browser.close();
}
