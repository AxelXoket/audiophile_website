import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { createRequestHandler } from "react-router";
import * as build from "../build/server/index.js";
import { homeMarket } from "../app/journey.ts";
import { publicQuery } from "../app/catalog.ts";
import { assetFile, markReady } from "./screen-matrix.mjs";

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

function catalogReply(url,compared = []) {
  const route = url.pathname.split("/").slice(3);
  const context = Object.fromEntries([...url.searchParams].filter(([key]) => ["lang","market","shipTo","currency","sourceCurrency"].includes(key)));
  const all = [...products,drawnModel], asked = compared.map(id => all.find(item => item.variant.id === id));
  const data = route[0] === "filters" ? {brands:["Studio"],forms:["over-ear"]} :
    route.length === 3 ? [] : route[0] === "comparisons" ? asked.length && asked.every(Boolean) ? asked : products.slice(0,2) :
    route.length === 2 ? all.find(item => item.variant.id === route[1]) : products;
  return { data,context,synthetic:true,asOf:"2026-12-20T12:00:00Z",displayUntil:"2026-12-20T12:01:00Z",
    rightsVersion:1,publicationVersion:1 };
}

globalThis.fetch = async request => {
  const url = new URL(request.url);
  assert.equal(url.origin,origin);
  assert.match(url.pathname,/^\/api\/v1\/(products|filters|search|comparisons)\b/);
  // A list that changed since the link was made.
  if (url.searchParams.get("after") === "old") return new Response("",{status:409,headers});
  return Response.json(catalogReply(url,request.method === "POST" ? (await request.json()).ids : []),{headers});
};

/** `registration` is the word the gateway would send about new accounts: "closed" while none can be made. */
export async function documentFor(url,language,registration) {
  const response = await render(new Request(url,{headers:{"X-Document-Nonce":"A".repeat(32),
    ...(language ? {"X-Document-Language":language} : {}),...(registration ? {"X-Document-Registration":registration} : {})}}));
  // A page may send an address on to its own path, the one redirect the gateway lets through.
  const location = response.headers.get("location");
  return {status:response.status,contentType:"text/html",headers:location ? {...headers,location} : headers,body:await response.text()};
}

export function address(path) {
  const [bare, own] = path.split("?");
  const [, lang, section] = bare.split("/");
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

export async function openSite() {
  assert.ok(process.env.WEB_TEMP && process.env.WEB_TEST_BROWSER);
  const temp = await mkdtemp(join(process.env.WEB_TEMP,"site-"));
  const browser = await chromium.launch({executablePath:process.env.WEB_TEST_BROWSER,headless:true,
    env:{...process.env,TMP:temp,TEMP:temp},
    args:["--headless=new","--disable-gpu","--no-first-run","--disable-background-networking","--disable-component-update",
      "--disable-sync","--proxy-server=http://127.0.0.1:1","--host-resolver-rules=MAP * ~NOTFOUND"]});
  const rejected = [], errors = [];
  /** `answer(request,url)` may return a route.fulfill value to replace one synthetic response. */
  async function context(role,options = {},answer = () => undefined) {
    const { language, theme = "light", registration, ...rest } = options;
    const ctx = await browser.newContext({serviceWorkers:"block",hasTouch:true,...rest});
    await ctx.addInitScript(value => { try { localStorage.setItem("catalog.theme",value); } catch { /* Opaque origin. */ } },theme);
    ctx.setDefaultTimeout(8000);
    ctx.on("page",page => page.on("pageerror",error => errors.push(error.message)));
    await ctx.route("**/*",async route => {
      const request = route.request(), url = new URL(request.url()), path = url.pathname, get = request.method() === "GET";
      if (url.origin === origin) {
        const custom = await answer(request,url);
        if (custom) return route.fulfill(custom);
        if (get && request.isNavigationRequest()) {
          const document = await documentFor(request.url(),language,registration);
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
  return {context,close,rejected,errors};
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
