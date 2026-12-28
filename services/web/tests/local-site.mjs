import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { createRequestHandler } from "react-router";
import * as build from "../build/server/index.js";
import { homeMarket } from "../app/journey.ts";
import { publicQuery } from "../app/catalog.ts";
import { assetFile, markReady, openPanels } from "./screen-matrix.mjs";

// One headless browser serves the production build with synthetic answers. Nothing leaves the process.
export const origin = process.env.BFF_ORIGIN = "https://127.0.0.1:56103";
const render = createRequestHandler(build,"production");
const headers = { "Cache-Control":"private, no-store", "X-Session-Scope":"F".repeat(64) };
const products = ["one","two","three","four","five"].map((id,index) => ({
  variant:{ id, brand:"Studio", model:["Reference 01","Monitor 02","İz 03","Model 04","Studio 05"][index], form:"over-ear" },
  formLabel:"Over-ear", lowestTotal:null
}));

/** A synthetic model that no list shows. Its code is the exact variant that one of the app's drawings names. */
export const drawnModel = { variant:{ id:"gtin-04961310152406", brand:"Studio", model:"Drawn 06", form:"over-ear" }, formLabel:"Over-ear", lowestTotal:null };

/** The name a page shows for a synthetic model. */
export const modelName = id => { const {brand,model} = products.find(row => row.variant.id === id).variant; return brand+" "+model; };

/** The catalog's answer for one synthetic model that no catalog page lists. */
export const productReply = (url,variant) => ({headers,json:{...catalogReply(url),data:{variant,formLabel:"Over-ear",lowestTotal:null}}});

export function catalogReply(url,compared = []) {
  const route = url.pathname.split("/").slice(3);
  const context = Object.fromEntries([...url.searchParams].filter(([key]) => ["lang","market","shipTo","currency","sourceCurrency"].includes(key)));
  const all = [...products,drawnModel], asked = compared.map(id => all.find(item => item.variant.id === id));
  const data = route[0] === "filters" ? {brands:["Studio"],forms:["over-ear"]} :
    route.length === 3 ? [] : route[0] === "comparisons" ? asked.length && asked.every(Boolean) ? asked : products.slice(0,2) :
    route.length === 2 ? all.find(item => item.variant.id === route[1]) : products;
  return { data,context,synthetic:true,asOf:"2026-12-20T12:00:00Z",displayUntil:"2026-12-20T12:01:00Z",
    rightsVersion:1,publicationVersion:1 };
}

// A scenario may answer what the renderer itself asks. The store keeps that answer to its own document while others render beside it.
const own = new AsyncLocalStorage();
globalThis.fetch = async request => {
  const url = new URL(request.url), told = await own.getStore()?.(url,request);
  if (told) return told;
  // One model of the whole catalog has a delivered price, so the order and the total stand in the toolbar and in the filter form.
  if (url.searchParams.get("inStock") && url.searchParams.get("limit") === "1") return Response.json({...catalogReply(url),data:[{...products[0],lowestTotal:100}]},{headers});
  assert.equal(url.origin,origin);
  assert.match(url.pathname,/^\/api\/v1\/(products|filters|search|comparisons)\b/);
  // A list that changed since the link was made.
  if (url.searchParams.get("after") === "old") return new Response("",{status:409,headers});
  return Response.json(catalogReply(url,request.method === "POST" ? (await request.json()).ids : []),{headers});
};

/** The renderer gets the answers that a scenario gives the browser. A page shows first what the renderer has read. */
const alike = answer => async (url,request) => {
  // What a filter form may offer is learned once for all scenarios.
  if (url.searchParams.get("limit") === "1") return;
  const sent = request.method === "POST" ? await request.clone().json() : null;
  const told = await answer({ method:() => request.method, url:() => request.url, headers:() => ({}), isNavigationRequest:() => false, postDataJSON:() => sent },url);
  if (!told) return;
  const { status = 200, json, body = json === undefined ? "" : JSON.stringify(json) } = told;
  return new Response(status === 204 ? null : body,{ status, headers:{ ...told.headers, ...(json === undefined ? {} : { "Content-Type":"application/json" }) } });
};

/** A clock that the scenario moves. The one of the test tool forgets how the page was opened, and a page opened by a link shows its content at once. */
export async function clocked(page) {
  await page.clock.install();
  await page.addInitScript(() => { performance.getEntriesByType = kind => kind === "navigation" ? [{ type:"navigate" }] : []; });
}

/** `registration` is the word the gateway would send about new accounts: "closed" while none can be made. */
export async function documentFor(url,language,registration,server) {
  const response = await own.run(server,() => render(new Request(url,{headers:{"X-Document-Nonce":"A".repeat(32),
    ...(language ? {"X-Document-Language":language} : {}),...(registration ? {"X-Document-Registration":registration} : {})}})));
  // A page may send an address on to its own path, the one redirect the gateway lets through.
  const location = response.headers.get("location");
  return {status:response.status,contentType:"text/html",headers:location ? {...headers,location} : headers,body:await response.text()};
}

export function address(path) {
  const [bare, own] = path.split("?");
  const [, lang, section] = bare.split("/");
  // A path that names a market is a whole address. A second market beside it would be refused.
  if (own?.includes("market=")) return origin+path;
  const query = publicQuery(homeMarket(lang));
  if (["catalog","products","compare"].includes(section))
    return origin+bare+"?"+query+(own ? "&"+own : "")+(section === "compare" ? "&id=one&id=two" : "");
  if (section === "assistant" || section === "research") return origin+path+"#"+query+"&id=one&id=two";
  return origin+path;
}

function privateReply(role,key) {
  if (role === "guest") return key === "me" ? {status:401,headers,body:""} : undefined;
  const values = {
    me:{plan:role,csrfToken:"synthetic"},
    membership:{plan:role,state:role === "free" ? "none" : "active",paidUntil:null,cadence:null},
    collection:[], "membership/sales":{available:false,prices:[]}, "preferences/chat-history":{save:false},
    notifications:[],watchlist:[],research:{items:[],allowance:null,next:null},authenticator:{enabled:false},
    sessions:{items:[{current:true,issuedAt:"2026-12-20T12:00:00Z",expiresAt:"2026-12-21T12:00:00Z",mobile:false}],hasMore:false},
    "member-comments/one":{items:[],next:null,myName:null,remainingMs:55000}
  };
  return Object.hasOwn(values,key) ? {headers,json:values[key]} : undefined;
}

/** Open a catalog until the renderer has asked what its filter form may offer. The answers stand in the next page. */
export async function learn(path,server) {
  let asked = 0;
  const count = (url,request) => { if (url.searchParams.get("limit") === "1") asked++; return server?.(url,request); };
  for (const end = Date.now()+8000; asked < 4; await new Promise(done => setTimeout(done,20))) {
    assert.ok(Date.now() < end,"no questions for "+path);
    await documentFor(address(path),undefined,undefined,count);
  }
}
let home;

export async function openSite() {
  // Both languages open in the same home market.
  await (home ??= learn("/tr/catalog"));
  assert.ok(process.env.WEB_TEMP && process.env.WEB_TEST_BROWSER);
  const temp = await mkdtemp(join(process.env.WEB_TEMP,"site-"));
  const browser = await chromium.launch({executablePath:process.env.WEB_TEST_BROWSER,headless:true,
    env:{...process.env,TMP:temp,TEMP:temp},
    args:["--headless=new","--disable-gpu","--no-first-run","--disable-background-networking","--disable-component-update",
      "--disable-sync","--proxy-server=http://127.0.0.1:1","--host-resolver-rules=MAP * ~NOTFOUND"]});
  const rejected = [], errors = [];
  // Edge writes this itself when a page is on the screen before the effect of the change of page reaches it. The page then opens without
  // the effect. No script of the page is given that effect, so none can answer for it.
  const late = "Transition was aborted because of invalid state. Page already revealed";
  /** `answer(request,url)` may return a route.fulfill value to replace one synthetic response, and `server(url,request)` a Response to the renderer. */
  // Every panel of a model stands open, unless a scenario asks for the page as it comes with `folded`.
  async function context(role,options = {},answer = () => undefined) {
    const { language, theme = "light", registration, server = alike(answer), folded, ...rest } = options;
    const ctx = await browser.newContext({serviceWorkers:"block",hasTouch:true,...rest});
    await ctx.addInitScript(value => { try { localStorage.setItem("catalog.theme",value); } catch { /* Opaque origin. */ } },theme);
    if (!folded) await ctx.addInitScript(openPanels);
    ctx.setDefaultTimeout(8000);
    ctx.on("page",page => page.on("pageerror",error => { if (error.message !== late) errors.push(error.message); }));
    await ctx.route("**/*",async route => {
      const request = route.request(), url = new URL(request.url()), path = url.pathname, get = request.method() === "GET";
      if (url.origin === origin) {
        const custom = await answer(request,url);
        if (custom) return route.fulfill(custom);
        if (get && request.isNavigationRequest()) {
          const document = await documentFor(request.url(),language,registration,server);
          // A page may send an address on to its own path. The browser would follow that past this stand-in, so the
          // address is refused here and counted: a link of the site that forgets its market cannot hide.
          // The HTTPS run follows the real redirect.
          if (document.headers.location) { rejected.push(["SENT ON",path+url.search]); return route.abort(); }
          return route.fulfill(document);
        }
        if (get && /^\/assets\/[\w.-]+$/.test(path)) return route.fulfill({path:assetFile(path)});
        if (get && path === "/auth/session")
          return route.fulfill({headers,json:{csrfToken:"synthetic",google:true,challengeSiteKey:"test"}});
        const key = path.slice("/api/v1/".length);
        if (get && /^(products|filters|search)\b/.test(key) || !get && key === "comparisons")
          return route.fulfill({headers,json:catalogReply(url,request.postDataJSON()?.ids)});
        if (get && key === "comments/one") return route.fulfill({headers,json:{items:[],next:null}});
        const reply = get && privateReply(role,key);
        if (reply) return route.fulfill(reply);
      }
      rejected.push([request.method(),url.origin === origin ? path : url.origin]);
      return route.abort();
    });
    return ctx;
  }
  async function close() {
    await browser.close();
    await rm(temp,{recursive:true,force:true,maxRetries:5});
  }
  return {browser,context,close,rejected,errors};
}

/** Wait until the page has its heading, fonts and no visible loading signal. */
export async function settled(page) {
  await page.locator("main h1:visible").first().waitFor();
  await page.waitForFunction(() => ![...document.querySelectorAll('[role=status] [data-signal]')].some(node =>
    node.checkVisibility({checkVisibilityCSS:true,checkOpacity:true})));
  await markReady(page);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
}

/** Run independent jobs on a fixed number of tabs. The first failure stops new work. */
export async function parallel(jobs,size,run) {
  const queue = [...jobs.entries()], results = [];
  await Promise.all(Array.from({length:Math.min(size,jobs.length)},async () => {
    for (let next; (next = queue.shift());) {
      try { results[next[0]] = await run(next[1]); } catch (error) { queue.length = 0; throw error; }
    }
  }));
  return results;
}

export const wait = ms => new Promise(done => setTimeout(done,ms));
export async function until(what,said) { for (let i = 0; i < 160; i++) { if (await what()) return; await wait(50); } assert.fail("still waiting: "+said); }
/** Another tab comes before this one, or this one comes back. */
export const conceal = (page,value) => page.evaluate(value => { Object.defineProperty(document,"hidden",{ value, configurable:true }); document.dispatchEvent(new Event("visibilitychange")); },value);
/** Writes down every change of the document and when it came, in the page itself. */
export const observe = () => {
  const seen = window.changes = [], told = node => (node.nodeType === 1 ? node : node.parentElement);
  addEventListener("click",() => { window.pressed = performance.now(); },true);
  new MutationObserver(records => { const first = new Map(); for (const { target, attributeName:name, oldValue } of records) {
    // The pointer itself leaves this mark on the list. An attribute that is written again with its old value has not changed.
    if (name) {
      const names = first.get(target) ?? first.set(target,new Set()).get(target), again = names.has(name); names.add(name);
      if (name === "data-pointer" || again || target.getAttribute(name) === oldValue) continue;
    }
    const place = told(target), mark = place?.closest("button[class*=_save_]");
    seen.push({ at:performance.now(), mark:mark?.getAttribute("aria-label").split(" · ")[0], name, value:name && place.getAttribute(name), place:mark ? "" : place?.outerHTML.slice(0,160) });
  } }).observe(document,{ subtree:true, childList:true, attributes:true, attributeOldValue:true, characterData:true });
};
export const taken = page => page.evaluate(() => window.changes.splice(0));

/** Runs the scenarios of a suite, three at a time, and tells each one's outcome. `only` picks some of them by their names. */
export async function runScenarios(site,file,scenarios,only) {
  const names = Object.keys(scenarios).filter(key => !only || only.test(key)), outcomes = [];
  assert.ok(names.length);
  try {
    if (process.env.WEB_CAPTURE) await mkdir(process.env.WEB_CAPTURE,{ recursive:true });
    await parallel(names,3,async key => {
      const started = Date.now();
      try { await scenarios[key](); outcomes.push({ key, ok:true, ms:Date.now()-started }); }
      catch (error) { outcomes.push({ key, ok:false, ms:Date.now()-started, error:String(error.message).slice(0,900), line:error.stack?.match(new RegExp(file+"\\.mjs:(\\d+)"))?.[1] }); }
    });
    assert.deepEqual([site.rejected,site.errors],[[],[]]);
  } finally {
    await site.close();
    for (const row of outcomes) console.log((row.ok ? "ok   " : "FAIL ")+row.key+" ("+row.ms+" ms)"+(row.ok ? "" : "\n     line "+row.line+" "+row.error));
  }
  assert.ok(outcomes.length === names.length && outcomes.every(row => row.ok),"Scenarios failed");
}
