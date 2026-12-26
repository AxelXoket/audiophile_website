import assert from "node:assert/strict";
import { randomInt, createHash } from "node:crypto";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { createRequestHandler } from "react-router";
import * as build from "../build/server/index.js";
import { pathsFor, widths, checkScroll, returnHome, dragPage, pressPage, liftFinger, steadyFrames, settledTop, visitor, checkAccount, measureFocus, topOfPage, checkTop, captureViewport, checkPair } from "./screen-matrix.mjs";
import { homeMarket } from "../app/journey.ts";
import { publicQuery } from "../app/catalog.ts";

const root = process.env.WEB_CAPTURE;
assert.ok(root && process.env.WEB_TEMP && process.env.WEB_TEST_BROWSER);
const origin = process.env.BFF_ORIGIN = "https://127.0.0.1:56103";
const render = createRequestHandler(build,"production");
const screens = join(root,"screens");
await mkdir(screens);
const viewports=join(root,"viewports");
await mkdir(viewports);
const doors = pathsFor("one");
const records = [], problems = [], rejected = [], paid = [], errors = [];
const headers = { "Cache-Control":"private, no-store", "X-Session-Scope":"F".repeat(64) };
const products = ["one","two","three","four","five"].map((id,index) => ({
  variant:{ id, brand:"Studio", model:["Reference 01","Monitor 02","İz 03","Model 04","Studio 05"][index], form:"over-ear" },
  formLabel:"Over-ear", lowestTotal:null
}));
const clockFixture="2026-12-19T23:45:56.456701+00:00";
const stamp = "2026-12-20T12:00:00Z";
const until = "2026-12-20T12:01:00Z";
const digest = data => createHash("sha256").update(data).digest("hex");
const gates = new Map();
let role = "guest", fault = "", submitted = 0;
function productReply(url) {
  const route = url.pathname.split("/").slice(3);
  const context = Object.fromEntries([...url.searchParams].filter(([key]) => ["lang","market","shipTo","currency"].includes(key)));
  const data = process.env.WEB_TEXT && route[0]==="products" && route.length===2 ?
    {...products[0],lowestTotal:515,lowestOffer:{currency:context.currency,condition:"new",source:"Proof clock",
      observedAt:clockFixture}} :
    route[0] === "filters" ? {brands:["Studio"],forms:["over-ear"]} :
    route.length === 3 ? [] : route[0] === "comparisons" ? products.slice(0,2) :
    route.length === 2 ? products.find(item => item.variant.id === route[1]) : products;
  return { data,context,synthetic:true,asOf:stamp,displayUntil:until,rightsVersion:1,publicationVersion:1 };
}

async function documentResponse(request) {
  const saved = globalThis.fetch;
  try {
    globalThis.fetch = async req => {
      const url = new URL(req.url);
      assert.equal(url.origin,origin);
      assert.match(url.pathname,/^\/api\/v1\/(products|filters|search|comparisons)\b/);
      return Response.json(productReply(url),{headers});
    };
    const response = await render(new Request(request.url(),{headers:{"X-Document-Nonce":"A".repeat(32)}}));
    const body = await response.text();
    return {status:response.status,contentType:"text/html",headers,body};
  } finally { globalThis.fetch = saved; }
}

const launch={
  executablePath:process.env.WEB_TEST_BROWSER, headless:true, offline:true, serviceWorkers:"block",hasTouch:true,
  args:["--headless=new","--disable-gpu","--no-first-run","--disable-background-networking","--disable-component-update",
    "--disable-sync","--proxy-server=http://127.0.0.1:1","--host-resolver-rules=MAP * ~NOTFOUND"]
};
const ctx = await chromium.launchPersistentContext(join(process.env.WEB_TEMP,"profile"),launch);
let page = ctx.pages()[0] ?? await ctx.newPage();
const pageTimeout=5000;
page.setDefaultTimeout(pageTimeout);
let touch = await ctx.newCDPSession(page);

page.on("pageerror", error => errors.push(error.message));
page.on("dialog", dialog => dialog.dismiss());
const identities = [], comparisons = [], interactions=[];
let reads=0;
ctx.on("page",popup=>{ rejected.push(["popup",popup.url()]); void popup.close(); });
let stage = "boot";
const registrations = [], lifecycle = [];
const challenge = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
async function localResponse(route) {
  const request = route.request(), url = new URL(request.url());
  const method = request.method(), path = url.pathname;
  if (method==="GET" && path.startsWith("/api/v1/products/")) reads++;
  if (method === "POST" && /^\/api\/v1\/(research|assistant)(\/|$)/.test(path)) paid.push(path);
  if (request.url()===challenge && method==="GET" && stage==="google return")
    return route.fulfill({contentType:"application/javascript",body:
      "window.turnstile={render(el,options){options.callback('fixture-'+options.language);return 'ok'},remove(){}}"});
  if (url.origin === origin) {
    if (method==="POST" && path==="/auth/google" && stage==="google return") {
      const form = new URLSearchParams(request.postData());
      const lang = form.get("registerLanguage");
      registrations.push([lang,form.get("web"),form.get("remember"),form.get("captcha")]);
      return route.fulfill({status:302,headers:{location:"/"+lang+"/login#registered"}});
    }
    if (method === "GET" && request.isNavigationRequest()) return route.fulfill(await documentResponse(request));
    if (method === "GET" && deferredScripts && /^\/assets\/[\w.-]+\.js$/.test(path)) return deferredScripts(route);
    if (method === "GET" && /^\/assets\/[\w.-]+$/.test(path)) return route.fulfill({path:join("build/client",path)});
    const key = path.slice("/api/v1/".length);
    const gate=gates.get(key);
    if (gate) {
      gate.observed++;
      gate.arrival.resolve();
      await gate.promise;
    }
    if (key === fault) return route.fulfill({status:503,headers,body:""});
    if (method==="GET" && /^\/api\/v1\/(products|filters|search)\b/.test(path) ||
        method==="POST" && path==="/api/v1/comparisons")
      return route.fulfill({headers,json:productReply(url)});
    if (method === "GET" && path === "/auth/session") return route.fulfill({headers,json:{csrfToken:"synthetic",google:true,challengeSiteKey:"test"}});
    if (path === "/auth/register" && method === "POST") {
      submitted++;
      return route.fulfill({headers,status:202,body:""});
    }
    if (path === "/auth/verify-email" && method === "POST") return route.fulfill({headers,status:204,body:""});
    if (path === "/auth/login" && method === "POST") return route.fulfill({headers,status:202,json:{next:"authenticator"}});
    if (method==="GET" && key==="me") {
      identities.push(role);
      if (role==="guest" || role==="public") return route.fulfill({status:401,headers,body:""});
      if (role==="bad") return route.fulfill({headers:{...headers,"X-Session-Scope":"f".repeat(64)},json:{plan:"free",csrfToken:"test"}});
    }
    const values = {
      me:{plan:role,csrfToken:"synthetic"}, membership:{plan:role,state:role==="free"?"none":"active",paidUntil:null,cadence:null},
      collection:[], "membership/sales":{available:false,prices:[]}, "preferences/chat-history":{save:false},
      notifications:[],watchlist:[],research:{items:[],allowance:null,next:null},authenticator:{enabled:false},
      sessions:{items:[],hasMore:false},
      "comments/one":{items:[],next:null},"member-comments/one":{items:[],next:null,myName:null,remainingMs:55000}
    };
    if (method === "GET" && Object.hasOwn(values,key)) return route.fulfill({headers,json:values[key]});
  }
  rejected.push([method,path]);
  return route.abort();
}
await ctx.route("**/*",localResponse);
function hold(key) {
  assert.ok(!gates.has(key));
  const gate = Promise.withResolvers();
  gate.arrival=Promise.withResolvers();
  gate.observed=0;
  gates.set(key,gate);
  return () => { gates.delete(key); gate.resolve(); };
}
function address(path) {
  const lang = path.split("/")[1], section = path.split("/")[2];
  const query = publicQuery(homeMarket(lang));
  if (["catalog","products","compare"].includes(section))
    return origin+path+"?"+query+(section==="compare"?"&id=one&id=two":"");
  if (section==="assistant" || section==="research") return origin+path+"#"+query+"&id=one&id=two";
  return origin+path;
}
const visible = () => page.locator("h1:visible").first().waitFor();
async function settled() {
  await visible();
  await page.locator('[role=status] canvas:visible').first().waitFor({state:"hidden"});
  await page.evaluate(async () => { await document.fonts.ready; await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))); });
}
async function report(paint) {
  let sample;
  if (paint) {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(paint), c => c.charCodeAt(0))], {type:"image/png"}));
    const surface = document.createElement("canvas");
    surface.width = image.width;
    surface.height = image.height;
    const ctx = surface.getContext("2d");
    ctx.drawImage(image,0,0);
    sample = element => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const rect = range.getBoundingClientRect();
      const x = Math.floor(rect.left), y = Math.floor(rect.top);
      const pixels = ctx.getImageData(x,y,Math.ceil(rect.width),Math.ceil(rect.height)).data;
      const luminances = [];
      for (let i=0; i<pixels.length; i+=4) luminances.push(light(pixels[i],pixels[i+1],pixels[i+2]));
      return luminances;
    };
  }
  const root = document.documentElement;
  const foreground = el => getComputedStyle(el).color;
  function lum(color) {
    const rgb = color.match(/[\d.]+/g)?.map(Number);
    if (rgb?.length!==3) return null;
    return light(...rgb);
  }
  function light(...rgb) {
    const [r,g,b] = rgb.map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
    return r*.2126+g*.7152+b*.0722;
  }
  const contrast = [], layered = [];
  for (const element of document.querySelectorAll("main *")) {
    // Links in a closed details box have a size but are never drawn, and their color stays mid-change.
    if (!element.clientWidth || !element.clientHeight || !element.checkVisibility() || !Array.from(element.childNodes).some(n=>n.nodeType===3 && n.textContent.trim())) continue;
    let parent = element, base;
    while (parent && (base=lum(getComputedStyle(parent).backgroundColor)) === null) parent=parent.parentElement;
    const ink = lum(foreground(element));
    if (ink===null || base == null) continue;
    const compare = value => (Math.max(ink,value)+.05)/(Math.min(ink,value)+.05);
    let ratio = compare(base);
    if (sample && element.matches("h1,kbd,#probe")) {
      ratio = sample(element).reduce((low,value)=>Math.min(low,compare(value)),Infinity);
      layered.push([element.localName,element.textContent, +ratio.toFixed(2)]);
    }
    if (ratio<4.5) contrast.push([element.localName,element.textContent.trim().slice(0,30),+ratio.toFixed(2)]);
  }
  return {width:innerWidth, clientWidth:root.clientWidth, overflow:root.scrollWidth-root.clientWidth, height:root.scrollHeight,
    headings:document.querySelectorAll("h1").length, theme:root.dataset.theme, contrast,
    layered,bodyMargin:getComputedStyle(document.body).margin,lock:getComputedStyle(root).overflow,
    surface:getComputedStyle(document.body).backgroundColor,
    flat:getComputedStyle(document.querySelector("main>div")).backgroundColor};
}
async function paintedMetrics() {
  const hidden = await page.addStyleTag({content:"main h1, main kbd{visibility:hidden!important} #probe{color:transparent!important}"});
  let bytes;
  try { bytes=await page.screenshot({type:"png",animations:"disabled"}); }
  finally { await hidden.evaluate(element=>element.remove()); }
  return page.evaluate(report,bytes.toString("base64"));
}
async function snapshot(name,verify=false) {
  const file = join(screens,name+".jpg");
  const bytes = await page.screenshot({path:file, type:"jpeg",quality:79,fullPage:true,animations:"disabled"});
  return {file,sha256:digest(bytes),top:verify?await topOfPage(page,bytes):undefined};
}
async function pausePreview() {
  const chat = page.locator("[data-preview]");
  await chat.waitFor();
  assert.equal(await chat.evaluate(el=>el.inert),true);
  const controls = chat.locator("select,textarea,button");
  assert.ok(await controls.count()>=4);
  assert.equal(await controls.evaluateAll(els=>els.every(el=>el.disabled)),true);
  assert.equal(await chat.locator("form,a,[tabindex]").count(),0);
  const previous = page.url(), start=reads;
  for (const item of await controls.all()) {
    await item.click({force:true});
    await item.tap({force:true});
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
    assert.equal(await chat.evaluate(el=>el.contains(document.activeElement)),false);
  }
  assert.equal(await chat.locator("textarea").inputValue(),"");
  assert.equal(page.url(),previous);
  assert.equal(reads,start);
  interactions.push({role,area:await chat.getAttribute("data-preview"),controls:await controls.count(),reads:reads-start,posts:paid.length});
  assert.deepEqual(paid,[]);
}
async function contrastProbe() {
  await page.evaluate(() => {
    const el=document.createElement("div");
    el.id="probe"; el.textContent="Visibility"; el.style.cssText="position:absolute;top:150px;left:0;width:250vw;color:#fff;background:#fff";
    document.querySelector("main").append(el);
  });
  const flat=await page.evaluate(report);
  assert.ok(flat.contrast.some(row=>row[1]==="Visibility"));
  await page.locator("#probe").evaluate(el=>{
    el.style.background="linear-gradient(white,white) black";
  });
  const probe=await paintedMetrics();
  assert.ok(probe.overflow>0 && probe.contrast.some(row=>row[1]==="Visibility"));
  await page.locator("#probe").evaluate(el=>el.remove());
  console.log("positive control",probe.overflow,probe.contrast);
}
async function alternatives(path, stem, shot) {
  let style;
  if (path==="/tr") style = '[class*="scene"]{grid-template-columns:1.25fr 1fr!important}[class*="plate"]{grid-row:1;grid-column:1}[class*="lead"] h1{font-size:64px!important}[class*="paths"] a{box-shadow:none!important;background:transparent!important;border-top:1px solid var(--line);border-radius:0}';
  else if (path==="/en/register") style = '[class*="access"]{display:block!important;max-width:520px!important;padding-top:20px!important}[class*="art"]{display:none}';
  else if(path==="/en/research") style = '[data-preview]{display:grid!important;grid-template-columns:1fr 1fr;align-items:center}[data-preview]>div:first-child{grid-column:1/-1}[data-preview]>fieldset{margin-top:22px}';
  else if (path==="/tr/collection" || path==="/tr/premium") style = '[class*="desk"]{grid-template-columns:1fr!important;gap:15px!important}[class*="side"]{display:flex!important;flex-wrap:wrap}[class*="body"]{max-width:none!important}[class*="block"]{box-shadow:none!important;border-top:1px solid var(--line)}';
  else if(path.includes("products/") || path.endsWith("/compare")) style = 'article{box-shadow:none!important;border:0!important;background:transparent!important;padding:14px!important}article>h1 span,article>h2 span{display:inline!important;color:inherit!important;font:inherit!important}';
  else return;
  await compareAlternative(stem,shot,style);
}
async function compareAlternative(stem,shot,style) {
  const node=await page.addStyleTag({content:style});
  await settled();
  const alternate=await snapshot(stem+"-variant");
  await node.evaluate(el=>el.remove());
  assert.notEqual(shot.sha256,alternate.sha256);
  const pair=randomInt(2) ? [shot,alternate] : [alternate,shot];
  const folder=join(root,"blind");
  await mkdir(folder,{recursive:true});
  for (const [index,item] of pair.entries()) {
    const { copyFile }=await import("node:fs/promises");
    await copyFile(item.file,join(folder,stem+"-"+(index?"B":"A")+".jpg"));
  }
  comparisons.push({stem,pair});
}
function detailState(tr) {
  const box=el=>{
    if(!el) throw new Error("Missing product content");
    const {width,height,top,bottom,left,right}=el.getBoundingClientRect();
    return {width,height,top,bottom,left,right};
  };
  const link=name=>[...document.links].find(a=>a.textContent.trim()===name);
  const measurement=[...document.querySelectorAll("h2")].find(h=>h.textContent===(tr?"Ölçümler":"Measurements"));
  const comments=document.querySelector('section[aria-label="'+(tr?"Ürün yorumları":"Product comments")+'"]');
  const artwork=document.querySelector("article [data-artwork]");
  const article=artwork.closest("article");
  const watch=link(tr?"Fiyatı takip et":"Watch price");
  const preview=link(tr?"Derin araştırma önizlemesi":"Deep research preview");
  const assistant=link(tr?"Asistan önizlemesi":"Assistant preview");
  const offers=article.querySelector('a[href="#offers"]');
  return {
    note:box(article.lastElementChild),summary:box(offers.parentElement),
    empty:box(comments.querySelector(":scope > p")),media:artwork.dataset.artwork,frame:box(artwork),mount:box(artwork.parentElement.parentElement),
    title:box(article.querySelector("h1")),specs:box(article.querySelector("dl")),
    measurement:box(measurement.parentElement),comments:box(comments),entry:box(comments.querySelector("a")),
    offers:box(document.getElementById("offers")),actions:[watch,preview,assistant,offers].map(a=>({
      ...box(a),path:new URL(a.href).pathname,hash:a.hash,color:getComputedStyle(a).backgroundColor})),
    primary:article.contains(watch) && !!offers && offers.parentElement.contains(watch) &&
      !article.contains(preview) && preview.parentElement===assistant.parentElement
  };
}

function previewState(tr) {
  const chat=document.querySelector("[data-preview]");
  const text=chat.querySelector("textarea");
  const badge=[...chat.querySelectorAll("span,strong,small")].find(el=>
    el.textContent.trim()===(tr?"Önizleme":"Preview") && el.offsetHeight && el.offsetWidth);
  const field=chat.querySelector("fieldset");
  const luminance=color=>{
    const [r,g,b]=color.match(/[\d.]+/g).slice(0,3).map(value=>Number(value)/255)
      .map(v=>v<=.04045?v/12.92:Math.pow((v+.055)/1.055,2.4));
    return .2126*r+.7152*g+.0722*b;
  };
  const ratio=(color,node)=>{
    while(node && getComputedStyle(node).backgroundColor==="rgba(0, 0, 0, 0)") node=node.parentElement;
    const a=luminance(color),b=luminance(getComputedStyle(node).backgroundColor);
    return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
  };
  const lines=[field,...chat.querySelectorAll("button:disabled,select:disabled")];
  const borderContrast=Math.min(...lines.flatMap(node=>{
    const color=getComputedStyle(node).borderTopColor;
    return [ratio(color,node),ratio(color,node.parentElement)];
  }));
  const textContrast=Math.min(...lines.slice(1).map(node=>ratio(getComputedStyle(node).color,node)),
    ratio(getComputedStyle(text,"::placeholder").color,text),
    ...(badge?[ratio(getComputedStyle(badge).color,badge)]:[]));
  return {borderContrast,textContrast,area:chat.dataset.preview,inert:chat.inert,disabled:chat.getAttribute("aria-disabled"),
    badge:!!badge && getComputedStyle(badge).visibility==="visible" &&
      !!badge.querySelector("svg")?.getBoundingClientRect().width,
    status:[...document.querySelectorAll("[role=status]")].filter(e=>!chat.contains(e) &&
      e.textContent.includes(tr?"henüz kullanılamıyor":"not available yet")).length,
    placeholder:text.placeholder===(tr?"Yazma kapalı":"Messaging unavailable"),
    divider:getComputedStyle(chat.querySelector("fieldset")).borderTopStyle,
    entry:text.disabled,controls:chat.querySelectorAll(":disabled").length};
}

function issuesForDetail(state) {
  const problems=[];
  if(state.media!=="empty" || state.mount.height>96 || state.mount.width>160 || state.frame.height<=0) problems.push("missing artwork");
  if(state.measurement.height>104) problems.push("empty measurements");
  if(state.comments.height>144 || state.entry.height<44) problems.push("empty comments");
  if(state.note.left!==state.summary.left || state.note.right!==state.summary.right) problems.push("metadata alignment");
  const {empty,entry}=state;
  const inline=entry.top<empty.bottom && entry.bottom>empty.top;
  if(inline ? entry.left<empty.right || entry.left-empty.right>24 :
      entry.left!==empty.left || entry.top<empty.bottom || entry.top-empty.bottom>8) problems.push("comment proximity");
  if(!state.primary || state.actions[0].color===state.actions[1].color) problems.push("watch hierarchy");
  if(state.actions.some(row=>row.height<44 || row.width<44)) problems.push("action size");
  return problems;
}

function issuesForPreview(state) {
  const problems=[];
  if(state.status!==1) problems.push("availability notice");
  if(!state.badge) problems.push("preview label");
  if(!state.placeholder || state.divider!=="dashed") problems.push("inactive field");
  if(!Number.isFinite(state.borderContrast) || state.borderContrast<3) problems.push("inactive boundary");
  if(!Number.isFinite(state.textContrast) || state.textContrast<4.5) problems.push("inactive copy");
  if(!state.inert || state.disabled!=="true" || !state.entry || state.controls<5) problems.push("interactive preview");
  return problems;
}

async function productAlternatives(stem,product,shot) {
  const css=product?
    'article:has(>h1){grid-template-columns:minmax(0,1fr)!important}article>div:has([data-artwork=empty]){grid-column:1!important;grid-row:2!important;width:100%!important}article>div:has([data-artwork=empty])>div{display:flex;align-items:center;width:100%}article [data-artwork=empty]{max-width:56px!important;border-radius:4px!important}article [data-artwork=empty]+span{padding:10px!important;text-align:left!important}article a[href*="/watches"]{background:var(--ground)!important;color:var(--signal)!important;border:1px solid currentColor}':
    '[data-preview]>div:first-child{background:var(--soft)}[data-preview]>div:first-child small{background:var(--ground)!important;border:1px solid currentColor}[data-preview] fieldset{border-style:solid!important;background:var(--ground)!important}[data-preview] button:disabled{border-style:solid!important}';
  await compareAlternative(stem,shot,css);
}

async function previewPixels(stem) {
  const file=join(viewports,stem+"-paint.png");
  const bytes=await page.screenshot({path:file,fullPage:true,type:"png",animations:"disabled"});
  const result=await page.evaluate(async data=>{
    const bitmap=await createImageBitmap(new Blob([Uint8Array.from(atob(data),v=>v.charCodeAt(0))],{type:'image/png'}));
    const {width,height}=bitmap;
    if(width!==innerWidth || devicePixelRatio!==1) throw new Error("Unexpected paint scale");
    const context=new OffscreenCanvas(width,height).getContext("2d");
    context.drawImage(bitmap,0,0);
    bitmap.close();
    const rgba=context.getImageData(0,0,width,height).data;
    const pixel=(x,y)=>{
      x=Math.floor(x);y=Math.floor(y+scrollY);
      if(x<0 || x>=width || y<0 || y>=height) throw new Error("Unpainted sample");
      const offset=(y*width+x)*4;
      if(rgba[offset+3]!==255) throw new Error("Non-opaque output");
      return [...rgba.slice(offset,offset+3)];
    };
    function luminance(rgb) {
      const [r,g,b]=rgb.map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
      return .2126*r+.7152*g+.0722*b;
    }
    function contrast(a,b) {
      const [x,y]=[luminance(a),luminance(b)];
      return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);
    }
    const card=document.querySelector("[data-preview]");
    const nodes=[...card.querySelectorAll("fieldset,button,select,textarea,small")];
    return nodes.map(el=>{
      const {top,left,right,bottom}=el.getBoundingClientRect();
      const name=el.localName;
      const style=getComputedStyle(el);
      const type=name==="textarea"?"::placeholder":null;
      const font=getComputedStyle(el,type);
      const ink=font.color.match(/[\d.]+/g).map(Number);
      let opacity=Number(ink[3]??1);
      if(type) opacity*=Number(font.opacity);
      for(let p=el;p;p=p.parentElement) opacity*=Number(getComputedStyle(p).opacity);
      const surface=pixel(left+6,bottom-7);
      const text=name==="fieldset"?null:contrast(surface,ink.slice(0,3).map((v,i)=>v*opacity+surface[i]*(1-opacity)));
      let painted=null;
      if(text!==null) {
        painted=1;
        for(let y=Math.ceil(top+4);y<bottom-4;y++) for(let x=Math.ceil(left+4);x<right-4;x++) {
          painted=Math.max(painted,contrast(surface,pixel(x,y)));
        }
      }
      if(name==="textarea" || name==="small") return {name,opacity,surface,ink,text,painted};
      const start=Math.ceil(left+9),end=Math.floor(right-9);
      const scores=[];
      for(let x=start;x<=end;x++) {
        const inside=pixel(x,bottom-3),outside=pixel(x,bottom+2);
        const ratios=[-2,-1,0].map(d=>{
          const line=pixel(x,bottom+d);
          return Math.min(contrast(inside,line),contrast(outside,line));
        });
        scores.push(Math.max(...ratios));
      }
      return {name,opacity,ink,surface,text,painted,style:style.borderBottomStyle,
        x:start,y:bottom,strokeSamples:scores.length,passing:scores.filter(v=>v>=3).length,peak:Math.max(...scores)};
    });
  },bytes.toString("base64"));
  return {file,sha256:digest(bytes),result};
}


async function checkInkAndSizes(product,stem,probes) {
  if(product) {
    const media=await page.evaluate(()=>{
      const frame=document.querySelector("article [data-artwork=empty]");
      const outer=frame.parentElement.parentElement;
      const read=node=>{
        const {left,right,top,bottom,width,height}=node.getBoundingClientRect();
        return {left,right,top,bottom,width,height,clipped:node.scrollHeight>node.clientHeight || node.scrollWidth>node.clientWidth};
      };
      return {icon:read(frame.querySelector("svg")),frame:read(frame),outer:read(outer),caption:read(frame.nextElementSibling)};
    });
    const {frame,outer,caption,icon}=media;
    const contained=child=>child.left>=outer.left && child.right<=outer.right && child.top>=outer.top &&
      child.bottom<=outer.bottom && child.height>0 && child.width>0 && !child.clipped;
    const clean=contained(icon) && icon.top>=frame.top && icon.bottom<=frame.bottom && contained(frame) && contained(caption) && frame.bottom<=caption.top &&
      outer.height<=96 && outer.width<=160 && !outer.clipped;
    await appendFile(join(root,"artwork-bounds.jsonl"),JSON.stringify({stem,media,clean})+"\n");
    if(!clean) problems.push({stem,reason:"uncontained empty frame"});
    return;
  }
  const expectedParts=2+await page.locator('[data-preview] :is(button,textarea,select):disabled').count();
  assert.ok(expectedParts>=6);
  const baseline=await previewPixels(stem);
  const problemsFor=result=>{
    const faults=[];
    if(result.length!==expectedParts) faults.push("missing component");
    if(result.some(r=>r.opacity!==1 || (r.text!==null && !(r.text>=4.5 && r.painted>=3)))) faults.push("opaque text");
    if(result.some(r=>"strokeSamples" in r && (r.strokeSamples<12 || r.passing<r.strokeSamples*.3))) faults.push("visible boundary");
    return faults;
  };
  const actual=problemsFor(baseline.result);
  await appendFile(join(root,"preview-ink.jsonl"),JSON.stringify({stem,...baseline,actual})+"\n");
  if(actual.length) problems.push({stem,actual});
  if(!probes || actual.length) return;
  for(const [key,css,expected] of [
    ["clear","fieldset{border-color:transparent!important}","visible boundary"],
    ["opacity","small{opacity:.35!important}","opaque text"]
  ]) {
    const style=await page.addStyleTag({content:"[data-preview] "+css});
    try {
      const corrupted=await previewPixels(stem+"-"+key);
      const faults=problemsFor(corrupted.result);
      await appendFile(join(root,"preview-probes.jsonl"),JSON.stringify({stem,key,...corrupted,expected,faults})+"\n");
      assert.deepEqual(faults,[expected]);
    } finally {await style.evaluate(node=>node.remove());}
  }
}


async function checkCommentFocus(stem,lang) {
  const offers=page.locator("#offers + form button");
  const link=page.locator("section[aria-label] > a[href='/"+lang+"/login']");
  await offers.focus();
  await page.keyboard.press("Tab");
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  const state=await link.evaluate(node=>{
    const {left,right,top,bottom,width,height}=node.getBoundingClientRect();
    const style=getComputedStyle(node);
    return {focused:node===document.activeElement,visible:node.matches(":focus-visible"),
      outline:style.outlineStyle,stroke:parseFloat(style.outlineWidth),color:style.outlineColor,
      hit:document.elementFromPoint((left+right)/2,(top+bottom)/2)===node,width,height,
      inside:left>=0 && right<=innerWidth && top>=0 && bottom<=innerHeight};
  });
  const file=join(viewports,stem+"-comment.png");
  const sha256=digest(await page.screenshot({path:file,type:"png"}));
  await page.keyboard.press("Shift+Tab");
  const back=await offers.evaluate(node=>node===document.activeElement);
  await appendFile(join(root,"comment-focus.jsonl"),JSON.stringify({stem,state,back,file,sha256})+"\n");
  if(!state.focused || !state.visible || !state.hit || !state.inside || !back || state.height<44 ||
      state.stroke<2 || state.outline==="none") problems.push({stem,reason:"comment tab order or target"});
  await returnHome(page);
}

async function inspectProduct() {
  const cases=[];
  const faults=async (tr,product)=>{
    const read=()=>page.evaluate(product?detailState:previewState,tr);
    const rule=product?issuesForDetail:issuesForPreview;
    const input=product?
      [["size","article [data-artwork=empty]","height:200px!important;max-height:none!important","missing artwork"],
       ["height","section[aria-label] > a[href$='/login']","height:43px!important;min-height:0!important","empty comments"]]:
      [["disabled","[data-preview] fieldset","border-style:solid!important","inactive field"],
       ["line","[data-preview] fieldset","border-color:var(--ground)!important","inactive boundary"]];
    const baseline=rule(await read());
    if(!baseline.length) {
      if(product) input.push(
        ["offset","article:has(>h1)>div:last-child","margin-left:1px!important","metadata alignment"],
        ["spacing","section[aria-label] > a[href$='/login']","margin-left:auto!important","comment proximity"],
        ["action","article a[href*='/watches']","background:transparent!important","watch hierarchy"]);
      else input.push(["badge","[data-preview] small:has(svg)","display:none!important","preview label"]);
    }
    for(const [label,selector,css,expected] of input) {
      const node=page.locator(selector);
      assert.equal(await node.count(),1);
      const style=await page.addStyleTag({content:selector+"{"+css+"}"});
      try {
        const state=await read();
        const result=rule(state);
        await appendFile(join(root,"product-probes.jsonl"),JSON.stringify({product,label,baseline,expected,result,state})+"\n");
        assert.deepEqual([...result].sort(),[...new Set([...baseline,expected])].sort(),expected);
      } finally {await style.evaluate(node=>node.remove());}
    }
  };
  for(const lang of ["tr","en"]) for(const area of ["products/one","research","assistant"]) {
    const tr=lang==="tr",product=area==="products/one";
    const path="/"+lang+"/"+area;
    role=visitor(path);
    await page.goto("about:blank");
    await page.setViewportSize({width:1440,height:900});
    const start=identities.length;
    const response=await page.goto(address(path));
    assert.equal(response.status(),200);
    await settled();
    await memberState(path,start);
    if(product) await page.getByRole("link",{name:tr?"Yorum yapmak için giriş yap":"Sign in to comment"}).waitFor();
    else {
      await page.waitForFunction(()=>document.querySelectorAll("[data-preview] [data-model]").length===2);
      await pausePreview();
      await returnHome(page);
    }
    const toggle=page.locator("header button[aria-pressed]");
    for(const theme of ["light","dark"]) {
      if(await toggle.getAttribute("aria-pressed")!==String(theme==="dark")) await toggle.click();
      await page.waitForFunction(t=>document.documentElement.dataset.theme===t,theme);
      for(const width of widths) {
        const stem=lang+"-"+area.replace("/","-")+"-"+theme+"-"+width;
        stage=stem;
        await page.setViewportSize({width,height:width<500?844:900});
        await settled();
        const data=await page.evaluate(product?detailState:previewState,tr);
        const errors=(product?issuesForDetail:issuesForPreview)(data);
        await checkInkAndSizes(product,stem,tr && width===1440 && area==="research");
        const metrics=await page.evaluate(report);
        if(metrics.contrast.length || metrics.overflow>0 || metrics.headings!==1) errors.push("layout");
        if(product) {
          for(const [index,key] of ["watches","research","assistant"].entries()) {
            const link=data.actions[index];
            assert.equal(link.path,"/"+lang+"/"+key);
            assert.deepEqual(new URLSearchParams(link.hash.slice(1)).getAll("id"),["one"]);
          }
        }
        const shot=await snapshot(stem,true);
        checkTop(shot.top);
        const row={stem,path,theme,width,data,metrics,errors,...shot};
        await appendFile(join(root,"product.jsonl"),JSON.stringify(row)+"\n");
        cases.push(stem);
        if(errors.length) problems.push({stem,errors});
        if(tr && width===1440 && area!=="assistant") await faults(tr,product);
        if(width===1440 && theme==="light" && !errors.length) await productAlternatives(stem,product,shot);
        if(product) await checkCommentFocus(stem,lang);
      }
    }
    if(product) {
      for(const key of ["research","assistant","watches"]) {
        await page.goto(address(path));
        await settled();
        const link=page.locator("a[href^='/"+lang+"/"+key+"#']");
        await link.focus();
        const target=await link.evaluate(el=>el.href);
        if(key==="watches") await page.keyboard.press("Enter");
        else if(key==="assistant") await link.tap();
        else await link.click();
        await page.waitForURL(target);
        await settled();
        assert.equal(page.url(),target);
        if(key!=="watches") {
          await page.waitForFunction(()=>document.querySelectorAll("[data-preview] [data-model]").length===1);
          await pausePreview();
        }
        await appendFile(join(root,"product-links.jsonl"),JSON.stringify({path,key,target,reads,posts:paid.length})+"\n");
      }
    }
  }
  assert.equal(cases.length,48);
  assert.equal(new Set(cases).size,48);
}

async function memberState(path, count) {
  if (!path.split("/")[2] && path!=="/account" || path.endsWith("/catalog") || path.includes("/products/") || path.endsWith("/compare")) return;
  assert.ok(identities.slice(count).includes(role),"session response "+path);
  await checkAccount(page,path,role);
}
async function recordNavigation(name,open) {
  const folder=join(root,"navigation",name);
  await mkdir(folder,{recursive:true});
  await page.goto("about:blank");
  await page.setContent('<!doctype html><body style="background:#2060a0">');
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const frames=[];
  function capture({data,sessionId,metadata}) {
    frames.push({bytes:Buffer.from(data,"base64"),at:metadata.timestamp});
    void touch.send("Page.screencastFrameAck",{sessionId});
  }
  async function waitForFrame(start) {
    const limit=performance.now()+pageTimeout;
    while(frames.length<=start && performance.now()<limit)
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(resolve)));
    assert.ok(frames.length>start,"missing navigation frames");
  }
  touch.on("Page.screencastFrame",capture);
  try {
    await touch.send("Page.startScreencast",{format:"jpeg",quality:85,everyNthFrame:1});
    await waitForFrame(0);
    const marked=frames.length;
    await page.goto("about:blank");
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    await waitForFrame(marked);
    await open();
    await page.screenshot({type:"jpeg",quality:85});
  } finally {
    await touch.send("Page.stopScreencast");
    touch.off("Page.screencastFrame",capture);
  }
  const framesSeen=[];
  for (const [index,{bytes,at}] of frames.entries()) {
    const file=join(folder,index+".jpg");
    await writeFile(file,bytes);
    const {kind,background}=await page.evaluate(async data=>{
      const bitmap=await createImageBitmap(new Blob([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],{type:"image/jpeg"}));
      const {width,height}=bitmap;
      const context=new OffscreenCanvas(width,height).getContext("2d");
      context.drawImage(bitmap,0,0);
      bitmap.close();
      const body=context.getImageData(0,0,width-18,height).data;
      let white=true,marker=true;
      for(let i=0;i<body.length;i+=4) {
        if(Math.min(body[i],body[i+1],body[i+2])<245) white=false;
        if(Math.abs(body[i]-32)>8 || Math.abs(body[i+1]-96)>8 || Math.abs(body[i+2]-160)>8) marker=false;
        if(!white && !marker) break;
      }
      return {kind:marker?"previous":white?"blank":"page",background:Array.from(context.getImageData(3,3,1,1).data.slice(0,3))};
    },bytes.toString("base64"));
    const top=kind==="page" ? await topOfPage(page,bytes) : null;
    framesSeen.push({index,file,at,kind,background,sha256:digest(bytes),top});
  }
  await appendFile(join(root,"navigation.jsonl"),JSON.stringify({name,framesSeen})+"\n");
  const first=kind=>framesSeen.find(row=>row.kind===kind);
  assert.ok(first("previous")?.index<first("blank")?.index && first("blank")?.index<first("page")?.index);
  return first("page");
}

async function firstDocument(path,width) {
  const name=path.slice(1).replace("/","-")+"-"+width;
  const first=await recordNavigation(name,async()=>{
    await page.goto(address(path));
    await settled();
  });
  checkTop(first.top);
}

async function mobileHeaders() {
  role="guest";
  stage="mobile entry header";
  const checks=[];
  for(const path of ["/en/login","/tr/register"]) {
    for (const width of [320,390]) {
      const full=async name=>{
        const stem=path.slice(1).replace("/","-")+"-"+width+"-"+name;
        const paint=await captureViewport(page,join(viewports,stem+".jpg"));
        const state=await snapshot(stem,true);
        checkPair(paint,state.top);
        checks.push({path,width,name,paint,...state});
        return state.top;
      };
      await page.setViewportSize({width,height:844});
      if(process.env.WEB_HEADERS) {
        try {await firstDocument(path,width);}
        catch(error) {
          console.error(stage,path,width,error);
          problems.push({path,width,reason:"initial frame"});
          await page.goto(address(path));
          await settled();
        }
      } else {
        await page.goto(address(path));
        await settled();
      }
      const initial=await full("direct");
      checkTop(initial);
      const toggle=page.locator("header button[aria-pressed]");
      await toggle.focus();
      await page.keyboard.press("Tab");
      checkTop(await full("focused"));
      await page.setViewportSize({width:768,height:900});
      await settled();
      await page.setViewportSize({width,height:844});
      await settled();
      checkTop(await full("resize"));
      if(path==="/en/login" && width===320) {
        for(const theme of ["light","dark"]) {
          if(await toggle.getAttribute("aria-pressed")!==String(theme==="dark")) await toggle.click();
          await settled();
          for(const [fault,css] of [["hidden","visibility:hidden"],["partial","clip-path:inset(44% 0 0)"]]) {
            const hidden=await page.addStyleTag({content:"header a svg{"+css+"!important}"});
            try {
              const probe=await captureViewport(page,join(viewports,theme+"-"+fault+".jpg"));
              assert.throws(()=>checkTop(probe.first),/painted logo/);
              await appendFile(join(root,"header-probes.jsonl"),JSON.stringify({theme,fault,...probe})+"\n");
              console.log("positive control",theme,fault,probe.first.strokes,probe.first.expected);
            } finally {await hidden.evaluate(node=>node.remove());}
          }
          if(process.env.WEB_HEADER_PROOF) {
            const file=join(process.env.WEB_HEADER_PROOF,theme==="dark"?"account-dark-320.jpg":"tr-login-light-320.jpg");
            const bytes=await readFile(file);
            const prior=await topOfPage(page,bytes);
            assert.throws(()=>checkTop(prior),/painted logo/);
            const good=await captureViewport(page,join(viewports,theme+"-control.jpg"));
            checkTop(good.first);
            const diff=await difference({file,sha256:digest(bytes)},good);
            assert.ok(diff.count>0 && diff.bounds[1]<good.first.header.height);
            await appendFile(join(root,"header-probes.jsonl"),JSON.stringify({
              theme,fault:"previous capture",file,sha256:digest(bytes),prior,diff,good})+"\n");
            console.log("positive control",theme,"earlier clipping",prior.shape);
          }
        }
        if(await toggle.getAttribute("aria-pressed")==="true") await toggle.click();
        await settled();
        // A held finger keeps the page stretched: its frames stop changing while the masthead is out of place.
        let down=true;
        const shoot=page.screenshot.bind(page);
        await pressPage(touch);
        try {
          const held=await steadyFrames(page);
          assert.ok(held.length>=3 && new Set(held.slice(-3)).size===1);
          const stretched=await captureViewport(page,join(viewports,"stretched.jpg"));
          assert.throws(()=>checkTop(stretched.first),/painted logo/);
          // A page that never comes back stays a failure.
          await assert.rejects(settledTop(page),/painted logo|overscroll in progress/);
          // The finger lifts after the fourth frame. Three equal frames of the stretched page have been seen by then.
          let shots=0;
          page.screenshot=async options=>{
            const bytes=await shoot(options);
            if(++shots===4) {
              down=false;
              await liftFinger(touch);
            }
            return bytes;
          };
          await settledTop(page);
          assert.equal(down,false);
          console.log("positive control","stretched page",stretched.first.shape);
        } finally {
          delete page.screenshot;
          if(down) await liftFinger(touch);
        }
        // The scroll check waits for that rest itself. A finger that comes down after its Home key keeps the page
        // stretched, so the check has to fail: the layout is in place and only the painted page shows the stretch.
        // Either message is that failure: the frames never come to rest, or they rest with the logo out of place.
        assert.ok(await page.evaluate(()=>document.documentElement.scrollHeight-innerHeight)<=2,"this control needs a page with no room to scroll");
        const press=page.keyboard.press.bind(page.keyboard);
        let held=false;
        page.keyboard.press=async key=>{
          await press(key);
          held=true;
          await pressPage(touch);
        };
        try {
          await assert.rejects(checkScroll(page,touch,width),/painted logo|overscroll in progress/);
          assert.equal(held,true);
          console.log("positive control","scroll check on a stretched page");
        } finally {
          delete page.keyboard.press;
          if(held) await liftFinger(touch);
        }
        await settledTop(page);
      }
    }
  }
  await writeFile(join(root,"entry-headers.json"),JSON.stringify(checks,null,2));
}

const themePages=[["/en/login",320],["/tr/register",390]];

async function sampleWave(name,directory=screens) {
  const file=join(directory,name+".png");
  const png=await page.screenshot({path:file,type:"png"});
  const element=page.locator("[role=status] canvas");
  const count=await element.count();
  if(count!==1) return {count,visible:false,file,sha256:digest(png)};
  const frame=await element.evaluate(async (canvas,data)=>{
    const box=canvas.getBoundingClientRect();
    const left=Math.round(box.left),top=Math.round(box.top),width=Math.round(box.width),height=Math.round(box.height);
    const image=await createImageBitmap(new Blob([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],{type:"image/png"}));
    const ctx=new OffscreenCanvas(width,height).getContext("2d");
    ctx.drawImage(image,-left,-top);
    image.close();
    const px=ctx.getImageData(0,0,width,height).data;
    let filled=0,x0=width,x1=0,y0=height,y1=0;
    for(let i=0;i<px.length;i+=4) {
      if(Math.max(Math.abs(px[i]-px[0]),Math.abs(px[i+1]-px[1]),Math.abs(px[i+2]-px[2]))<25) continue;
      const x=(i/4)%width,y=Math.floor(i/4/width);
      filled++;x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);
    }
    const svg=canvas.closest("[role=status]").querySelectorAll("svg");
    return {left,top,width,height,filled,spread:x1-x0,amplitude:y1-y0,
      visible:filled>width && x1-x0>width*.56 && y1-y0>height*.18,
      svg:[...svg].filter(node=>getComputedStyle(node).visibility==="visible" && node.getBoundingClientRect().width>0).length,
      active:canvas.getContext("2d").getImageData(0,0,canvas.width,canvas.height).data.some((v,i)=>i%4===3 && v>0),
      theme:document.documentElement.dataset.theme || "light",label:canvas.closest("[role=status]").innerText};
  },png.toString("base64"));
  return {...frame,file,sha256:digest(png)};
}

async function inspectInitialSignal() {
  const cases=[];
  role="guest";
  const firstPaint=data=>data.visible && data.svg===1 && !data.active;
  const canvasPaint=data=>data.visible && data.svg===0 && data.active;
  async function mutedFrame(name,accept) {
    const style=await page.addStyleTag({content:"[role=status] canvas,[role=status] svg{opacity:0!important}"});
    try {
      const frame=await sampleWave(name);
      assert.equal(accept(frame),false);
      assert.equal(frame.visible,false);
      assert.ok(frame.width>0 && frame.height>0);
      return frame;
    } finally {await style.evaluate(node=>node.remove());}
  }
  for(const [path,width] of themePages) {
    for(const theme of ["light","dark"]) for(const motion of ["reduce","no-preference"]) {
      const stem=path.slice(1).replace("/","-")+"-"+width+"-"+theme+"-"+motion;
      stage=stem;
      await page.goto("about:blank");
      await page.setViewportSize({width,height:844});
      await page.emulateMedia({reducedMotion:motion});
      const js=Promise.withResolvers();
      const resume=hold("me");
      const account=gates.get("me");
      let blocked=0;
      const intercept=async route=>{
        blocked++;
        await js.promise;
        return route.fallback();
      };
      const scripts=/\/assets\/[^/]+\.js$/;
      await page.route(scripts,intercept);
      try {
        const response=await page.goto(address(path),{waitUntil:"commit"});
        assert.equal(response.status(),200);
        const signal=page.locator("[role=status] canvas");
        await signal.waitFor();
        await page.evaluate(async value=>{
          localStorage.setItem("catalog.theme",value);
          if(value==="dark") document.documentElement.dataset.theme=value;
          await document.fonts.ready;
        },theme);
        const initial=await sampleWave(stem+"-initial");
        assert.ok(blocked>0 && account.observed===0);
        const mutedInitial=await mutedFrame(stem+"-muted-initial",firstPaint);
        await signal.evaluate(el=>{
          const indicator=el.closest("[role=status]");
          const marker=document.createComment("loader test");
          indicator.replaceWith(marker);
          window.restoreIndicator=()=>marker.replaceWith(indicator);
        });
        let removed;
        try {
          removed=await sampleWave(stem+"-removed");
          assert.equal(removed.count,0);
          assert.equal(firstPaint(removed),false);
        } finally {
          await page.evaluate(()=>{window.restoreIndicator();delete window.restoreIndicator;});
        }
        const session=page.waitForRequest(origin+"/api/v1/me");
        js.resolve();
        await page.waitForLoadState("domcontentloaded");
        await session;
        await account.arrival.promise;
        assert.equal(account.observed,1);
        await page.waitForFunction(()=>{
          const c=document.querySelector("[role=status] canvas");
          return c && c.getContext("2d").getImageData(0,0,c.width,c.height).data.some((v,i)=>i%4===3 && v>0);
        });
        const running=await sampleWave(stem+"-canvas");
        const mutedCanvas=await mutedFrame(stem+"-muted-canvas",canvasPaint);
        assert.equal(mutedCanvas.active,true);
        const lifecycle=await signal.evaluate(async el=>{
          window.entrySignal=el;
          const frames=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
          const first=el.toDataURL();
          await frames();
          const second=el.toDataURL();
          Object.defineProperty(document,"hidden",{configurable:true,value:true});
          document.dispatchEvent(new Event("visibilitychange"));
          await frames();
          const paused=el.toDataURL()===second;
          delete document.hidden;
          document.dispatchEvent(new Event("visibilitychange"));
          return {moving:first!==second,paused};
        });
        resume();
        await settled();
        const detached=await page.evaluate(()=>!window.entrySignal.isConnected);
        const labels=[initial,running].every(frame=>frame.theme===theme &&
          frame.label.trim()===(path.startsWith("/tr/")?"Yükleniyor":"Loading"));
        const result={stem,blocked,initial,removed,mutedInitial,running,mutedCanvas,lifecycle,labels,detached};
        await appendFile(join(root,"signal.jsonl"),JSON.stringify(result)+"\n");
        if(!firstPaint(initial)) problems.push({stem,reason:"missing server waveform"});
        if(!canvasPaint(running) || !labels || !detached || !lifecycle.paused ||
            lifecycle.moving!==(motion==="no-preference") || initial.width!==running.width || initial.height!==running.height)
          problems.push({stem,reason:"waveform lifecycle"});
        cases.push(stem);
      } finally {
        resume();
        js.resolve();
        await page.unroute(scripts,intercept);
      }
    }
  }
  assert.equal(new Set(cases).size,8);
  console.log("server waveform",cases.length,JSON.stringify(problems));
}

async function cookieProbe(context,tab,denied,width) {
  const result=await tab.evaluate(()=>{
    const read=()=>document.cookie.split("; ").some(value=>value==="theme_probe=ok");
    const before=read();
    document.cookie="theme_probe=ok; Path=/; Secure; SameSite=Strict";
    let storage;
    try { localStorage.setItem("probe","ok");storage=localStorage.getItem("probe")==="ok";localStorage.removeItem("probe"); }
    catch(e) {storage=e.name;}
    return {before,read:read(),storage,enabled:navigator.cookieEnabled};
  });
  result.stored=(await context.cookies(origin)).some(row=>row.name==="theme_probe");
  await tab.reload();
  await tab.locator("main h1:visible").waitFor();
  await tab.locator("[role=status] canvas").first().waitFor({state:"hidden"});
  result.persisted=await tab.evaluate(()=>document.cookie.split("; ").some(value=>value==="theme_probe=ok"));
  const file=join(root,"theme",(denied?"cookies-denied-":"cookies-enabled-")+width+".png");
  const sha256=digest(await tab.screenshot({path:file,type:"png"}));
  await appendFile(join(root,"cookies.jsonl"),JSON.stringify({width,denied,result,images:[{file,sha256}]})+"\n");
  assert.equal(result.before,false);
  assert.equal(result.read,!denied);
  assert.equal(result.stored,!denied);
  assert.equal(result.persisted,!denied);
  if(!denied) await tab.evaluate(()=>{document.cookie="theme_probe=; Path=/; Secure; SameSite=Strict; Max-Age=0";});
  return result;
}

// Keep the blocked-cookie profile separate from both the personal browser and the control.
async function inspectBlockedCookies(track,stop,readable) {
  const profile=join(process.env.WEB_TEMP,"cookies-off");
  await mkdir(profile);
  await mkdir(join(profile,"Default"));
  const preferences={profile:{default_content_setting_values:{cookies:2}}};
  await writeFile(join(profile,"Default","Preferences"),JSON.stringify(preferences),{flag:"wx"});
  const browser=await chromium.launchPersistentContext(profile,launch);
  try {
    const tab=browser.pages()[0] ?? await browser.newPage();
    tab.setDefaultTimeout(pageTimeout);
    tab.on("pageerror",error=>errors.push(error.message));
    browser.on("page",popup=>{ rejected.push(["popup",popup.url()]); void popup.close(); });
    await browser.route("**/*",localResponse);
    for (const [path,width] of themePages) {
      await tab.goto("about:blank");
      await tab.setViewportSize({width,height:844});
      await tab.goto(address(path));
      const result=await cookieProbe(browser,tab,true,width);
      const toggle=tab.locator("header button[aria-pressed]");
      assert.equal(await toggle.getAttribute("aria-pressed"),"false");
      await track(tab);
      await tab.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
      const {frames,tail,stable}=await stop(tab);
      assert.ok(stable && readable(tail));
      assert.ok(frames.length>=2 && frames.every(row=>row.theme==="light") && readable(frames));
      await appendFile(join(root,"storage.jsonl"),JSON.stringify({path,state:"cookies denied",frames,tail,stable,images:[]})+"\n");
      await checkThemeInput(tab,path.startsWith("/tr/")?"Koyu tema":"Dark theme",false,result.storage===true,"cookies-"+width);
      await toggle.click();
      await tab.waitForFunction(()=>document.documentElement.dataset.theme==="dark");
      await tab.reload();
      await tab.locator("main h1:visible").waitFor();
      await tab.locator("[role=status] canvas").first().waitFor({state:"hidden"});
      await tab.waitForFunction(value=>document.documentElement.dataset.theme===value,result.storage===true?"dark":"light");
      if(result.storage===true) await tab.evaluate(()=>localStorage.removeItem("catalog.theme"));
    }
  } finally {await browser.close();}
}

// Keep the same context route for the entire run. Do not detach a route while its requests are resuming.
let deferredScripts;
function waitForScripts(label) {
  assert.equal(deferredScripts,undefined);
  const ready=Promise.withResolvers();
  const events=[];
  const jobs=new Map();
  const record=(type,id)=>events.push({type,id,at:performance.now()});
  deferredScripts=route=>{
    const request=route.request();
    assert.ok(!jobs.has(request));
    const id=jobs.size+1;
    record("blocked",id);
    const done=ready.promise.then(async()=>{
      record("fulfill",id);
      await route.fulfill({path:join("build/client",new URL(request.url()).pathname)});
      record("fulfilled",id);
    });
    jobs.set(request,done);
    return done;
  };
  return {
    get count(){return jobs.size;},
    async release() {
      deferredScripts=undefined;
      record("release",0);
      ready.resolve();
      assert.ok(jobs.size>0);
      await Promise.all(jobs.values());
      for (const [index,request] of [...jobs.keys()].entries()) {
        const response=await request.response();
        assert.equal(response?.status(),200);
        assert.equal(await response.finished(),null);
        record("complete",index+1);
      }
      await page.waitForLoadState("domcontentloaded");
      const pending=jobs.size-events.filter(e=>e.type==="complete").length;
      await appendFile(join(root,"modules.jsonl"),JSON.stringify({label,pending,requests:jobs.size,events})+"\n");
      assert.equal(pending,0);
      for(let id=1;id<=jobs.size;id++)
        assert.deepEqual(events.filter(e=>e.id===id).map(e=>e.type),["blocked","fulfill","fulfilled","complete"]);
    }
  };
}

async function checkThemeInput(tab,name,expected,stored,label) {
  const button=tab.locator("header").getByRole("button",{name,exact:true});
  await tab.waitForFunction(()=>document.querySelector("header button:enabled[aria-pressed]"));
  const current=async value=>{
    await tab.waitForFunction(dark=>{
      const toggle=document.querySelector("header button");
      return !toggle.disabled && toggle.getAttribute("aria-pressed")===String(dark) &&
        document.documentElement.dataset.theme===(dark?"dark":"light");
    },value);
    return {pressed:await button.getAttribute("aria-pressed"),focused:await button.evaluate(el=>el===document.activeElement)};
  };
  const initial=await current(expected);
  const box=await button.boundingBox();
  assert.ok(box.width>=44 && box.height>=44);
  await tab.mouse.click(box.x+box.width/2,box.y+box.height/2);
  const clicked=await current(!expected);
  await tab.locator("header a").last().focus();
  await tab.keyboard.press("Tab");
  assert.ok(await button.evaluate(el=>el===document.activeElement && el.matches(":focus-visible")));
  await tab.keyboard.press("Space");
  const keyed=await current(expected);
  assert.ok(keyed.focused);
  await tab.reload();
  const restored=await current(stored && expected);
  await tab.locator("main h1:visible").waitFor();
  await tab.locator("[role=status] canvas").first().waitFor({state:"hidden"});
  await appendFile(join(root,"toggle.jsonl"),JSON.stringify({label,box,initial,clicked,keyed,restored})+"\n");
}

async function themeControl(name,tryFocus=false) {
  const button=page.locator("header").getByRole("button",{name,exact:true});
  assert.equal(await button.count(),1);
  const state=await button.evaluate((el,probe)=>{
    const paths=[...el.querySelectorAll("svg")].filter(svg=>
      svg.getBoundingClientRect().width>0 && getComputedStyle(svg).visibility==="visible")
      .map(svg=>svg.querySelector("path").getAttribute("d"));
    const active=document.activeElement;
    const focused=active===el;
    let acceptsFocus;
    if(probe) {
      el.focus({preventScroll:true});
      acceptsFocus=document.activeElement===el;
      if(!focused && acceptsFocus) {
        el.blur();
        if(active!==document.body) active.focus({preventScroll:true});
      }
    }
    const {x,y,width,height}=el.getBoundingClientRect();
    return {paths,focused,acceptsFocus,x,y,width,height,name:el.getAttribute("aria-label"),
      pressed:el.getAttribute("aria-pressed"),disabled:el.disabled,visible:!!el.getClientRects().length};
  },tryFocus);
  assert.equal(state.paths.length,1);
  const {paths,...details}=state;
  return {...details,icon:digest(paths[0])};
}

async function inspectSavedTheme() {
  role="guest";
  const count=[];
  const folder=join(root,"theme");
  const icons=new Map();
  await mkdir(folder);
  const toggle=page.locator("header button[aria-pressed]");
  async function settledColors() {
    await page.evaluate(async()=>{
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      await Promise.all(document.getAnimations().filter(a=>a instanceof CSSTransition).map(a=>a.finished.catch(()=>{})));
    });
  }
  async function track(tab=page) {
    await tab.evaluate(()=>{
      const out=[];
      function luminance(value) {
        const rgb=value.match(/[\d.]+/g)?.map(Number);
        if(rgb?.length!==3) throw new Error("Expected a solid surface: "+value);
        const [r,g,b]=rgb.map(x=>x/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4);
        return .2126*r+.7152*g+.0722*b;
      }
      function sample(selector) {
        const el=document.querySelector(selector);
        const ink=getComputedStyle(el).color;
        let parent=el;
        while(getComputedStyle(parent).backgroundColor==="rgba(0, 0, 0, 0)") parent=parent.parentElement;
        const bg=getComputedStyle(parent).backgroundColor;
        const colors=[ink,bg].map(luminance);
        return {ink,bg,ratio:(Math.max(...colors)+.05)/(Math.min(...colors)+.05)};
      }
      let frame;
      function read() {
        const transitions=document.getAnimations().filter(a=>a instanceof CSSTransition &&
          /color$/.test(a.transitionProperty) && (a.pending || a.playState==="running")).length;
        out.push({t:performance.now(),transitions,theme:document.documentElement.dataset.theme??null,
          body:sample("main > div"),logo:sample("header a"),menu:sample("header nav a"),title:sample("main h1")});
        frame=requestAnimationFrame(read);
      }
      window.themeEvidence=async()=>{
        const original=out.slice();
        for(let i=0;i<3;i++) await new Promise(resolve=>requestAnimationFrame(resolve));
        cancelAnimationFrame(frame);
        return {original,tail:out.slice(original.length)};
      };
      read();
    });
  }
  const stop=(tab=page)=>tab.evaluate(async()=>{
    const sample=await window.themeEvidence();
    delete window.themeEvidence;
    const frames=sample.original;
    const colors=({body,logo,menu,title})=>JSON.stringify({body,logo,menu,title});
    const stable=sample.tail.length===3 && sample.tail.every((row,index)=>
      row.transitions===0 && row.t>(sample.tail[index-1]??frames.at(-1)).t && colors(row)===colors(frames.at(-1)));
    return {frames,tail:sample.tail,stable};
  });
  const readable=rows=>rows.length>0 && rows.every(row=>row.logo.ratio>=4.5 && row.menu.ratio>=4.5 && row.body.ratio>=4.5 && row.title.ratio>=3);
  for(const [path,width] of themePages) {
    await page.goto("about:blank");
    await page.setViewportSize({width,height:844});
    await page.emulateMedia({reducedMotion:"no-preference"});
    await page.goto(address(path));
    await settled();
    for(const theme of ["dark","light"]) {
      const stem=path.slice(1).replace("/","-")+"-"+width+"-"+theme;
      stage="restore "+stem;
      const dark=theme==="dark";
      const snap=async part=>{
        const file=join(folder,stem+"-"+part+".png");
        return {part,file,sha256:digest(await page.screenshot({path:file,type:"png"}))};
      };
      if(await toggle.getAttribute("aria-pressed")===String(dark)) await toggle.click();
      await settledColors();
      await track();
      await toggle.click();
      const switched=await snap("switch");
      await settledColors();
      const {frames:toggleFrames,tail:toggleTail,stable:toggleStable}=await stop();
      assert.equal(await page.evaluate(()=>localStorage.getItem("catalog.theme")),theme);
      const reference=await snap("reference");
      const name=path.startsWith("/tr/")?"Koyu tema":"Dark theme";
      const readyControl=await themeControl(name);
      if(icons.has(theme)) assert.equal(icons.get(theme),readyControl.icon);
      icons.set(theme,readyControl.icon);
      const resume=hold("me");
      const account=gates.get("me");
      const modules=waitForScripts(stem);
      try {
        const recorded={};
        const first=await recordNavigation(stem,async()=>{
          const response=await page.goto(address(path),{waitUntil:"commit"});
          assert.equal(response.status(),200);
          const raw=await response.text();
          const head=raw.split("</head>")[0];
          const script=head.match(/<script\b[^>]*>[^<]*catalog\.theme[^<]*<\/script>/);
          recorded.html={status:response.status(),sha256:digest(raw),attribute:/<html\b[^>]*\bdata-theme=/.test(head),
            script:script?.index??-1,stylesheet:head.search(/<link\b[^>]*rel="stylesheet"/),
            nonce:!!script && script[0].includes('nonce="'+"A".repeat(32)+'"')};
          await page.locator("[role=status] canvas").waitFor();
          await page.evaluate(()=>document.fonts.ready);
          await track();
          recorded.initial=await sampleWave(stem+"-initial",folder);
          const control=await themeControl(name,true);
          await page.mouse.click(control.x+control.width/2,control.y+control.height/2);
          const clicked=await themeControl(name);
          await page.locator("header a").last().focus();
          await page.keyboard.press("Tab");
          const tabbed=await themeControl(name);
          recorded.control={...control,clicked,tabbed};
          assert.ok(modules.count>0 && account.observed===0);
        });
        const {initial,html}=recorded;
        const firstDark=first.background.every(channel=>channel<80);
        const firstLight=first.background.every(channel=>channel>200);
        const firstMatches=dark?firstDark:firstLight;
        const blocked=modules.count;
        await modules.release();
        await account.arrival.promise;
        await page.waitForFunction(t=>document.documentElement.dataset.theme===t,theme);
        await page.waitForSelector("[role=status] canvas[data-painted]");
        const live=await sampleWave(stem+"-hydrate",folder);
        await settledColors();
        const stable=await sampleWave(stem+"-stable",folder);
        const {frames,tail,stable:loadStable}=await stop();
        assert.ok(frames.length>=2 && toggleFrames.length>=2);
        const match=toggleFrames.at(-1);
        assert.equal(await toggle.getAttribute("aria-pressed"),String(dark));
        const same=frames.every(row=>["logo","menu","title","body"].every(key=>
          row[key].bg===match[key].bg && row[key].ink===match[key].ink));
        const before=recorded.control, after=await themeControl(name,true);
        const controls={reference:readyControl,before,after};
        const ready=after.visible && !after.disabled && after.acceptsFocus && after.pressed===String(dark);
        const placeholder=before.visible && before.disabled && !before.acceptsFocus && before.pressed===null &&
          !before.clicked.focused && !before.tabbed.focused && before.clicked.pressed===null && before.clicked.icon===before.icon;
        const matches=before.icon===readyControl.icon && after.icon===readyControl.icon;
        if(!ready || !placeholder || !matches || before.focused || after.focused || before.width<44 || before.height<44 ||
           before.width!==after.width || before.height!==after.height)
          problems.push({stem,reason:"theme control",ready,placeholder,matches});
        const result={stem,theme,blocked,html,firstMatches,firstIndex:first.index,firstColor:first.background,controls,
          same,readableOnLoad:readable(frames),readableOnClick:readable(toggleFrames),
          frames,toggleFrames,tail,toggleTail,toggleStable,loadStable,images:[switched,reference,initial,live,stable]};
        await appendFile(join(root,"saved-theme.jsonl"),JSON.stringify(result)+"\n");
        if(!toggleStable || !loadStable || !readable(tail) || !readable(toggleTail)) problems.push({stem,reason:"color settling"});
        if(!same || !result.readableOnLoad || !result.readableOnClick || !firstMatches)
          problems.push({stem,reason:"theme contrast"});
        if(!html.nonce || html.script<0 || html.stylesheet<=html.script)
          problems.push({stem,reason:"theme startup"});
        const loading=path.startsWith("/tr")?"Yükleniyor":"Loading";
        assert.ok([initial,live,stable].every(frame=>frame.visible && frame.label.trim()===loading));
        assert.ok(initial.svg===1 && !initial.active && [live,stable].every(frame=>frame.svg===0 && frame.active));
        count.push(stem);
      } finally {
        resume();
        if(deferredScripts) await modules.release();
      }
      await settled();
      assert.equal(await page.locator("[role=status] [data-signal]").count(),0);
      await checkThemeInput(page,name,dark,true,stem);
    }
    await cookieProbe(ctx,page,false,width);
  }
  assert.equal(new Set(count).size,4);
  assert.equal(new Set(icons.values()).size,2);
  // Missing preference and denied storage must still show a readable default page.
  for (const scenario of ["empty","invalid","denied"]) {
    const denied=scenario==="denied";
    if(denied) {
      await page.addInitScript(()=>{
        if(location.origin!=="null") Object.defineProperty(window,"localStorage",{
          get(){throw new DOMException("Denied","SecurityError");}
        });
      });
    }
    await page.evaluate(invalid=>{
      if(invalid) localStorage.setItem("catalog.theme","dark ");
      else localStorage.removeItem("catalog.theme");
    },scenario==="invalid");
    for(const [path,width] of themePages) {
      stage="storage "+scenario;
      await page.goto("about:blank");
      await page.setViewportSize({width,height:844});
      const modules=waitForScripts(scenario+"-"+width);
      let before;
      try {
        await page.goto(address(path),{waitUntil:"commit"});
        await page.locator("[role=status] canvas").waitFor();
        await track();
        await settledColors();
        before=await stop();
        assert.ok(modules.count>0 && before.stable && readable(before.frames) && readable(before.tail));
        assert.ok(before.frames.every(row=>row.theme===null || row.theme==="light"));
      } finally {
        await modules.release();
      }
      await settled();
      await settledColors();
      assert.equal(await toggle.getAttribute("aria-pressed"),"false");
      const state=await page.evaluate(()=>{
        try {return localStorage.getItem("catalog.theme")===null?"empty":"invalid";}
        catch(e){return e.name;}
      });
      assert.equal(state,denied?"SecurityError":scenario);
      await track();
      await settledColors();
      const {frames,tail,stable}=await stop();
      assert.ok(stable && readable(tail));
      assert.ok(frames.length>=2 && frames.every(row=>row.theme==="light") && readable(frames));
      const file=join(folder,state+"-"+width+".png");
      const sha256=digest(await page.screenshot({path:file,type:"png"}));
      await appendFile(join(root,"storage.jsonl"),JSON.stringify({path,state,before,frames,tail,stable,images:[{file,sha256}]})+"\n");
      if(denied) await checkThemeInput(page,path.startsWith("/tr/")?"Koyu tema":"Dark theme",false,false,"storage-"+width);
    }
  }
  await ctx.close();
  stage="cookies blocked";
  await inspectBlockedCookies(track,stop,readable);
}

async function inspectText() {
  const observedAt=clockFixture;
  const faults=[];
  role="public";
  for (const [lang,zone] of [["tr","Europe/Istanbul"],["en","America/New_York"]]) {
    const parts=new Intl.DateTimeFormat("en-GB",{timeZone:zone,day:"numeric",hour:"2-digit",minute:"2-digit",hourCycle:"h23",
      timeZoneName:"shortOffset"}).formatToParts(new Date(observedAt));
    const unit=name=>parts.find(item=>item.type===name).value;
    const time=unit("hour")+":"+unit("minute");
    const stamp=new Date(observedAt);
    const utcDate=new Intl.DateTimeFormat(lang==="tr"?"tr-TR":"en-GB",{
      day:"numeric",month:"short",year:"numeric",timeZone:"UTC"
    }).format(stamp);
    const utcClock=stamp.toISOString().slice(11,16);
    const zeroOffset=label=>/\sGMT(?:\+0)?$/.test(label);
    assert.equal(zeroOffset("23:45 GMT"),true);
    assert.equal(zeroOffset("23:45 GMT+0"),true);
    for(const suffix of ["","GMT+1","GMT-5","GMT+0:30"]) assert.equal(zeroOffset("23:45 "+suffix),false);
    await touch.send("Emulation.setTimezoneOverride",{timezoneId:zone});
    for (const route of ["","/products/one"]) {
      const path="/"+lang+route;
      stage="copy "+path;
      await page.setViewportSize({width:320,height:844});
      const response=await page.goto(address(path));
      assert.equal(response.status(),200);
      const html=await response.text();
      const server=route && await page.evaluate(({body,stamp})=>{
        function inspect(input) {
          // HTML parsing normalizes attribute names. Link the raw spelling to the exact element.
          const tags=[];
          const marked=input.replace(/<time(?=[\s>])(?:[^>"']|"[^"]*"|'[^']*')*>/gi,token=>{
            const index=tags.push(token)-1;
            return token.replace(/^<time/i,"<time data-clock-index="+index+" ");
          });
          const doc=new DOMParser().parseFromString(marked,"text/html");
          const cells=[...doc.querySelectorAll("article div")].filter(el=>
            [...el.childNodes].some(node=>node.nodeType===Node.TEXT_NODE && node.textContent.includes("Proof clock")));
          const nodes=cells.length===1 ? cells[0].querySelectorAll(":scope > time") : [];
          const item=nodes.length===1 ? nodes[0] : null;
          const token=item ? tags[Number(item.dataset.clockIndex)] : null;
          const casing=token?.match(/\s(datetime)\s*=/i)?.[1];
          return {cells:cells.length,count:nodes.length,casing,valid:item?.dateTime===stamp && item.title===stamp,
            value:item?.dateTime,title:item?.title,label:item?.textContent ?? ""};
        }
        function probe(clock) {
          const other='<time datetime="'+stamp+'" title="'+stamp+'"></time>';
          return inspect('<article>'+other+'<script type="application/json">'+JSON.stringify(other)+'</script>'+
            '<div>Proof clock '+clock+'</div></article>');
        }
        const precise=probe('<time dateTime="'+stamp+'" title="'+stamp+'"></time>');
        const missing=probe("");
        const changed=probe('<time datetime="'+stamp.replace(".456701",".456702")+'" title="'+stamp+'"></time>');
        return {...inspect(body),precise:precise.valid && precise.casing==="dateTime",
          missing:missing.valid,changed:changed.valid,
          legacyMatch:body.includes('datetime="'+stamp+'"')};
      },{body:html,stamp:observedAt});
      await settled();
      const toggle=page.locator("header button[aria-pressed]");
      for(const theme of ["light","dark"]) {
        if(await toggle.getAttribute("aria-pressed")!==String(theme==="dark")) await toggle.click();
        await page.waitForFunction(t=>document.documentElement.dataset.theme===t,theme);
        if(!route) {
          const size=await page.locator("input[name=q]").evaluate(el=>{
            const css=getComputedStyle(el,"::placeholder"),input=getComputedStyle(el);
            const canvas=document.createElement("canvas").getContext("2d");
            canvas.font=[css.fontStyle,css.fontWeight,css.fontSize,css.fontFamily].join(" ");
            const available=el.clientWidth-parseFloat(input.paddingLeft)-parseFloat(input.paddingRight)-parseFloat(input.fontSize);
            return {width:canvas.measureText(el.placeholder).width,available,placeholder:el.placeholder};
          });
          if(size.width>size.available) faults.push(lang+" "+theme+" search hint");
          await appendFile(join(root,"copy.jsonl"),JSON.stringify({path,theme,size})+"\n");
        } else {
          const source=page.getByText("Proof clock",{exact:false}).first();
          await source.waitFor();
          const values=await page.locator("article time").evaluateAll(nodes=>nodes.map(node=>({
            value:node.dateTime,title:node.title,label:node.innerText})));
          const clock=values.find(item=>item.value===observedAt);
          const raw=await source.innerText();
          const rawMatch=raw.includes(observedAt);
          const report={server:server.valid && server.casing?.toLowerCase()==="datetime" && server.count===1 && zeroOffset(server.label) &&
              Number(server.label.match(/^\d{1,2}(?=\s)/)?.[0])===stamp.getUTCDate() &&
              server.label.startsWith(utcDate) && server.label.includes(utcClock),
            controls:server.precise && !server.missing && !server.changed,
            local:clock?.title===observedAt && clock.label.includes(time) &&
              clock.label.match(/^\d{1,2}(?=\s)/)?.[0]===unit("day") &&
              clock.label.includes(unit("timeZoneName")),clean:!rawMatch};
          if(!Object.values(report).every(Boolean)) faults.push(lang+" "+theme+" local time");
          await appendFile(join(root,"copy.jsonl"),JSON.stringify({path,theme,zone,values,server,rawMatch,report})+"\n");
        }
        await snapshot((route?"product":"home")+"-"+lang+"-"+theme+"-text",true);
      }
    }
  }
  console.log("text discrepancies",JSON.stringify(faults));
  assert.deepEqual(faults,[]);
}

async function focusState() {
  return page.evaluate(()=>{
    const tag=el=>el.tagName+"."+el.className;
    const el=document.activeElement;
    const css=getComputedStyle(el);
    const {left,top,right,bottom,width,height}=el.getBoundingClientRect();
    let layer=el;
    while(layer && getComputedStyle(layer).backgroundColor==="rgba(0, 0, 0, 0)") layer=layer.parentElement;
    const ring={left,top,right,bottom,width,height,offset:css.outlineOffset,weight:css.outlineWidth,
      style:css.outlineStyle,radius:css.borderRadius,ink:css.color,color:css.outlineColor,
      paper:layer && getComputedStyle(layer).backgroundColor,href:el.getAttribute("href"),
      font:css.font,spacing:css.letterSpacing,transform:css.transform};
    const doc=document.documentElement;
    const viewport={width:innerWidth,height:innerHeight,zoom:getComputedStyle(doc).zoom,scale:visualViewport.scale,
      x:scrollX,y:scrollY,offset:visualViewport.offsetTop,top:visualViewport.pageTop,dpr:devicePixelRatio,
      client:doc.clientHeight,scrollHeight:doc.scrollHeight,clientWidth:doc.clientWidth};
    const activeAnimations=document.getAnimations().filter(a=>a.pending || a.playState==="running")
      .map(a=>[a.constructor.name,a.animationName || a.transitionProperty,a.playState]);
    return {hover:[...document.querySelectorAll(":hover")].map(tag),ring,viewport,activeAnimations,
      active:tag(el),visible:el.matches(":focus-visible"),font:document.fonts.status,theme:doc.dataset.theme};
  });
}

async function focusedRaster(stem,phase) {
  const frames=[];
  await page.evaluate(()=>document.fonts.ready);
  for(let i=0;i<3;i++) {
    const at=await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(resolve)));
    const focus=await focusState();
    const file=join(viewports,stem+"-390-"+phase+(i<2?"-"+i:"")+".png");
    const bytes=await page.screenshot({path:file,type:"png"});
    frames.push({at,focus,file,sha256:digest(bytes)});
  }
  const final=frames.at(-1);
  const stable=frames.every((frame,index)=>frame.sha256===final.sha256 &&
    frame.focus.activeAnimations.length===0 && frame.focus.font==="loaded" && frame.focus.visible &&
    focusMatches(frame.focus,final.focus) && (!index || frame.at>frames[index-1].at));
  return {file:final.file,sha256:final.sha256,frames,stable};
}


async function difference(before,after,headerHeight=0) {
  assert.notEqual(before.file,after.file);
  const data=await Promise.all([before,after].map(async item=>{
    const raw=await readFile(item.file);
    assert.equal(digest(raw),item.sha256);
    return raw.toString("base64");
  }));
  return page.evaluate(async ({images,headerHeight})=>{
    const [a,b]=await Promise.all(images.map(base64=>
      createImageBitmap(new Blob([Uint8Array.from(atob(base64),c=>c.charCodeAt(0))]))));
    if(a.width!==b.width || a.height!==b.height) throw new Error("Mismatched images");
    const {width,height}=a;
    function pixels(image) {
      const canvas=new OffscreenCanvas(width,height).getContext("2d");
      canvas.drawImage(image,0,0);
      image.close();
      return canvas.getImageData(0,0,width,height).data;
    }
    const left=pixels(a),right=pixels(b);
    const points=[];
    let x0=width,y0=height,x1=-1,y1=-1,count=0,inHeader=0;
    for(let i=0;i<left.length;i+=4) {
      if(left[i]===right[i] && left[i+1]===right[i+1] && left[i+2]===right[i+2]) continue;
      const x=i/4%width,y=Math.floor(i/4/width);
      if(y<headerHeight) inHeader++;
      if(points.length<12) points.push({x,y,before:[...left.slice(i,i+3)],after:[...right.slice(i,i+3)]});
      count++;x0=Math.min(x,x0);y0=Math.min(y,y0);x1=Math.max(x,x1);y1=Math.max(y,y1);
    }
    return {width,height,count,headerHeight,inHeader,outside:count-inHeader,points,bounds:count?[x0,y0,x1,y1]:null};
  },{images:data,headerHeight});
}

async function inspectDrags() {
  role="guest";
  stage="Registration touch targets";
  await page.setViewportSize({width:390,height:844});
  for(const method of ["synthesize","dispatch"]) for(const x of [96,6]) for(const distance of [74,400]) {
    await page.goto("about:blank");
    await page.goto(address("/tr/register"));
    await settled();
    const toggle=page.locator("header button[aria-pressed]");
    if(await toggle.getAttribute("aria-pressed")==="true") await toggle.click();
    await toggle.focus();
    await page.keyboard.press("Tab");
    await page.evaluate(x=>{
      const label=el=>el instanceof Element?[el.tagName,el.getAttribute("type"),el.getAttribute("name")]:null;
      const started=performance.now();
      window.drag={target:label(document.elementFromPoint(x,640)),room:document.documentElement.scrollHeight-innerHeight,
        events:[],ended:false};
      for(const type of ["touchstart","touchmove","touchend","scroll","scrollend","keydown"]) {
        window.addEventListener(type,event=>{
          if(type==="scrollend") window.drag.ended=true;
          const point=event.changedTouches?.[0];
          window.drag.events.push({type,elapsed:Math.round(performance.now()-started),y:scrollY,
            path:event.composedPath().map(label).filter(Boolean),point:point &&
              [point.clientX,point.clientY,label(document.elementFromPoint(point.clientX,point.clientY))]});
        },{capture:true,passive:true});
      }
    },x);
    if(method==="dispatch") await dragPage(touch,x,distance);
    else await touch.send("Input.synthesizeScrollGesture",{x,y:640,yDistance:-distance,speed:1800,
      gestureSourceType:"touch",preventFling:true});
    try {await page.waitForFunction(()=>window.drag.ended,undefined,{timeout:2500});}
    catch(error) {if(error.name!=="TimeoutError") throw error;}
    const beforeHome=await page.evaluate(()=>({...window.drag,scroll:scrollY}));
    const final=await returnHome(page);
    const afterHome=await page.evaluate(()=>({...window.drag,scroll:scrollY}));
    await appendFile(join(root,"drag.jsonl"),JSON.stringify({method,x,distance,beforeHome,afterHome,final})+"\n");
    assert.equal(beforeHome.events.filter(e=>e.type==="touchstart").length,1);
    assert.equal(beforeHome.events.filter(e=>e.type==="touchend").length,1);
    // A browser command without a touchmove is a transport observation only.
    if(method==="synthesize" && !beforeHome.events.some(e=>e.type==="touchmove")) continue;
    if(!beforeHome.events.some(e=>e.type==="touchmove") || !beforeHome.ended || beforeHome.scroll<=0)
      problems.push({method,x,distance,reason:"incomplete gesture"});
  }
}

const controls=new Map();
async function inspectPlainResize() {
  // Isolate browser overscroll using only a viewport, a focus target and the measured 15px overflow.
  stage="standalone touch control";
  for(const mode of ["untouched","settled","fling"]) {
    await page.goto("about:blank");
    await page.setViewportSize({width:390,height:844});
    await page.setContent('<!doctype html><style>body{margin:0;height:100vh}@media(max-width:330px){body{height:calc(100vh + 15px)}}</style><button>Theme</button><a href="#top">Back</a>');
    async function focusLink() {
      await page.locator("button").focus();
      await page.keyboard.press("Tab");
    }
    const state=()=>page.evaluate(()=>({
      width:innerWidth,room:document.documentElement.scrollHeight-innerHeight,y:scrollY,
      focus:document.activeElement.tagName,log:window.plain.events
    }));
    await focusLink();
    await page.evaluate(()=>{
      const start=performance.now();
      window.plain={events:[]};
      for(const event of ["resize","touchstart","touchmove","touchend","scroll","scrollend","keydown"]) {
        window.addEventListener(event,input=>window.plain.events.push({
          point:input.changedTouches?.[0]?.clientY,event,elapsed:Math.round(performance.now()-start),y:scrollY,width:innerWidth
        }),{capture:true,passive:true});
      }
    });
    const initial=await state();
    if(mode!=="untouched") await dragPage(touch);
    await page.keyboard.press("Home");
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    await focusLink();
    const samples=mode==="settled"?await steadyFrames(page):[];
    const before=await state();
    await page.setViewportSize({width:320,height:844});
    const first=await state();
    const finalImages=await steadyFrames(page);
    const stopped=await state();
    let timeout=false;
    if(stopped.y>0) {
      try {await page.waitForFunction(()=>window.plain.events.some(row=>row.event==="scrollend"),undefined,{timeout:2500});}
      catch(error) {if(error.name!=="TimeoutError") throw error;timeout=true;}
    }
    const prior=await state();
    await page.keyboard.press("Home");
    await page.waitForFunction(()=>scrollY===0);
    if(prior.y>0) await page.waitForFunction(()=>window.plain.events.some(e=>e.event==="scrollend" && !e.y));
    const after=await state();
    await appendFile(join(root,"control.jsonl"),JSON.stringify({mode,initial,samples,before,first,finalImages,stopped,timeout,prior,after})+"\n");
    assert.equal(before.room,0);
    assert.equal(prior.room,15);
    assert.equal(before.focus,"A");
    assert.equal(before.log.some(row=>row.event==="touchmove"),mode!=="untouched");
    assert.equal(after.y,0);
    controls.set(mode,{initial,before,first,prior,timeout,after});
  }
}

function focusMatches(a,b) {
  return JSON.stringify(a)===JSON.stringify(b);
}

async function probeRaster(stem,reference,height) {
  const {left,top}=reference.frames.at(-1).focus.ring;
  const source=(await readFile(reference.file)).toString("base64");
  const faults=[["header",10,height-1],["link",left+1,top+1],["background",2,top+1]];
  for(const [fault,x,y] of faults) {
    const data=await page.evaluate(async ({source,x,y})=>{
      const frame=await createImageBitmap(new Blob([Uint8Array.from(atob(source),c=>c.charCodeAt(0))]));
      const canvas=document.createElement("canvas");
      canvas.width=frame.width;
      canvas.height=frame.height;
      const ctx=canvas.getContext("2d");
      ctx.drawImage(frame,0,0);
      frame.close();
      const pixel=ctx.getImageData(x,y,1,1);
      pixel.data[0]^=1;
      ctx.putImageData(pixel,x,y);
      return canvas.toDataURL("image/png").split(",")[1];
    },{source,x:Math.floor(x),y:Math.floor(y)});
    const bytes=Buffer.from(data,"base64");
    const probe={file:join(viewports,stem+"-probe-"+fault+".png"),sha256:digest(bytes)};
    await writeFile(probe.file,bytes);
    const result=await difference(reference,probe,height);
    await appendFile(join(root,"raster-probes.jsonl"),JSON.stringify({stem,fault,reference:reference.file,sha256:reference.sha256,probe,result})+"\n");
    assert.equal(result.count,1);
    assert.equal(result.inHeader,Number(fault==="header"));
    assert.equal(result.outside,Number(fault!=="header"));
  }
}

async function readFrame(data,bounds) {
  return page.evaluate(async ({data,bounds})=>{
    const bitmap=await createImageBitmap(new Blob([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],{type:"image/jpeg"}));
    const {width,height}=bitmap;
    const raster=new OffscreenCanvas(width,height).getContext("2d");
    raster.drawImage(bitmap,0,0);
    bitmap.close();
    const crest=document.querySelector("header a svg");
    const rect=crest.getBoundingClientRect();
    const shade=color=>color.match(/[\d.]+/g).slice(0,3).reduce((sum,c)=>sum+Number(c),0)/3;
    const paper=shade(getComputedStyle(document.querySelector("header")).backgroundColor);
    const ink=shade(getComputedStyle(crest).color);
    const read=position=>{
      if(!position || position.width!==width) return null;
      const paths=[...crest.querySelectorAll("path")];
      const present=paths.filter(path=>[.1,.5,.9].every(part=>{
        const point=path.getPointAtLength(path.getTotalLength()*part).matrixTransform(path.getScreenCTM());
        const x=Math.floor(point.x-rect.left+position.crest.left),y=Math.floor(point.y-rect.top+position.crest.top);
        const rgba=raster.getImageData(x-1,y,3,1).data;
        for(let i=0;i<rgba.length;i+=4)
          if(rgba[i+3]===255 && ((rgba[i]+rgba[i+1]+rgba[i+2])/3-paper)/(ink-paper)>.38) return true;
        return false;
      })).length;
      return {present,expected:paths.length};
    };
    return {width,height,previous:read(bounds.prev),next:read(bounds.next)};
  },{data,bounds});
}


const samplesForControl=new Map();
let finishTrace;

async function beginTrace(stem,source) {
  assert.equal(finishTrace,undefined);
  const folder=join(root,"timeline",stem);
  await mkdir(folder,{recursive:true});
  const frames=[];
  const receive=({data,sessionId,metadata})=>{
    frames.push({data,metadata});
    void touch.send("Page.screencastFrameAck",{sessionId});
  };
  await page.evaluate(()=>{
    const events=[],controller=new AbortController();
    let id;
    function sample(name,event) {
      const rect=document.querySelector("header a svg").getBoundingClientRect();
      const point=event?.changedTouches?.[0];
      events.push({name,at:performance.timeOrigin+performance.now(),
        eventAt:event && performance.timeOrigin+event.timeStamp,width:innerWidth,height:innerHeight,
        client:document.documentElement.clientHeight,room:document.documentElement.scrollHeight-innerHeight,
        x:point?.clientX,y:point?.clientY,scroll:scrollY,offset:visualViewport.offsetTop,view:visualViewport.pageTop,
        focus:document.activeElement.tagName,header:document.querySelector("header").getBoundingClientRect().top,
        crest:{left:rect.left,top:rect.top,width:rect.width,height:rect.height}});
    }
    function next() {sample("raf");id=requestAnimationFrame(next);}
    for(const name of ["resize","touchstart","touchmove","touchend","scroll","scrollend","keydown"])
      window.addEventListener(name,event=>sample(name,event),{capture:true,passive:true,signal:controller.signal});
    window.traceSample=sample;
    window.endTrace=()=>{
      cancelAnimationFrame(id);
      controller.abort();
      sample("finish");
      return {timeOrigin:performance.timeOrigin,events};
    };
    next();
  });
  touch.on("Page.screencastFrame",receive);
  await touch.send("Page.startScreencast",{format:"jpeg",quality:90,everyNthFrame:1});
  finishTrace=async()=>{
    try {
      await touch.send("Page.stopScreencast");
      const trace=await page.evaluate(()=>{
        const result=window.endTrace();
        delete window.endTrace;
        delete window.traceSample;
        return result;
      });
      const images=[];
      if(!source) {
        assert.ok(stem.startsWith("bare-"));
        const html=await page.content();
        source={url:page.url(),sha256:digest(html),file:join(folder,"standalone.html")};
        await writeFile(source.file,html);
      }
      for(const [index,{data,metadata}] of frames.entries()) {
        const file=join(folder,index+".jpg");
        const bytes=Buffer.from(data,"base64");
        await writeFile(file,bytes);
        const at=metadata.timestamp*1000;
        const prev=trace.events.findLast(row=>row.at<=at),next=trace.events.find(row=>row.at>=at);
        const pixels=await readFrame(data,{prev,next});
        images.push({file,metadata,at,sha256:digest(bytes),pixels,prev,next,
          sincePrev:prev && at-prev.at,untilNext:next && next.at-at});
      }
      const start=trace.events.find(row=>row.name==="resize-start")?.at;
      const first=images.findIndex(row=>row.pixels.width===320 && row.at>=start);
      const detected=images[first]?.pixels;
      const observed=!!detected && [detected.previous,detected.next].some(p=>p?.expected===9);
      const unit="Unix epoch milliseconds, CDP timestamp * 1000 and document timeOrigin + performance.now()";
      await appendFile(join(root,"timeline.jsonl"),JSON.stringify({stem,source,unit,first,observed,...trace,images})+"\n");
      if(!observed || !images[first].prev || !images[first].next) problems.push({stem,reason:"no bracketed 320px frame"});
      assert.ok(images.length && trace.events.some(e=>e.name==="touchmove"));
      assert.ok(images.some(row=>row.at>=trace.events[0].at && row.at<=trace.events.at(-1).at));
    } finally {
      touch.off("Page.screencastFrame",receive);
      finishTrace=undefined;
    }
  };
  const start=performance.now();
  while(!frames.length && performance.now()-start<pageTimeout)
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(done)));
  assert.ok(frames.length);
}

async function traceStep(name) {
  if(finishTrace) await page.evaluate(label=>window.traceSample(label),name);
}


async function inspectPlainHeader() {
  assert.equal(samplesForControl.size,2);
  for(const [theme,example] of samplesForControl) for(const mode of ["settled","fling"]) for(const room of [0,15]) {
    await inspectPlainCase(theme,example,mode,room,"bare-"+theme+"-"+mode+"-"+room);
  }
}

async function inspectPlainCase(theme,example,mode,room,stem,run) {
    stage=stem;
    if(run) await page.evaluate(()=>window.identityMarker=true);
    await page.goto("about:blank");
    if(run) {
      run.entered=await page.evaluate(()=>({width:innerWidth,y:scrollY,url:location.href,history:history.length,
        at:performance.timeOrigin,prior:!!window.identityMarker}));
      assert.equal(run.entered.prior,false);
      assert.notEqual(run.entered.at,run.before.timeOrigin);
      run.direction=run.entered.width===390?"unchanged":"widen";
    }
    await page.setViewportSize({width:390,height:844});
    await page.setContent('<!doctype html><header><a href="#home"></a><button>Theme</button></header><a id="return" href="#catalog">Back</a>');
    await page.evaluate(({example,room})=>{
      const {ring,banner,color,svg,header,crest}=example;
      const style=document.createElement("style");
      style.textContent="html{scrollbar-gutter:stable}body{margin:0;height:100vh;background:"+ring.paper+"}"+
        "@media(max-width:330px){body{height:calc(100vh + "+room+"px)}}"+
        "header{box-sizing:border-box;position:relative;display:flex;align-items:center;justify-content:space-between;"+
        "height:"+header.height+"px;border-bottom:1px solid transparent;padding-inline:4%;background:"+banner+"}"+
        "svg{display:block;color:"+color+";width:"+crest.width+"px;height:"+crest.height+"px}"+
        "#return{display:flex;align-items:center;box-sizing:border-box;margin-inline:4%;color:"+ring.ink+";"+
        "height:"+ring.height+"px;width:"+ring.width+"px;margin-top:"+(ring.top-header.height)+"px}"+
        "#return:focus-visible{outline:"+ring.weight+" "+ring.style+" "+ring.color+";"+
        "outline-offset:"+ring.offset+";border-radius:"+ring.radius+"}";
      document.head.append(style);
      document.querySelector("header a").innerHTML=svg;
    },{example,room});
    if(run) {
      run.current=await page.evaluate(()=>({width:innerWidth,room:document.documentElement.scrollHeight-innerHeight,
        origin:performance.timeOrigin,top:scrollY,history:history.length,focus:document.activeElement.tagName}));
      assert.equal(run.current.width,390);
      assert.equal(run.current.room,0);
      assert.equal(run.current.top,0);
    }
    const focus=async()=>{
      await page.locator("header button").focus();
      await page.keyboard.press("Tab");
    };
    await focus();
    const before=await focusedRaster(stem,"before");
    const ring=before.frames.at(-1).focus.ring;
    const geometry=["left","top","right","bottom","weight","style","radius","offset","color","paper"]
      .every(key=>ring[key]===example.ring[key]);
    const initial=await captureViewport(page,join(viewports,stem+"-initial-390.jpg"));
    checkTop(initial.first);
    assert.deepEqual(initial.first.crest,example.crest);
    await beginTrace(stem);
    let row;
    try {
      await dragPage(touch);
      await returnHome(page);
      await focus();
      const prior=mode==="settled"?await steadyFrames(page):[];
      let after,exact;
      if(mode==="settled") {
        after=await focusedRaster(stem,"after");
        exact=await difference(before,after,initial.first.header.height);
      }
      await traceStep("resize-start");
      await page.setViewportSize({width:320,height:844});
      await traceStep("capture-start");
      const first=await captureViewport(page,join(viewports,stem+"-initial.jpg"));
      await traceStep("capture-finish");
      const immediate=await snapshot(stem+"-initial",true);
      const samples=await steadyFrames(page);
      const stopped=await captureViewport(page,join(viewports,stem+"-stopped.jpg"));
      const final=await returnHome(page);
      const view=await captureViewport(page,join(viewports,stem+"-returned.jpg"));
      row={stem,mode,theme,room,geometry,initial,before,prior,after,exact,first,immediate,samples,stopped,final,view};
      await appendFile(join(root,"bare-focus.jsonl"),JSON.stringify(row)+"\n");
    } finally {await finishTrace();}
    if(!geometry || !before.stable || (mode==="settled" && (!row.after.stable || row.exact.count!==0)))
      problems.push({stem,reason:"standalone paint mismatch"});
    if(run) {
      run.paint={geometry,before:before.stable,after:row.after.stable,difference:row.exact,
        sameFocus:focusMatches(before.frames.at(-1).focus,row.after.frames.at(-1).focus)};
      if(!run.paint.sameFocus) problems.push({stem,reason:"focus changed during control"});
      checkPair(row.first,row.immediate.top);
      checkTop(row.stopped.first);
    }
    checkTop(row.view.first);
}

async function inspectPaintOrder() {
  role="guest";
  await page.setViewportSize({width:390,height:844});
  const response=await page.goto(address("/account"));
  assert.equal(response.status(),200);
  const reference={url:response.url(),sha256:digest(await response.body())};
  await settled();
  const toggle=page.locator("header button[aria-pressed]");
  for(const theme of ["light","dark"]) {
    if(await toggle.getAttribute("aria-pressed")!==String(theme==="dark")) await toggle.click();
    await toggle.focus();
    await page.keyboard.press("Tab");
    const top=await topOfPage(page);
    const {ring}=await focusState();
    const palette=await page.evaluate(()=>{
      const header=document.querySelector("header"),svg=header.querySelector("a svg");
      return {svg:svg.outerHTML,banner:getComputedStyle(header).backgroundColor,color:getComputedStyle(svg).color};
    });
    samplesForControl.set(theme,{ring,header:top.header,crest:top.crest,...palette});
    const base="ring-"+theme;
    await probeRaster(base,await focusedRaster(base,"control"),top.header.height);
  }
  await ctx.close();
  const contexts=new Set(),cases=new Set();
  for(const [theme,example] of samplesForControl) for(const order of [[0,15],[15,0]]) {
    for(const previous of ["fresh","blank","account"]) {
      const slug=theme+"-"+order.join("-")+"-"+previous;
      stage="fresh profile "+slug;
      const profile=join(process.env.WEB_TEMP,"ring-"+slug);
      await mkdir(profile);
      const firstWidth=previous==="fresh"?390:320;
      const browser=await chromium.launchPersistentContext(profile,{...launch,viewport:{width:firstWidth,height:844}});
      try {
        const first=browser.pages()[0] ?? await browser.newPage();
        first.setDefaultTimeout(pageTimeout);
        first.on("pageerror",error=>errors.push(error.message));
        first.on("dialog",dialog=>dialog.dismiss());
        browser.on("page",popup=>{rejected.push(["popup",popup.url()]);void popup.close();});
        await browser.route("**/*",localResponse);
        page=first;
        touch=await browser.newCDPSession(page);
        assert.ok(!contexts.has(profile));
        contexts.add(profile);
        let priorSource;
        if(previous==="account") {
          const doc=await page.goto(address("/account"));
          assert.equal(doc.status(),200);
          await settled();
          priorSource={url:doc.url(),sha256:digest(await doc.body())};
        } else {
          await page.goto("about:blank");
          priorSource={url:page.url(),sha256:digest(await page.content())};
        }
        const previousState=()=>page.evaluate(()=>({
          url:location.href,timeOrigin:performance.timeOrigin,width:innerWidth,height:innerHeight,
          y:scrollY,max:document.documentElement.scrollHeight-innerHeight,depth:history.length,
          direction:getComputedStyle(document.documentElement).direction,scale:visualViewport.scale,
          type:performance.getEntriesByType("navigation")[0]?.type
        }));
        for(const [position,room] of order.entries()) {
          const before=await previousState();
          assert.equal(before.width,position?320:firstWidth);
          const stem="bare-"+slug+"-"+position;
          const run={reference,priorSource,profile,slug,before,position,order,previous,theme,room,stem};
          await inspectPlainCase(theme,example,"settled",room,stem,run);
          run.end=await previousState();
          assert.equal(run.end.width,320);
          assert.equal(run.end.max,room);
          assert.equal(run.end.y,0);
          assert.equal(run.end.timeOrigin,run.current.origin);
          assert.equal(run.entered.width,before.width);
          await appendFile(join(root,"order.jsonl"),JSON.stringify(run)+"\n");
          assert.ok(!cases.has(stem));
          cases.add(stem);
          priorSource={url:page.url(),sha256:digest(await page.content())};
        }
      } finally {
        try {
          if(finishTrace) await finishTrace();
        } finally {
          await browser.close();
          await appendFile(join(root,"profiles.jsonl"),JSON.stringify({slug,profile,closed:true})+"\n");
        }
      }
    }
  }
  assert.equal(contexts.size,12);
  assert.equal(cases.size,24);
}

async function inspectMomentum() {
  for (const path of ["/account","/tr/login","/tr/collection","/tr/register","/tr"]) {
    role=visitor(path);
    const modes=["/tr","/tr/register"].includes(path) ? ["fling"] : ["untouched","settled","fling"];
    for (const theme of ["light","dark"]) for(const mode of modes) {
      const stem=mode+"-"+path.slice(1).replace("/","-")+"-"+theme;
      stage=stem;
      await page.goto("about:blank");
      await page.setViewportSize({width:390,height:844});
      const response=await page.goto(address(path));
      await settled();
      const toggle=page.locator("header button[aria-pressed]");
      if(await toggle.getAttribute("aria-pressed")!==String(theme==="dark")) await toggle.click();
      await toggle.focus();
      await page.keyboard.press("Tab");
      const firstFocus=await focusState();
      const initial=await captureViewport(page,join(viewports,stem+"-390.jpg"));
      checkTop(initial.first);
      const uncompressed=mode==="settled" ? await focusedRaster(stem,"before") : null;
      if(mode==="settled" && path==="/account") {
        await probeRaster(stem,uncompressed,initial.first.header.height);
        const palette=await page.evaluate(()=>{
          const header=document.querySelector("header"),svg=header.querySelector("a svg");
          return {svg:svg.outerHTML,banner:getComputedStyle(header).backgroundColor,color:getComputedStyle(svg).color};
        });
        samplesForControl.set(theme,{ring:uncompressed.frames.at(-1).focus.ring,
          header:initial.first.header,crest:initial.first.crest,...palette});
      }
      const room=await page.evaluate(()=>{
        const start=performance.now();
        window.travel={events:0,max:0,ends:0,touches:0,log:[]};
        for(const name of ["resize","touchstart","touchmove","touchend","scroll","scrollend","keydown"]) {
          window.addEventListener(name,input=>window.travel.log.push({
            point:input.changedTouches?.[0]?.clientY,name,width:innerWidth,y:scrollY,elapsed:Math.round(performance.now()-start)
          }),{capture:true,passive:true});
        }
        document.addEventListener("scroll",()=>{
          window.travel.events++;
          window.travel.max=Math.max(window.travel.max,scrollY);
        });
        document.addEventListener("scrollend",()=>window.travel.ends++);
        document.addEventListener("touchend",()=>window.travel.touches++);
        return document.documentElement.scrollHeight-innerHeight;
      });
      if(mode==="fling" && room===0)
        await beginTrace(stem,{url:response.url(),sha256:digest(await response.body())});
      if(mode!=="untouched") {
        await dragPage(touch);
      } else assert.equal(room,0);
      if(room>2) await page.waitForFunction(()=>window.travel.ends>0,undefined,{timeout:2500});
      const afterSwipe=await page.evaluate(()=>({...window.travel,y:scrollY}));
      if(room>2) assert.ok(afterSwipe.max>0);
      if(path==="/tr") assert.ok(afterSwipe.max>400,"inertial travel beyond finger distance");
      const returned=await returnHome(page);
      await toggle.focus();
      await page.keyboard.press("Tab");
      // At zero scroll range no scrollend event can prove that overscroll has finished.
      // Wait for the focused reference at 390px to reappear before resizing in the settled control.
      const prior=mode==="settled" ? await steadyFrames(page) : [];
      let comparison;
      if(mode==="settled") {
        const resting=await captureViewport(page,join(viewports,stem+"-390-resting.jpg"));
        const focus=await focusState();
        const diff=await difference(initial,resting,initial.first.header.height);
        const original=await focusedRaster(stem,"after");
        const exact=await difference(uncompressed,original,initial.first.header.height);
        comparison={resting,focus,diff,uncompressed,original,exact};
        checkTop(resting.first);
      }
      const beforeResize=await topOfPage(page);
      await traceStep("resize-start");
      await page.setViewportSize({width:320,height:844});
      const resized=await topOfPage(page);
      await traceStep("capture-start");
      const first=await captureViewport(page,join(viewports,stem+"-initial.jpg"));
      await traceStep("capture-finish");
      const immediate=await snapshot(stem+"-initial",true);
      // Preserve transient frames. Determine motion end from identical images, independently of logo checks.
      const samples=await steadyFrames(page);
      const stopped=await captureViewport(page,join(viewports,stem+"-stopped.jpg"));
      const space=await page.evaluate(()=>document.documentElement.scrollHeight-innerHeight);
      const atRest=await page.evaluate(()=>({...window.travel}));
      let timeout=false;
      if(stopped.first.scroll>0 && !atRest.ends) {
        try {
          await page.waitForFunction(()=>window.travel.ends>0,undefined,{timeout:2500});
        } catch(error) {
          if(error.name!=="TimeoutError") throw error;
          timeout=true;
        }
      }
      const travel=await page.evaluate(()=>({...window.travel}));
      const final=await returnHome(page);
      const view=await captureViewport(page,join(viewports,stem+"-returned.jpg"));
      const full=await snapshot(stem+"-returned",true);
      const afterHome=await page.evaluate(()=>({...window.travel}));
      if(finishTrace) await finishTrace();
      // Keep native resize during overscroll distinct from a stationary resize.
      const control=controls.get(mode);
      const matchesNative=mode==="fling" && room===0 && space>0 &&
        control?.before.room===room && control.prior.room===space && control.prior.y===space &&
        control.before.log.some(e=>e.event==="touchmove") && afterSwipe.log.some(e=>e.name==="touchmove") &&
        control.timeout && control.after.y===0 && control.after.log.some(e=>e.event==="scrollend") &&
        afterSwipe.y===0 && beforeResize.scroll===0 && stopped.first.scroll===space &&
        travel.max===space && travel.ends===0 && timeout && afterHome.ends>0 && final.scroll===0;
      const row={path,theme,mode,room,initial,matchesNative,firstFocus,afterSwipe,returned,prior,comparison,beforeResize,resized,space,first,immediate,samples,stopped,atRest,timeout,travel,final,afterHome,view,full};
      await appendFile(join(root,"momentum.jsonl"),JSON.stringify(row)+"\n");
      assert.equal(travel.touches,mode==="untouched"?0:1);
      assert.equal(travel.log.some(row=>row.name==="touchmove"),mode!=="untouched");
      if(mode==="settled" && !(prior.length>=3 && prior.slice(-3).every(value=>value===comparison.resting.sha256) && comparison.exact.count===0 &&
        comparison.uncompressed.stable && comparison.original.stable && focusMatches(firstFocus,comparison.focus) &&
        focusMatches(comparison.uncompressed.frames.at(-1).focus,comparison.original.frames.at(-1).focus)))
        problems.push({stem,reason:"390px reference did not return",diff:comparison.diff,exact:comparison.exact});
      if(mode!=="fling") {
        try { checkPair(first,immediate.top);checkTop(stopped.first); }
        catch { problems.push({stem,reason:"static resize moved the header"}); }
      }
      assert.equal(resized.focus,initial.first.focus);
      assert.ok(stopped.first.scroll<=space);
      assert.ok(samples.length>=3 && new Set(samples.slice(-3)).size===1,"motion did not settle");
      if(stopped.first.scroll===0) checkTop(stopped.first);
      else if(!matchesNative && (timeout || travel.max<stopped.first.scroll || !travel.ends))
        problems.push({stem,scroll:stopped.first.scroll,travel,timeout});
      checkPair(view,full.top);
    }
  }
}

async function matrix() {
  const paths=process.env.WEB_HEADERS ? ["/account","/tr/login","/en/login","/tr/register","/tr/collection","/en/register"] :
    process.env.WEB_SMOKE ? ["/tr","/en/register","/en/research","/tr/collection","/en/products/one","/tr/compare"] : doors;
  for (const path of paths) {
    stage=path;
    role = visitor(path);
    await page.setViewportSize({width:1440,height:900});
    const count=identities.length;
    const response=await page.goto(address(path));
    assert.equal(response.status(),200,path);
    await settled();
    await memberState(path,count);
    const initial=await topOfPage(page);
    checkTop(initial);
    if (!records.length) await contrastProbe();
    for (const theme of ["light","dark"]) {
      const toggle=page.locator("header button[aria-pressed]");
      if (await toggle.getAttribute("aria-pressed")!==String(theme==="dark")) await toggle.click();
      await page.waitForFunction(t=>document.documentElement.dataset.theme===t,theme);
      await page.evaluate(async()=>{await Promise.all(document.getAnimations().filter(a=>a.effect.getTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{})));});
      for (const width of widths) {
        stage=path+"/"+theme+"/"+width;
        await page.setViewportSize({width,height:width<500?844:900});
        const resized=await topOfPage(page);
        await appendFile(join(root,"resized.jsonl"),JSON.stringify({stage,resized})+"\n");
        await settled();

        const start=path.endsWith("/catalog")?await paintedMetrics():await page.evaluate(report);
        if (path.endsWith("/catalog")) {
          assert.ok(start.layered.length>0);
          assert.equal(start.surface,start.flat);
        }
        assert.equal(start.bodyMargin,"0px");
        if (path.endsWith("/compare") || path.includes("/products/")) {
          await page.getByRole("link",{name:path.startsWith("/tr/")?"Derin araştırma önizlemesi":"Deep research preview",exact:true}).waitFor();
        }
        if (path.endsWith("/premium")) {
          const order=await page.locator("h2").allTextContents();
          assert.equal(order[0],path.startsWith("/tr/")?"Üyeliğim":"Membership");
        }
        if (path.endsWith("/compare")) {
          // The two previews stand side by side down to a 390 pixel phone. At 320 pixels their words are wider than the page and wrap.
          const previews=await Promise.all((path.startsWith("/tr/")?["Derin araştırma önizlemesi","Asistan önizlemesi"]:["Deep research preview","Assistant preview"]).map(name=>
            page.getByRole("link",{name,exact:true}).evaluate(link=>Math.round(link.getBoundingClientRect().top))));
          if (width>=390) assert.equal(previews[0],previews[1],stage);
          const fit=await page.locator("article dl dt:first-child").evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().top));
          assert.equal(fit.length,2);
          const empty=await page.locator("article [data-artwork=empty]").evaluateAll(items=>items.map(item=>item.getBoundingClientRect().height));
          assert.ok(empty.length===2 && empty.every(height=>height>0 && height<=48));
          assert.ok(fit.every(y=>y>0 && y<(width<500?844:900)) && Math.abs(fit[0]-fit[1])<2);
        }
        const stem=(path.slice(1).replaceAll("/","-")||"home")+"-"+theme+"-"+width;
        const paint=await captureViewport(page,join(viewports,stem+".jpg"));
        const shot=await snapshot(stem,true);
        if (width===1440 && theme==="light") await alternatives(path,stem,shot);
        if(path.endsWith("/catalog")) {
          await checkFilters(stem,theme,path.startsWith("/tr/"));
          validateFilters(lifecycle.slice(-1));
        }
        let movement;
        try {
          movement=await checkScroll(page,touch,width);
        } catch(error) {
          if(!process.env.WEB_HEADERS) throw error;
          const failure={...error.gesture,failed:true};
          problems.push({stem,failure,reason:error.message});
          movement={...failure,returned:await returnHome(page)};
        }
        const {scroll}=movement;
        await toggle.focus();
        await page.keyboard.press("Tab");
        const focus=await measureFocus(page);
        const row={path,theme,width,role,initial,resized,paint,input:width<500?"touch":"wheel",...shot,metrics:start,scroll,movement,focus};
        try {checkPair(paint,shot.top);} catch {problems.push({stem,paint,top:shot.top});}
        if (start.headings!==1 || start.overflow>0 || start.contrast.length || !focus.visible || !focus.target || !focus.shown ||
            start.height>(width<500?844:900)+2 && !scroll && !movement.failed) problems.push(row);
        records.push(row);
        await appendFile(join(root,"matrix.jsonl"),JSON.stringify(row)+"\n");
      }
    }
    console.log("route",path,records.length,problems.length,errors.length,rejected.length);
  }
  assert.equal(lifecycle.length,paths.filter(p=>p.endsWith("/catalog")).length*widths.length*2);
  const expected=paths.flatMap(path=>widths.flatMap(width=>["light","dark"].map(theme=>[path,theme,width].join("|"))));
  assert.deepEqual(records.map(row=>[row.path,row.metrics.theme,row.metrics.width].join("|")).sort(),expected.sort());
  assert.equal(new Set(records.map(row=>row.file)).size,expected.length);
  for (const row of records) assert.equal(row.role,/\/(login|register)$/.test(row.path)||row.path==="/account"?"guest":/^\/(tr|en)\/(?!catalog|products|compare)/.test(row.path)?"premium":"public");
}

async function checkFilters(key,theme,tr) {
  const button=name=>page.getByRole("button",{name,exact:true});
  const layout=()=>page.evaluate(()=>{
    const main=document.querySelector("main>div"), root=document.documentElement, title=document.querySelector("h1");
    return {body:getComputedStyle(document.body).margin,overflow:getComputedStyle(root).overflow,
      surface:getComputedStyle(document.body).backgroundColor, background:getComputedStyle(main).backgroundColor,
      frame:main.className, left:main.getBoundingClientRect().left,title:title.getBoundingClientRect().left,
      dialog:!!document.querySelector("dialog[open]"),raw:document.body.matches(":has(.site)")};
  });
  const toggle=page.locator("header button[aria-pressed]");
  if(await toggle.getAttribute("aria-pressed")!==String(theme==="dark")) await toggle.click();
  await page.waitForFunction(t=>document.documentElement.dataset.theme===t,theme);
  await page.evaluate(async()=>{
    scrollTo(0,0);
    await Promise.all(document.getAnimations().filter(a=>a.effect.getTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{})));
  });
  const before=await layout();
  const open=button(tr?"Filtreler":"Filters");
  await toggle.focus();
  await page.keyboard.press("Tab");
  const search=await button(tr?"Ara":"Search").evaluate(el=>{
    const rect=el.getBoundingClientRect(), mark=el.querySelector("svg").getBoundingClientRect();
    const css=getComputedStyle(el);
    const action=(x)=>el.contains(document.elementFromPoint(x,rect.top+rect.height/2));
    const edges=action(rect.left+1) && action(rect.right-1);
    const inputHit=el.nextElementSibling===document.elementFromPoint(el.nextElementSibling.getBoundingClientRect().left+2,rect.top+rect.height/2);
    const x=rect.left+rect.width/2, y=rect.top+rect.height/2, press=[[-21.5,0],[21.5,0],[0,-21.5],[0,21.5]].every(([dx,dy])=>el.contains(document.elementFromPoint(x+dx,y+dy)));
    return {edges,inputHit,press,iconOffset:mark.left-document.querySelector("h1").getBoundingClientRect().left,left:rect.left,width:rect.width,height:rect.height,overlap:rect.right-el.nextElementSibling.getBoundingClientRect().left,
      minWidth:css.minWidth,iconLeft:mark.left,iconWidth:mark.width,input:el.nextElementSibling.getBoundingClientRect().left,
      focused:document.activeElement===el,outline:css.outlineWidth,offset:css.outlineOffset,outlineColor:css.outlineColor};
  });
  await snapshot(key+"-focus");
  if(theme==="light") await open.click();
  else await open.press("Enter");
  await page.locator("dialog[open]").waitFor();
  const locked=await layout();
  assert.ok(await page.locator("dialog[open]").evaluate(el=>el.contains(document.activeElement)));
  await snapshot(key+"-dialog");
  const prior=await page.evaluate(()=>scrollY);
  await page.mouse.move(3,3);
  await page.mouse.wheel(0,520);
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  const delta=await page.evaluate(()=>scrollY)-prior;
  if(theme==="light") await page.keyboard.press("Escape");
  else await button(tr?"Kapat":"Close").tap();
  await page.locator("dialog[open]").waitFor({state:"hidden"});
  const focused=await open.evaluate(el=>document.activeElement===el);
  const after=await layout();
  const released=await page.evaluate(()=>scrollY);
  await page.mouse.wheel(0,520);
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  const resumed=await page.evaluate(()=>scrollY)-released;
  lifecycle.push({key,theme,before,locked,after,delta,resumed,focused,search});
  assert.deepEqual(after,before);
  assert.equal(locked.dialog,true);
  assert.notEqual(before.overflow,"hidden");
  await page.evaluate(()=>scrollTo(0,0));
}
function validateFilters(list) {
  assert.deepEqual(list.flatMap(({theme,before,locked,delta,resumed,focused,search})=>[
    [before.body==="0px" && before.left===0,"margin"],
    [before.surface===before.background,"surface"],
    [locked.overflow==="hidden" && delta===0,"scroll lock"],
    [resumed>0 && focused,"release"],
    [search.edges && search.inputHit && search.iconWidth===20 && Math.abs(search.iconOffset-14)<.02 && search.press && search.overlap<=0 && search.left>=0 && search.focused &&
      parseFloat(search.outline)>=2 && search.left>=parseFloat(search.offset)+parseFloat(search.outline),"search hit area"]
  ].filter(([ok])=>!ok).map(([,name])=>theme+" "+name)),[],"catalog viewport and dialog");
}

async function behavior() {
  stage="invalid session";
  role="bad";
  await page.goto(address("/en/account"));
  await page.getByText("Account unavailable",{exact:true}).waitFor();
  await page.getByRole("button",{name:"Refresh",exact:true}).waitFor();
  assert.equal(await page.getByText("Signed in",{exact:true}).count(),0);
  await snapshot("invalid-scope");
  for (const plan of ["guest","free","premium"]) for (const route of ["research","assistant"]) {
    stage=role=plan;
    const count=identities.length;
    await page.goto(address("/en/"+route));
    await settled();
    await memberState("/en/"+route,count);
    if (plan==="free") await page.getByText("View membership",{exact:true}).waitFor();
    if (plan==="premium") await page.getByText("Previous reports",{exact:true}).waitFor();
    if (route==="research" && plan!=="guest") {
      // Flip only the effective permission, keeping the identity and plan label unchanged.
      const link=page.getByRole("link",{name:plan==="premium"?"Previous reports":"View membership",exact:true});
      const label=await link.textContent();
      const el=await link.elementHandle();
      try {
        await el.evaluate((a,value)=>{a.textContent=value;},plan==="premium"?"View membership":"Previous reports");
        await assert.rejects(checkAccount(page,"/en/research",role),/membership gate/);
        console.log("rejected mismatched archive access",plan);
      } finally {
        await el.evaluate((a,value)=>{a.textContent=value;},label);
        await el.dispose();
      }
      await checkAccount(page,"/en/research",role);
    }
    await pausePreview();
    await page.evaluate(()=>location.hash="market=DE&shipTo=FR&currency=EUR&id=one&id=two");
    await page.locator("[data-preview]").getByText(/EUR/).waitFor();
    await page.evaluate(()=>location.hash+="&id=..");
    await page.getByRole("alert").waitFor();
    await pausePreview();
  }
  stage="selected model access";
  const releaseName=hold("products/one"), releaseOther=hold("products/two");
  const preview=page.locator("[data-preview]");
  const waves=preview.locator("[role=status] canvas");
  try {
    const both=["one","two"].map(id=>page.waitForRequest(req=>req.method()==="GET" &&
      new URL(req.url()).pathname==="/api/v1/products/"+id));
    await page.goto(address("/en/research"));
    await Promise.all(both);
    await waves.nth(1).waitFor();
    assert.equal(gates.get("products/one").observed,1);
    assert.equal(gates.get("products/two").observed,1);
    assert.equal(await waves.count(),2);
    assert.equal(await preview.locator("[data-model]").count(),0);
    await snapshot("models-loading");
    releaseOther();
    await preview.locator("[data-model=two]").filter({hasText:/^Studio Monitor 02$/}).waitFor();
    await waves.waitFor();
    assert.equal(await waves.count(),1);
    assert.equal(await preview.locator("[data-model=one]").count(),0);
    await snapshot("model-loading");
  } finally {releaseOther();releaseName();}
  await page.getByText("Studio Reference 01",{exact:true}).waitFor();
  const names=()=>preview.locator("[data-model]").evaluateAll(items=>items.map(el=>[el.dataset.model,el.textContent]));
  assert.deepEqual(await names(),[["one","Studio Reference 01"],["two","Studio Monitor 02"]]);
  assert.equal(await waves.count(),0);
  await snapshot("models-ready");
  console.log("model order one,two restored after response two,one");
  fault="products/one";
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent("pagehide",{persisted:true})));
  await page.getByText("Studio Reference 01",{exact:true}).waitFor({state:"detached"});
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true})));
  await page.getByText("one Could not be read",{exact:true}).waitFor();
  assert.equal(await page.getByText("Studio Reference 01",{exact:true}).count(),0);
  await preview.locator("[data-model=two]").waitFor();
  assert.deepEqual(await names(),[["one","one Could not be read"],["two","Studio Monitor 02"]]);
  assert.equal(await waves.count(),0);
  await snapshot("model-withdrawn");
  fault="";
  stage="google return";
  role="guest";
  for(const lang of ["tr","en"]) {
    await page.goto(origin+"/"+lang+"/register?verify=google");
    const action=page.locator("form[action='/auth/google']");
    await action.locator("button:enabled").waitFor();
    await action.locator("button").click();
    await page.waitForURL("**/"+lang+"/login*");
    await page.locator("form[action='/auth/google'] button:enabled").waitFor();
    assert.equal(await action.locator("[name=registerLanguage]").count(),0);
    assert.deepEqual(registrations.at(-1),[lang,"true","false","fixture-"+lang]);
    await snapshot("google-"+lang);
  }
  stage="registration";
  role="guest";
  await page.goto(address("/en/register"));
  await settled();
  const button = name=>page.getByRole("button",{name,exact:true});
  assert.equal(await page.locator('form[action="/auth/google"] [name=registerLanguage]').inputValue(),"en");
  const pass = "Studio test only 17";
  for (const [field,value] of Object.entries({username:"studio",email:"test@example.invalid",password:pass,confirmation:pass+" "}))
    await page.locator("[name="+field+"]").fill(value);
  await button("Continue").click();
  await page.getByText("Passwords do not match.").waitFor();
  assert.equal(submitted,0);
  assert.equal(await page.evaluate(()=>document.activeElement.getAttribute("aria-describedby")),"access-error");
  await snapshot("password-mismatch");
  await page.locator("[name=confirmation]").fill(pass);
  await button("Continue").click();
  await page.locator("[name=code]").waitFor();
  assert.equal(submitted,1);
  await snapshot("email-code");
  await page.reload();
  await page.locator("[name=code]").fill("00000000");
  await button("Continue").click();
  await page.waitForURL("**/en/login#*");
  await page.getByLabel("Email or username").fill("studio");
  await page.getByLabel("Password",{exact:true}).fill(pass);
  const keep=page.getByLabel("Remember me for 30 days");
  const option=page.locator("form[action='/auth/google'] [name=remember]");
  for(const value of [false,true,false,true]) {
    await keep.setChecked(value);
    assert.equal(await option.inputValue(),String(value));
  }
  await button("Continue").click();
  await page.getByLabel("Authenticator or recovery code").waitFor();
  await page.reload();
  await page.getByLabel("Authenticator or recovery code").waitFor();
  await snapshot("factor");
  stage="navigation";
  await page.goto(origin+"/en");
  // The router records its first history entry as a navigation too. Stop the first one that leaves the document.
  await page.evaluate(()=>navigation.addEventListener("navigate",function stop(event) {
    if (event.destination.sameDocument) return;
    navigation.removeEventListener("navigate",stop);
    event.preventDefault();
  }));
  await button("Open catalog").click();
  await settled();
  assert.equal(page.url(),origin+"/en");
  await button("Open catalog").click();
  await page.waitForURL("**/en/catalog?*");
  await page.goBack();
  await page.getByLabel("Search models").fill("Studio");
  await button("Open catalog").click();
  await page.waitForURL("**/en/catalog?*");
  assert.equal(new URL(page.url()).searchParams.get("q"),"Studio");
  await settled();
  stage="catalog viewport and dialog";
  for(const theme of ["light","dark"]) {
    await page.setViewportSize({width:theme==="light"?1280:320,height:720});
    await checkFilters("catalog-"+theme,theme,false);
  }
  validateFilters(lifecycle.slice(-2));
  stage="invalid comparison";
  await page.goto(origin+"/en/compare?"+publicQuery(homeMarket("en"))+"&id=one");
  await page.getByText("Choose two to five different models to compare.",{exact:true}).waitFor();
  await snapshot("invalid-choice");
  for (const [route,key] of [["/tr/catalog","products"],["/tr/products/one","products/one"],["/en/compare","comparisons"],["/en/collection","me"]]) {
    stage="loading "+route;
    for (const motion of ["reduce","no-preference"]) {
      await page.emulateMedia({reducedMotion:motion});
      const release=hold(key);
      try {
        await page.goto(address(route));
        const canvas=page.locator("[role=status] canvas").first();
        await canvas.waitFor();
        const frame=()=>canvas.evaluate(el=>el.toDataURL());
        await canvas.evaluate(el=>window.testCanvas=el);
        const first=await frame();
        await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
        assert.equal(first===await frame(),motion==="reduce");
        await snapshot(route.replaceAll("/","-")+"-"+motion);
      } finally {release();}
      await settled();
      assert.ok(await page.evaluate(()=>!window.testCanvas.isConnected));
      const resume=hold(key);
      try {
        await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent("pagehide",{persisted:true})));
        await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true})));
        await page.locator("[role=status] canvas").first().waitFor();
      } finally {resume();}
      await settled();
    }
    fault=key;
    await page.goto(address(route));
    await page.locator("[role=alert],output").first().waitFor();
    if (route.endsWith("compare")) await page.getByText("Comparison unavailable. Try again.",{exact:true}).waitFor();
    await snapshot("error"+route.replaceAll("/","-"));
    fault="";
  }
  stage="visible model expiry";
  role="guest";
  const clock=Date.parse(stamp);
  await page.clock.install({time:clock-2000});
  await page.clock.pauseAt(clock);
  try {
    await page.goto(address("/en/research"));
    const title=page.getByText("Studio Reference 01",{exact:true});
    await title.waitFor();
    const release=hold("products/one");
    try {
      const lifetime=Date.parse(until)-clock;
      await page.clock.fastForward(lifetime-1);
      assert.ok(await title.isVisible());
      await page.clock.fastForward(1);
      await title.waitFor({state:"detached"});
      await page.locator("[data-preview] [role=status] canvas").first().waitFor();
      assert.equal(await page.evaluate(()=>document.hidden),false);
      console.log("model expired with a blocked refresh",lifetime);
    } finally {release();}
    await title.waitFor();
  } finally {await page.clock.resume();}
  stage="stable model selection";
  role="premium";
  const shifts=[];
  const views=[[1280,2],[320,2],[390,5],[768,5],[320,5],[1440,5]];
  // The link below the preview keeps the focus while the model names arrive above it.
  const archive=page.getByRole("link",{name:"Önceki raporlar",exact:true});
  const geometry=point=>archive.evaluate((link,point)=>{
    const box=node=>{
      const {top,left,height,width}=node.getBoundingClientRect();
      return {top,left,height,width};
    };
    const el=document.querySelector("[data-preview]");
    const field=box(el.querySelector("textarea")), send=box(el.querySelector("fieldset button"));
    const target=box(link);
    const spot=point || {x:send.left+send.width/2,y:send.top+send.height/2};
    const hit=document.elementFromPoint(spot.x,spot.y);
    const names=[...el.querySelectorAll("[data-model]")];
    return {field,send,target,spot,scroll:scrollY,width:innerWidth,focused:document.activeElement===link,
      hit:hit?.localName,unsafe:!hit || !!hit.closest("button,a,input,textarea,select,[tabindex]"),
      overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth,
      clipped:names.some(item=>item.scrollWidth>item.clientWidth || item.scrollHeight>item.clientHeight)};
  },point);
  for (const [width,size] of views) {
    await page.goto("about:blank");
    const ids=products.slice(0,size).map(row=>row.variant.id);
    const originals=products.map(({variant})=>variant.model);
    const labels=[
      "Reference Edition Bluetooth Wireless Studio Headphone 2026",
      "PrecisionMonitoringReferenceCircumauralHeadphones2026",
      "Dinleme odası için kablosuz kulak çevreleyen model",
      "Professional closed-back extended listening edition",
      "Open acoustic monitoring system with balanced cable"
    ];
    if (size===5) products.forEach(({variant},i)=>{variant.model=labels[i];});
    await page.setViewportSize({width,height:844});
    const releases=ids.map(id=>hold("products/"+id));
    try {
      const target=origin+"/tr/research#market=TR&shipTo=TR&currency=TRY&id="+ids.join("&id=");
      const doc=await page.goto(target);
      assert.ok(doc?.request().isNavigationRequest() && doc.status()===200);
      console.log("selection route",doc.url(),page.url());
      assert.equal(doc.url(),target.split("#")[0]);
      assert.equal(page.url(),target);
      await archive.waitFor();
      const toggle=page.locator("header button[aria-pressed]");
      if(await toggle.getAttribute("aria-pressed")!==String(width<500)) await toggle.click();
      const deadline=AbortSignal.timeout(pageTimeout);
      await Promise.race([
        Promise.all(ids.map(id=>gates.get("products/"+id).arrival.promise)),
        new Promise((_,reject)=>deadline.addEventListener("abort",()=>reject(deadline.reason),{once:true}))
      ]);
      await waves.nth(size-1).waitFor();
      assert.equal(await waves.count(),size);
      assert.equal(await preview.locator("[data-model]").count(),0);
      const held=ids.map(id=>gates.get("products/"+id).observed);
      console.log("fresh selection document",width,size,doc.status(),held);
      assert.deepEqual(held,ids.map(()=>1));
      await page.evaluate(()=>document.fonts.ready);
      await archive.evaluate(el=>{el.scrollIntoView({block:"center"});el.focus({preventScroll:true});});
      const base=await geometry(null);
      assert.ok(base.focused && !base.unsafe);
      async function record(state) {
        const frame=await geometry(base.spot);
        const delta=Math.max(...["field","send","target"].flatMap(key=>
          ["left","top","height","width"].map(prop=>Math.abs(frame[key][prop]-base[key][prop]))));
        shifts.push({width,size,state,delta,offset:frame.scroll-base.scroll,frame});
        await appendFile(join(root,"selection-layout.jsonl"),JSON.stringify(shifts.at(-1))+"\n");
        if(size===2 || (width===320 && [size,0].includes(state)))
          await snapshot("selection-"+width+"-"+size+"-"+state);
      }
      await record(size);
      for(let i=size-1;i>=0;i--) {
        releases[i]();
        await preview.locator('[data-model="'+ids[i]+'"]').waitFor();
        assert.equal(await waves.count(),i);
        await record(i);
      }
      assert.deepEqual(await names(),products.slice(0,size).map(({variant:v})=>[v.id,v.brand+" "+v.model]));
      fault="products/one";
      await page.clock.fastForward(15100);
      await preview.locator("[data-model=one]").filter({hasText:/^one Okunamadı$/}).waitFor();
      await record("unavailable");
      const remaining=products.slice(1,size).map(({variant:v})=>[v.id,v.brand+" "+v.model]);
      assert.deepEqual(await names(),[["one","one Okunamadı"],...remaining]);
      const frame=shifts.at(-1).frame;
      if(!frame.unsafe) {
        await page.mouse.click(base.spot.x,base.spot.y);
        assert.ok(await archive.isVisible());
      }
    } finally {
      fault="";
      for(const release of releases) release();
      products.forEach(({variant},i)=>{variant.model=originals[i];});
    }
  }
  await writeFile(join(root,"selection-layout.json"),JSON.stringify(shifts,null,2));
  assert.equal(shifts.length,views.reduce((count,[,size])=>count+size+2,0));
  assert.deepEqual(shifts.filter(({frame,delta,offset})=>delta>1 || frame.overflow>0 || frame.clipped || !frame.focused || frame.unsafe ||
    Math.abs(offset)>1)
    .map(row=>[row.width,row.size,row.state,row.delta,row.frame.unsafe]),[],"stable model selection");
  console.log("behavior","registration, confirmation, factor, search, inactive chat, loading and recovery");
}
try {
  if(process.env.WEB_PRODUCT) await inspectProduct();
  else if(process.env.WEB_ORDER) await inspectPaintOrder();
  else if(process.env.WEB_SIGNAL==="theme") await inspectSavedTheme();
  else if(process.env.WEB_SIGNAL) await inspectInitialSignal();
  else if(process.env.WEB_TEXT) await inspectText();
  else if(!process.env.WEB_BEHAVIOR) {
    await mobileHeaders();
    if(process.env.WEB_HEADERS) {
      for(const experiment of [inspectPlainResize,inspectMomentum,inspectDrags,inspectPlainHeader]) {
        try {await experiment();}
        catch(error) {
          console.error(stage,error);
          problems.push({stage,reason:"motion experiment interrupted"});
          if(finishTrace) await finishTrace().catch(e=>console.error("capture closure",e));
          await page.goto("about:blank");
        }
      }
    }
    await matrix();
  }
  if (!process.env.WEB_PRODUCT && !process.env.WEB_ORDER && !process.env.WEB_SMOKE && !process.env.WEB_HEADERS && !process.env.WEB_TEXT && !process.env.WEB_SIGNAL) await behavior();
  assert.deepEqual(paid,[]);
  assert.deepEqual(rejected,[]);
  assert.deepEqual(errors,[]);
  assert.equal(problems.length,0);
} catch(error) {
  await snapshot("failed").catch(()=>{});
  await page.screenshot({path:join(root,"failed-viewport.jpg"),type:"jpeg"}).catch(()=>{});
  console.log("stage",stage,errors.slice(0,3),rejected.slice(0,4),problems.slice(0,1));
  throw error;
} finally {
  for (const gate of gates.values()) gate.resolve();
  gates.clear();
  await writeFile(join(root,"pairs.json"),JSON.stringify(comparisons,null,2));
  await writeFile(join(root,"summary.json"), JSON.stringify({stage,total:records.length,problems,errors,rejected,paid,registrations,lifecycle,interactions},null,2));
  if(!page.isClosed()) await ctx.close();
}
