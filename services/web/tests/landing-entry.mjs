import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, appendFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { markFiles } from "./screen-matrix.mjs";

const digest=b=>createHash("sha256").update(b).digest("hex");
const art=JSON.parse(await readFile(new URL("../app/assets/collection/illustrations.json",import.meta.url),"utf8"));
const cars=art.filter(row=>row.role==="carousel"),covers=art.filter(row=>row.role==="cover");
// The pictures of the logo share the name of a drawing.
const drawing=path=>/^\/assets\/hero-[\w-]{8}\.webp$/.test(path) && !markFiles.has(path);
const label=tr=>tr?"Temsili görsel · Yapay zekâ":"AI illustration";
const enabled="header button[aria-pressed]";
const panel="section[data-running]";
const wheel="[data-cylinder]";
const waitForFrames=()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));

function completeList() {
  assert.equal(art.length,28);
  assert.equal(cars.length,24);
  assert.equal(covers.length,4);
  for(const key of ["key","file","sha256"]) assert.equal(new Set(art.map(a=>a[key])).size,28);
  // One model may appear small in the spiral and large in the guide, from two files. Never twice in one of them.
  for(const group of [cars,covers]) assert.equal(new Set(group.map(a=>a.title)).size,group.length);
  for(const model of art) {
    const large=model.key.startsWith("sky-");
    assert.match(model.key,/^(sky-)?[a-z0-9]+$/);
    assert.equal(new URL(model.reference).protocol,"https:");
    assert.equal(model.file,large?"assets/sky/"+model.key.slice(4)+"/hero.webp":"assets/collection/"+model.key+"/hero.webp");
    assert.equal(model.width,large?1254:model.role==="cover"?704:384);
    assert.match(model.sha256,/^[a-f0-9]{64}$/);
    assert.ok(model.bytes>0);
  }
}

function drawn(node) {
  if(!node.isConnected) throw Error("Pending status removed before painting");
  const canvas=node.querySelector("canvas"),svg=node.querySelector("svg");
  const pixels=canvas.getContext("2d").getImageData(0,0,canvas.width,canvas.height).data;
  const {left,top,right,bottom}=canvas.getBoundingClientRect();
  return right>0 && left<innerWidth && bottom>0 && top<innerHeight &&
    canvas.checkVisibility({visibilityProperty:true,opacityProperty:true}) &&
    !svg.checkVisibility({visibilityProperty:true}) && pixels.some((v,i)=>i%4===3 && v>0);
}

async function wave(scope) {
  const signals=scope.locator('[role="status"] [data-signal]');
  await signals.locator("canvas[data-painted]").waitFor({state:"visible"});
  assert.equal(await signals.count(),1);
  await signals.scrollIntoViewIfNeeded();
  const handle=await signals.elementHandle();
  try {
    await signals.page().waitForFunction(drawn,handle);
  } finally { await handle.dispose(); }
}

async function focus(link) {
  assert.ok(await link.evaluate(el=>{
    const r=el.getBoundingClientRect(),css=getComputedStyle(el);
    return document.activeElement===el && el.matches(":focus-visible") &&
      parseFloat(css.outlineWidth)>=2 && css.outlineStyle!=="none" &&
      el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
  }));
}

async function stopped(page) {
  await page.locator('section[data-running="false"]').waitFor({state:"attached"});
  const angle=()=>page.locator(wheel).evaluate(n=>n.style.getPropertyValue("--turn"));
  const before=await angle();
  await page.evaluate(waitForFrames);
  assert.equal(await angle(),before);
  return before;
}

async function sources(page,tr,failed=new Set()) {
  const list=page.locator(panel+" details");
  const summary=list.locator("summary");
  assert.equal((await summary.innerText()).trim(),label(tr));
  assert.equal(await list.evaluate(e=>e.open),false);
  await page.locator(panel+" button").last().focus();
  await page.keyboard.press("Tab");
  await focus(summary);
  await page.keyboard.press("Enter");
  await page.locator(panel+" details[open]").waitFor();
  const paused=await stopped(page);
  const links=list.getByRole("link");
  assert.equal(await links.count(),cars.length);
  const seen=new Set(),read=[];
  for(let i=0;i<cars.length;i++) {
    await page.keyboard.press("Tab");
    const link=links.nth(i);
    await focus(link);
    const name=(await link.innerText()).trim();
    const match=cars.find(a=>name===a.title+(failed.has(a.key)?(tr?" (görsel yok)":" (unavailable)"):""));
    assert.ok(match && !seen.has(match.key));
    assert.equal(await link.getAttribute("href"),match.reference);
    assert.equal(await link.getAttribute("rel"),"noreferrer");
    seen.add(match.key);
    read.push({key:match.key,title:name,href:await link.getAttribute("href"),role:"summary",index:i});
  }
  for(let i=0;i<cars.length;i++) await page.keyboard.press("Shift+Tab");
  await focus(summary);
  await page.keyboard.press("Enter");
  await page.locator(panel+" details[open]").waitFor({state:"detached"});
  await focus(summary);
  assert.equal(await stopped(page),paused);
  return read;
}

// Keep the first browser transactions so the asset checks never issue a second GET.
function collect(profile,origin) {
  const requests=[],rejected=[];
  profile.on("request",request=>{
    if(request.method()!=="GET" || new URL(request.url()).origin!==origin) rejected.push("request");
    requests.push(request);
  });
  return {requests,rejected};
}

async function proof(figure,model,origin,requests) {
  await figure.scrollIntoViewIfNeeded();
  const img=figure.locator("img");
  await img.waitFor({state:"attached"});
  const [name,w,h,src]=await img.evaluate(async node=>{
    await node.decode();
    return [node.alt,node.naturalWidth,node.naturalHeight,node.currentSrc];
  });
  await figure.page().locator('figure[data-art="'+model.key+'"][data-state="ready"]').waitFor({state:"attached"});
  assert.deepEqual([name,w,h],[model.title,model.width,model.width]);
  const url=new URL(src);
  assert.equal(url.origin,origin);
  assert.equal(src,origin+url.pathname);
  assert.ok(drawing(url.pathname),src);
  const matching=requests.filter(r=>r.url()===src);
  assert.equal(matching.length,1);
  const first=matching[0];
  assert.equal(first.resourceType(),"image");
  assert.equal(first.method(),"GET");
  assert.ok(!first.redirectedFrom() && !first.redirectedTo());
  const reply=await first.response();
  assert.equal(reply.status(),200);
  assert.equal(reply.url(),src);
  const mime=reply.headers()["content-type"];
  assert.match(mime,/^image\/webp(?:;|$)/i);
  const bytes=await reply.body(),sha256=digest(bytes);
  const {startTime,requestStart,responseStart,responseEnd}=first.timing();
  return {key:model.key,role:model.role,name,w,h,src,final:reply.url(),status:reply.status(),mime,sha256,
    bytes:bytes.length,network:{startTime,requestStart,responseStart,responseEnd}};
}

function artIssues(rows) {
  const errors=[];
  const seen=new Set();
  for(const model of art) {
    const matches=rows.filter(r=>r.key===model.key);
    if(matches.length!==1) { errors.push(model.key+".count"); continue; }
    const item=matches[0];
    if(item.sha256!==model.sha256) errors.push(model.key+".body");
    if(item.bytes!==model.bytes) errors.push(model.key+".length");
    if(seen.has(item.src)) errors.push(model.key+".duplicate");
    seen.add(item.src);
  }
  if(rows.some(r=>!art.some(a=>a.key===r.key))) errors.push("unknown");
  return errors;
}

function guardArt(rows) {
  const [first,...others]=rows;
  assert.equal(rows.length,art.length);
  assert.deepEqual(artIssues(rows),[]);
  const missing=artIssues(others);
  const sha256=first.sha256.slice(0,-1)+(first.sha256.endsWith("0")?"1":"0");
  const changed=artIssues([{...first,sha256},...others]);
  assert.deepEqual(missing,[first.key+".count"]);
  assert.deepEqual(changed,[first.key+".body"]);
  assert.deepEqual(artIssues(rows),[]);
  return {missing,changed};
}

// Observe the four story frames before hydration. Resource timing, intersection and scroll share a document clock.
function observeGuide(logo) {
  const events=[],origin=performance.timeOrigin;
  const rect=r=>({x:r.x,y:r.y,width:r.width,height:r.height});
  const observed=new Set(),assigned=new Set();
  function snapshot(node) {
    const r=node.getBoundingClientRect(),s=getComputedStyle(node);
    return {key:node.dataset.art,rect:rect(r),width:innerWidth,height:innerHeight,y:scrollY,
      intersects:r.top<innerHeight && r.bottom>0 && r.right>0 && r.left<innerWidth,
      shown:node.checkVisibility({visibilityProperty:true,opacityProperty:true}),opacity:s.opacity};
  }
  const nodes=()=>[...document.querySelectorAll("#guide figure[data-art]")];
  const observer=new IntersectionObserver(entries=>{
    for(const e of entries) events.push({kind:"intersection",ms:e.time,delivered:performance.now(),
      key:e.target.dataset.art,intersecting:e.isIntersecting,ratio:e.intersectionRatio,
      bounds:rect(e.boundingClientRect),visible:rect(e.intersectionRect),sample:snapshot(e.target)});
  });
  function detect() {
    for(const node of nodes()) {
      if(!observed.has(node)) {
        observed.add(node);
        observer.observe(node);
      }
      const image=node.querySelector("img[src]");
      if(image && !assigned.has(image)) {
        assigned.add(image);
        events.push({kind:"source",key:node.dataset.art,src:image.src,ms:performance.now(),
          sample:snapshot(node),cards:nodes().map(snapshot)});
      }
    }
    if(assigned.size===4) changes.disconnect();
  }
  const changes=new MutationObserver(detect);
  changes.observe(document,{childList:true,subtree:true,attributes:true,attributeFilter:["src"]});
  window.addEventListener("scroll",e=>events.push({kind:"scroll",ms:e.timeStamp,delivered:performance.now(),
    y:scrollY,cards:nodes().map(snapshot)}),{once:true,passive:true});
  window.guideEvidence=()=>({origin,at:performance.now(),events,cards:nodes().map(snapshot),
    timings:performance.getEntriesByType("resource")
      .flatMap(r=>{
        const url=new URL(r.name);
        if(url.origin!==location.origin || !url.pathname.startsWith("/assets/hero-") || logo.includes(url.pathname)) return [];
        const src=r.name===url.origin+url.pathname?r.name:null;
        return [{src,type:r.initiatorType,start:r.startTime,fetch:r.fetchStart,request:r.requestStart,
          response:r.responseStart,end:r.responseEnd,bytes:r.transferSize}];
      })});
}

// Resource Timing uses the document clock. Network observations remain on Playwright's own clock.
function bindTimings(log) {
  const {timeline,artwork}=log;
  const {html,headers}=log.document.hints;
  const urls=new Set(artwork.map(row=>row.src));
  const bindings=artwork.map(({key,role,src,final,network})=>{
    const times=timeline.timings.filter(t=>t.src===src).sort((a,b)=>a.start-b.start);
    return {key,role,src,final,network,html:html.filter(h=>h.href===src),
      headers:headers.filter(h=>h.href===src),times};
  });
  log.bindings=bindings;
  log.duplicates=bindings.filter(b=>b.times.length>1).map(b=>b.key);
  log.unmatched=timeline.timings.filter(t=>!urls.has(t.src));
  log.missing=bindings.filter(b=>!b.times.length).map(b=>b.key);
  log.initiators=[...new Set(timeline.timings.map(t=>t.type))];
  assert.deepEqual(log.unmatched,[]);
  assert.deepEqual(log.missing,[]);
  assert.deepEqual(log.duplicates,[]);
  assert.equal(timeline.timings.length,art.length);
  for(const list of [html,headers]) {
    assert.equal(new Set(list.map(h=>h.href)).size,list.length);
    for(const hint of list) {
      assert.ok(urls.has(hint.href));
      assert.ok(hint.rel.toLowerCase().split(/\s+/).includes("preload"));
      assert.equal(hint.as.toLowerCase(),"image");
    }
  }
  for(const item of bindings) {
    assert.equal(item.src,item.final);
    const [t]=item.times;
    assert.ok(t.type==="img" || t.type==="link","Unresolved image initiator");
    if(t.type==="link") assert.ok(item.html.length+item.headers.length>0,"Missing preload declaration");
    const stamps=[t.start,t.fetch,t.request,t.response,t.end];
    assert.ok(stamps.every((v,i)=>Number.isFinite(v) && v>0 && (i===0 || stamps[i-1]<=v)),"Missing or unordered timing");
  }
}

async function checkGuide(page,log) {
  const timeline=await page.evaluate(()=>window.guideEvidence());
  log.timeline=timeline;
  bindTimings(log);
  assert.equal(timeline.origin,log.arrival.origin);
  assert.equal(log.arrival.cards.length,covers.length);
  const firstScroll=timeline.events.find(e=>e.kind==="scroll");
  assert.ok(firstScroll && firstScroll.y>0);
  const initial=log.artwork.filter(r=>r.role==="carousel").map(r=>r.src);
  const earliest=timeline.timings.filter(r=>r.start<firstScroll.ms);
  log.initial={firstScroll:firstScroll.ms,assets:earliest.map(t=>t.src)};
  assert.ok(!timeline.timings.some(r=>r.start===firstScroll.ms),"Ambiguous start at scroll");
  const initialCover=log.artwork.find(r=>r.key===covers[0].key).src;
  // The first story may already be close to the fold. The loop below proves that it was in range.
  if(log.initial.assets.includes(initialCover)) initial.push(initialCover);
  assert.deepEqual(log.initial.assets.slice().sort(),initial.sort());
  log.eligibility=[];
  for(const item of log.artwork.filter(r=>r.role==="cover")) {
    const {key,src}=item;
    const samples=timeline.events.filter(e=>e.key===key);
    const sources=samples.filter(e=>e.kind==="source");
    const observations=samples.filter(e=>e.kind==="intersection");
    const resources=timeline.timings.filter(r=>r.src===src);
    assert.equal(sources.length,1);
    assert.equal(sources[0].src,src);
    assert.equal(resources.length,1);
    const resource=resources[0];
    const eligible=observations.filter(e=>e.ms<resource.start).at(-1);
    const early=log.initial.assets.includes(src);
    const tied=observations.some(e=>e.ms===resource.start);
    log.eligibility.push({key,early,lastIntersection:eligible?.ms,tied,sourceObserved:sources[0].ms,
      resource,scroll:firstScroll.ms,atAssignment:sources[0].sample});
    assert.ok(!tied && eligible?.intersecting && eligible.visible.width>0 && eligible.visible.height>0);
    assert.ok(sources[0].sample.intersects);
    assert.ok(resource.start<=resource.request && resource.request<=resource.end);
    if(early) assert.equal(sources[0].sample.y,0);
  }
}

// Only the local image declarations are retained, never raw response headers or document markup.
function imageLinks(rows,origin) {
  return rows.flatMap(({rel,as,href})=>{
    const url=URL.parse(href,origin+"/");
    if(!url || url.origin!==origin || !drawing(url.pathname)) return [];
    if(url.href!==origin+url.pathname) throw Error("Unexpected image hint URL");
    return [{rel,as,href:url.href}];
  });
}

function responseLinks(values,origin) {
  const rows=[];
  for(const raw of values) {
    // Quoted parameters may contain commas. Only take the two image-hint tokens.
    for(const [,href,tail] of raw.matchAll(/<([^>]*)>((?:[^,"]|"(?:\\.|[^"\\])*")*)/g)) {
      const params={};
      for(const [,name,quoted,bare] of tail.matchAll(/;\s*([^=\s;]+)\s*=\s*(?:"((?:\\.|[^"\\])*)"|([^;\s]+))/g)) {
        const key=name.toLowerCase();
        if(key==="rel" || key==="as") params[key]=quoted??bare;
      }
      rows.push({href,rel:params.rel||"",as:params.as||""});
    }
  }
  return imageLinks(rows,origin);
}

// Direct HTTPS visits have no configured country source.
const entryLanguage=path=>path==="/tr"?"tr":"en";

async function enter(page,origin,path,trace) {
  const response=await page.goto(origin+path,{waitUntil:"domcontentloaded"});
  assert.equal(response.status(),200);
  assert.equal(response.url(),origin+path);
  assert.ok(!response.request().redirectedFrom() && response.request().isNavigationRequest());
  assert.match(response.headers()["content-type"],/^text\/html/);
  const body=await response.body();
  const {hints,...markup}=await page.evaluate(raw=>{
    const template=document.createElement("template");
    template.innerHTML=raw;
    const doc=template.content;
    const hints=Array.from(doc.querySelectorAll("link[href]"),el=>({
      rel:el.getAttribute("rel")||"",as:el.getAttribute("as")||"",href:el.getAttribute("href")
    }));
    return {hints,title:doc.querySelector("h1")?.textContent.trim(),titles:doc.querySelectorAll("h1").length,
      pending:doc.querySelectorAll("[data-running] [role=status] [data-signal] svg").length,
      orbit:doc.querySelectorAll("[data-cylinder] [data-art] img").length,
      stories:doc.querySelectorAll("#guide [data-art]").length,early:doc.querySelectorAll("#guide img").length};
  },body.toString());
  const tr=entryLanguage(path)==="tr";
  trace.document={path,final:response.url(),sha256:digest(body),markup,
    hints:{html:imageLinks(hints,origin),headers:responseLinks(await response.headerValues("link"),origin)}};
  assert.match(body.toString(),tr?/<html\b[^>]*\blang="tr"/i:/<html\b[^>]*\blang="en"/i);
  assert.deepEqual(markup,{title:tr?"Sesini bul.":"Find your sound.",titles:1,pending:1,orbit:cars.length,stories:covers.length,early:0});
  await page.locator(enabled).waitFor();
  assert.equal(await page.locator("html").getAttribute("lang"),tr?"tr":"en");
  assert.equal((await page.locator("h1").textContent()).trim(),markup.title);
  const keys=locator=>locator.evaluateAll(nodes=>nodes.map(n=>n.dataset.art).sort());
  assert.deepEqual(await keys(page.locator(wheel+" [data-art]")),cars.map(m=>m.key).sort());
  assert.deepEqual(await keys(page.locator("#guide [data-art]")),covers.map(m=>m.key).sort());
  return tr;
}

async function ready(page,origin,requests,path,log) {
  await page.addInitScript(observeGuide,[...markFiles.keys()]);
  const tr=await enter(page,origin,path,log);
  const orbit=page.locator(wheel);
  await page.waitForFunction(n=>document.querySelectorAll('[data-cylinder] [data-state="ready"]').length===n,cars.length);
  await page.locator(panel+" [data-signal]").waitFor({state:"detached"});
  await page.locator('section[data-running="true"]').waitFor({state:"attached"});
  await page.waitForFunction(()=>parseFloat(document.querySelector("[data-cylinder]").style.getPropertyValue("--turn"))>0);
  const first=await orbit.evaluate(el=>parseFloat(el.style.getPropertyValue("--turn")));
  await page.waitForFunction(a=>parseFloat(document.querySelector("[data-cylinder]").style.getPropertyValue("--turn"))>a,first);
  log.rotation={from:first,to:await orbit.evaluate(el=>parseFloat(el.style.getPropertyValue("--turn")))};
  assert.ok(log.rotation.to>log.rotation.from);
  log.arrival=await page.evaluate(()=>window.guideEvidence());
  log.atRotation=requests.filter(r=>drawing(new URL(r.url()).pathname)).map(r=>r.url());
  log.links=await sources(page,tr);
  log.artwork=[];
  for(const model of [...cars,...covers]) {
    const item=page.locator('figure[data-art="'+model.key+'"]');
    const photo=await proof(item,model,origin,requests);
    if(model.role==="cover") {
      const caption=item.locator("figcaption");
      await caption.waitFor();
      const link=caption.getByRole("link",{name:model.title,exact:true});
      assert.equal(await link.getAttribute("href"),model.reference);
      assert.equal(await link.getAttribute("rel"),"noreferrer");
      await caption.getByText(label(tr),{exact:true}).waitFor();
      await link.scrollIntoViewIfNeeded();
      await page.waitForFunction(key=>{
        const box=document.querySelector('figure[data-art="'+key+'"]');
        const link=box.querySelector("figcaption a");
        const r=link.getBoundingClientRect();
        return link.checkVisibility({visibilityProperty:true,opacityProperty:true}) &&
          link.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)) &&
          box.querySelector("img").checkVisibility({visibilityProperty:true,opacityProperty:true});
      },model.key);
      photo.source={title:(await link.textContent()).trim(),href:await link.getAttribute("href"),role:"caption"};
      assert.equal(photo.source.title,model.title);
    } else {
      const source=log.links.find(a=>a.key===model.key);
      assert.ok(source && source.title===photo.name && source.href===model.reference);
      photo.source=source;
    }
    log.artwork.push(photo);
  }
  log.probes=guardArt(log.artwork);
  assert.equal(new Set(log.artwork.map(a=>a.src)).size,art.length);
  assert.equal(requests.filter(r=>drawing(new URL(r.url()).pathname)).length,art.length);
  await checkGuide(page,log);
  return new Map(log.artwork.map(a=>[a.key,a.src]));
}

async function visitAccount(page,origin,path,area) {
  const lang=entryLanguage(path);
  // A guest finds sign-in in the header and registration below the guide.
  const links=page.locator('a[href^="/'+lang+'/'+area+'"]');
  assert.equal(await links.count(),1);
  await links.click();
  await page.waitForURL(url=>url.origin===origin && url.pathname==="/"+lang+"/"+area);
  const expected=area==="register"?["adult","username","email","password","confirmation"]:["identifier","password","remember"];
  for(const name of expected) await page.locator('input:visible[name="'+name+'"]').waitFor();
  await page.locator('form[action="/auth/google"] button:enabled').waitFor();
  assert.equal(await page.locator('form[action="/auth/google"] [name=registerLanguage]').count(),Number(area==="register"));
  const url=page.url();
  await page.goBack();
  await page.locator(enabled).waitFor();
  assert.equal(page.url(),origin+path);
  return new URL(url).pathname;
}

async function visitPreview(page,origin,path,requests) {
  const lang=entryLanguage(path);
  await page.locator('a[href^="/'+lang+'/research"]:not(header a)').click();
  await page.waitForURL(url=>url.origin===origin && url.pathname==="/"+lang+"/research");
  const chat=page.locator("[data-preview]");
  await chat.waitFor();
  assert.ok(await chat.evaluate(el=>el.inert && el.getAttribute("aria-disabled")==="true"));
  const controls=chat.locator("textarea,button,select,input");
  assert.ok(await controls.evaluateAll(list=>list.length===5 && list.every(n=>n.disabled)));
  const count=()=>requests.filter(r=>new URL(r.url()).pathname.startsWith("/api/")).length;
  const before=count();
  await chat.locator("textarea").click({force:true});
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await page.evaluate(waitForFrames);
  assert.ok(await chat.evaluate(el=>!el.contains(document.activeElement)));
  assert.equal(await chat.locator("textarea").inputValue(),"");
  assert.equal(count(),before);
  return {controls:await controls.count(),extra:count()-before};
}

async function search(page,origin,path,log,term) {
  const lang=entryLanguage(path);
  const form=page.locator("form[role=search]");
  await form.locator("summary").click();
  for(const [key,value] of Object.entries({market:"de",shipTo:"fr",currency:"eur"}))
    await form.locator('[name="'+key+'"]').fill(value);
  await form.locator("input[type=search]").fill(term);
  const release=Promise.withResolvers(),caught=Promise.withResolvers();
  const route=origin+"/"+lang+"/catalog?*";
  let hits=0;
  const hold=async r=>{
    hits++;
    caught.resolve();
    await release.promise;
    await r.fallback();
  };
  await page.route(route,hold);
  const clicked=page.waitForRequest(req=>req.isNavigationRequest() && req.url().startsWith(origin+"/"+lang+"/catalog?"));
  try {
    // A held navigation blocks questions from outside the page, so the press and the reading happen inside it.
    await page.evaluate("window.drawn="+drawn);
    const shown=form.evaluate(async form=>{
      form.querySelector("button[type=submit]").click();
      for(let frames=120;frames--;) {
        await new Promise(requestAnimationFrame);
        const signals=form.parentElement.querySelectorAll('[role="status"] [data-signal]');
        if(signals.length!==1 || !signals[0].querySelector("canvas[data-painted]")) continue;
        signals[0].scrollIntoView({block:"nearest",behavior:"instant"});
        if(window.drawn(signals[0])) return true;
      }
      return false;
    });
    await clicked;
    assert.equal(await shown,true);
    // The page can paint before the held request reaches this process.
    await Promise.race([caught.promise,new Promise(done=>setTimeout(done,5000))]);
    assert.equal(hits,1);
    log.searchPending=true;
  } finally {
    release.resolve();
  }
  await page.waitForURL(u=>u.origin===origin && u.pathname==="/"+lang+"/catalog");
  await page.unroute(route,hold);
  const url=new URL(page.url());
  assert.deepEqual([...url.searchParams.keys()].sort(),["currency","market","q","shipTo"]);
  assert.deepEqual(Object.fromEntries(url.searchParams),{market:"DE",shipTo:"FR",currency:"EUR",q:term});
  await page.locator("li").filter({hasText:new RegExp(term,"i")}).first().waitFor();
  log.search=url.pathname+url.search;
  await page.goBack();
  await page.locator(enabled).waitFor();
  assert.equal(page.url(),origin+path);
  assert.equal(await page.locator("form[role=search]").locator("..").locator("[data-signal]").count(),0);
}

async function holdArt(page,origin,index,log) {
  const path="/tr";
  const car=cars[0],story=covers[0];
  const a=Promise.withResolvers(),b=Promise.withResolvers();
  let carHits=0,storyHits=0;
  await page.route(index.get(car.key),async route=>{
    carHits++;
    await a.promise;
    await route.fulfill({status:503,contentType:"image/png",body:""});
  });
  await page.route(index.get(story.key),async route=>{
    storyHits++;
    await b.promise;
    await route.fallback();
  });
  try {
    await enter(page,origin,path,log);
    await page.waitForFunction(n=>document.querySelectorAll('[data-cylinder] [data-state="ready"]').length===n,cars.length-1);
    assert.equal(carHits,1);
    await wave(page.locator(panel));
    log.carouselPending=true;
    a.resolve();
    await page.locator('[data-art="'+car.key+'"][data-state="error"] span').waitFor();
    await page.locator(panel+" [data-signal]").waitFor({state:"detached"});
    log.links=await sources(page,true,new Set([car.key]));
    const cover=page.locator('figure[data-art="'+story.key+'"]');
    await cover.scrollIntoViewIfNeeded();
    await wave(cover);
    log.storyPending=true;
    assert.equal(storyHits,1);
    b.resolve();
    const caption=cover.locator("figcaption");
    await caption.waitFor();
    const attribution=caption.getByRole("link",{name:story.title,exact:true});
    assert.equal(await attribution.getAttribute("href"),story.reference);
    assert.equal(await attribution.getAttribute("rel"),"noreferrer");
    assert.equal(await cover.locator("[data-signal]").count(),0);
    log.status=[carHits,storyHits];
  } finally {
    a.resolve();
    b.resolve();
  }
}

async function failArt(page,origin,index,log) {
  const bad=new Set(cars.map(model=>index.get(model.key)));
  const hero404=new Set();
  const story=index.get(covers[0].key);
  let lost=0;
  await page.route(url=>bad.has(url.href) || url.href===story,async r=>{
    const src=r.request().url();
    if(src===story) lost++;
    else hero404.add(src);
    await r.fulfill({status:404,contentType:"image/png",body:""});
  });
  await enter(page,origin,"/en",log);
  await page.locator(panel).getByText("Illustrations unavailable.",{exact:true}).waitFor();
  assert.deepEqual(hero404,bad);
  assert.equal(await page.locator(wheel+' [data-state="error"]').count(),cars.length);
  assert.equal(await page.locator(panel+" [data-signal]").count(),0);
  log.links=await sources(page,false,new Set(cars.map(a=>a.key)));
  const item=page.locator("#guide figure").first();
  await item.scrollIntoViewIfNeeded();
  await item.getByText("Illustration unavailable.",{exact:true}).waitFor();
  assert.equal(lost,1);
  assert.equal(await item.locator("figcaption,[data-signal]").count(),0);
  log.errorCount=hero404.size+lost;
}

/** `term` is a model that the catalog behind `origin` lists. */
export async function landingEntry(browser,origin,term="ananda") {
  completeList();
  const file=process.env.WEB_CAPTURE;
  const outcomes=[];
  let index;
  async function run(name,scenario) {
    const viewport={width:name==="natural /en"?768:1440,height:940};
    const context=await browser.newContext({serviceWorkers:"block",viewport,reducedMotion:"no-preference"});
    const {requests,rejected}=collect(context,origin);
    const log={name,rejected,viewport};
    try {
      await context.route("**/*",route=>{
        if(route.request().method()!=="GET" || new URL(route.request().url()).origin!==origin) {
          rejected.push("disallowed");
          return route.abort();
        }
        return route.continue();
      });
      const page=await context.newPage();
      page.on("response",r=>{
        if(!r.ok() && drawing(new URL(r.url()).pathname)) {
          log.failedArt ??= [];
          log.failedArt.push({src:r.url(),status:r.status()});
        }
      });
      context.on("page",()=>rejected.push("popup"));
      page.on("pageerror",()=>rejected.push("script"));
      page.setDefaultTimeout(10000);
      await scenario(page,log,requests);
      if(name.startsWith("natural ")) assert.equal((log.failedArt || []).length,0);
      if(name==="held and 503") assert.deepEqual(log.failedArt,[{src:index.get(cars[0].key),status:503}]);
      if(name==="404") {
        assert.equal(log.failedArt.length,25);
        assert.ok(log.failedArt.every(r=>r.status===404));
      }
      assert.deepEqual(rejected,[]);
      assert.equal(context.pages().length,1);
      log.complete=true;
    } catch(error) {
      log.failure={name:error.name,line:error.stack?.match(/landing-entry\.mjs:(\d+):/)?.[1]};
      throw error;
    } finally {
      await context.close();
      log.requests=requests.length;
      outcomes.push(log);
      if(file) await appendFile(join(file,"landing-entry.jsonl"),JSON.stringify(log)+"\n");
    }
  }
  for(const path of ["/tr","/en","/"]) {
    await run("natural "+path,async(page,log,requests)=>{
      const products=await ready(page,origin,requests,path,log);
      if(index) assert.deepEqual(products,index);
      else index=products;
      if(path==="/tr") log.login=await visitAccount(page,origin,path,"login");
      if(path==="/en") log.registration=await visitAccount(page,origin,path,"register");
      if(path==="/") log.registration=await visitAccount(page,origin,path,"register");
      if(path==="/") log.preview=await visitPreview(page,origin,path,requests);
      else await search(page,origin,path,log,term);
    });
  }
  await run("held and 503",(page,log)=>holdArt(page,origin,index,log));
  await run("404",(page,log)=>failArt(page,origin,index,log));
  assert.equal(outcomes.length,5);
  assert.ok(outcomes.every(r=>r.complete && !r.rejected.length));
  if(file) await writeFile(join(file,"landing-result.json"),JSON.stringify(outcomes.map(r=>({
    name:r.name,artwork:r.artwork?.length,sources:r.links.length,requests:r.requests,complete:r.complete
  }))));
}

// The production test drives these scenarios over HTTPS. Run directly, they use the synthetic site.
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const {openSite,origin}=await import("./local-site.mjs");
  const site=await openSite();
  try {
    await landingEntry({newContext:async options=>{
      const context=await site.context("guest",{hasTouch:false,...options}),route=context.route.bind(context);
      context.route=(pattern,handler)=>route(pattern,step=>{step.continue=()=>step.fallback();return handler(step);});
      return context;
    }},origin,"reference");
    assert.deepEqual([site.rejected,site.errors],[[],[]]);
    console.log("PASS home illustrations, sources, search, sign-in links and failed pictures");
  } finally {await site.close();}
}
