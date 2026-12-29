import assert from "node:assert/strict";
import {fileURLToPath} from "node:url";
import {createHash} from "node:crypto";
import {chromium} from "playwright";
import {createRequestHandler} from "react-router";
import * as build from "../build/server/index.js";

import { verifyRows, withoutStorage } from "./catalog-rows.mjs";

const origin = "https://127.0.0.1:56431";
const url = origin + "/en/catalog?market=TR&shipTo=TR&currency=TRY";
const context = {market:"TR",shipTo:"TR",currency:"TRY",lang:"en"};
const asOf = "2026-12-23T12:00:00Z", displayUntil = "2026-12-23T12:04:00Z";
const variants = ["one","two"].map(id=>({
  variant:{id,brand:"Example",model:id,form:"over-ear"},lowestTotal:null
}));
const pack = (data,version=1)=>({asOf,displayUntil,data,context,nextCursor:null,
  synthetic:true,rightsVersion:version,publicationVersion:1});
const product = (id,version)=>pack({...variants.find(x=>x.variant.id===id),fields:[
  {value:{kind:"impedance",number:42,unit:"ohm"},
   proofs:Array.from({length:20},(_,i)=>({source:"Source "+version+"."+i,
     digest:i.toString(16).padStart(64,"0"),license:"Fixture",
     url:"https://example.org/"+i,expiresAt:displayUntil}))}
]},version);
const list = (path,version=1)=>path==="/api/v1/products"?pack(variants,version)
  :path==="/api/v1/filters"?pack({brands:[],forms:[]},version):null;

async function samplePhotos(page, bytes) {
  return (await page.evaluate(()=>["#821735","#427b82","#038258"].map(color=>{
    const canvas=document.createElement("canvas");
    canvas.width=640;
    canvas.height=480;
    const ctx=canvas.getContext("2d");
    ctx.fillStyle=color;
    ctx.fillRect(0,0,640,480);
    return canvas.toDataURL("image/jpeg").split(",")[1];
  }))).map((data,index)=>{
    const body=Buffer.from(data,"base64");
    const sha256=createHash("sha256").update(body).digest("hex");
    const url="/media/products/one/"+sha256+".jpg";
    bytes.set(url,body);
    return {kind:"original",url,width:640,height:480,original:{width:640,height:480,sha256},
      source:"https://camera.example/photo/"+index,credit:"Frame "+index,license:"https://camera.example/license/"+index};
  });
}

process.env.BFF_ORIGIN=origin;
const render = createRequestHandler(build,"production");
const prior=globalThis.fetch;
const calls=[];
let html;
try {
  globalThis.fetch=async request=>{
    const target=new URL(request.url);
    // What the filter form may offer is asked behind the page and belongs to no page.
    if (target.searchParams.get("limit") === "1") return Response.json({},{status:503});
    assert.equal(request.method,"GET");
    assert.equal(target.origin,origin);
    const answer=list(target.pathname);
    assert.ok(answer);
    calls.push(target.pathname);
    return Response.json(answer);
  };
  const response=await render(new Request(url,{headers:{"X-Document-Nonce":"A".repeat(32)}}));
  assert.equal(response.status,200);
  html=await response.text();
} finally {globalThis.fetch=prior;}
assert.deepEqual(calls.sort(),["/api/v1/filters","/api/v1/products"]);
assert.match(html,/Quick view one/);
const launch={executablePath:process.env.WEB_TEST_BROWSER,headless:true,
  args:["--headless=new","--disable-gpu","--no-first-run","--disable-background-networking",
    "--disable-component-update","--disable-sync","--proxy-server=http://127.0.0.1:1",
    "--host-resolver-rules=MAP * ~NOTFOUND"]};
const browser=await chromium.launch(launch);
const dataset={origin, render, samplePhotos, pack, asOf, displayUntil};
const rejected=[], failed=new Set(), quiet={"Cache-Control":"private, no-store"};
const requireState=(ok,name)=>{if (!ok) failed.add(name);};
try {
  for (const [width,height] of [[1440,850],[768,850],[844,390],[768,320],[390,850],[320,850]]){
    const ctx=await browser.newContext({offline:true,serviceWorkers:"block",viewport:{width,height},reducedMotion:"reduce"});
    const page=await ctx.newPage();
    page.on("pageerror",err=>rejected.push(err.name));
    page.setDefaultTimeout(5000);
    await page.clock.install();
    let version=1, denied=false, absent=false, gate, hideFirst=false, brokenImage=false;
    const renew=width===1440 || width===320;
    const pictures=renew || height===320;
    const bytes=new Map();
    const photos=pictures ? await samplePhotos(page, bytes) : [];
    assert.equal(bytes.size,pictures?3:0);
    const barrier=Promise.withResolvers();
    try {
      await page.route("**/*",async route=>{
        const req=route.request(),u=new URL(req.url()),path=u.pathname;
        if (u.origin===origin && req.method()==="GET"){
          if (u.href===url) return route.fulfill({contentType:"text/html",body:html});
          if (/^\/assets\/[\w.-]+$/.test(path))
            return route.fulfill({path:fileURLToPath(new URL("../build/client"+path,import.meta.url))});
          if (path==="/api/v1/me") return route.fulfill({status:401,headers:quiet});
          if (/^\/api\/v1\/comments\/(one|two)$/.test(path)) return route.fulfill({headers:quiet,json:{items:[],next:null}});
          if (path==="/media/failure.jpg") {
            brokenImage=true;
            return route.fulfill({status:503});
          }
          if (bytes.has(path) && version===1) return route.fulfill({contentType:"image/jpeg",body:bytes.get(path)});
          const feed=list(path,version);
          if (feed) return route.fulfill({json:feed});
          if (/^\/api\/v1\/products\/(one|two)$/.test(path)){
            const id=path.split("/").at(-1),seq=version;
            if (gate) await gate;
            const response=product(id,seq);
            if (hideFirst) response.data.fields[0].proofs.shift();
            if (pictures && id==="one" && seq===1)
              Object.assign(response.data,{photo:photos[0],gallery:photos.slice(1)});
            return absent?route.fulfill({status:404}):denied?route.fulfill({status:503}):route.fulfill({json:response});
          }
        }
        rejected.push(path);
        return route.abort();
      });
      await page.goto(url);
      const open=page.getByRole("button",{name:"Quick view one"});
      await open.click();
      const dialog=page.getByRole("dialog");
      const end=dialog.getByRole("link",{name:"View product"});
      const first=dialog.locator('a[href="https://example.org/0"]');
      await end.waitFor();
      const box=()=>dialog.locator("[data-artwork]").evaluate(el=>{
        const a=el.getBoundingClientRect(),b=el.closest("dialog").getBoundingClientRect();
        return {top:a.top-b.top,tail:b.bottom-a.bottom,width:a.width,height:a.height};
      });
      const initial=await box();
      // The keyboard goes down to the last source, and from the first one back to the button right above the list.
      const seen=to=>to.evaluate(el=>{
        const a=el.getBoundingClientRect(),d=el.closest("dialog"),b=d.getBoundingClientRect();
        const p=d.querySelector('[aria-label="Next model"]').getBoundingClientRect();
        return {focus:el===document.activeElement,hit:el.contains(document.elementFromPoint(a.left+a.width/2,a.top+a.height/2)),
          top:a.top-b.top,tail:Math.min(b.bottom,p.right<=a.left?b.bottom:p.top)-a.bottom,overflow:d.scrollWidth-d.clientWidth};
      });
      const whole=link=>link.focus&&link.hit&&link.top>=0&&link.tail>=0&&link.overflow<=1;
      const last=dialog.locator('a[href="https://example.org/19"]');
      await first.focus();
      for(let i=0;i<30&&!await last.evaluate(x=>document.activeElement===x);i++) await page.keyboard.press("Tab");
      requireState(whole(await seen(last)),"visible last source");
      const scrolled=await box();
      await first.focus();
      await page.keyboard.press("Shift+Tab");
      const link=await seen(end);
      requireState(whole(link),"visible button above the list");
      if(width>=768) requireState(initial.top>=0&&initial.tail>=0&&scrolled.top===initial.top&&scrolled.tail===initial.tail,"stable image");
      const ownsFocus=()=>dialog.getByRole("region",{name:"Quick view",exact:true}).evaluate(d=>d===document.activeElement);
      const positions=()=>dialog.evaluate(d=>[d.scrollTop,d.querySelector('[aria-label="Product information"]')?.scrollTop??0]);
      if(pictures){
        await dialog.getByRole("button",{name:"Photo 3"}).click();
        const license=dialog.getByRole("link",{name:"License",exact:true});
        await license.waitFor();
        assert.equal(await license.getAttribute("href"),photos[2].license);
        const image=dialog.locator("figure img");
        assert.equal(await image.getAttribute("src"),photos[2].url);
        assert.equal(await image.evaluate(el=>el.naturalWidth),640);
        await license.focus();
        assert.ok(await license.evaluate(el=>el===document.activeElement));
      }
      if(renew){
        const changedPhoto=dialog.locator("figure img");
        await changedPhoto.evaluate(img=>{img.src="/media/failure.jpg";});
        await dialog.locator('[data-artwork="unavailable"]').waitFor();
        assert.ok(brokenImage);
        assert.equal(await dialog.locator('figure,figcaption,a[href^="https://camera.example/"]').count(),0);
        requireState(await ownsFocus(),"photo focus");
        await page.keyboard.press("Tab");
        requireState(await dialog.evaluate(d=>d.contains(document.activeElement)),"dialog tab");
        await dialog.getByRole("button",{name:"Photo 1",exact:true}).click();
        const stable=dialog.getByRole("link",{name:"License",exact:true});
        await stable.focus();
        assert.equal(await stable.getAttribute("href"),photos[0].license);
        await page.keyboard.press("ArrowRight");
        assert.ok(await stable.evaluate(a=>a===document.activeElement));
        assert.equal(await stable.getAttribute("href"),photos[0].license);
        version++;
        gate=barrier.promise;
        await page.clock.fastForward(15100);
        await dialog.getByRole("status").waitFor();
        const waiting=await ownsFocus();
        assert.equal(await first.count(),0);
        assert.equal(await dialog.locator('img,figcaption,a[href^="https://camera.example/"]').count(),0);
        assert.equal(await dialog.locator("dl,figure").count(),0);
        requireState(waiting,"focus during refresh");
        barrier.resolve();gate=undefined;
        await dialog.getByText(/Source 2\.0/).waitFor();
        assert.equal(await dialog.getByText(/Source 1\./).count(),0);
        assert.equal(await dialog.locator('[data-artwork="empty"]').count(),1);
        assert.equal(await dialog.locator('img,figcaption,a[href^="https://camera.example/"]').count(),0);
        requireState(await ownsFocus(),"focus after refresh");
      }
      const next=dialog.getByRole("button",{name:"Next model"});
      const previous=dialog.getByRole("button",{name:"Previous model"});
      for (const [button,key,model] of [[next,"ArrowRight","two"],[previous,"ArrowLeft","one"]]){
        await button.focus();
        await page.keyboard.press(key);
        await dialog.getByRole("heading",{name:model,exact:true}).waitFor();
        requireState(await button.evaluate(el=>el===document.activeElement),"pager keeps focus");
        requireState((await positions()).every(x=>x===0),"reset scroll");
        requireState(await button.evaluate(el=>{
          const r=el.getBoundingClientRect(),b=el.closest("dialog").getBoundingClientRect();
          return r.top>=b.top&&r.bottom<=b.bottom&&el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
        }),"visible pager");
      }
      // The window keeps its size while the next model loads. A second press at the same point lands on the button, not behind the window.
      {
        const hold=Promise.withResolvers();
        const at=await next.evaluate(el=>{const r=el.getBoundingClientRect();
          return {x:r.left+r.width/2,y:r.top+r.height/2,height:el.closest("dialog").getBoundingClientRect().height};});
        gate=hold.promise;
        await page.mouse.click(at.x,at.y);
        await dialog.getByRole("status",{name:"Loading"}).waitFor();
        const waiting=await next.evaluate((el,at)=>({hit:el.contains(document.elementFromPoint(at.x,at.y)),
          grown:Math.round(el.closest("dialog").getBoundingClientRect().height-at.height)}),at);
        assert.deepEqual(waiting,{hit:true,grown:0},"loading "+width+"x"+height);
        await page.mouse.click(at.x,at.y);
        hold.resolve();gate=undefined;
        await dialog.getByRole("heading",{name:"one",exact:true}).waitFor();
        assert.equal(await page.getByRole("dialog").count(),1,"the window stays open at "+width+"x"+height);
        assert.equal(Math.round(await dialog.evaluate(el=>el.getBoundingClientRect().height)-at.height),0,"loaded "+width+"x"+height);
      }
      const pane=dialog.getByRole("region",{name:"Product information"});
      if(await pane.count()){
        await pane.focus();
        await page.keyboard.press("ArrowRight");
        await dialog.getByRole("heading",{name:"two",exact:true}).waitFor();
        requireState(await ownsFocus(),"reading focus");
      }else requireState(false,"reading focus");
      if(renew){
        await first.focus();
        assert.ok(await first.evaluate(el=>document.activeElement===el));
        hideFirst=true;
        await page.clock.fastForward(15100);
        await first.waitFor({state:"detached"});
        assert.ok(await end.isVisible());
        requireState(await ownsFocus(),"source focus");
        const retained=dialog.locator('a[href="https://example.org/1"]');
        await retained.focus();
        hideFirst=false;
        await page.clock.fastForward(15100);
        await first.waitFor();
        requireState(await retained.evaluate(a=>a===document.activeElement),"retained source");
        await first.focus();
        // A failed detail recheck must also work without a list version change.
        const tall=()=>dialog.evaluate(el=>Math.round(el.getBoundingClientRect().height));
        const loaded=await tall();
        denied=true;
        await page.clock.fastForward(15100);
        await page.waitForTimeout(200);
        assert.deepEqual([await dialog.getByRole("alert").count(),await first.count()],[0,1],"one failed check changes nothing");
        // Without an answer the product leaves at its deadline.
        for(let i=0;i<20&&!await dialog.getByRole("alert").count();i++){await page.clock.fastForward(15100);await page.waitForTimeout(100);}
        await dialog.getByRole("alert").waitFor();
        assert.equal(await dialog.locator("dl,figure").count(),0);
        assert.equal(await tall(),loaded,"a failed product keeps the size of the window");
        requireState(await ownsFocus(),"focus after error");
        // Asking again stays in the window and brings the product back.
        denied=false;
        const here=page.url();
        await dialog.getByRole("button",{name:"Retry",exact:true}).click();
        await end.waitFor();
        assert.equal(page.url(),here);
        requireState(await ownsFocus(),"focus after retry");
        // A product that left the catalog says so and offers no second try.
        absent=true;
        await page.clock.fastForward(15100);
        await dialog.getByRole("alert").getByText("This product is not in the catalog.").waitFor();
        assert.equal(await dialog.getByRole("button",{name:"Retry",exact:true}).count(),0);
        assert.equal(await tall(),loaded,"a missing product keeps the size of the window");
        requireState(await ownsFocus(),"focus after a missing product");
      }
      await page.keyboard.press("Escape");
      assert.ok(await open.evaluate(el=>el===document.activeElement));
      console.log(JSON.stringify({width,height,pictures,renew,initial,scrolled,link,failed:[...failed]}));
    } finally {barrier.resolve();await ctx.close();}
  }
  const ctx=await browser.newContext({offline:true, serviceWorkers:"block", reducedMotion:"reduce"});
  for (const issue of await verifyRows(ctx, dataset, false)) failed.add(issue);
}finally{await browser.close();}
for (const issue of await withoutStorage(chromium, launch, dataset)) failed.add(issue);
assert.deepEqual(rejected,[]);
assert.deepEqual([...failed],[]);
console.log("PASS quick view: SSR, tab, focus, sources, navigation, renewal, interruption, zero unhandled requests");
