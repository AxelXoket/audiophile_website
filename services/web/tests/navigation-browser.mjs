import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { address, modelName, openSite, parallel, productReply, settled } from "./local-site.mjs";
import { googleSelection, homeMarket, pageTitle, rememberGoogle, sections, topPlace, workspaceUrl } from "../app/journey.ts";

// Exercise the header in a real browser: position, states, the travelling mark, page transitions and sign-in returns.
const started = performance.now(), site = await openSite();
const names = { tr:["Ana sayfa","Katalog","Koleksiyon","Premium"], en:["Home","Catalog","Collection","Premium"] };
const places = ["home","catalog","collection","premium"];
const checks = [];
const check = (name,run) => checks.push({name,run});
const open = async (role,options,path,answer) => {
  const ctx = await site.context(role,{viewport:{width:1280,height:800},hasTouch:false,...options},answer);
  const page = await ctx.newPage();
  await page.goto(address(path));
  await settled(page);
  return {ctx,page};
};
const current = page => page.locator("header [aria-current]").evaluateAll(nodes => nodes.map(node => [node.dataset.place,node.getAttribute("aria-current")]));
const markBox = page => page.locator("header [aria-current] > i").evaluate(node => {
  const {left,top,width,height} = node.getBoundingClientRect(); return {left,top,width,height}; });
const near = (a,b,tolerance = 1) => Math.abs(a-b) <= tolerance;

for (const lang of ["tr","en"]) check("one current item on every page, "+lang,async () => {
  const expected = { "/":["home","page"], "/catalog":["catalog","page"], "/products/one":["catalog","true"], "/compare":["catalog","true"],
    ...Object.fromEntries(Object.keys(sections).map(area => ["/"+area,[topPlace(area),area === topPlace(area) ? "page" : "true"]])) };
  const {ctx,page} = await open("premium",{},"/"+lang);
  for (const [path,item] of Object.entries(expected)) {
    await page.goto(address("/"+lang+(path === "/" ? "" : path)));
    await settled(page);
    assert.deepEqual(await current(page),[item],lang+path);
    // The tab carries the name of this page. A product page names its model once the page script has run.
    const general = pageTitle("/"+lang+(path === "/" ? "" : path));
    await page.waitForFunction(title => document.title === title,
      path === "/products/one" ? modelName("one")+" \u00b7 "+pageTitle("/") : general);
    assert.deepEqual(await page.locator("header nav a").allInnerTexts(),names[lang],lang+path);
    // The visible mark sits inside its own item and nowhere else.
    const [mark,link] = [await markBox(page),await page.locator("header [aria-current]").boundingBox()];
    assert.ok(near(mark.left,link.x) && near(mark.width,link.width),lang+path+" mark");
    assert.equal(await page.locator("header i").count(),1);
  }
  await ctx.close();
});

check("sign-in screens carry no site navigation",async () => {
  for (const width of [320,1280]) {
    const {ctx,page} = await open("guest",{viewport:{width,height:730}},"/tr/login");
    for (const path of ["/tr/login","/en/register"]) {
      await page.goto(address(path));
      await page.locator("form input[name=password]").waitFor();
      await settled(page);
      assert.equal(await page.locator("header nav").count(),0,path);
      assert.deepEqual(await current(page),[],path);
      assert.equal(await page.locator("header a").count(),3,path);
    }
    await ctx.close();
  }
});

check("the account page waits for the answer before it shows a layout",async () => {
  for (const role of ["guest","free"]) for (const width of [390,1280]) {
    let release, held = false;
    const answer = new Promise(done => { release = done; });
    const {ctx,page} = await open(role,{viewport:{width,height:730}},"/tr/collection",async (request,url) => {
      if (held && url.pathname === "/api/v1/me") await answer;
    });
    held = true;
    await page.goto(address("/tr/account"));
    await page.locator("main [data-signal]").first().waitFor();
    const header = () => page.locator("header a").allInnerTexts();
    const before = await header(), top = await page.locator("header").boundingBox();
    assert.deepEqual(await page.locator("main").getByRole("navigation").allInnerTexts(),[names.tr.join("\n")]);
    assert.equal(await page.locator("main form, main h2").count(),0);
    assert.deepEqual(await current(page),[["account","page"]]);
    release();
    await page.locator(role === "guest" ? "form input[name=password]" : "output").waitFor();
    assert.deepEqual(await header(),before);
    assert.deepEqual(await page.locator("header").boundingBox(),top);
    await ctx.close();
  }
});

check("an old catalog page restarts without an error screen",async () => {
  for (const lang of ["tr","en"]) {
    const first = address("/"+lang+"/catalog"), old = first+"&after=old";
    const {ctx,page} = await open("guest",{},"/"+lang);
    await page.goto(old);
    await page.waitForURL(url => url.href === first);
    await page.locator("article").first().waitFor();
    await ctx.close();
    // Without scripts the same document explains itself and offers the way on.
    const still = await site.context("guest",{javaScriptEnabled:false}), plain = await still.newPage();
    assert.equal((await plain.goto(old)).status(),409);
    assert.equal(await plain.locator("[role=alert]").count(),0);
    assert.equal(await plain.locator("h1").innerText(),names[lang][1]);
    assert.equal(new URL(await plain.locator("p[role=status] + a").getAttribute("href"),old).href,first);
    assert.equal(await plain.locator("header a[hreflang]").count(),1);
    await still.close();
  }
});

check("a catalog that stops answering offers its own address again, and a refused filter its way out",async () => {
  for (const [status,lang,said,name] of [[503,"tr","Katalog alınamadı.","Yeniden dene"],[422,"en","This filter is not valid.","Clear filters"]]) {
    const down = { now:false };
    const {ctx,page} = await open("guest",{},"/"+lang,(request,url) =>
      down.now && /^\/api\/v1\/(products|search)\b/.test(url.pathname) ? {status,contentType:"application/problem+json",body:"{}"} : undefined);
    await page.clock.install();
    const clean = address("/"+lang+"/catalog"), here = clean+"&q=studio";
    await page.goto(here); await settled(page);
    await page.locator("article").first().waitFor();
    down.now = true;
    await page.clock.fastForward(60_000);
    await page.getByText(said,{exact:true}).waitFor();
    const way = page.getByRole("link",{name,exact:true}), next = status === 503 ? here : clean;
    assert.equal(new URL(await way.getAttribute("href"),here).href,next);
    // The address that the page offers answers.
    down.now = false;
    await way.click();
    await page.locator("article").first().waitFor();
    assert.equal(page.url(),next);
    await ctx.close();
  }
});

check("a product that leaves the catalog gives the tab its general name back",async () => {
  const left = { now:false };
  const {ctx,page} = await open("guest",{},"/en",(request,url) =>
    left.now && url.pathname === "/api/v1/products/one" ? {status:404,contentType:"application/problem+json",body:"{}"} : undefined);
  await page.clock.install();
  await page.goto(address("/en/products/one")); await settled(page);
  await page.waitForFunction(title => document.title === title,modelName("one")+" \u00b7 "+pageTitle("/"));
  left.now = true;
  await page.clock.fastForward(60_000);
  await page.waitForFunction(title => document.title === title,pageTitle("/en/products/one"));
  await ctx.close();
});

check("an open catalog page that expires restarts without an error",async () => {
  for (const lang of ["tr","en"]) {
    const first = address("/"+lang+"/catalog"), alerts = [];
    const {ctx,page} = await open("guest",{},"/"+lang);
    await page.clock.install();
    await page.exposeFunction("report",text => alerts.push(text));
    await page.addInitScript(() => new MutationObserver(() => {
      for (const node of document.querySelectorAll("[role=alert]")) window.report(node.textContent);
      if (document.querySelector("h1 + p[role=status]")) window.report("restart");
    }).observe(document,{subtree:true,childList:true}));
    await page.goto(first+"&after=fresh"); await settled(page);
    await ctx.route("**/api/v1/products?**after=fresh**",route => route.fulfill({status:409,body:""}));
    await page.clock.fastForward(60_000);
    await page.waitForURL(url => url.href === first);
    await page.locator("article").first().waitFor();
    assert.deepEqual([...new Set(alerts)],["restart"]);
    await ctx.close();
  }
});

check("hover, press, focus and current look different in both themes",async () => {
  for (const theme of ["light","dark"]) {
    const {ctx,page} = await open("guest",{theme},"/tr/catalog");
    const link = page.locator("header a[data-place=collection]");
    const look = () => link.evaluate(node => {
      const css = getComputedStyle(node), line = getComputedStyle(node,"::after");
      return JSON.stringify([css.color,css.transform,css.outlineStyle,line.transform,line.opacity,!!node.querySelector("i")]);
    });
    const rest = await look();
    await link.hover(); await page.waitForTimeout(450);
    const hover = await look();
    await page.mouse.down(); await page.waitForTimeout(350);
    const press = await look();
    await page.mouse.move(640,500); await page.mouse.up(); await page.waitForTimeout(450);
    await page.locator("header a[data-place=catalog]").focus();
    await page.keyboard.press("Tab"); await page.waitForTimeout(100);
    const focus = await look();
    await page.goto(address("/tr/collection")); await settled(page); await page.waitForTimeout(450);
    const active = await look();
    assert.equal(new Set([rest,hover,press,focus,active]).size,5,theme+" "+[rest,hover,press,focus,active].join("\n"));
    assert.equal(new Set([rest,hover,press].map(look => JSON.parse(look)[0])).size,3,theme+" colors");
    await ctx.close();
  }
});

check("a page shown again returns the mark, also within the task of the press",async () => {
  const {ctx,page} = await open("guest",{viewport:{width:1280,height:730}},"/tr/catalog");
  const from = await markBox(page);
  // The page is shown again before the press has finished its own task, so no timer of the press has run.
  await page.evaluate(() => addEventListener("click",event => {
    event.preventDefault();
    window.moved = document.querySelector("header [aria-current] > i").hasAttribute("style");
    dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true}));
  }));
  await page.locator("header a[data-place=premium]").click();
  assert.equal(await page.evaluate(() => window.moved),true,"the press moved the mark");
  // A mark that has only begun to move is still near its start. Its place counts once it is at rest.
  await page.waitForFunction(left => {
    const mark = document.querySelector("header [aria-current] > i");
    return !mark.hasAttribute("style") && !mark.getAnimations().length && Math.abs(mark.getBoundingClientRect().left-left) < 1;
  },from.left,{timeout:3000});
  await ctx.close();
});

check("a press carries the mark to the chosen item",async () => {
  for (const width of [320,768,1280]) {
    const {ctx,page} = await open("guest",{viewport:{width,height:730}},"/tr/catalog");
    const from = await markBox(page);
    // Step through the transition that the press starts. The result does not depend on the frame rate.
    await page.evaluate(() => {
      const mark = document.querySelector("header [aria-current] > i");
      addEventListener("click",event => {
        event.preventDefault();
        if (window.path) return;
        const moves = mark.getAnimations(); window.path = [];
        for (let step = 0; step <= 10; step++) {
          for (const move of moves) { move.pause(); move.currentTime = move.effect.getComputedTiming().endTime*step/10; }
          window.path.push(mark.getBoundingClientRect().left);
        }
        for (const move of moves) move.finish();
      });
    });
    const target = page.locator("header a[data-place=premium]"), goal = await target.boundingBox();
    await target.click();
    const path = await page.evaluate(() => window.path), arrived = await markBox(page);
    assert.ok(near(arrived.left,goal.x) && near(arrived.width,goal.width) && near(arrived.top,goal.y),width+" arrived");
    const between = path.filter(x => x > from.left+2 && x < goal.x-2);
    assert.ok(new Set(between.map(Math.round)).size >= 5,width+" steps "+path);
    assert.ok(path.every((x,i) => !i || x >= path[i-1]-1),width+" direction "+path);
    assert.deepEqual(await current(page),[["catalog","page"]]);
    // A page restored from history shows its own item again.
    await page.evaluate(() => dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true})));
    await page.waitForFunction(left => Math.abs(document.querySelector("header [aria-current] > i").getBoundingClientRect().left-left) < 1,from.left);
    // A modified press opens another tab and leaves this page alone.
    await target.evaluate(node => node.dispatchEvent(new MouseEvent("click",{bubbles:true,cancelable:true,ctrlKey:true})));
    await page.waitForTimeout(80);
    assert.ok(near((await markBox(page)).left,from.left),width+" modified press");
    await ctx.close();
  }
});

check("the mark follows a cancelled and a replaced navigation",async () => {
  let release; const answer = new Promise(done => { release = done; });
  const {ctx,page} = await open("guest",{},"/tr/catalog",async (request,url) => {
    if (request.isNavigationRequest() && /premium|collection|products/.test(url.pathname)) await answer;
  });
  // Playwright waits for a pending document, so the page itself makes and measures each step.
  const seen = await page.evaluate(async () => {
    const link = place => document.querySelector("header a[data-place="+place+"]");
    const after = async delay => {
      await new Promise(done => setTimeout(done,delay));
      const left = document.querySelector("header [aria-current] > i").getBoundingClientRect().left;
      return ["catalog","collection","premium"].find(place => Math.abs(link(place).getBoundingClientRect().left-left) < 1);
    };
    const steps = [];
    link("premium").click(); steps.push(await after(500));
    window.stop(); steps.push(await after(500));
    link("premium").click(); steps.push(await after(500));
    link("collection").click(); steps.push(await after(500), await after(300));
    window.stop(); steps.push(await after(500));
    // The first press may also be a link outside the header.
    document.querySelector("article a[href*='/products/']").click(); steps.push(await after(200));
    link("collection").click(); steps.push(await after(500), await after(300));
    window.stop(); steps.push(await after(500));
    return steps;
  });
  assert.deepEqual(seen,["premium","catalog","premium","collection","collection","catalog","catalog","collection","collection","catalog"]);
  // The page itself may stop an attempt during the press.
  const own = await markBox(page), moved = page.locator("header[data-leaving]");
  await page.evaluate(() => navigation.addEventListener("navigate",event => {
    window.stopped = document.querySelector("header").dataset.leaving; event.preventDefault(); },{once:true}));
  await page.locator("header a[data-place=premium]").click();
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => window.stopped),"true");
  assert.equal(await moved.count(),0);
  assert.ok(near((await markBox(page)).left,own.left),"stopped");
  release();
  // The open section has no other document to go to.
  await page.goto(address("/tr/collection"));
  await settled(page);
  const link = page.locator("header a[data-place=collection]");
  await link.click(); await link.click();
  await page.waitForTimeout(100);
  assert.equal(await page.locator("header[data-leaving]").count(),0);
  await ctx.close();
});

check("documents cross-fade, also when the later stylesheet is slow, and stay still on request",async () => {
  const late = readdirSync("build/client/assets").filter(file => file.endsWith(".css"));
  assert.ok(late.length >= 2);
  for (const reducedMotion of ["no-preference","reduce"]) for (const slow of [undefined,...late]) {
    const {ctx,page} = await open("premium",{reducedMotion},"/tr/collection",async (request,url) => {
      if (slow && url.pathname.endsWith(slow)) await new Promise(done => setTimeout(done,250));
    });
    const seen = [];
    await page.exposeFunction("report",value => seen.push(value));
    await page.addInitScript(() => addEventListener("pagereveal",event => {
      if (!event.viewTransition) return void window.report([]);
      event.viewTransition.ready.then(() => window.report(document.getAnimations().filter(item => item.playState === "running")
        .map(item => item.effect.pseudoElement).filter(name => name?.startsWith("::view-transition")).sort()),() => window.report("failed")); }));
    await page.locator("header a[data-place=premium]").click();
    await page.waitForURL("**/tr/premium**");
    await settled(page);
    await page.waitForTimeout(500);
    assert.equal(seen.length,1,[reducedMotion,slow].join());
    // The next page fades in, the last one stays still below it, and the mark travels on its own.
    for (const name of ["::view-transition-new(root)","::view-transition-group(nav-mark)"])
      assert.equal(seen[0].includes(name),reducedMotion === "no-preference",[reducedMotion,slow,name,seen[0]].join());
    assert.ok(!seen[0].includes("::view-transition-old(root)"),"old page");
    await ctx.close();
  }
});

check("the account item follows the session without moving its neighbours",async () => {
  const user = async (role,label,path) => {
    const {ctx,page} = await open(role,{},"/tr");
    const account = page.locator("header div > a[aria-label]");
    await page.waitForFunction(label => document.querySelector("header div > a[aria-label]")?.ariaLabel === label,label);
    assert.equal(new URL(await account.getAttribute("href"),"https://local.test").pathname,path);
    const box = await account.boundingBox();
    await ctx.close();
    return box;
  };
  const [guest,member] = [await user("guest","Giriş yap","/tr/login"),await user("free","Hesabım","/tr/account")];
  assert.deepEqual(guest,member);
  // Another tab signs in and out. Both pages that know the session follow it.
  for (const path of ["/tr","/tr/catalog"]) {
    let signed = false;
    const {ctx,page} = await open("free",{},path,(request,url) =>
      url.pathname === "/api/v1/me" && !signed ? {status:401,headers:{"Cache-Control":"private, no-store"},body:""} : undefined);
    for (const label of ["Giriş yap","Hesabım","Giriş yap"]) {
      await page.locator('header div > a[aria-label="'+label+'"]').waitFor();
      signed = !signed;
      await page.evaluate(() => new BroadcastChannel("account-change").postMessage("refresh"));
    }
    await ctx.close();
  }
});

check("the home market form refuses in the page's language",async () => {
  for (const lang of ["tr","en"]) {
    const tr = lang === "tr", {ctx,page} = await open("guest",{},"/"+lang);
    const form = page.locator("form[role=search]"), field = name => form.locator("input[name="+name+"]");
    const told = name => field(name).evaluate(node => node.validationMessage);
    const send = () => form.locator("button[type=submit]").click();
    await form.locator("summary").click();
    await field("market").fill("x"); await send();
    assert.equal(await told("market"),tr ? "İki harfli ülke kodu yaz, örnek TR." : "Enter a two-letter country code, such as TR.");
    await field("market").fill(""); await send();
    assert.equal(await told("market"),tr ? "Bu alanı doldur." : "Fill in this field.");
    await field("market").fill("DE"); await field("currency").fill("xx"); await send();
    assert.deepEqual([await told("market"),await told("currency")],
      ["",tr ? "Üç harfli para birimi yaz, örnek TRY." : "Enter a three-letter currency, such as TRY."]);
    // A corrected value is judged afresh and the form goes on.
    await field("currency").fill("EUR"); await send();
    await page.waitForURL(url => url.pathname === "/"+lang+"/catalog" && url.searchParams.get("market") === "DE" && url.searchParams.get("currency") === "EUR");
    await ctx.close();
  }
});
check("Back and Forward between two places of one page stay with the browser",async () => {
  for (const lang of ["tr","en"]) {
    const asked = [], tr = lang === "tr";
    const {ctx,page} = await open("guest",{viewport:{width:1280,height:800}},"/"+lang,
      (request,url) => { if (url.pathname.endsWith(".data")) asked.push(url.pathname); });
    const top = () => page.evaluate(() => Math.round(document.getElementById("guide").getBoundingClientRect().top));
    const inGuide = () => page.waitForFunction(() => location.hash === "#guide" && document.getElementById("guide")?.getBoundingClientRect().top < 100);
    const far = await top();
    await page.getByRole("link",{name:tr ? /Rehberi tanı/ : /Inside the guide/}).click();
    await inGuide();
    await page.goBack();
    await page.waitForFunction(() => location.hash === "" && scrollY === 0);
    // The home page is still there, at its top, and nothing asked the server for it again.
    assert.equal(await top(),far,lang);
    assert.deepEqual(await page.locator("header nav a").allInnerTexts(),names[lang]);
    assert.equal(await page.getByRole("alert").count(),0,lang);
    await page.goForward();
    await inGuide();
    // A reload keeps the reader in the guide.
    await page.reload(); await settled(page);
    await inGuide();
    // A card of the catalog is such a place too.
    await page.goto(address("/"+lang+"/catalog")); await settled(page);
    await page.evaluate(() => { location.hash = "card-one"; });
    await page.goBack();
    await page.waitForFunction(() => location.hash === "");
    await page.locator("#card-one").waitFor();
    assert.equal(await page.getByRole("alert").count(),0,lang);
    assert.deepEqual(asked,[],lang);
    await ctx.close();
  }
});
check("the home page shows the saved models only while it is visible",async () => {
  const headers = {"Cache-Control":"private, no-store","X-Session-Scope":"F".repeat(64)};
  let rows = ["one","two"].map(variantId => ({variantId,available:true})), signed = true;
  const {ctx,page} = await open("free",{},"/tr",(request,url) =>
    url.pathname === "/api/v1/me" && !signed ? {status:401,headers,body:""} :
    url.pathname === "/api/v1/collection" ? rows ? {headers,json:rows} : {status:503,headers,body:""} : undefined);
  const band = page.locator("div:has(> div > h2):has(> a)").last(), neutral = "Beğendiklerini bir arada tut.", says = text => band.filter({hasText:text}).waitFor();
  const link = async () => new URL(await band.locator("a").last().getAttribute("href"),address("/tr")).pathname;
  const signal = name => page.evaluate(name => new BroadcastChannel(name).postMessage("refresh"),name);
  const hide = value => page.evaluate(value => {
    Object.defineProperty(document,"hidden",{configurable:true,value}); document.dispatchEvent(new Event("visibilitychange")); },value);
  await says("2 model kayıtlı."); assert.equal(await link(),"/tr/collection");
  rows = [...rows,{variantId:"three",available:true}]; await signal("catalog-saved");
  await says("3 model kayıtlı.");
  await hide(true); await says(neutral);
  assert.ok(!(await page.content()).includes("model kayıtlı"));
  rows = null; await hide(false); await page.waitForTimeout(300);
  assert.ok((await band.innerText()).includes(neutral)); assert.equal(await link(),"/tr/collection");
  rows = []; await signal("account-change");
  await says("İlk modelini kaydet."); await says("Henüz kayıtlı model yok."); assert.equal(await link(),"/tr/catalog");
  signed = false; await signal("account-change");
  await says("İlk seçkini oluştur."); assert.equal(await link(),"/tr/register");
  // The filled button keeps a readable label while the pointer rests on it.
  for (const dark of [false,true]) {
    if (dark) await page.locator("header button[aria-pressed]").click();
    await band.locator("a").last().hover(); await page.waitForTimeout(500);
    const ratio = await band.locator("a").last().evaluate(node => {
      const light = color => { const [r,g,b] = color.match(/[\d.]+/g).map(value => value/255)
        .map(value => value <= .04045 ? value/12.92 : ((value+.055)/1.055)**2.4); return r*.2126+g*.7152+b*.0722; };
      const css = getComputedStyle(node), [low,high] = [light(css.color),light(css.backgroundColor)].sort((a,b) => a-b);
      return node.matches(":hover") ? (high+.05)/(low+.05) : 0;
    });
    assert.ok(ratio >= 4.5,"hover "+dark+" "+ratio);
  }
  await ctx.close();
});

check("sign-in opens the home page and keeps a chosen section",async () => {
  const page0 = homeMarket("tr"), watch = workspaceUrl("watches",page0,["one"]);
  for (const [entry,target] of [["/tr/login","/tr"],["/en/login","/en"],["/tr/login#section=watches&"+watch.split("#")[1],watch],["/account","/"]]) {
    let signed = false;
    const {ctx,page} = await open("guest",{},"/tr/register",(request,url) => {
      if (url.pathname === "/auth/login") { signed = true; return {status:204,headers:{"Cache-Control":"private, no-store"},body:""}; }
    });
    await page.goto(address("/tr")); await page.goto(new URL(entry,address("/tr")).href);
    await page.locator("input[name=identifier]").fill("listener");
    await page.locator("input[name=password]").fill("synthetic password");
    await page.locator("button[type=submit]:enabled").click();
    const expected = new URL(target,address("/tr")).href;
    await page.waitForURL(url => url.href === expected);
    assert.ok(signed);
    await ctx.close();
  }
  // Human verification leaves script state behind, so a later account change reloads the page.
  // The page hears its own sign-in too, and that must not cancel the way home.
  let tries = 0, documents = 0;
  const {ctx,page} = await open("guest",{},"/tr/login",(request,url) => {
    if (request.isNavigationRequest() && url.pathname === "/tr/login") documents++;
    if (url.pathname !== "/auth/login") return;
    if (tries++) return {status:204,headers:{"Cache-Control":"private, no-store"},body:""};
    return {status:403,headers:{"Cache-Control":"private, no-store"},contentType:"application/problem+json",
      body:JSON.stringify({code:"captcha_required",action:"login",siteKey:"test"})};
  });
  await page.route("https://challenges.cloudflare.com/**",route => route.fulfill({contentType:"text/javascript",
    body:"window.turnstile={render(node,options){options.callback('synthetic');return 'one'},remove(){}}"}));
  // A slow answer leaves time for anything that would replace the navigation.
  await page.route(url => url.pathname === "/tr",async route => { await new Promise(done => setTimeout(done,300)); await route.fallback(); });
  await page.locator("input[name=identifier]").fill("listener");
  await page.locator("input[name=password]").fill("synthetic password");
  await page.locator("button[type=submit]:enabled").click();
  await page.getByText("Doğrulamayı tamamlayıp yeniden dene.",{exact:true}).waitFor();
  await page.locator("button[type=submit]:enabled").click();
  await page.waitForURL(address("/tr"));
  assert.deepEqual([tries,documents],[2,1]);
  await ctx.close();
});

const quiet = {"Cache-Control":"private, no-store"};
// The names of the stored values come from the page's own code.
const stored = save => { const held = []; save({setItem:(...pair) => held.push(pair),getItem:() => null,removeItem() {}}); return held[0][0]; };
const selectionKey = stored(store => googleSelection("save",new URL(workspaceUrl("watches",homeMarket("tr"),["one"]),"https://local.test"),store));
const rememberKey = stored(store => rememberGoogle("save",store));
const refused = (status,when) => (request,url) => when() && url.pathname === "/api/v1/me" ? {status,headers:quiet,body:""} : undefined;
const announce = page => page.evaluate(() => { const channel = new BroadcastChannel("account-change"); channel.postMessage("refresh"); channel.close(); });
const keep = (page,value) => page.evaluate(([key,value]) => { if (value) sessionStorage.setItem(key,value); },[selectionKey,value]);
const kept = page => page.evaluate(key => sessionStorage.getItem(key),selectionKey);
const watchPlace = () => {
  const market = homeMarket("tr"), link = workspaceUrl("watches",market,["one"]);
  return {link,saved:() => JSON.stringify({area:"watches",...market,ids:["one"],time:Date.now()})};
};
const reaches = (page,target) => { const expected = new URL(target,address("/tr")).href; return page.waitForURL(url => url.href === expected); };
// The session exists only after the sign-in step answers, as it does behind the real gateway.
const signsIn = step => {
  const state = {signed:false,posts:0};
  return [state,(request,url) => {
    if (url.pathname === step) { state.signed = true; state.posts++; return step === "/auth/google" ?
      {status:303,headers:{...quiet,Location:"/account#signed-in"},body:""} : {status:204,headers:quiet,body:""}; }
    if (!state.signed && url.pathname === "/api/v1/me") return {status:401,headers:quiet,body:""};
  }];
};

check("a member leaves /account for the account page",async () => {
  for (const [role,entry] of [["premium","/account"],["free","/account"],["premium","/account?verify=google"],
    ["premium","/account?factor=required"],["premium","/account?verify=google#signed-in"],
    ["premium","/account#market=DE&shipTo=FR&currency=EUR"]]) {
    const documents = [];
    const {ctx,page} = await open(role,{},"/tr",(request,url) => { if (request.isNavigationRequest()) documents.push(url.pathname+url.search); });
    // A choice to stay signed in with Google belongs to a sign-in that is over.
    await page.evaluate(key => sessionStorage.setItem(key,String(Date.now())),rememberKey);
    await page.goto(address(entry),{waitUntil:"commit"});
    await page.waitForURL(address("/en/account"));
    await page.getByText("Signed in",{exact:true}).waitFor();
    assert.deepEqual(documents,["/tr",entry.split("#")[0],"/en/account"],role+" "+entry);
    assert.equal(await page.evaluate(key => sessionStorage.getItem(key),rememberKey),null,role+" "+entry);
    // The fixed address leaves no entry behind, so Back opens the page before it.
    await page.goBack();
    await page.waitForURL(address("/tr"));
    await ctx.close();
  }
  // A place saved in this tab before Google still decides, also when the session came from another tab.
  {
    const {link,saved} = watchPlace(), {ctx,page} = await open("premium",{},"/tr");
    await keep(page,saved());
    await page.goto(address("/account?verify=google"),{waitUntil:"commit"});
    await reaches(page,link);
    assert.equal(await kept(page),null);
    await ctx.close();
  }
  // An account that could not be read offers another try, and the answer then leads on.
  {
    let down = true;
    const {ctx,page} = await open("premium",{},"/tr",refused(503,() => down));
    await page.goto(address("/account"));
    await page.getByText("The account service is not answering right now.",{exact:true}).waitFor();
    down = false;
    await page.getByRole("button",{name:"Retry",exact:true}).click();
    await page.waitForURL(address("/en/account"));
    await ctx.close();
  }
  // A guest on the fixed address hears a sign-in from another tab and leaves too.
  {
    let guest = true;
    const {ctx,page} = await open("premium",{},"/account",refused(401,() => guest));
    await page.locator("input[name=password]").waitFor();
    const other = await ctx.newPage();
    await other.goto(address("/tr"));
    guest = false;
    await announce(other);
    await page.waitForURL(address("/en/account"));
    await ctx.close();
  }
  // A way onward that never answers leaves a link, so the page is no dead end.
  {
    let held = true;
    const {ctx,page} = await open("premium",{},"/tr",(request,url) => held && url.pathname === "/en/account" ? {status:204,headers:quiet,body:""} : undefined);
    await page.goto(address("/account"),{waitUntil:"commit"});
    const onward = page.getByRole("link",{name:"Continue",exact:true});
    // An ordinary redirect is over before the link shows.
    const waits = page.locator("a[href='/en/account']:not(header a)");
    await waits.waitFor({state:"attached"});
    assert.deepEqual(await waits.evaluate(node => node.getAnimations().map(motion =>
      [motion.effect.getComputedTiming().duration >= 1000,motion.effect.getKeyframes()[0].visibility])),[[true,"hidden"]]);
    await onward.waitFor();
    assert.equal(page.url(),address("/account"));
    held = false;
    await onward.click();
    await page.waitForURL(address("/en/account"));
    await ctx.close();
  }
  // A guest signs in on the fixed address, so it stays.
  const {ctx,page} = await open("guest",{},"/account");
  await page.locator("input[name=password]").waitFor();
  await page.getByText("Signed out",{exact:true}).waitFor();
  assert.equal(page.url(),address("/account"));
  await ctx.close();
});

check("a member who opens a sign-in address is taken to the page behind it",async () => {
  const {link} = watchPlace();
  // The plain address leads to the account page. An address that names a section leads to that section.
  for (const [entry,target] of [["/tr/login","/tr/account"],["/en/register","/en/account"],["/tr/login#section=watches&"+link.split("#")[1],link]]) {
    const documents = [];
    const {ctx,page} = await open("premium",{},"/tr",(request,url) => { if (request.isNavigationRequest()) documents.push(url.pathname); });
    await page.goto(address(entry),{waitUntil:"commit"});
    await page.waitForURL(url => url.pathname === target.split("#")[0]);
    if (target.includes("#")) assert.equal(page.url(),new URL(target,address("/tr")).href);
    await settled(page);
    assert.deepEqual(documents,["/tr",entry.split("#")[0],target.split("#")[0]],entry);
    // The sign-in address has left the history, so Back leads to the page before it.
    await page.goBack();
    assert.equal(new URL(page.url()).pathname,"/tr",entry);
    await ctx.close();
  }
});

check("a Google return on /account follows the saved selection",async () => {
  const {link,saved} = watchPlace(), market = homeMarket("tr");
  // The callback returns to one fixed address. The saved public selection decides where it leads.
  for (const [value,target] of [[JSON.stringify({area:"account",...market,ids:[],time:Date.now()}),"/tr"],[saved(),link],[null,"/"]]) {
    const documents = [];
    const {ctx,page} = await open("premium",{},"/tr",(request,url) => { if (request.isNavigationRequest()) documents.push(url.pathname); });
    await keep(page,value);
    await page.goto(address("/account")+"#signed-in",{waitUntil:"commit"});
    await reaches(page,target);
    assert.equal(await kept(page),null);
    assert.deepEqual(documents,["/tr","/account",target.split("#")[0]],target);
    await ctx.close();
  }
  // The way to the saved place is slow here. An account change heard meanwhile must not choose another address.
  const {ctx,page} = await open("premium",{},"/tr");
  await keep(page,saved());
  // The page announces the change itself, just after it drops the return mark. A script from here cannot run in that gap.
  await page.addInitScript(() => {
    const replace = history.replaceState.bind(history);
    history.replaceState = (...args) => {
      replace(...args);
      if (location.pathname === "/account" && !location.hash) setTimeout(() => {
        const channel = new BroadcastChannel("account-change"); channel.postMessage("refresh"); channel.close();
        sessionStorage.setItem("announced","1");
      },100);
    };
  });
  await page.route(url => url.pathname === "/tr/watches",async route => { await new Promise(done => setTimeout(done,900)); await route.fallback(); });
  await page.goto(address("/account")+"#signed-in",{waitUntil:"commit"});
  await page.waitForURL(url => url.pathname !== "/account");
  assert.equal(page.url(),new URL(link,address("/tr")).href);
  assert.equal(await page.evaluate(() => sessionStorage.getItem("announced")),"1");
  await ctx.close();
  // Google started on the fixed address saves no place, so its return opens the home page.
  {
    const [state,answer] = signsIn("/auth/google");
    const {ctx,page} = await open("premium",{},"/account",answer);
    await page.locator("form[action='/auth/google'] button:enabled").click();
    await reaches(page,"/");
    assert.equal(state.posts,1);
    await ctx.close();
  }
  // The return tells the other tabs, so a page that was open for a guest shows the member.
  {
    let guest = true;
    const {ctx:tabs,page:waiting} = await open("premium",{},"/tr/collection",refused(401,() => guest));
    const invitation = waiting.getByText("Kişisel alanına erişmek için giriş yap.",{exact:true});
    await invitation.waitFor();
    const back = await tabs.newPage();
    guest = false;
    await back.goto(address("/account")+"#signed-in",{waitUntil:"commit"});
    await reaches(back,"/");
    await invitation.waitFor({state:"detached"});
    await tabs.close();
  }
});

check("the Google verification steps stay on /account",async () => {
  // Human verification before Google. The form waits on the fixed address and posts the token.
  {
    const [state,answer] = signsIn("/auth/google");
    const {ctx,page} = await open("premium",{},"/tr",answer);
    await page.route("https://challenges.cloudflare.com/**",route => route.fulfill({contentType:"text/javascript",
      body:"window.turnstile={render(node,options){options.callback('synthetic');return 'one'},remove(){}}"}));
    await page.goto(address("/account?verify=google"));
    const form = page.locator("form[action='/auth/google']");
    await form.locator("button:enabled").waitFor();
    // The page keeps the step in its history entry and shows the plain address.
    assert.equal(page.url(),address("/account"));
    assert.equal(await form.locator("input[name=captcha]").inputValue(),"synthetic");
    assert.equal(await page.getByText("Signed out",{exact:true}).count(),1);
    await form.locator("button").click();
    await reaches(page,"/");
    assert.equal(state.posts,1);
    await ctx.close();
  }
  // The second step after Google. The code opens the home page, never the account page.
  {
    const [state,answer] = signsIn("/auth/factor");
    const {ctx,page} = await open("premium",{},"/tr",answer);
    // A slow answer leaves time for anything that would replace the navigation.
    await page.route(url => url.pathname === "/",async route => { await new Promise(done => setTimeout(done,300)); await route.fallback(); });
    await page.goto(address("/account?factor=required"));
    await page.locator("input[name=code]").fill("123456");
    assert.equal(page.url(),address("/account"));
    assert.equal(await page.locator("input[name=password]").count(),0);
    await page.locator("button[type=submit]:enabled").click();
    await reaches(page,"/");
    assert.equal(state.posts,1);
    await ctx.close();
  }
});

check("a selection saved before Google survives both verification steps",async () => {
  const {link,saved} = watchPlace();
  // Through human verification: the saved place waits while the form posts, and the return consumes it.
  {
    const [state,answer] = signsIn("/auth/google"), value = saved();
    const {ctx,page} = await open("premium",{},"/tr",answer);
    await page.route("https://challenges.cloudflare.com/**",route => route.fulfill({contentType:"text/javascript",
      body:"window.turnstile={render(node,options){options.callback('synthetic');return 'one'},remove(){}}"}));
    await keep(page,value);
    await page.goto(address("/account?verify=google"));
    const send = page.locator("form[action='/auth/google'] button:enabled");
    await send.waitFor();
    assert.equal(await kept(page),value);
    await send.click();
    await reaches(page,link);
    assert.equal(state.posts,1);
    assert.equal(await kept(page),null);
    await ctx.close();
  }
  // Through the second step: the code leads to the saved place.
  {
    const [state,answer] = signsIn("/auth/factor"), value = saved();
    const {ctx,page} = await open("premium",{},"/tr",answer);
    await keep(page,value);
    await page.goto(address("/account?factor=required"));
    await page.locator("input[name=code]").waitFor();
    assert.equal(await kept(page),value);
    await page.locator("input[name=code]").fill("123456");
    await page.locator("button[type=submit]:enabled").click();
    await reaches(page,link);
    assert.equal(state.posts,1);
    assert.equal(await kept(page),null);
    await ctx.close();
  }
});

check("an address without a page shows the header and the way back",async () => {
  // A word that is no language has no pages either, whatever follows it.
  for (const [path,lang] of [["/tr/yok","tr"],["/en/none","en"],["/none","en"],["/de/login","en"],["/de/catalog","en"]]) {
    const tr = lang === "tr", {ctx,page} = await open("free",{},path);
    assert.equal((await page.reload()).status(),404);
    await settled(page);
    assert.equal(await page.locator("h1").innerText(),tr ? "Sayfa bulunamadı" : "Page not found");
    assert.equal(await page.title(),(tr ? "Sayfa bulunamadı" : "Page not found")+" \u00b7 The Audiophile Catalog");
    assert.deepEqual(await page.locator("header nav a").allInnerTexts(),names[lang]);
    assert.equal(await page.locator("header a[hreflang]").getAttribute("href"),tr ? "/en" : "/tr");
    // No header item claims this page, and the account item knows the member.
    assert.deepEqual(await current(page),[]);
    await page.waitForFunction(label => document.querySelector("header div > a[aria-label]")?.ariaLabel === label,tr ? "Hesabım" : "Account");
    await page.getByRole("link",{name:tr ? "Kataloğa git" : "Open the catalog",exact:true}).click();
    await page.waitForURL(url => url.pathname === "/"+lang+"/catalog");
    await ctx.close();
  }
});

check("a page that fails to draw offers another try and the way home",async () => {
  // The address without a language has its own place for a failed page.
  for (const [path,lang,theme] of [["/tr","tr","light"],["/en","en","dark"],["/","en","light"]]) {
    const tr = lang === "tr", ctx = await site.context("guest",{viewport:{width:1280,height:800},hasTouch:false,theme});
    const page = await ctx.newPage();
    // The home page builds an observer after it is drawn. Here that fails until the fault is mended.
    await page.addInitScript(() => {
      if (!sessionStorage.getItem("mended")) window.IntersectionObserver = class { constructor() { throw new Error("synthetic"); } };
    });
    await page.goto(address(path));
    await page.getByRole("alert").filter({hasText:tr ? "Bir hata oluştu. Yeniden dene." : "Something went wrong. Try again."}).waitFor();
    assert.equal(await page.locator("h1").innerText(),tr ? "Sayfa açılamadı" : "This page could not open");
    assert.equal(await page.locator("html").getAttribute("lang"),lang);
    // The failed page keeps the reader's theme, though the header that set it is gone.
    await page.waitForFunction(theme => document.documentElement.dataset.theme === theme,theme);
    assert.equal(new URL(await page.getByRole("link",{name:tr ? "Ana sayfaya dön" : "Back to home",exact:true}).getAttribute("href"),address("/")).pathname,"/"+lang);
    await page.evaluate(() => sessionStorage.setItem("mended","1"));
    await page.getByRole("button",{name:tr ? "Yeniden dene" : "Retry",exact:true}).click();
    await page.locator("header nav a").first().waitFor();
    await settled(page);
    assert.equal(await page.getByRole("alert").count(),0);
    assert.equal(page.url(),address(path));
    await ctx.close();
  }
});

check("every page shows its own content when the stylesheet fails",async () => {
  const bare = (request,url) => url.pathname.endsWith(".css") ? {status:503} : undefined;
  const opened = async (role,path,answer) => {
    const ctx = await site.context(role,{viewport:{width:1280,height:800},hasTouch:false},answer);
    const page = await ctx.newPage();
    await page.goto(address(path));
    return {ctx,page};
  };
  for (const [role,path] of [["free","/en"],["guest","/en/login"],["guest","/tr/register"],["free","/en/collection"],
    ["free","/tr/catalog"],["free","/en/products/one"],["free","/tr/compare"]]) {
    const tr = path.startsWith("/tr"), [styled,plain] = await Promise.all([opened(role,path),opened(role,path,bare)]);
    await settled(styled.page);
    // Each of these appears only after the page has drawn itself in the browser: the member in the header, the Google form.
    await plain.page.locator(role === "guest" ? 'form[action="/auth/google"]' :
      'header div > a[aria-label="'+(tr ? "Hesabım" : "Account")+'"]').waitFor({state:"attached"});
    const heading = await styled.page.locator("h1").first().textContent();
    assert.ok(heading,path);
    await plain.page.locator("h1").filter({hasText:heading}).first().waitFor({state:"attached"});
    assert.equal(await plain.page.getByRole("alert").count(),await styled.page.getByRole("alert").count(),path);
    if (await styled.page.locator("main form").count()) await plain.page.locator("main form").first().waitFor({state:"attached"});
    await Promise.all([styled.ctx.close(),plain.ctx.close()]);
  }
});

check("the fit row marks the chosen fit and removes it",async () => {
  for (const width of [320,1280]) {
    const {ctx,page} = await open("guest",{viewport:{width,height:730}},"/tr/catalog");
    const fit = name => page.getByRole("link",{name,exact:true});
    await fit("Kulak çevreleyen").click();
    await page.waitForURL(url => url.searchParams.get("form") === "over-ear");
    await settled(page);
    // The chosen fit is a label in the row, and no chip repeats it. Every card here names the same fit as its own type.
    const named = await page.getByText("Kulak çevreleyen",{exact:true}).evaluateAll(nodes => nodes.map(node =>
      [node.localName,node.getAttribute("aria-current"),Boolean(node.closest("article"))]));
    assert.deepEqual(named.filter(([,,card]) => !card),[["span","true",false]]);
    assert.ok(named.some(([,,card]) => card));
    assert.equal(await fit("Kulak üzerine oturan").getAttribute("aria-current"),null);
    await fit("Tümü").click();
    await page.waitForURL(url => url.pathname === "/tr/catalog" && !url.searchParams.has("form"));
    await ctx.close();
  }
});

// At the end of the form a phone hid the stock choice behind the button that stays in place.
check("the stock choice opens the filter form",async () => {
  for (const [lang,filters,words] of [["tr","Filtreler","Yalnız stoktakiler"],["en","Filters","In stock"]]) {
    const {ctx,page} = await open("guest",{viewport:{width:390,height:844}},"/"+lang+"/catalog");
    await page.getByRole("button",{name:filters,exact:true}).click();
    const form = page.locator("dialog[open] form");
    await form.waitFor();
    assert.deepEqual(await form.evaluate(node => {
      const first = node.querySelector("input,select,textarea,button");
      return [first.name,first.type,first.closest("label")?.innerText.trim()];
    }),["inStock","checkbox",words]);
    await ctx.close();
  }
});

check("the selection tray keeps 44 px wide targets and moves the reference",async () => {
  const short = ["one","two","three","four","five"], long = short.map((id,i) => "gtin-0426075221053"+i);
  for (const [width,height,all] of [[320,568,short],[390,844,short],[768,1024,short],[1440,900,short],[320,568,long],[360,640,long],[768,1024,long]])
    for (const lang of ["tr","en"]) {
    const phone = width <= 600, where = [width,lang,all[0]].join(" "), {ctx,page} = await open("guest",{viewport:{width,height}},"/"+lang);
    // A model of this catalog shows its name. A code that the catalog cannot read stays a code.
    // The long codes belong to models that the catalog does not name, so each stands with its reason.
    const shown = id => all === short ? modelName(id) : id+(lang === "tr" ? " Okunamadı" : " Could not be read");
    if (all === short && width === 390) {
      // One model cannot be compared, and the button says what is missing.
      await page.evaluate(id => sessionStorage.setItem("catalog.compare",JSON.stringify([id])),all[0]);
      await page.goto(address("/"+lang+"/catalog")); await settled(page);
      const alone = page.locator("form[action$='/compare'] button").last();
      assert.deepEqual([(await alone.innerText()).trim(),await alone.isDisabled()],[lang === "tr" ? "Bir model daha seç" : "Choose one more",true],where);
    }
    await page.evaluate(ids => sessionStorage.setItem("catalog.compare",JSON.stringify(ids)),all);
    await page.goto(address("/"+lang+"/catalog")); await settled(page);
    const tray = page.locator("form[action$='/compare']");
    const area = part => part.evaluate(node => { const {left,right,top,bottom} = node.getBoundingClientRect(); return {left,right,top,bottom}; });
    const count = tray.locator("button[aria-expanded]"), names = tray.locator(":scope > div");
    if (phone) {
      // Closed, the tray is one row that says how many models are chosen. A press opens every name.
      assert.equal((await count.innerText()).trim(),lang === "tr" ? "5 model seçili" : "5 selected",where);
      const closed = await area(tray);
      assert.ok(await count.evaluate(node => { const words = document.createRange(); words.selectNodeContents(node.firstChild); return words.getBoundingClientRect().left-node.getBoundingClientRect().left; }) >= 8,where+" count edge");
      assert.ok(!await names.isVisible() && closed.bottom-closed.top <= 68,where+" rows "+JSON.stringify(closed));
      await count.click();
      await names.waitFor();
    } else assert.equal(await count.isVisible(),false,where);
    const boxes = await tray.locator("button:visible").evaluateAll(nodes => nodes.map(node => {
      const {left,right,top,bottom} = node.getBoundingClientRect(); return {left,right,top,bottom}; }));
    // Four reference arrows, five removals and the compare button, on a phone also the count.
    assert.equal(boxes.length,phone ? 11 : 10,where);
    for (const box of boxes) assert.ok(box.right-box.left >= 44 && box.bottom-box.top >= 44,where+" "+JSON.stringify(box));
    for (const [i,a] of boxes.entries()) for (const b of boxes.slice(i+1))
      assert.ok(a.right <= b.left+.5 || b.right <= a.left+.5 || a.bottom <= b.top+.5 || b.bottom <= a.top+.5,
        where+" overlap "+JSON.stringify([a,b]));
    // The tray and all its controls are in view, and no name is cut.
    for (const box of [await area(tray),...boxes])
      assert.ok(box.left >= 0 && box.right <= width && box.top >= 0 && box.bottom <= height,where+" outside "+JSON.stringify(box));
    assert.deepEqual(await names.locator("[id^=tray-pick-]").evaluateAll(nodes => nodes.map(node => { const {left,right,top,bottom} = node.getBoundingClientRect();
      return [left+1,right-1].every(x => node.contains(document.elementFromPoint(x,(top+bottom)/2))); })),all.map(() => true),where+" cut");
    if (phone && all === long) {
      // A sixth model asks which one to replace. The names open by themselves, whole.
      await count.click();
      await names.waitFor({state:"hidden"});
      await page.locator("article label:has(> input[type=checkbox])").first().click();
      const cancel = tray.getByRole("button",{name:lang === "tr" ? "Beş model seçili · Vazgeç" : "Five selected · Cancel",exact:true});
      await cancel.waitFor();
      const end = await area(cancel);
      assert.ok(await names.isVisible() && end.left >= 0 && end.right <= width && end.bottom <= height,where+" replace "+JSON.stringify(end));
      const labels = await tray.locator(":scope > div > div > button:last-child").evaluateAll(nodes => nodes.map(node => {
        const words = document.createRange(), edge = node.getBoundingClientRect(); words.selectNodeContents(node);
        const lines = [...words.getClientRects()];
        return [node.textContent,lines.length > 0 && lines.every(line => line.left >= edge.left+8 && line.right <= edge.right-8)]; }));
      assert.deepEqual(labels,all.map(id => [(lang === "tr" ? "Değiştir " : "Replace ")+shown(id),true]),where);
      // Cancel keeps the reader on the catalog page with the same five models, and the keyboard stays on the button.
      await cancel.focus();
      await page.keyboard.press("Enter");
      await tray.getByRole("button",{name:lang === "tr" ? "Karşılaştır" : "Compare products",exact:true}).waitFor();
      assert.equal(await page.evaluate(() => document.activeElement.textContent.trim()),lang === "tr" ? "Karşılaştır" : "Compare products",where);
      assert.equal(new URL(page.url()).pathname,"/"+lang+"/catalog",where);
      assert.deepEqual(await tray.locator("input[name=id]").evaluateAll(nodes => nodes.map(node => node.value)),all,where);
      await count.click();
      await names.waitFor();
    }
    // The arrow starts at the edge of its model's box and the removal follows it without a gap.
    const chips = await tray.locator("div:has(> button + button)").evaluateAll(nodes => nodes.map(node =>
      [node,...node.querySelectorAll("button")].map(part => { const {left,right} = part.getBoundingClientRect(); return {left,right}; })));
    assert.equal(chips.length,4,where);
    for (const [chip,arrow,removal] of chips)
      assert.ok(near(arrow.left,chip.left) && near(arrow.right,removal.left),where+" "+JSON.stringify([chip,arrow,removal]));
    // Each control says what it does and to which model.
    assert.deepEqual(await tray.locator(":scope > div > div > button:last-child").evaluateAll(nodes => nodes.map(node => node.innerText.trim())),all.map(shown),where);
    await tray.getByRole("button",{name:(lang === "tr" ? "Çıkar " : "Remove ")+shown(all[0]),exact:true}).waitFor();
    // Every model after the first has a button that makes it the reference, and the button says so in words that can be seen.
    assert.deepEqual(await tray.locator(":scope > div > div > button:first-of-type:not(:last-child)").evaluateAll(nodes => nodes.map(node => node.innerText.trim())),
      all.slice(1).map(() => lang === "tr" ? "Referans yap" : "Use as reference"),where);
    await tray.getByRole("button",{name:(lang === "tr" ? "Referans yap " : "Use as reference ")+shown(all[3]),exact:true}).click();
    const moved = [all[3],all[0],all[1],all[2],all[4]];
    await page.waitForFunction(ids => sessionStorage.getItem("catalog.compare") === ids,JSON.stringify(moved));
    assert.deepEqual(await tray.locator("input[name=id]").evaluateAll(nodes => nodes.map(node => node.value)),moved,where);
    await ctx.close();
  }
});

check("the tray names a chosen model that the open catalog page does not list",async () => {
  const far = {id:"far",brand:"Studio",model:"Far 06",form:"over-ear"};
  for (const lang of ["tr","en"]) {
    const {ctx,page} = await open("guest",{viewport:{width:1280,height:800}},"/"+lang,
      (request,url) => url.pathname === "/api/v1/products/far" ? productReply(url,far) : undefined);
    await page.evaluate(() => sessionStorage.setItem("catalog.compare",JSON.stringify(["one","far"])));
    await page.goto(address("/"+lang+"/catalog")); await settled(page);
    const tray = page.locator("form[action$='/compare']");
    await tray.getByRole("button",{name:(lang === "tr" ? "Referans yap " : "Use as reference ")+"Studio Far 06",exact:true}).waitFor();
    assert.deepEqual(await tray.locator(":scope > div > div > button:last-child").evaluateAll(nodes => nodes.map(node => node.innerText.trim())),
      [modelName("one"),"Studio Far 06"],lang);
    await ctx.close();
  }
});

check("the sign-in page shows its five drawings in order",async () => {
  const ctx = await site.context("guest",{viewport:{width:1280,height:800},hasTouch:false}), page = await ctx.newPage();
  await page.clock.install();
  await page.goto(address("/en/login"));
  const seen = [], shown = () => page.locator("figure[data-model]").getAttribute("data-model");
  for (let turn = 0; turn < 6; turn++) {
    await page.locator("figure[data-sky=moving][data-image=ready]").waitFor();
    seen.push(await shown());
    assert.equal(await page.locator("img[data-layer=current]").getAttribute("alt"),seen[turn]);
    // The next drawing waits behind the current one. Let it arrive, then pass one period of 15 seconds.
    await page.waitForFunction(() => { const next = document.querySelector("img[data-layer=queued]");
      return next?.complete && next.naturalWidth > 0; });
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    const before = await page.locator("img[data-layer=current]").getAttribute("src");
    // The clock of the page stops there. A slow machine cannot run past the drawing that leaves.
    await page.clock.pauseAt(await page.evaluate(() => Date.now()+15000));
    await page.waitForFunction(name => document.querySelector("figure[data-model]").dataset.model !== name,seen[turn]);
    // The drawing that gave way dissolves over the new one. It is not gone within one frame.
    const leaving = page.locator("img[data-layer=leaving]");
    assert.deepEqual(await leaving.evaluateAll(list => list.map(el => [el.getAttribute("src"),getComputedStyle(el).visibility,el.getAnimations().length,el.alt])),
      [[before,"visible",1,""]],"turn "+turn);
    assert.notEqual(await page.locator("img[data-layer=current]").getAttribute("src"),before);
    assert.equal(await page.locator("img[data-layer=current]").evaluate(el => el.getAnimations().length),1,"the new drawing fades in");
    await page.clock.fastForward(900);
    await leaving.waitFor({state:"detached"});
    await page.clock.resume();
  }
  assert.deepEqual(seen,["HiFiMAN SUSVARA UNVEILED","Meze Audio Elite","Sennheiser HD 660S2","Focal Stellia","Audeze LCD-3","HiFiMAN SUSVARA UNVEILED"]);
  await ctx.close();
});

check("two drawings that are left keep taking turns on the sign-in page",async () => {
  const ctx = await site.context("guest",{viewport:{width:1280,height:800},hasTouch:false}), page = await ctx.newPage();
  // Only the first two drawings arrive. The drawing that leaves is then also the next one.
  const allowed = new Set(), refused = new Set();
  await page.route(url => url.pathname.endsWith(".webp"),route => {
    const url = route.request().url();
    if (allowed.has(url) || allowed.size < 2) { allowed.add(url); return route.fallback(); }
    refused.add(url);
    return route.abort();
  });
  await page.clock.install();
  await page.goto(address("/en/login"));
  const shown = () => page.locator("figure[data-model]").getAttribute("data-model");
  const turn = async from => {
    await page.waitForFunction(() => { const next = document.querySelector("img[data-layer=queued]");
      return next?.complete && next.naturalWidth > 0; });
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    await page.clock.fastForward(15000);
    await page.waitForFunction(name => document.querySelector("figure[data-model]").dataset.model !== name,from);
    return shown();
  };
  await page.locator("figure[data-sky=moving][data-image=ready]").waitFor();
  const first = await shown(), second = await turn(first);
  assert.notEqual(second,first);
  // The other three fail one after another while the first drawing is still dissolving.
  await page.waitForFunction(() => document.querySelectorAll("figure[data-model] img").length === 2);
  for (let i = 0; i < 100 && refused.size < 3; i++) await page.waitForTimeout(50);
  assert.equal(refused.size,3);
  assert.equal(await page.locator("img[data-layer=leaving]").count(),1,"the first drawing is still dissolving");
  await page.clock.fastForward(900);
  assert.equal(await turn(second),first,"the first drawing returns");
  await page.clock.fastForward(900);
  assert.equal(await turn(first),second,"and gives way again");
  await ctx.close();
});

check("the name column of the drum starts at the header edge",async () => {
  for (const lang of ["tr","en"]) for (const [width,height] of [[1261,900],[1440,900],[1715,900],[1920,1080],[2560,1440],[1920,700]]) {
    const {ctx,page} = await open("guest",{viewport:{width,height},reducedMotion:"reduce"},"/"+lang);
    const m = await page.evaluate(() => {
      const left = node => node.getBoundingClientRect().left;
      const panel = document.querySelector("section[data-running] [data-model]").parentElement;
      const words = document.createTreeWalker(panel,NodeFilter.SHOW_TEXT), ink = [];
      while (words.nextNode()) {
        const range = document.createRange(); range.selectNodeContents(words.currentNode);
        const box = range.getBoundingClientRect();
        if (box.width && words.currentNode.parentElement.checkVisibility()) ink.push(box.left);
      }
      return {head:left(document.querySelector("header").firstElementChild),panel:left(panel),ink:Math.min(...ink),
        wide:panel.getBoundingClientRect().width,overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth};
    });
    const where = [lang,width,height,JSON.stringify(m)].join(" ");
    // No word of the column lies left of the header, and the column starts on that edge.
    assert.ok(m.ink >= m.head-.5 && m.overflow <= 0,where);
    assert.ok(Math.abs(m.panel-m.head) <= .5,where);
    // The column is at its narrowest on the narrowest wide page, 218 px. It never collapses.
    assert.ok(m.wide >= 210,where);
    await ctx.close();
  }
});

check("the guide shows its four drawings and no retired one",async () => {
  for (const lang of ["tr","en"]) for (const width of [390,1440]) {
    const {ctx,page} = await open("guest",{viewport:{width,height:730},reducedMotion:"reduce"},"/"+lang);
    // The whole document, with the closed source list and every picture name.
    assert.doesNotMatch(await page.content(),/HD 600|WH-1000XM5|hd-600|hd600|wh1000xm5/i);
    const figures = page.locator("#guide figure[data-art]"), sources = new Set();
    for (let i = 0, count = await figures.count(); i < count; i++) {
      await figures.nth(i).scrollIntoViewIfNeeded();
      await page.waitForFunction(i => document.querySelectorAll("#guide figure[data-art]")[i].dataset.state === "ready",i);
      const {name,size,box,source,credit} = await figures.nth(i).evaluate(node => { const image = node.querySelector("img");
        return {name:image.alt,size:[image.naturalWidth,image.naturalHeight],box:image.getBoundingClientRect().width,
          source:image.currentSrc,credit:node.querySelector("figcaption a").textContent.trim()}; });
      // At one device pixel per CSS pixel, a drawing is square and at least as wide as its box.
      assert.ok(size[0] === size[1] && size[0] >= box,[lang,width,name,size,box].join(" "));
      assert.equal(credit,name);
      sources.add(source);
    }
    assert.equal(sources.size,4);
    assert.deepEqual(await figures.evaluateAll(nodes => nodes.map(node => node.dataset.art)),["clearmg","sky-lcd3","meze","sky-hd660s2"]);
    await ctx.close();
  }
});

check("nothing moves when a story picture arrives or fails",async () => {
  // The label is larger above 600 px, and 741 px is the narrowest layout with two columns.
  for (const state of ["ready","error"]) for (const lang of ["tr","en"]) for (const width of [320,390,700,741,768,1000,1440]) {
    const {ctx,page} = await open("guest",{viewport:{width,height:730},reducedMotion:"reduce"},"/"+lang,
      request => state === "error" && request.resourceType() === "image" && {status:404,body:""});
    const stories = page.locator("section:has(> figure[data-art])");
    const count = await stories.count();
    let measured = 0;
    for (let i = 0; i < count; i++) {
      const story = stories.nth(i), size = () => story.evaluate(node => node.getBoundingClientRect().height);
      if (await story.locator("figure").getAttribute("data-state") !== "pending") continue;
      measured++;
      const before = await size();
      await story.scrollIntoViewIfNeeded();
      await story.locator("figure[data-state="+state+"]").waitFor();
      assert.equal(await story.locator("figcaption").count(),state === "ready" ? 1 : 0);
      assert.ok(near(await size(),before,.5),[state,lang,width,i,before,await size()].join(" "));
    }
    assert.ok(measured >= 2,"measured stories "+measured);
    await ctx.close();
  }
});

// Turkish capitals turn "i" into a dotted letter. English names must opt out of that rule.
check("brand names keep their letters on Turkish pages",async () => {
  const {ctx,page} = await open("premium",{},"/tr");
  const wrong = () => page.evaluate(() => document.body.innerText.match(/AUD\u0130OPH\u0130LE|STUD\u0130O|PREM\u0130UM|H\u0130F\u0130MAN/g) ?? []);
  for (const path of ["","/catalog","/products/one","/compare","/account",...Object.keys(sections).map(area => "/"+area)]) {
    await page.goto(address("/tr"+path)); await settled(page);
    assert.ok((await page.evaluate(() => document.body.innerText)).includes("The Audiophile Catalog"),path);
    assert.deepEqual(await wrong(),[],path);
  }
  await page.goto(address("/tr/catalog")); await settled(page);
  await page.getByRole("button",{name:"H\u0131zl\u0131 incele Reference 01"}).click();
  await page.locator("dialog[open] h2").first().waitFor();
  assert.ok(/studio/i.test(await page.locator("dialog[open]").innerText()),"quick view");
  assert.deepEqual(await wrong(),[],"quick view");
  await page.keyboard.press("Escape"); await page.locator("dialog[open]").waitFor({state:"detached"});
  await page.locator("article [lang=en]").first().evaluate(node => node.removeAttribute("lang"));
  assert.deepEqual(await wrong(),["STUD\u0130O"],"control");
  await ctx.close();
  const guest = await open("guest",{},"/tr/login");
  for (const path of ["/tr/login","/tr/register"]) {
    await guest.page.goto(address(path)); await settled(guest.page);
    await guest.page.locator("figcaption [lang=en]").first().waitFor();
    assert.deepEqual(await guest.page.evaluate(() => document.body.innerText.match(/AUD\u0130OPH\u0130LE|H\u0130F\u0130MAN/g) ?? []),[],path);
  }
  await guest.ctx.close();
});

check("the offer form keeps its field and its button level",async () => {
  for (const width of [320,390,768,1440]) {
    const {ctx,page} = await open("guest",{viewport:{width,height:730}},"/tr/products/one");
    const [field,button] = await page.locator("form:has([name=sourceCurrency]) :is(input:not([type=hidden]),button)").evaluateAll(list =>
      list.map(node => { const {top,bottom} = node.getBoundingClientRect(); return [top,bottom]; }));
    // The narrowest phone puts the button on its own row.
    assert.equal(width > 320,near(field[0],button[0]),width+" "+[field,button].join(" / "));
    assert.ok(near(field[1]-field[0],button[1]-button[0]) && field[1]-field[0] >= 44,width+" "+[field,button].join(" / "));
    await ctx.close();
  }
});

check("the home lead stays inside the header edge",async () => {
  // A wide or tall screen grows the drum, and Turkish adds the wave beside the heading. A short window leaves the lead at its full 420 px.
  for (const lang of ["tr","en"]) for (const [width,height] of [[1261,900],[1440,900],[1600,1200],[1714,900],[1715,900],[1920,900],[1920,1200],[2560,1440],[1920,700]]) {
    const {ctx,page} = await open("guest",{viewport:{width,height},reducedMotion:"reduce"},"/"+lang);
    const m = await page.evaluate(() => {
      const right = node => node.getBoundingClientRect().right, top = node => node.getBoundingClientRect().top;
      const heading = document.querySelector("h1"), lead = heading.parentElement, wave = heading.querySelector("svg");
      const words = document.createTreeWalker(heading,NodeFilter.SHOW_TEXT), ink = [];
      while (words.nextNode()) { const range = document.createRange(); range.selectNodeContents(words.currentNode); ink.push(range.getBoundingClientRect().right); }
      const shown = [...lead.querySelectorAll("*")].filter(node => node.checkVisibility() && node.getBoundingClientRect().width > 0);
      return {head:right(document.querySelector("header").firstElementChild),lead:right(lead),box:lead.getBoundingClientRect().width,ink:Math.max(...ink,...shown.map(right)),
        wave:wave.checkVisibility() ? wave.getBoundingClientRect().width : null,font:parseFloat(getComputedStyle(heading).fontSize),
        links:[...lead.lastElementChild.querySelectorAll("a")].map(top),overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth};
    });
    const where = [lang,width,height,JSON.stringify(m)].join(" ");
    assert.ok(m.lead <= m.head+.5 && m.ink <= m.head+.5 && m.overflow <= 0,where);
    // A lead narrower than its full width is held by its column, and that column ends at the edge.
    assert.ok(m.box >= 419.5 || m.lead >= m.head-.5,where);
    assert.equal(m.box >= 419.5,height === 700,where);
    // The Turkish heading keeps a readable wave, and English has none.
    assert.ok(lang === "tr" ? m.wave >= .6*m.font : m.wave === null,where);
    // The main link has its own line, and both fits share the next one.
    assert.equal(m.links.length,3,where);
    assert.ok(m.links[0] < m.links[1]-1 && Math.abs(m.links[1]-m.links[2]) <= .5,where);
    await ctx.close();
  }
});

check("every header control keeps its focus outline inside the header",async () => {
  // 960 px is the widest header with two rows. Its lower row ends at the edge, above a bright catalog band.
  for (const theme of ["dark","light"]) for (const lang of ["tr","en"]) for (const place of ["","/catalog"]) for (const width of [320,390,768,960,961,1440]) {
    const {ctx,page} = await open("guest",{viewport:{width,height:730},theme,reducedMotion:"reduce"},"/"+lang+place);
    await page.keyboard.press("Tab");
    const controls = page.locator("header a:visible,header button:visible"), count = await controls.count();
    assert.ok(count >= 7,[theme,lang,place,width,count].join(" "));
    for (let i = 0; i < count; i++) {
      await controls.nth(i).focus();
      const m = await controls.nth(i).evaluate(node => {
        const head = node.closest("header"), frame = head.getBoundingClientRect(), box = node.getBoundingClientRect(), css = getComputedStyle(node);
        const grow = parseFloat(css.outlineOffset)+parseFloat(css.outlineWidth);
        return {name:node.ariaLabel ?? node.innerText,seen:node.matches(":focus-visible"),line:css.outlineStyle,thick:parseFloat(css.outlineWidth),
          ring:[box.left-grow,box.top-grow,box.right+grow,box.bottom+grow],
          room:[0,frame.top,document.documentElement.clientWidth,frame.bottom-parseFloat(getComputedStyle(head).borderBottomWidth)]};
      });
      const where = [theme,lang,place,width,JSON.stringify(m)].join(" ");
      assert.ok(m.seen && m.line === "solid" && m.thick >= 2,where);
      assert.ok(m.ring[0] >= m.room[0] && m.ring[1] >= m.room[1] && m.ring[2] <= m.room[2] && m.ring[3] <= m.room[3]+.01,where);
    }
    await ctx.close();
  }
});

check("the header never overflows and keeps 44 px targets",async () => {
  for (const lang of ["tr","en"]) for (const width of [320,360,390,414,430,589,590,600,601,720,721,760,768,920,960,961,1020,1180,1181,1280,1440]) {
    const {ctx,page} = await open("free",{viewport:{width,height:730},reducedMotion:"reduce"},"/"+lang+"/catalog");
    const report = await page.locator("header").evaluate(head => {
      // A round button is drawn smaller than the area a finger can press around it.
      const box = node => { const r = node.getBoundingClientRect(), around = node.localName === "button" && getComputedStyle(node,"::after"), out = side => around ? 1+parseFloat(around[side]) : 0;
        return [r.left+out("left"),r.top+out("top"),r.right-out("right"),r.bottom-out("bottom")]; };
      const items = [...head.querySelectorAll("a,button")].map(node => ({name:node.ariaLabel ?? node.innerText,box:box(node),clip:node.scrollWidth-node.clientWidth}));
      const overlaps = items.flatMap((a,i) => items.slice(i+1).filter(b =>
        a.box[0] < b.box[2]-.5 && b.box[0] < a.box[2]-.5 && a.box[1] < b.box[3]-.5 && b.box[1] < a.box[3]-.5).map(b => a.name+" / "+b.name));
      return {items,overlaps,overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth,view:document.documentElement.clientWidth,
        logo:head.querySelector("a").getBoundingClientRect().height};
    });
    const where = lang+" "+width+" "+JSON.stringify(report);
    assert.ok(report.overflow <= 0 && !report.overlaps.length,where);
    assert.ok(report.items.every(({box:[left,top,right,bottom]}) => left >= 0 && right <= report.view && right-left >= 43.99 && bottom-top >= 43.99),where);
    assert.ok(report.logo <= 46,where);
    await ctx.close();
  }
});

try {
  const only = process.env.NAV_ONLY && new RegExp(process.env.NAV_ONLY);
  const results = await parallel(checks.filter(item => !only || only.test(item.name)),10,async ({name,run}) => {
    const from = performance.now();
    try { await run(); console.log("ok",name,Math.round(performance.now()-from)+" ms"); return true; }
    catch (error) { console.log("not ok",name,"\n",error.stack?.slice(0,1500)); return false; }
  });
  console.log("navigation",JSON.stringify({passed:results.filter(Boolean).length,total:results.length,seconds:+((performance.now()-started)/1000).toFixed(1)}));
  assert.ok(results.length && results.every(Boolean));
  assert.deepEqual(site.errors,[]);
  assert.deepEqual(site.rejected,[]);
} finally { await site.close(); }
