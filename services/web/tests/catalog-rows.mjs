import assert from "node:assert/strict";
import {fileURLToPath} from "node:url";

import {mkdir, mkdtemp, realpath, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname, join} from "node:path";

export async function withoutStorage(chromium, launch, dataset) {
  const parent=await realpath(tmpdir());
  const root=await mkdtemp(join(parent,"catalog-no-storage-"));
  try {
    await mkdir(join(root,"Default"));
    const preferences={profile:{default_content_setting_values:{cookies:2}}};
    await writeFile(join(root,"Default","Preferences"),JSON.stringify(preferences),{flag:"wx"});
    const ctx=await chromium.launchPersistentContext(root,{...launch,
      offline:true,serviceWorkers:"block",reducedMotion:"reduce"});
    return await verifyRows(ctx,dataset,true);
  } finally {
    assert.equal(await realpath(root),root);
    assert.equal(dirname(root),parent);
    await rm(root,{recursive:true,maxRetries:5});
  }
}

const page2 = "2";
const limit = 8;
const market = {market:"TR",shipTo:"TR",currency:"TRY"};
const query = {...market,limit:String(limit)};

function fields(url, expected) {
  assert.deepEqual([...url.searchParams].sort(), Object.entries(expected).sort());
}

function measurements(articles) {
  const rect = el => el.getBoundingClientRect();
  const root = document.documentElement;
  const cards = articles.map(card => {
    const bounds = rect(card);
    const image = card.querySelector("[data-artwork]");
    const caption = card.querySelector("figcaption");
    const name=card.querySelector("h2");
    const overflow = Math.max(...[card,caption,name,card.querySelector("small")].filter(Boolean)
      .flatMap(el => [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight]));
    const links = [...card.querySelectorAll('a[href^="https:"]')].map(link => {
      const area = rect(link.closest("figcaption") ?? card);
      const range = document.createRange();
      range.selectNodeContents(link);
      const lines = [...range.getClientRects()].filter(r => r.width && r.height);
      const visible = lines.length > 0 && lines.every(r =>
        r.left >= area.left-1 && r.right <= area.right+1 && r.top >= area.top-1 && r.bottom <= area.bottom+1);
      return {url:link.href, visible};
    });
    return {name:card.querySelector("h2").textContent, target:card.querySelector("a:has(h2)").pathname,
      height:bounds.height, width:bounds.width, frame:rect(image).height, state:image.dataset.artwork,
      overflow, links, text:card.innerText};
  });
  return {cards, overflow:root.scrollWidth-root.clientWidth,
    ground:getComputedStyle(articles[0]).backgroundColor};
}

function span(cards, name) {
  const values = cards.map(c => c[name]);
  return [Math.min(...values), Math.max(...values)];
}

export async function verifyRows(ctx, {origin, render, samplePhotos, pack, asOf, displayUntil}, restricted) {
  const failures = new Set(), blocked = [];
  try {
    const page = ctx.pages()[0] ?? await ctx.newPage();
    page.setDefaultTimeout(6000);
    page.on("pageerror", error => blocked.push(error.name));
    const images = new Map();
    const [photo] = await samplePhotos(page,images);
    const products = Array.from({length:limit+1}, (_,i) => ({
      variant:{id:i ? "item"+i : "one", brand:"Studio", model:i ? "M"+i : "Reference Monitoring Signature Edition 250",
        form:i ? "on-ear" : "wireless-in-ear"}, formLabel:i ? "On-ear" : "Wireless in-ear", lowestTotal:null
    }));
    Object.assign(products[0], {photo, lowestTotal:4100, lowestOffer:{
      source:"Store", url:"https://store.example/one", observedAt:asOf, currency:market.currency, condition:"new"
    }, identitySources:["Reference","Index"].map((source,i) => ({
      variantId:"one", source, manufacturer:!i, url:"https://identity.example/"+i, checkedAt:asOf, expiresAt:displayUntil
    }))});
    const links = [["device-plug","3.5mm+4.4mm"],["headphone-plug","dual-a2dc"],["wireless","bluetooth"]];
    products[0].fields = links.map(([kind,label])=>({
      value:{kind,label,unit:"category",revision:"v1",number:null,curve:null},incompatibleWith:[],
      proofs:["a","b"].map(source=>({
        source,sourceVersion:1,fieldVersion:1,license:"Test",observedAt:asOf,expiresAt:displayUntil,
        url:"https://"+source+".example/"+kind,digest:source.repeat(64)
      }))
    }));
    const external = [photo.source,photo.license,products[0].lowestOffer.url,...products[0].identitySources.map(s=>s.url),
      ...products[0].fields.flatMap(f=>f.proofs.map(p=>p.url))];
    const docs = [];
    let denied = false;
    const api = u => {
      const lang = u.searchParams.get("lang");
      const last = u.searchParams.has("page");
      const filters = u.pathname === "/api/v1/filters";
      assert.ok(filters || u.pathname === "/api/v1/products");
      fields(u,filters ? {...market,lang} : {...query,lang,...last && {page:page2}});
      const records = filters ? {brands:[],forms:[]} : last ? products.slice(limit) : products.slice(0,limit);
      const reply = pack(records);
      return {...reply,context:{...reply.context,lang},nextCursor:filters || last ? null : "next",total:filters ? null : products.length};
    };
    await page.route("**/*",async route=>{
      const req=route.request(), u=new URL(req.url());
      if (u.origin === origin && req.method() === "GET") {
        if (req.isNavigationRequest() && /^\/(tr|en)\/catalog$/.test(u.pathname)) {
          const calls=[], previous=globalThis.fetch;
          try {
            globalThis.fetch=async request=>{
              const target=new URL(request.url);
              // What the filter form may offer is asked behind the page and belongs to no page.
              if (target.searchParams.get("limit") === "1") return Response.json({},{status:503});
              assert.equal(target.origin,origin);
              assert.equal(request.method,"GET");
              assert.equal(target.searchParams.get("lang"),u.pathname.split("/")[1]);
              if(target.pathname==="/api/v1/products")
                assert.equal(target.searchParams.get("page"),u.searchParams.get("page"));
              calls.push(target.pathname);
              return Response.json(api(target));
            };
            const response=await render(new Request(u,{headers:{"X-Document-Nonce":"A".repeat(32)}}));
            const body=await response.text();
            assert.equal(response.status,200);
            assert.deepEqual(calls.sort(),["/api/v1/filters","/api/v1/products"]);
            assert.ok(body.includes(products[u.searchParams.has("page") ? limit : 0].variant.model));
            docs.push(u.href);
            return route.fulfill({contentType:"text/html",body});
          } finally { globalThis.fetch=previous; }
        }
        if (/^\/assets\/[\w.-]+$/.test(u.pathname))
          return route.fulfill({path:fileURLToPath(new URL("../build/client"+u.pathname,import.meta.url))});
        if (images.has(u.pathname)) return route.fulfill({contentType:"image/jpeg",body:images.get(u.pathname)});
        if (u.pathname==="/api/v1/me") return route.fulfill({status:401});
        if (denied && u.pathname==="/api/v1/products") return route.fulfill({status:503});
        if (["/api/v1/products","/api/v1/filters"].includes(u.pathname)) return route.fulfill({json:api(u)});
      }
      blocked.push(u.pathname);
      return route.abort();
    });
    const sizes=[[320,920],[390,920],[768,920],[1440,920],[844,390],[768,320]];
    for(const lang of ["tr","en"]) for(const [width,viewportHeight] of sizes) {
      const tr=lang==="tr", grounds=new Set();
      await page.setViewportSize({width,height:viewportHeight});
      for(const theme of ["light","dark"]) for(const list of [false,true]) for(const reversed of [false,true]) {
        if (reversed) products.reverse();
        const start=origin+"/"+lang+"/catalog?"+new URLSearchParams(query);
        await page.goto(start);
        const rows=[];
        const next=page.getByRole("link",{name:tr?"Sonraki":"Next",exact:true,disabled:false});
        for(const last of [false,true]) {
          await page.locator("html[data-theme] ul[data-list]").waitFor();
          const storage=await page.evaluate(()=>["sessionStorage","localStorage"].map(key=>{
            try {
              const store=window[key];
              store.setItem("catalog.test","one");
              const value=store.getItem("catalog.test");
              store.removeItem("catalog.test");
              return value;
            } catch (error) {return error.name;}
          }));
          assert.deepEqual(storage,restricted?["SecurityError","SecurityError"]:["one","one"]);
          if(!last || restricted) {
            const button=name=>page.getByRole("button",{name,exact:true});
            const toggle=button(tr?"Koyu tema":"Dark theme");
            if(await toggle.getAttribute("aria-pressed")!==String(theme==="dark")) await toggle.click();
            const layout=button(list ? tr?"Liste":"List" : tr?"Izgara":"Grid");
            if(await layout.getAttribute("aria-pressed")!=="true") await layout.click();
          }
          const grid=page.locator('html[data-theme="'+theme+'"] ul[data-list="'+list+'"]');
          await grid.waitFor();
          const articles=grid.locator("article");
          const expected=last ? products.slice(limit) : products.slice(0,limit);
          const hasPhoto=expected.some(p=>p.photo);
          assert.equal(await articles.count(),expected.length);
          if(hasPhoto){
            await grid.locator("img").scrollIntoViewIfNeeded();
            await grid.locator('[data-artwork="ready"]').waitFor();
          }
          await page.evaluate(async()=>{await document.fonts.ready;});
          const collapsed=await articles.evaluateAll(measurements);
          const toggle = grid.locator("summary").filter({hasText:tr?"Kablolu · Bluetooth":"Wired · Bluetooth"});
          assert.equal(await toggle.count(),hasPhoto ? 1 : 0);
          if(hasPhoto) {
            await toggle.focus();
            await toggle.press("Enter");
          }
          const current=await articles.evaluateAll(measurements);
          grounds.add(current.ground);
          assert.deepEqual(current.cards.map(c=>c.name),expected.map(p=>p.variant.model));
          assert.deepEqual(current.cards.map(c=>c.target),expected.map(p=>"/"+lang+"/products/"+p.variant.id));
          assert.deepEqual(current.cards.map(c=>c.state),expected.map(p=>p.photo?"ready":"empty"));
          const links=current.cards.flatMap(c=>c.links);
          assert.deepEqual(links.map(l=>l.url).sort(),hasPhoto?[...external].sort():[]);
          if(hasPhoto) {
            assert.ok(current.cards.find(c=>c.state==="ready").text.includes(tr?"Kablosuz kulak içi":"Wireless in-ear"));
            for (const link of await grid.locator('a[href^="https:"]').all()) await link.click({trial:true});
          }
          if(current.overflow>1 || current.cards.some(c=>c.overflow>1)) failures.add("overflow");
          if(links.some(l=>!l.visible)) failures.add("clipped source");
          if(collapsed.overflow>1 || collapsed.cards.some(c=>c.overflow>1)) failures.add("collapsed overflow");
          if(hasPhoto) {
            const details=current.cards.find(c=>c.state==="ready");
            if(!details.text.includes(tr?"3,5 mm / 4,4 mm":"3.5 mm / 4.4 mm") ||
              !details.text.includes("2 × A2DC") || !details.text.includes("Bluetooth")) failures.add("connections");
            await toggle.press("Space");
            const closed=await articles.evaluateAll(measurements);
            if(closed.cards.some((card,i)=>Math.abs(card.height-collapsed.cards[i].height)>1) ||
              closed.cards.some(card=>card.text.includes("A2DC"))) failures.add("collapse");
          }
          rows.push(...collapsed.cards);
          if(!last) {
            const destination=new URL(await next.getAttribute("href"),origin);
            fields(destination,{...query,page:page2});
            assert.equal(destination.pathname,"/"+lang+"/catalog");
            await next.click();
            await page.waitForURL(destination.href);
          } else assert.equal(await next.count(),0);
        }
        const height=span(rows,"height"), frame=span(rows,"frame"), cardWidth=span(rows,"width");
        // The cards of one page share a height. A page without prices stays shorter instead of holding empty room.
        const [low,high]=span(rows.slice(0,limit),"height");
        if(high-low>1) failures.add("card height");
        if(frame[1]-frame[0]>1 || frame[0]<50) failures.add("artwork height");
        if(cardWidth[1]-cardWidth[0]>1) failures.add("card width");
        console.log(JSON.stringify({lang,width,viewportHeight,theme,list,reversed,restricted,height,frame,cardWidth,
          rowHeights:rows.map(c=>c.height),overflow:Math.max(...rows.map(c=>c.overflow)),links:rows.flatMap(c=>c.links).length}));
        if (reversed) products.reverse();
      }
      assert.equal(grounds.size,2);
    }
    assert.equal(docs.length,192);
    const start=origin+"/en/catalog?"+new URLSearchParams(query);
    const cards=page.locator("ul[data-list] article");
    const next=page.getByRole("link",{name:"Next",exact:true});
    const cardHeight=async()=>{
      await cards.first().waitFor();
      await page.evaluate(async()=>{await document.fonts.ready;});
      return cards.first().evaluate(el=>el.getBoundingClientRect().height);
    };
    const forward=async()=>{
      await next.click();
      await page.waitForURL(u=>u.searchParams.get("page")===page2);
      return cardHeight();
    };
    await page.clock.install();
    await page.setViewportSize({width:320,height:920});
    await page.goto(start);
    await page.getByRole("button",{name:"Grid",exact:true}).click();
    await page.locator('[data-artwork="ready"]').waitFor();
    const tall=await cardHeight();
    const firstCard=cards.first();
    await firstCard.locator("summary").click();
    const proof=firstCard.locator('a[href="https://a.example/device-plug"]');
    await proof.focus();
    assert.ok(await proof.evaluate(el=>document.activeElement===el));
    const all=products[0].fields;
    products[0].fields=all.slice(1);
    await page.clock.fastForward(15100);
    await proof.waitFor({state:"detached"});
    const title=firstCard.locator("a:has(h2)");
    assert.ok(await title.evaluate(el=>document.activeElement===el),"missing card focus");
    const button=firstCard.getByRole("button",{name:"Quick view "+products[0].variant.model,exact:true});
    await button.focus();
    const active=()=>button.evaluate(el=>document.activeElement===el);
    const before=await active();
    assert.ok(before);
    products[0].fields=all;
    await page.clock.fastForward(15100);
    await proof.waitFor({state:"attached"});
    const retained=await active();
    assert.ok(retained,"focus stolen on renewal");
    if(await proof.isVisible()) await firstCard.locator("summary").click();
    const impedance={...all[0],value:{kind:"impedance",unit:"ohm",number:32,revision:"v1",label:null,curve:null}};
    products[0].fields=[impedance,all[2]];
    await page.clock.fastForward(15100);
    await proof.waitFor({state:"detached"});
    assert.equal(await firstCard.locator("summary").innerText(),"Bluetooth","impedance is not a cable");
    products[0].fields=all;
    await page.clock.fastForward(15100);
    await proof.waitFor({state:"attached"});
    console.log("PASS proof focus",JSON.stringify({storageDenied:restricted,before,retained}));
    const last=await forward();
    await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent("pagehide",{persisted:true})));
    assert.equal(await cards.count(),0);
    await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true})));
    const resumed=await cardHeight();
    // One failed check keeps the cards. They leave when their time ends.
    denied=true;
    await page.clock.fastForward(15100);
    await page.waitForTimeout(200);
    assert.ok(await cards.count());
    for(let i=0;i<20&&!await page.getByRole("alert").count();i++){await page.clock.fastForward(15100);await page.waitForTimeout(100);}
    await page.getByRole("alert").waitFor();
    assert.equal(await cards.count(),0);
    denied=false;
    await page.clock.fastForward(15100);
    const recovered=await cardHeight();
    if(last>=tall || [resumed,recovered].some(h=>Math.abs(h-last)>1)) failures.add("renewal");
    await page.getByRole("button",{name:"List",exact:true}).click();
    await page.locator("ul[data-list=true]").waitFor();
    const compact=await cardHeight();
    if(compact>=tall-1) failures.add("layout reset");
    await page.setViewportSize({width:390,height:920});
    const resized=await cardHeight();
    await page.getByRole("button",{name:"Grid",exact:true}).click();
    await page.locator("ul[data-list=false]").waitFor();
    const wide=await cardHeight();
    if(wide<=resized+1) failures.add("grid reset");

    // More lines than a normal card must grow the row and expose the entire credit.
    products.reverse();
    photo.credit="Independent studio and photography collection for archival product documentation";
    products[limit].variant.model+=" Extended edition".repeat(8);
    await page.goto(start);
    const short=await cardHeight();
    await forward();
    await page.locator('[data-artwork="ready"]').waitFor();
    await cards.locator("summary").filter({hasText:"Wired · Bluetooth"}).click();
    const full=(await cards.evaluateAll(measurements)).cards[0];
    assert.equal(full.name,products[limit].variant.model);
    assert.ok(full.text.includes(photo.credit));
    assert.equal(full.links.length,external.length);
    if(full.height<=short+1 || full.overflow>1 || !full.links.every(l=>l.visible)) failures.add("larger successor");
    console.log(JSON.stringify({restricted,tall,last,resumed,recovered,compact,resized,wide,short,full:full.height,
      creditOverflow:full.overflow,hidden:full.links.filter(l=>!l.visible).length,errors:[...failures]}));
    assert.equal(docs.length,196);
    assert.deepEqual(blocked,[]);
    return failures;
  } finally {await ctx.close();}
}
