import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { address, clocked, documentFor, learn, modelName, openSite, origin, parallel, productReply, settled, conceal } from "./local-site.mjs";
import { markFiles } from "./screen-matrix.mjs";
import { entryUrl, googleSelection, homeMarket, pageTitle, rememberGoogle, sections, workspaceUrl } from "../app/journey.ts";
import { options } from "../app/catalogDesign.ts";

// Exercise the header in a real browser: position, states, the travelling mark, page transitions and sign-in returns.
const started = performance.now(), site = await openSite();
const names = { tr:["Ana sayfa","Katalog","Koleksiyon","Derin araştırma"], en:["Home","Catalog","Collection","Deep research"] };
const places = ["home","catalog","collection","research"];
// The menu item that every section stands under.
const under = { collection:"collection", premium:"research", research:"research", assistant:"research", watches:"research", notifications:"research",
  account:"account", history:"account", privacy:"account", security:"account" };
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
const markBox = page => page.locator("header b").evaluate(node => {
  const {left,top,width,height} = node.getBoundingClientRect(); return {left,top,width,height}; });
const near = (a,b,tolerance = 1) => Math.abs(a-b) <= tolerance;

for (const lang of ["tr","en"]) check("one current item on every page, "+lang,async () => {
  const expected = { "/":["home","page"], "/catalog":["catalog","page"], "/products/one":["catalog","true"], "/compare":["catalog","true"],
    ...Object.fromEntries(Object.keys(sections).map(area => ["/"+area,[under[area],area === under[area] ? "page" : "true"]])) };
  const {ctx,page} = await open("premium",{viewport:{width:lang === "tr" ? 1280 : 320,height:800}},"/"+lang);
  for (const [path,item] of Object.entries(expected)) {
    await page.goto(address("/"+lang+(path === "/" ? "" : path)));
    await settled(page);
    assert.deepEqual(await current(page),[item],lang+path);
    // The tab carries the name of this page. A product page names its model.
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

check("with registration closed no page offers an account, and every sign-in form says so",async () => {
  const offers = page => page.locator("a[href*='/register']").count();
  for (const lang of ["tr","en"]) {
    const tr = lang === "tr", other = tr ? "en" : "tr", { origin } = new URL(address("/"+lang));
    // The address /account names no language, so the sentence is looked for in the language that the page says it speaks.
    const said = async page => page.getByText(await page.locator("html").getAttribute("lang") === "tr" ? "Yeni kayıt şu an kapalı." : "Registration is closed right now.",{exact:true})
      .filter({visible:true}).count();
    // The home page, both sign-in addresses and a member section as a guest sees it: one offer each unless the word is "closed".
    for (const [registration,expected] of [[undefined,1],["open",1],["closed",0]]) {
      const {ctx,page} = await open("guest",{registration},"/"+lang);
      for (const path of ["/"+lang,"/"+lang+"/login","/account","/"+lang+"/collection"]) {
        await page.goto(address(path));
        // Each page first shows that it knows a guest. The offer is drawn with that answer or never.
        await (/login|account/.test(path) ? page.locator("form input[name=password]") :
          page.locator("header").getByRole("link",{name:tr ? "Giriş yap" : "Sign in",exact:true})).waitFor();
        await settled(page);
        // Every sign-in form says that registration is closed, once. No other page does.
        assert.deepEqual([await offers(page),await said(page)],[expected,+(registration === "closed" && /login|account/.test(path))],[lang,registration,path].join(" "));
      }
      // Another step of the sign-in page keeps its way back to the form.
      await page.goto(address("/"+lang+"/login"));
      await page.getByRole("link",{name:tr ? "Parolamı unuttum" : "Forgot password",exact:true}).click();
      await page.getByRole("link",{name:tr ? "Girişe dön" : "Back to sign in",exact:true}).waitFor();
      await ctx.close();
    }
    // The registration address keeps its own words and its selection, carries the sign-in form and says why.
    const chosen = { area:"watches",page:homeMarket(lang),ids:["one"] }, typed = origin+entryUrl("register",chosen);
    const {ctx,page} = await open("guest",{registration:"closed"},"/"+lang,(request,url) =>
      url.pathname === "/auth/login" ? {status:401,headers:quiet,contentType:"application/problem+json",body:"{}"} : undefined);
    await page.goto(typed);
    await page.locator("form input[name=identifier]").waitFor();
    await settled(page);
    const way = new URL(await page.locator("header a[hreflang]").getAttribute("href"),origin);
    assert.deepEqual([page.url(),await page.title(),await page.locator("input:is([name=username],[name=adult])").count(),await offers(page),
      await said(page),way.pathname+way.hash],
      [typed,pageTitle("/"+lang+"/login"),0,0,1,entryUrl("login",{ ...chosen,page:homeMarket(other) })],lang);
    // A refused attempt leaves the sentence where it was.
    await signs(page);
    await page.getByText(tr ? "Giriş bilgilerini kontrol et." : "Check your sign-in details.",{exact:true}).waitFor();
    assert.equal(await said(page),1,lang);
    await ctx.close();
    // A member who opens that address is taken to the account page, as from any sign-in address.
    const member = await open("free",{registration:"closed"},"/"+lang+"/register");
    await member.page.waitForURL(url => url.pathname === "/"+lang+"/account");
    await member.ctx.close();
  }
  // While registration is open the same address carries its own form.
  const {ctx,page} = await open("guest",{},"/tr/register");
  await page.locator("form input[name=username]").waitFor();
  assert.deepEqual([new URL(page.url()).pathname,await page.title()],["/tr/register",pageTitle("/tr/register")]);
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

check("an address that names no market opens in the home market",async () => {
  const {ctx,page} = await open("guest",{},"/tr");
  const { origin } = new URL(address("/tr")), place = [...new URL(address("/tr/catalog")).searchParams];
  const typed = [["/tr/catalog","#card-one"],["/en/catalog?q=one&sort=name","#card-one"],["/en/products/one","main h1"],["/tr/compare?id=one&id=two","main h1"]];
  for (const [path,shown] of typed) {
    // The page answers with a plain redirect to its own path, the only kind the gateway lets through.
    const first = await documentFor(origin+path), asked = new URL(origin+path), sent = new URL(first.headers.location ?? "",origin);
    assert.deepEqual([first.status,first.headers.location?.startsWith(asked.pathname+"?"),[...sent.searchParams].map(String).sort()],
      [302,true,[...asked.searchParams,...place].map(String).sort()],path);
    // The address it names opens the page.
    const answer = await page.goto(sent.href);
    await settled(page);
    assert.deepEqual([answer.status(),page.url()],[200,sent.href],path);
    await page.locator(shown).first().waitFor();
  }
  // A market named in part is refused as written, and nothing fills it in.
  for (const path of ["/tr/catalog?market=TR","/en/catalog?shipTo=TR&currency=TRY","/tr/products/one?currency=TRY"]) {
    const answer = await page.goto(origin+path);
    assert.deepEqual([answer.status(),page.url()],[400,origin+path],path);
  }
  // The stand-in refuses a typed address that a page sends on and counts it, once and for nothing else.
  // It is asked last and on a page of its own, so no later step meets the refused navigation.
  const lost = await ctx.newPage();
  await assert.rejects(lost.goto(origin+typed[0][0]),/ERR_FAILED/);
  const mine = site.rejected.filter(([kind]) => kind === "SENT ON");
  assert.deepEqual(mine.map(([,path]) => path),[typed[0][0]]);
  for (const row of mine) site.rejected.splice(site.rejected.indexOf(row),1);
  await ctx.close();
});

check("a catalog that stops answering offers its own address again, and a refused filter its way out",async () => {
  for (const [status,lang,said,name] of [[503,"tr","Katalog alınamadı.","Yeniden dene"],[422,"en","This filter is not valid.","Clear filters"]]) {
    const down = { now:false };
    const {ctx,page} = await open("guest",{},"/"+lang,(request,url) =>
      down.now && /^\/api\/v1\/(products|search)\b/.test(url.pathname) ? {status,contentType:"application/problem+json",body:"{}"} : undefined);
    await clocked(page);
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
  await clocked(page);
  await page.goto(address("/en/products/one")); await settled(page);
  const named = modelName("one")+" \u00b7 "+pageTitle("/");
  await page.waitForFunction(title => document.title === title,named);
  // A tab in the background keeps its product, and its name with it.
  for (const hidden of [true,false]) { await conceal(page,hidden); await page.waitForTimeout(200); assert.equal(await page.title(),named,"hidden "+hidden); }
  left.now = true;
  await page.clock.fastForward(60_000);
  await page.waitForFunction(title => document.title === title,pageTitle("/en/products/one"));
  await ctx.close();
});

check("an open catalog page that expires restarts without an error",async () => {
  for (const lang of ["tr","en"]) {
    const first = address("/"+lang+"/catalog"), alerts = [];
    const {ctx,page} = await open("guest",{},"/"+lang);
    await clocked(page);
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

check("a page shown again puts the light of the pressed name out, also within the task of the press",async () => {
  const {ctx,page} = await open("guest",{viewport:{width:1280,height:730}},"/tr/catalog");
  // The page is shown again before the press has finished its own task, so no timer of the press has run.
  await page.evaluate(() => addEventListener("click",event => {
    event.preventDefault();
    window.lit = document.querySelector("header a[data-next]")?.dataset.place;
    dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true}));
  }));
  await page.locator("header a[data-place=research]").click();
  assert.equal(await page.evaluate(() => window.lit),"research","the press lit the name");
  await page.locator("header a[data-next]").waitFor({state:"detached",timeout:3000});
  await ctx.close();
});

/** Reads the way of the mark step by step, so no result depends on the frame rate. A page may take over a slide that is under way. */
const readWay = (motion,box,steps = 10) => {
  const { duration } = motion.effect.getComputedTiming(), at = motion.currentTime, way = [];
  motion.pause();
  for (let step = 0; step <= steps; step++) { motion.currentTime = duration*step/steps; way.push(box()); }
  motion.currentTime = at; motion.play();
  return way;
};
/** One direction and no second start: from the first place to the last one, but for the pixel or two that a held name shrinks, and each step is shorter than the one before. */
function glides(way,from,to,text) {
  const steps = way.slice(1).map(([x],i) => Math.abs(x-way[i][0]));
  for (const [end,box] of [[way[0],from],[way.at(-1),to]]) assert.ok(near(end[0],box.left,2) && near(end[1],box.width,2) && near(end[2],box.top,2),text+" "+JSON.stringify([end,box]));
  assert.ok(way.every(([x],i) => !i || (x-way[i-1][0])*(to.left-from.left) > 0) && steps.every((step,i) => !i || step < steps[i-1]+0.01),text+" "+JSON.stringify(way));
}

check("a press lights the chosen name and sends the mark there at once, as a transform alone",async () => {
  // The account has no word up to 1180 px, only its picture, and the mark stands under that one as well.
  for (const [width,reducedMotion,by,goal] of [[320,"no-preference","mouse","research"],[768,"no-preference","mouse","account"],[1280,"no-preference","keyboard","account"],[1280,"reduce","mouse","research"]]) {
    const {ctx,page} = await open("free",{viewport:{width,height:730},reducedMotion},"/tr/collection"), text = [width,reducedMotion,by,goal].join(" ");
    const target = page.locator("header a[data-place="+goal+"]"), own = page.locator("header [aria-current]"), color = place => place.evaluate(node => getComputedStyle(node).color);
    await target.waitFor();
    const from = await markBox(page), [lit,plain] = [await color(own),await color(target)], to = await target.evaluate(node => { const { left,top,width } = node.getBoundingClientRect(); return { left,top,width }; });
    assert.notEqual(lit,plain);
    // The page stays, so the whole way can be read, from the first frame after the press.
    await page.evaluate("window.readWay="+readWay);
    await page.evaluate(() => {
      addEventListener("click",event => event.preventDefault());
      addEventListener("click",() => { window.press = new Promise(done => requestAnimationFrame(() => {
        const mark = document.querySelector("header b"), [slide] = mark.getAnimations();
        // The name itself still comes back from the press, by a pixel.
        for (const motion of mark.closest("a").getAnimations()) motion.finish();
        const box = () => { const { left,width,top } = mark.getBoundingClientRect(); return [left,width,top]; };
        const wave = mark.getAnimations({subtree:true}).find(item => item.effect.pseudoElement === "::before");
        done({ marks:document.querySelectorAll("header b").length, way:slide ? readWay(slide,box) : [box()], moves:slide && Object.keys(slide.effect.getKeyframes()[0]).filter(key => !/offset|easing|composite/i.test(key)),
          waits:slide && wave.effect.getComputedTiming().delay === slide.effect.getComputedTiming().duration, plays:!!wave });
      })); },{once:true});
    });
    if (by === "keyboard") { await target.focus(); await page.keyboard.press("Enter"); } else await target.click();
    const press = await page.evaluate(() => window.press), moving = reducedMotion !== "reduce";
    assert.deepEqual([press.marks,press.moves,press.waits,press.plays],[1,moving ? ["transform"] : undefined,moving || undefined,moving],text);
    if (moving) glides(press.way,from,to,text); else assert.ok(near(press.way[0][0],to.left) && near(press.way[0][1],to.width),text);
    await page.waitForTimeout(400);
    const there = await markBox(page);
    assert.ok(near(there.left,to.left) && near(there.width,to.width),text+" there");
    assert.deepEqual([await color(target),await color(own),await current(page)],[lit,plain,[["collection","page"]]],text+" pressed");
    // Another press sends it on from where it is.
    if (moving) {
      const [left,next,ago,kept] = await page.evaluate(async () => {
        const at = () => document.querySelector("header b").getBoundingClientRect().left, go = place => { document.querySelector("header a[data-place="+place+"]").click(); return Promise.resolve(); };
        await go("home"); const [slide] = document.querySelector("header b").getAnimations(); slide.pause(); slide.currentTime = 60;
        const left = at(); await go("catalog");
        // The page may leave before the first frame of a slide. The next one still hears when it began.
        const next = at(); dispatchEvent(new Event("pageswap")); const { start } = JSON.parse(sessionStorage.getItem("mark")); dispatchEvent(new Event("pagereveal"));
        return [left,next,Date.now()-start,sessionStorage.getItem("mark")];
      });
      // The clock of the wall counts whole milliseconds, so two readings of it can differ by one.
      assert.ok(ago > -5 && ago < 200 && kept === null,text+" told "+[ago,kept]);
      assert.ok(near(left,next,.1) && !near(left,to.left,5),text+" halfway "+[left,next]);
    }
    // A page that goes, and one that is shown again, has it back under its own name at once, before anything is drawn.
    for (const type of ["pagehide","pageshow"]) {
      const [away,home] = await page.evaluate(async type => {
        const box = () => { const { left,top,width,height } = document.querySelector("header b").getBoundingClientRect(); return { left,top,width,height }; };
        document.querySelector("header a[data-place=research]").click(); await new Promise(done => setTimeout(done,300));
        const away = box(); dispatchEvent(new PageTransitionEvent(type,{persisted:true})); return [away,box()];
      },type);
      assert.ok(Math.abs(away.left-from.left) > 5,text+" away");
      assert.deepEqual(home,from,text+" "+type);
    }
    await page.mouse.move(width/2,700);
    await page.waitForTimeout(400);
    assert.deepEqual([await color(target),await color(own),await markBox(page)],[plain,lit,from],text+" shown again");
    // A press for another tab leaves this page alone.
    for (const [type,init] of [["click",{ctrlKey:true}],["click",{shiftKey:true}],["auxclick",{button:1}]]) await target.evaluate((node,[type,init]) => node.dispatchEvent(new MouseEvent(type,{bubbles:true,cancelable:true,...init})),[type,init]);
    await page.waitForTimeout(80);
    assert.deepEqual([await page.locator("header a[data-next]").count(),await markBox(page)],[0,from],text+" another tab");
    await ctx.close();
  }
});

/** What the next page draws of the mark, told by that page itself. The slide is long enough here to be under way when the page changes. */
async function follow(page,slide = "2s",late = 0) {
  const seen = [];
  await page.exposeFunction("report",value => seen.push(value));
  const watch = ([slide,late]) => {
    if (window.follows) return; window.follows = true;
    const sheet = new CSSStyleSheet(); sheet.replaceSync(":root{--slide:"+slide+"!important}"); document.adoptedStyleSheets.push(sheet);
    const shape = () => getComputedStyle(document.querySelector("header b"),"::before").clipPath;
    addEventListener("pageswap",() => { const [slide] = document.querySelector("header b")?.getAnimations() ?? []; sessionStorage.setItem("test",JSON.stringify({ shape:document.querySelector("header b") && shape(), start:slide && Date.now()-performance.now()+(slide.startTime ?? performance.now()), press:+sessionStorage.getItem("press") })); });
    addEventListener("click",() => sessionStorage.setItem("press",Date.now()),true);
    // The clock of the wall was set while the page was open, and the slide is told to begin only later.
    const put = Storage.prototype.setItem;
    if (late) Storage.prototype.setItem = function(key,value) { put.call(this,key,key === "mark" ? JSON.stringify({ ...JSON.parse(value), start:JSON.parse(value).start+late }) : value); };
    addEventListener("pagehide",() => { const seat = document.querySelector("header b")?.parentElement; if (seat) sessionStorage.setItem("seat",getComputedStyle(seat).opacity); });
    addEventListener("pagereveal",event => {
      if (!event.viewTransition) return void window.report({ change:false });
      event.viewTransition.ready.then(() => {}).then(() => {
        const css = name => getComputedStyle(document.documentElement,"::view-transition-"+name+"(nav-mark)"), group = css("group"), at = pseudo => document.getAnimations().find(item => item.effect.pseudoElement === pseudo);
        const motion = at("::view-transition-group(nav-mark)"), mark = document.querySelector("header b"), wave = mark?.getAnimations({subtree:true}).find(item => item.effect.pseudoElement === "::before"), own = mark?.getBoundingClientRect();
        const box = () => { const now = new DOMMatrix(group.transform); return [now.e,now.a*parseFloat(group.width),now.f,group.width]; };
        const began = !motion || motion.startTime === null ? null : Date.now()-performance.now()+motion.startTime;
        window.report({ last:JSON.parse(sessionStorage.getItem("test")), began, revealed:Date.now(), left:sessionStorage.getItem("seat"), way:motion && readWay(motion,box), origin:group.transformOrigin, old:css("old").display,
          drawn:mark && [css("new").animationName,css("new").opacity,css("new").mixBlendMode,Math.round(Math.abs(parseFloat(css("new").width)-own.width)),Math.round(Math.abs(parseFloat(css("new").height)-own.height))],
          seat:mark && getComputedStyle(mark.parentElement).opacity, shapes:wave && readWay(wave,shape,2), rest:mark && (wave?.pause(),wave?.finish(),shape()), kept:sessionStorage.getItem("mark") });
      });
    });
  };
  await page.addInitScript("window.readWay="+readWay);
  await page.addInitScript(watch,[slide,late]);
  await page.evaluate("window.readWay="+readWay);
  await page.evaluate(watch,[slide,late]);
  // A page that has been open for long may tell another start of its own than the next one.
  await page.evaluate(() => Object.defineProperty(performance,"timeOrigin",{ value:performance.timeOrigin+3000 }));
  return seen;
}

check("the next page goes on with the slide of the mark by the same clock, and draws one mark",async () => {
  for (const width of [320,768,1280]) for (const [start,goal,by] of [["home","catalog","press"],["catalog","account","press"],["account","research","press"],["catalog","collection","address"],["research","catalog","late"]]) {
    const {ctx,page} = await open("premium",{viewport:{width,height:730},reducedMotion:"no-preference"},start === "home" ? "/tr" : "/tr/"+start), text = [width,start,goal,by].join(" ");
    await page.locator("header a[data-place=account]").waitFor();
    const from = await markBox(page), seen = await follow(page,"2s",by === "late" ? 3000 : 0), link = page.locator("header a[data-place="+goal+"]");
    if (by !== "address") await link.click(); else await link.evaluate(node => { location.href = node.href; });
    await page.waitForURL("**/tr/"+goal+"**");
    await settled(page);
    await page.waitForFunction(() => !document.documentElement.matches(":active-view-transition"));
    const to = await markBox(page), [now] = seen;
    assert.equal(seen.length,1,text);
    assert.equal(now.origin,"0px 0px");
    assert.equal(new Set(now.way.map(row => row[3])).size,1,"its width never changes, "+text);
    glides(now.way,from,to,text);
    // A slide keeps its start. Where nothing was pressed, the mark starts with the page.
    if (by === "press") assert.ok(near(now.began,now.last.start,4) && now.began < now.revealed-5 && now.began > now.last.press-100 && now.began < now.last.press+1500,text+" clock "+JSON.stringify([now.began,now.last,now.revealed]));
    else if (by === "late") assert.ok(now.began > now.last.start+20 && now.began <= now.revealed,text+" clock "+JSON.stringify([now.began,now.last,now.revealed]));
    else assert.ok(!now.last.start && (now.began === null || now.began > now.revealed-60),text+" clock "+JSON.stringify([now.began,now.last,now.revealed]));
    assert.deepEqual([now.old,now.drawn,now.kept,now.left],["none",["none","1","normal",0,0],null,"1"],text);
    assert.ok(+now.seat > 0 && +now.seat < .01,"the seat hides the second one, "+text+" "+now.seat);
    assert.equal(await page.locator("header b").evaluate(node => getComputedStyle(node.parentElement).opacity),"1",text+" afterwards");
    await ctx.close();
  }
});

check("the mark plays while a page takes longer, and comes to rest from the same shape",async () => {
  for (const [start,goal] of [["catalog","research"],["catalog","catalog"]]) {
    let slow = false;
    const {ctx,page} = await open("premium",{reducedMotion:"no-preference"},"/tr/"+start,async request => { if (slow && request.isNavigationRequest()) await new Promise(done => setTimeout(done,500)); });
    const seen = await follow(page,".18s"), text = start+" "+goal;
    slow = true;
    await page.locator("header a[data-place="+goal+"]").evaluate(node => { setTimeout(() => node.click()); });
    for (const end = Date.now()+8000; !seen.length;) { assert.ok(Date.now() < end,"no change of the page, "+text); await new Promise(done => setTimeout(done,20)); }
    const [{last,shapes,rest}] = seen;
    assert.notEqual(last.shape,rest,"it played, "+text);
    assert.deepEqual([shapes[0],shapes[2]],[last.shape,rest],text);
    assert.ok(![last.shape,rest].includes(shapes[1]),text);
    await ctx.close();
  }
});

check("the mark leaves and comes with the pages that have no menu, and needs no change of the page",async () => {
  const {ctx,page} = await open("guest",{reducedMotion:"no-preference"},"/tr/catalog"), seen = await follow(page), from = await markBox(page), next = async count => { for (const end = Date.now()+8000; seen.length < count;) { assert.ok(Date.now() < end,"no page"); await new Promise(done => setTimeout(done,20)); } return seen[count-1]; };
  await page.locator('header div > a[aria-label="Giriş yap"]').click();
  assert.deepEqual([(await next(1)).old !== "none",seen[0].drawn],[true,null],"the last mark goes with its page");
  await page.waitForURL("**/tr/login**");
  await settled(page);
  assert.equal(await page.locator("header b").count(),0);
  await page.locator("header a[href*='/tr/catalog']").click();
  const back = await next(2);
  assert.notEqual(back.drawn[0],"none","the mark comes in with the page");
  await page.waitForURL("**/tr/catalog**");
  await settled(page);
  assert.deepEqual(await markBox(page),from);
  await ctx.close();
  // A page of its own, such as the missing one, stands under no name. The mark comes up where it is needed, from nowhere.
  const lost = await open("guest",{reducedMotion:"no-preference"},"/tr/nowhere");
  assert.equal(await lost.page.locator("header b").count(),0);
  const ways = await lost.page.evaluate(async () => {
    addEventListener("click",event => event.preventDefault());
    const go = async place => { document.querySelector("header a[data-place="+place+"]").click(); await new Promise(done => setTimeout(done,50)); const mark = document.querySelector("header b"); return [mark.closest("a").dataset.place,mark.style.getPropertyValue("--from")]; };
    const first = await go("catalog"); dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true})); const none = document.querySelectorAll("header b").length;
    return [first,none,await go("home")];
  });
  assert.deepEqual(ways,[["catalog",""],0,["home",""]]);
  await lost.ctx.close();
  // A browser that changes pages at once: the slide is on the last page alone, and the next one has the mark in its place.
  const plain = await open("guest",{reducedMotion:"no-preference"},"/tr/catalog");
  await plain.page.evaluate(() => { document.adoptedStyleSheets = []; });
  await plain.page.addInitScript(() => { CSSStyleSheet.prototype.replaceSync = () => {}; });
  const told = await follow(plain.page);
  const goal = await plain.page.locator("header a[data-place=research]").evaluate(node => node.getBoundingClientRect().left);
  await plain.page.locator("header a[data-place=research]").click();
  await plain.page.waitForURL("**/tr/research**");
  await settled(plain.page);
  assert.deepEqual(told,[{change:false}]);
  assert.ok(near((await markBox(plain.page)).left,goal));
  assert.equal(await plain.page.evaluate(() => sessionStorage.getItem("mark")),null);
  await plain.ctx.close();
});

check("the way of the mark runs beside the page, and the letters of the menu load with it",async () => {
  const {ctx,page} = await open("premium",{viewport:{width:1280,height:730},reducedMotion:"no-preference"},"/tr"), browser = ctx.browser(), notes = {};
  await browser.startTracing(page,{categories:["blink.animations","devtools.timeline","blink.user_timing"]});
  await page.evaluate(() => performance.mark("this page"));
  await page.locator("header a[data-place=catalog]").click();
  await page.waitForURL("**/tr/catalog**");
  await settled(page);
  await page.waitForTimeout(600);
  await page.evaluate(() => performance.mark("this page"));
  // Other scenarios have pages of their own in this browser.
  const { traceEvents } = JSON.parse((await browser.stopTracing()).toString()), pids = new Set(traceEvents.filter(event => event.name === "this page").map(event => event.pid));
  const events = traceEvents.filter(event => event.name === "Animation" && pids.has(event.pid)), key = event => event.pid+" "+(event.id2?.local ?? event.id);
  // An identity may be used again for a later animation, so only the time of this one counts.
  for (const [name,is] of [["slide",data => /^B\b/.test(data?.nodeName) && /slide/.test(data?.displayName ?? data?.name)],["change",data => data?.nodeName === "::view-transition-group(nav-mark)"]]) {
    const found = events.filter(event => event.ph === "b" && is(event.args.data));
    notes[name] = found.map(first => {
      const last = events.find(event => event.ph === "e" && key(event) === key(first) && event.ts > first.ts)?.ts ?? Infinity;
      return events.filter(event => key(event) === key(first) && event.ts >= first.ts && event.ts <= last).map(event => event.args.data?.compositeFailed).filter(Boolean);
    });
  }
  // The last page puts its mark back as it goes. That one has nowhere to come from, and only the first slide is the one of the press.
  assert.deepEqual([notes.slide[0],notes.change],[[],[[]]],"the compositor carries the mark");
  // A letter that comes after the first frame would move the menu. The head asks for both files, once.
  const fonts = await page.evaluate(() => performance.getEntriesByType("resource").filter(item => item.name.endsWith(".ttf")).map(item => item.initiatorType));
  assert.deepEqual(fonts,["link","link"]);
  await ctx.close();
});

check("the light and the mark follow a cancelled and a replaced navigation",async () => {
  let release; const answer = new Promise(done => { release = done; });
  const {ctx,page} = await open("guest",{},"/tr/catalog",async (request,url) => {
    if (request.isNavigationRequest() && /research|collection|products/.test(url.pathname)) await answer;
  });
  // Playwright waits for a pending document, so the page itself makes and measures each step.
  const seen = await page.evaluate(async () => {
    const link = place => document.querySelector("header a[data-place="+place+"]");
    const after = async delay => {
      await new Promise(done => setTimeout(done,delay));
      const lit = document.querySelector("header a[data-next]")?.dataset.place, left = document.querySelector("header b").getBoundingClientRect().left;
      return Math.abs(link(lit ?? "catalog").getBoundingClientRect().left-left) < 1 ? lit ?? "none" : "astray";
    };
    const steps = [];
    link("research").click(); steps.push(await after(500));
    window.stop(); steps.push(await after(500));
    link("research").click(); steps.push(await after(500));
    link("collection").click(); steps.push(await after(500), await after(300));
    window.stop(); steps.push(await after(500));
    // The first press may also be a link outside the header.
    document.querySelector("article a[href*='/products/']").click(); steps.push(await after(200));
    link("collection").click(); steps.push(await after(500), await after(300));
    window.stop(); steps.push(await after(500));
    return steps;
  });
  assert.deepEqual(seen,["research","none","research","collection","collection","none","none","collection","collection","none"]);
  // The page itself may stop an attempt during the press.
  const moved = page.locator("header[data-leaving]");
  await page.evaluate(() => navigation.addEventListener("navigate",event => {
    window.stopped = document.querySelector("header").dataset.leaving; event.preventDefault(); },{once:true}));
  await page.locator("header a[data-place=research]").click();
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => window.stopped),"true");
  assert.equal(await moved.count(),0);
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

/** Where the wave of a waiting page stands: how far it is from the middle of the header, and from the middle of the window that the header leaves. */
const stands = () => {
  const node = [...document.querySelectorAll("[role=status] [data-signal]")].find(el => el.checkVisibility());
  if (!node) return null;
  const box = el => el.getBoundingClientRect(), [wave,head] = [node,document.querySelector("header")].map(box);
  const block = box(node.parentElement), word = box(node.parentElement.lastElementChild);
  const words = [...document.querySelectorAll("h1,h1 ~ *,nav[aria-label] a")].filter(el => !el.closest("header") && el.checkVisibility({opacityProperty:true}) && Math.min(box(el).width,box(el).height) > 1).map(box);
  return { aside:wave.left+wave.width/2-head.left-head.width/2, off:wave.top+wave.height/2-(Math.max(0,head.bottom)+innerHeight)/2,
    under:Math.round(word.top-wave.bottom), block:[block.height,Math.round(wave.top-block.top-block.bottom+word.bottom)], room:Math.round(wave.top-Math.max(...words.map(word => word.bottom))), covered:words.some(word => word.bottom > wave.top && word.top < wave.bottom && word.right > wave.left && word.left < wave.right), scrolls:document.documentElement.scrollHeight > innerHeight };
};
check("the wave of a waiting page stands in the middle of the window under the header",async () => {
  for (const [width,height] of [[1440,900],[1024,620],[390,844],[390,664],[320,568]]) {
    let answer;
    const held = new Promise(done => { answer = done; });
    const ctx = await site.context("premium",{viewport:{width,height},server:() => undefined},async (request,url) => { if (url.pathname.startsWith("/api/")) await held; });
    for (const path of ["/tr/catalog","/en/products/one","/tr/compare","/en/collection","/tr/account","/en/notifications"]) {
      const page = await ctx.newPage(), at = [width,height,path].join(" ");
      await page.goto(address(path));
      if (/catalog|products|compare/.test(path)) await page.reload();
      const wave = await (await page.waitForFunction(stands)).jsonValue();
      assert.deepEqual([near(wave.aside,0),wave.under,wave.covered,wave.scrolls],[true,12,false,false],at+JSON.stringify(wave));
      // Five sections and a name fill the upper half of the smallest window, so there the wave stands right under them.
      const full = path.endsWith("notifications") && height < 600;
      assert.ok(full ? wave.off > 0 && wave.room >= 0 && wave.room < 6 : near(wave.off,0),at+JSON.stringify(wave));
      await page.close();
    }
    // The sign-in card keeps its own block, with the wave and its word in the middle of it.
    const card = await ctx.newPage();
    await card.goto(address("/en/login"));
    assert.deepEqual((await (await card.waitForFunction(stands)).jsonValue()).block,[245,0],"the sign-in card at "+width);
    answer();
    await ctx.close();
  }
});

check("a page that is being left shows its wave in the middle and stays as it was",async () => {
  let release;
  const held = new Promise(done => { release = done; });
  const ctx = await site.context("guest",{viewport:{width:1280,height:800}},async (request,url) => { if (request.isNavigationRequest() && url.pathname.includes("/products/")) await held; });
  const page = await ctx.newPage();
  await page.goto(address("/en/compare"));
  await settled(page);
  for (const deep of [0,120]) {
    // One script presses, looks and stops, because the browser answers no second question while the next page is on its way.
    const [before,away,back] = await page.evaluate(`(async () => {
      const stands = ${stands}, wait = () => new Promise(done => setTimeout(done,400));
      const hit = el => { const box = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)); };
      const look = () => { const home = document.querySelector("header a[data-place=home]"), box = home.getBoundingClientRect();
        return { wave:stands(), name:document.querySelector("article h2").checkVisibility({opacityProperty:true}), place:[scrollY,document.documentElement.scrollHeight],
          menu:box.bottom < 0 || hit(home), press:hit(document.querySelector("article button[aria-label^='Remove ']")), below:!document.querySelector("article").parentElement.contains(document.elementFromPoint(innerWidth/2,innerHeight/2)) }; };
      scrollTo({top:${deep},behavior:"instant"});
      const seen = [look()];
      document.querySelector("article button[aria-label^='Remove ']").click();
      await wait(); seen.push(look());
      window.stop();
      await wait(); seen.push(look());
      return seen;
    })()`);
    const rest = { wave:null, name:true, place:[deep,before.place[1]], menu:true, press:true, below:false };
    assert.deepEqual([before,back],[rest,rest],"a stopped attempt brings the page back at "+deep);
    assert.ok(near(away.wave.aside,0) && near(away.wave.off,0),deep+JSON.stringify(away));
    // Only the panel of the wave itself keeps a press from the page.
    assert.deepEqual({...away,wave:null},{...rest,below:true},"left at "+deep);
  }
  release();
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
      event.viewTransition.ready.then(() => window.report(document.getAnimations()
        .map(item => item.effect.pseudoElement).filter(name => name?.startsWith("::view-transition")).sort()),() => window.report("failed")); }));
    await page.locator("header a[data-place=research]").click();
    await page.waitForURL("**/tr/research**");
    await settled(page);
    await page.waitForTimeout(500);
    assert.equal(seen.length,1,[reducedMotion,slow].join());
    // The last page fades as one picture, and the mark travels on its own. The next page stays live: a picture of it would be drawn anew in every frame.
    for (const name of ["::view-transition-old(root)","::view-transition-group(nav-mark)"])
      assert.equal(seen[0].includes(name),reducedMotion === "no-preference",[reducedMotion,slow,name,seen[0]].join());
    assert.ok(!seen[0].includes("::view-transition-new(root)"),"next page");
    // A page that the browser kept is the next page again when the reader comes back to it.
    assert.deepEqual(await page.evaluate(() => ["pageswap","pagereveal"].map(type => { dispatchEvent(new Event(type)); return getComputedStyle(document.documentElement).viewTransitionName; })),["root","none"]);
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
check("the home page shows the saved models until the account says otherwise",async () => {
  const headers = {"Cache-Control":"private, no-store","X-Session-Scope":"F".repeat(64)};
  let rows = ["one","two"].map(variantId => ({variantId,available:true})), signed = true;
  const {ctx,page} = await open("free",{},"/tr",(request,url) =>
    url.pathname === "/api/v1/me" && !signed ? {status:401,headers,body:""} :
    url.pathname === "/api/v1/collection" ? rows ? {headers,json:rows} : {status:503,headers,body:""} : undefined);
  const band = page.locator("div:has(> div > h2):has(> a)").last(), neutral = "Beğendiklerini bir arada tut.", says = text => band.filter({hasText:text}).waitFor();
  const link = async () => new URL(await band.locator("a").last().getAttribute("href"),address("/tr")).pathname;
  const signal = name => page.evaluate(name => new BroadcastChannel(name).postMessage("refresh"),name);
  const hide = value => conceal(page,value);
  await says("2 model kayıtlı."); assert.equal(await link(),"/tr/collection");
  rows = [...rows,{variantId:"three",available:true}]; await signal("catalog-saved");
  await says("3 model kayıtlı.");
  // Out of sight and through an outage the number stays. Another account takes it away at once, before its own list is here.
  const counted = async () => (await band.innerText()).includes("3 model kayıtlı.");
  await hide(true); await page.waitForTimeout(200); assert.ok(await counted());
  rows = null; await hide(false); await page.waitForTimeout(300);
  assert.ok(await counted()); assert.equal(await link(),"/tr/collection");
  await signal("account-change"); await says(neutral);
  assert.ok(!(await page.content()).includes("model kayıtlı")); assert.equal(await link(),"/tr/collection");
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
  // Human verification leaves script state behind, so the page loads anew before it draws an account.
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

check("an account answer that comes late leaves the way home after a sign-in alone",async () => {
  const state = {signed:false,reads:0}; let answer;
  const held = new Promise(done => { answer = done; }), quiet = {"Cache-Control":"private, no-store"};
  const {ctx,page} = await open("free",{},"/tr/login",async (request,url) => {
    if (url.pathname === "/auth/login") { state.signed = true; return {status:204,headers:quiet,body:""}; }
    if (url.pathname !== "/api/v1/me") return;
    if (!state.reads++) return {status:401,headers:quiet,body:""};
    // The read of a tab that came back meets the new sign-in.
    await held;
  });
  await page.locator("input[name=identifier]").fill("listener");
  await page.locator("input[name=password]").fill("synthetic password");
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  while (state.reads < 2) await page.waitForTimeout(20);
  const seen = [];
  await page.route(url => ["/tr","/tr/account"].includes(url.pathname),async route => {
    if (route.request().isNavigationRequest()) { seen.push(new URL(route.request().url()).pathname); answer(); await new Promise(done => setTimeout(done,400)); }
    await route.fallback();
  });
  await page.locator("button[type=submit]:enabled").click();
  await page.waitForURL(url => ["/tr","/tr/account"].includes(url.pathname));
  assert.deepEqual([state.signed,seen],[true,["/tr"]]);
  await ctx.close();
});

check("a sign-in in another tab loads the page anew before an account stands beside the human check",async () => {
  const state = {signed:false}; let documents = 0;
  const {ctx,page} = await open("free",{},"/tr/account",(request,url) => {
    if (request.isNavigationRequest() && url.pathname === "/tr/account") documents++;
    if (url.pathname === "/api/v1/me" && !state.signed) return {status:401,headers:{"Cache-Control":"private, no-store"},body:""};
    if (url.pathname === "/auth/login") return {status:403,headers:{"Cache-Control":"private, no-store"},contentType:"application/problem+json",
      body:JSON.stringify({code:"captcha_required",action:"login",siteKey:"test"})};
  });
  await page.route("https://challenges.cloudflare.com/**",route => route.fulfill({contentType:"text/javascript",
    body:"window.turnstile={render(node,options){options.callback('synthetic');return 'one'},remove(){}}"}));
  await page.addInitScript(() => new MutationObserver(() => {
    if (window.turnstile && [...document.querySelectorAll("button")].some(node => node.textContent === "Çıkış yap")) sessionStorage.setItem("beside","yes");
  }).observe(document,{subtree:true,childList:true}));
  await page.reload();
  await page.locator("input[name=identifier]").fill("listener");
  await page.locator("input[name=password]").fill("synthetic password");
  await page.locator("button[type=submit]:enabled").click();
  await page.waitForFunction(() => window.turnstile);
  const before = documents;
  state.signed = true;
  await page.evaluate(() => { const channel = new BroadcastChannel("account-change"); channel.postMessage("refresh"); channel.close(); });
  await page.getByRole("button",{name:"Çıkış yap",exact:true}).waitFor();
  assert.deepEqual([documents-before,await page.evaluate(() => [typeof window.turnstile,sessionStorage.getItem("beside")])],[1,["undefined",null]]);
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

// One card of the catalog, as the place where Save was pressed.
const cardPlace = "/tr/catalog"+new URL(address("/tr/catalog")).search+"#card-one";
const homeEntry = back => entryUrl("login",{area:"account",page:homeMarket("tr"),ids:[],back});
const signs = async page => {
  await page.locator("input[name=identifier]").fill("listener");
  await page.locator("input[name=password]").fill("synthetic password");
  await page.locator("button[type=submit]:enabled").click();
};
// A guest who presses Save is asked to sign in. Afterwards the same card or product is there, in the language of the
// sign-in page, and nothing was saved meanwhile.
check("a guest who signs in to save returns to where the button stood",async () => {
  const there = new URL(cardPlace,address("/tr")).href;
  // The last row searches first. Search words are not carried, so the return leads to the page of the model.
  for (const [lang,place,target,step,spoken,search] of [["tr","/tr/catalog",there,"/auth/login","tr"],["tr","/tr/catalog",there,"/auth/google","tr"],
    ["en","/en/products/one",address("/en/products/one"),"/auth/login","en"],["en","/en/products/one",address("/en/products/one"),"/auth/google","en"],
    ["tr","/tr/catalog",there.replace("/tr/","/en/"),"/auth/login","en"],["tr","/tr/catalog",address("/tr/products/one"),"/auth/login","tr","one"]]) {
    const [state,answer] = signsIn(step), writes = [], where = [place,step,spoken,search].join(" ");
    const {ctx,page} = await open("premium",{},place,(request,url) => {
      if (!url.pathname.startsWith("/api/v1/collection/")) return answer(request,url);
      writes.push(request.method());
      return {status:204,headers:quiet,body:""};
    });
    if (search) { await page.goto(address(place)+"&q="+search); await settled(page); }
    const save = (words,scope = place.endsWith("catalog") ? "#card-one" : "main") =>
      page.locator(scope).getByRole("button",{name:new RegExp(" · "+words+"$")});
    await save(lang === "tr" ? "Kaydetmek için giriş yap" : "Sign in to save").click();
    await page.waitForURL(url => url.pathname === "/"+lang+"/login");
    if (spoken !== lang) {
      // The language link is drawn before the page reads its fragment. It carries the place once it has.
      await page.locator("a[hreflang="+spoken+"][href*='back=']").first().click();
      await page.waitForURL(url => url.pathname === "/"+spoken+"/login");
    }
    if (step === "/auth/login") await signs(page);
    else await page.locator("form[action='/auth/google'] button:enabled").click();
    await page.waitForURL(url => url.href === target);
    // The member is asked again: the button offers the save and holds nothing yet.
    const offer = save(spoken === "tr" ? "Koleksiyona ekle" : "Save to collection",new URL(target).pathname.endsWith("catalog") ? "#card-one" : "main");
    await offer.waitFor();
    assert.deepEqual([await offer.getAttribute("aria-pressed"),state.posts,writes],["false",1,[]],where);
    // Pressed now, the same button does save, so the empty list above is not an empty answer.
    const written = page.waitForResponse(response => new URL(response.url()).pathname === "/api/v1/collection/one");
    await offer.click();
    await written;
    assert.deepEqual(writes,["PUT"],where);
    await ctx.close();
  }
});

// The last row is a place of this site, so the page does read what the address names.
check("a sign-in address leads back only to a place of this site",async () => {
  const market = new URL(address("/tr/catalog")).search, [path,fragment] = homeEntry().split("#");
  for (const [back,target] of [...["//example.org/tr/catalog"+market,"https://example.org/tr/catalog"+market,"/\\example.org/tr/catalog"+market,"/tr/premium"]
    .map(outside => [outside,address("/tr")]),[cardPlace,new URL(cardPlace,address("/tr")).href]]) {
    const [state,answer] = signsIn("/auth/login"), documents = [];
    const {ctx,page} = await open("premium",{},"/tr",answer);
    page.on("request",request => { if (request.isNavigationRequest()) documents.push(request.url()); });
    await page.goto(address(path)+"#"+fragment+"&back="+encodeURIComponent(back));
    await signs(page);
    await page.waitForURL(url => url.href === target);
    await settled(page);
    // Both documents were asked of this site, and no other was.
    assert.deepEqual([state.posts,documents.length,documents.filter(link => !link.startsWith(address("/")))],[1,2,[]],back);
    await ctx.close();
  }
});

check("a place kept before a Google registration stays with the sign-in page",async () => {
  const {ctx,page} = await open("guest",{},"/tr");
  await keep(page,JSON.stringify({area:"account",...homeMarket("tr"),ids:[],time:Date.now(),back:cardPlace}));
  await page.goto(address("/tr/login")+"#registered");
  const expected = new URL(homeEntry(cardPlace),address("/tr")).href;
  await page.waitForURL(url => url.href === expected);
  assert.equal(await kept(page),null);
  await ctx.close();
});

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
  // An address that names a card of the catalog leads to that card. One that names a place outside the site leads to the account page.
  for (const [entry,target] of [["/tr/login","/tr/account"],["/en/register","/en/account"],["/tr/login#section=watches&"+link.split("#")[1],link],
    [homeEntry(cardPlace),cardPlace],[homeEntry()+"&back="+encodeURIComponent("//example.org"+cardPlace),"/tr/account"]]) {
    const documents = [], path = target.split(/[?#]/)[0];
    const {ctx,page} = await open("premium",{},"/tr",(request,url) => { if (request.isNavigationRequest()) documents.push(url.pathname); });
    await page.goto(address(entry),{waitUntil:"commit"});
    await page.waitForURL(url => url.pathname === path);
    if (target.includes("#")) assert.equal(page.url(),new URL(target,address("/tr")).href);
    await settled(page);
    assert.deepEqual(documents,["/tr",entry.split("#")[0],path],entry);
    // The sign-in address has left the history, so Back leads to the page before it.
    await page.goBack();
    assert.equal(new URL(page.url()).pathname,"/tr",entry);
    await ctx.close();
  }
});

check("a Google return on /account follows the saved selection",async () => {
  const {link,saved} = watchPlace(), market = homeMarket("tr");
  // The callback returns to one fixed address. The saved public selection decides where it leads.
  // A card kept before Google is where the return leads. A place outside the site is dropped with the record that held it.
  const record = back => JSON.stringify({area:"account",...market,ids:[],time:Date.now(),back});
  for (const [value,target] of [[JSON.stringify({area:"account",...market,ids:[],time:Date.now()}),"/tr"],[saved(),link],[null,"/"],
    [record(cardPlace),cardPlace],[record("//example.org"+cardPlace),"/"]]) {
    const documents = [];
    const {ctx,page} = await open("premium",{},"/tr",(request,url) => { if (request.isNavigationRequest()) documents.push(url.pathname); });
    await keep(page,value);
    await page.goto(address("/account")+"#signed-in",{waitUntil:"commit"});
    await reaches(page,target);
    assert.equal(await kept(page),null);
    assert.deepEqual(documents,["/tr","/account",target.split(/[?#]/)[0]],target);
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

check("the Google verification steps stay on the page and in the language they came to",async () => {
  // Human verification before Google. The form waits on the address it came to, the login page of a language or the fixed one, and posts the token.
  for (const [at,lang] of [["/account","en"],["/tr/login","tr"],["/en/login","en"]]) {
    const [state,answer] = signsIn("/auth/google");
    const {ctx,page} = await open("premium",{},"/tr",answer);
    await page.route("https://challenges.cloudflare.com/**",route => route.fulfill({contentType:"text/javascript",
      body:"window.turnstile={render(node,options){options.callback('synthetic');return 'one'},remove(){}}"}));
    await page.goto(address(at+"?verify=google"));
    const form = page.locator("form[action='/auth/google']");
    await form.locator("button:enabled").waitFor();
    // The page keeps the step in its history entry and shows the plain address.
    assert.deepEqual([page.url(),await page.locator("html").getAttribute("lang")],[address(at),lang]);
    assert.equal(await form.locator("input[name=captcha]").inputValue(),"synthetic",at);
    if (at === "/account") assert.equal(await page.getByText("Signed out",{exact:true}).count(),1);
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

// A catalog list of invented models. `rows(url)` gives the models for one read.
const listed = rows => (request,url) => {
  if (url.pathname.startsWith("/api/v1/comments/")) return {headers:quiet,json:{items:[],next:null}};
  if (url.pathname !== "/api/v1/products") return undefined;
  const reply = productReply(url,{id:"none",brand:"Studio",model:"None",form:"over-ear"});
  return {...reply,json:{...reply.json,data:rows(url)}};
};
const invented = (id,model,more) => ({variant:{id,brand:"Studio",model,form:"over-ear"},formLabel:"Over-ear",lowestTotal:null,...more});
check("a dark drawing keeps a light edge on the dark ground and takes none in the light theme",async () => {
  for (const theme of ["light","dark"]) {
    const {ctx,page} = await open("guest",{viewport:{width:390,height:844},theme},"/tr",listed(() => [invented("gtin-04961310152406","Drawn")]));
    await page.goto(address("/tr/catalog")); await settled(page);
    const art = page.locator("article [data-artwork=drawing] img");
    await art.waitFor();
    assert.equal(((await art.evaluate(el => getComputedStyle(el).filter)).match(/drop-shadow/g) ?? []).length,theme === "dark" ? 2 : 0,theme);
    await ctx.close();
  }
});
check("a model without a photograph shows the drawing of exactly its variant",async () => {
  // The first code is the exact variant that one of the drawings shows. The second differs from it in its last digit.
  const drawn = "gtin-04961310152406", close = "gtin-04961310152407", folder = "app/assets/collection/";
  const own = readFileSync(folder+"wp9001/hero.webp"), other = readFileSync(folder+"poet/hero.webp");
  // Two drawings differ, so equal bytes name one drawing.
  assert.ok(!own.equals(other));
  for (const lang of ["tr","en"]) for (const width of [1280,390]) {
    const tr = lang === "tr", where = lang+" "+width;
    const {ctx,page} = await open("guest",{viewport:{width,height:844}},"/"+lang,listed(() => [invented(drawn,"Drawn"),invented(close,"Close")]));
    await page.goto(address("/"+lang+"/catalog")); await settled(page);
    await page.locator("article").nth(1).waitFor();
    await page.waitForFunction(() => { const art = document.querySelector("article [data-artwork=drawing] img"); return art?.complete && art.naturalWidth > 0; });
    const cards = await page.locator("article").evaluateAll(list => list.map(card => {
      const frame = card.querySelector("[data-artwork]"), art = frame.querySelector("img");
      const box = node => node.getBoundingClientRect(), inside = art && box(art).width > 40 && box(art).right <= box(frame).right+1 && box(art).bottom <= box(frame).bottom+1;
      return {name:card.querySelector("h2").innerText.trim(),kind:frame.dataset.artwork,alt:art?.getAttribute("alt") ?? null,inside,src:art?.getAttribute("src") ?? null,
        caption:frame.nextElementSibling.innerText.trim(),frame:[Math.round(box(frame).width),Math.round(box(frame).height)],
        mount:Math.round(box(frame.parentElement).height)};
    }));
    assert.deepEqual(cards.map(({frame,mount,src,...card}) => card),[
      {name:"Drawn",kind:"drawing",alt:"",inside:true,caption:tr ? "Temsili görsel · Yapay zekâ" : "AI illustration"},
      {name:"Close",kind:"empty",alt:null,inside:null,caption:tr ? "Görsel yok" : "No image"}],where);
    // The drawing and the empty frame take the same room, caption included, so a row of cards keeps one height.
    assert.deepEqual([cards[0].frame,cards[0].mount],[cards[1].frame,cards[1].mount],where+" one size");
    const file = src => readFileSync("build/client"+new URL(src,address("/"+lang)).pathname);
    assert.ok(file(cards[0].src).equals(own),where+" the drawing of this variant");
    // The quick view of that card, its product page and its comparison show the same drawing. It lies whole in its frame, and
    // the frame is no thin strip: a page without any picture keeps such a strip for the words "No image".
    const picture = async (scope,name) => {
      const frame = page.locator(scope+" [data-artwork=drawing]");
      await frame.locator("img").waitFor();
      await page.waitForFunction(node => { const art = node.querySelector("img"); return art.complete && art.naturalWidth > 0; },await frame.elementHandle());
      const [size,src,said,sideways] = await frame.evaluate(node => { const art = node.querySelector("img"), a = art.getBoundingClientRect(), b = node.getBoundingClientRect();
        return [[b.width,b.height,a.width,a.height,a.left-b.left,a.top-b.top].map(Math.round),art.getAttribute("src"),node.nextElementSibling.innerText.trim(),
          document.documentElement.scrollWidth > innerWidth]; });
      assert.ok(size[0] >= 120 && size[1] >= 120 && size[2] > 100 && size[3] > 100 && size[4] >= 0 && size[5] >= 0 && size[2] <= size[0]+1 && size[3] <= size[1]+1,
        [where,name,...size].join(" "));
      assert.ok(file(src).equals(own),where+" "+name);
      assert.deepEqual([said,sideways],[tr ? "Temsili görsel · Yapay zekâ" : "AI illustration",false],where+" "+name);
      return (await frame.boundingBox()).y+size[1];
    };
    await page.goto(address("/"+lang+"/products/"+drawn)); await settled(page);
    const under = await picture("article","product");
    // On a phone the drawing stands above the price, as a photograph does.
    if (width === 390) assert.ok(under <= (await page.getByText(tr ? "Teslimat dahil fiyat yok." : "No delivered price yet.",{exact:true}).boundingBox()).y,where+" above the price");
    await page.goto(address("/"+lang+"/compare").replace("id=two","id="+drawn)); await settled(page);
    await picture("article:nth-of-type(2)","comparison");
    // The model beside it has no drawing and keeps the words.
    const bare = page.locator("article:nth-of-type(1) [data-artwork=empty]"), beside = page.locator("article:nth-of-type(2) [data-artwork=drawing]");
    assert.equal(await bare.count(),1,where+" comparison");
    // Its frame is as large as the one of the drawing.
    const [empty,full] = await Promise.all([bare,beside].map(place => place.boundingBox()));
    assert.ok(Math.abs(empty.width-full.width) <= 1 && Math.abs(empty.height-full.height) <= 1,where+" "+[empty.width,empty.height,full.width,full.height].join(" "));
    await page.goto(address("/"+lang+"/catalog")); await settled(page);
    await page.getByRole("button",{name:(tr ? "Hızlı incele " : "Quick view ")+"Drawn",exact:true}).click();
    await picture("dialog[open]","quick view");
    await ctx.close();
  }
});
check("a photograph stands before the drawing, and one that does not load says so",async () => {
  const drawn = "gtin-04961310152406", sha = "c".repeat(64), file = "/media/products/"+drawn+"/"+sha+".jpg";
  const photo = {kind:"original",url:file,width:640,height:480,original:{width:640,height:480,sha256:sha},source:"https://camera.example/photo",credit:"Studio",license:"https://camera.example/license"};
  for (const loads of [true,false]) {
    const {ctx,page} = await open("guest",{},"/en",(request,url) => {
      if (url.pathname === "/api/v1/comments/"+drawn) return {headers:quiet,json:{items:[],next:null}};
      if (url.pathname === file) return loads ? {contentType:"image/svg+xml",body:'<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"/>'} : {status:404,body:""};
      if (url.pathname !== "/api/v1/products/"+drawn) return undefined;
      const reply = productReply(url,{id:drawn,brand:"Studio",model:"Drawn",form:"over-ear"});
      return {...reply,json:{...reply.json,data:{...reply.json.data,photo}}};
    });
    await page.goto(address("/en/products/"+drawn)); await settled(page);
    await page.locator("article [data-artwork="+(loads ? "ready" : "unavailable")+"]").waitFor();
    // One picture place, and never the drawing in the room of a photograph that exists.
    assert.deepEqual([await page.locator("article [data-artwork]").count(),await page.locator("article [data-artwork=drawing]").count(),
      await page.getByText("Unavailable",{exact:true}).count()],[1,0,loads ? 0 : 1],loads ? "loads" : "does not load");
    await ctx.close();
  }
});
check("a catalog page without any price says so once, above the list",async () => {
  const seen = "2026-12-20T11:00:00Z";
  for (const lang of ["tr","en"]) for (const width of [1280,390]) {
    const tr = lang === "tr", where = lang+" "+width, state = {};
    const none = tr ? "Teslimat dahil fiyat yok." : "No delivered price yet.";
    const once = tr ? "Bu sayfadaki modellerde teslimat dahil fiyat yok." : "No model on this page has a delivered price yet.";
    const offer = url => ({lowestTotal:515,lowestOffer:{currency:url.searchParams.get("currency"),condition:"new",source:"Proof shop",observedAt:seen}});
    // A total without the offer it came from is no price a card can show.
    const {ctx,page} = await open("guest",{viewport:{width,height:844}},"/"+lang,listed(url => state.empty ? [] :
      [invented("first","First"),invented("second","Second",state.priced ? offer(url) : {}),invented("third","Third",{lowestTotal:515})]));
    const line = page.locator("main p").filter({hasText:once});
    const cards = async () => {
      await page.goto(address("/"+lang+"/catalog")); await settled(page);
      await page.locator("article").nth(2).waitFor();
      return page.locator("article").evaluateAll((list,none) => list.map(card =>
        [card.innerText.includes(none),[...card.querySelectorAll("strong")].some(node => /\d/.test(node.innerText))]),none);
    };
    // No price anywhere: the page says so once, above the first card, and no card repeats it.
    assert.deepEqual(await cards(),[[false,false],[false,false],[false,false]],where);
    assert.deepEqual(await line.allInnerTexts(),[once],where);
    const [said,first] = [await line.boundingBox(),await page.locator("article").first().boundingBox()];
    assert.ok(said.height > 0 && said.y+said.height <= first.y,where+" above the list");
    // One price on the page: every card carries its own price line again and the page line leaves.
    state.priced = true;
    assert.deepEqual(await cards(),[[true,false],[false,true],[true,false]],where);
    assert.equal(await line.count(),0,where);
    // A catalog without a model has its own words and no line about prices.
    state.empty = true;
    await page.goto(address("/"+lang+"/catalog")); await settled(page);
    await page.waitForFunction(() => !document.querySelector("article"));
    assert.deepEqual([await page.locator("article").count(),await line.count()],[0,0],where+" empty");
    await ctx.close();
  }
});
check("a comparison sets the parts of the summaries side by side, and a model without one says so in its place",async () => {
  const names = { tr:["Karakter","Ses","Konfor","Kime uyar","Ölçülen"], en:["Character","Sound","Comfort","Suits","Measured"] };
  const later = new Date(Date.now()+86400000).toISOString(), seen = "2026-12-20T11:00:00Z";
  // The parts of the two summaries differ in length, so level rows cannot be a coincidence.
  const long = (n,at) => "Words "+n+at+" of a part that needs several lines in a narrow column.".repeat(1+(n+at)%3);
  const whole = "A text in one piece, without the names of the parts.";
  for (const lang of ["tr","en"]) for (const width of [1280,390,320]) {
    const tr = lang === "tr", where = lang+" "+width, state = {words:[0,null,1]};
    const text = (id,body,kind = "description") => ({variantId:id,revision:"r1",lang,kind,body,source:"maker.example",url:"https://maker.example/"+id,license:"original",digest:"a".repeat(64),reviewedAt:seen,expiresAt:later});
    const inParts = n => names[lang].map((name,at) => name+": "+long(n,at)).join(" ");
    const {ctx,page} = await open("guest",{viewport:{width,height:844}},"/"+lang,(request,url) => {
      const reply = productReply(url,{id:"none",brand:"Studio",model:"None",form:"over-ear"});
      if (url.pathname === "/api/v1/products/one") return {...reply,json:{...reply.json,data:{...invented("one","Reference 01"),editorial:[text("one",inParts(0))]}}};
      if (url.pathname !== "/api/v1/comparisons") return undefined;
      return {...reply,json:{...reply.json,data:["one","two","three"].map((id,column) => { const words = state.words[column];
        return {...invented(id,modelName(id).replace("Studio ","")),...(words === null ? {} : {editorial:[words === "excerpt" ? text(id,inParts(column),"review-excerpt") : text(id,typeof words === "string" ? words : inParts(words))]})}; })}};
    });
    const region = page.getByRole("region",{name:tr ? "Ürün karşılaştırması" : "Product comparison"});
    const columns = async () => {
      await page.goto(address("/"+lang+"/compare")+"&id=three"); await settled(page);
      await region.locator(":scope > article").nth(2).waitFor();
      await page.waitForFunction(expected => [...document.querySelectorAll("article")].filter(node => node.innerText.includes("maker.example")).length === expected,
        state.words.filter(words => words !== null).length);
      return region.locator(":scope > article").evaluateAll((list,names) => list.map(column => {
        const top = node => Math.round(node.getBoundingClientRect().top), titles = [...column.querySelectorAll("strong")].filter(node => names.includes(node.innerText));
        return {titles:titles.map(node => node.innerText),tops:titles.map(top),words:titles.map(node => node.parentElement.innerText.split("\n").at(-1)),
          under:titles.length ? Math.round(column.querySelector("[data-artwork]").parentElement.getBoundingClientRect().bottom) <= top(titles[0]) : null,
          after:top([...column.querySelectorAll("h3")].find(node => ["Ölçümler","Measurements"].includes(node.innerText))),
          none:[...column.querySelectorAll("p")].filter(node => ["Açıklama yok.","No description."].includes(node.innerText)).map(top),
          buttons:top(column.querySelector("a[href*='/products/']")) < (titles.length ? top(titles[0]) : Infinity),links:[...column.querySelectorAll("a[href^='https://maker.example/']")].length,pieces:column.children.length};
      }),names[lang]);
    };
    const [first,empty,third] = await columns();
    for (const [n,column] of [[0,first],[1,third]]) {
      // The five names once and in order, each with the words of its own model, under the picture and its buttons, and one line for the source.
      assert.deepEqual([column.titles,column.words,column.under,column.buttons,column.links],[names[lang],names[lang].map((_,at) => long(n,at)),true,true,1],where);
    }
    // Each part stands level with the same part of the other model, and what follows the parts is level in all three columns.
    assert.ok(first.tops.every((top,at) => Math.abs(top-third.tops[at]) <= 1 && (!at || top > first.tops[at-1])),where+" "+JSON.stringify([first.tops,third.tops]));
    // Five names and the source are six pieces. The model without a summary has one line in their place, level with the first name, whose box starts a few pixels inside its line.
    assert.deepEqual([empty.titles,empty.links,first.pieces-empty.pieces,first.none,third.none,empty.none.length],[[],0,5,[],[],1],where+" no summary");
    assert.ok(Math.abs(empty.none[0]-first.tops[0]) <= 4,where+" "+[empty.none[0],first.tops[0]].join(" "));
    // A model without opinions says so where the others have theirs.
    assert.equal(await region.getByText(tr ? "Görüş yok." : "No opinions.",{exact:true}).count(),3,where+" opinions");
    assert.ok([empty,third].every(column => Math.abs(column.after-first.after) <= 1),where+" "+[first.after,empty.after,third.after].join(" "));
    assert.equal(await page.evaluate(() => { scrollTo({left:1e6,behavior:"instant"}); return scrollX; }),0,where+" sideways");
    // Two parts that say the same keep their own rows here: each one is read against the same part of the other model.
    state.words = [names[lang].map((name,at) => name+": "+long(0,at === 3 ? 1 : at)).join(" "),null,1];
    assert.deepEqual((await columns()).map(column => column.titles),[names[lang],[],names[lang]],where+" the same words twice");
    // A summary in one piece and somebody else's words stay whole, once, and open no rows of parts.
    state.words = [whole,null,"excerpt"];
    const plain = await columns();
    assert.deepEqual([plain.map(column => column.titles.length),await page.getByText(whole).count(),await page.getByText(long(2,4)).count(),await region.getAttribute("data-told")],[[0,0,0],1,1,null],where+" one piece");
    // Beside a summary in parts, one in a single piece still stands on the page.
    state.words = [0,whole,null];
    assert.deepEqual([(await columns()).map(column => column.titles.length),await page.getByText(whole).count()],[[5,0,0],1],where+" mixed");
    // The page of the model shows the same six pieces, once.
    await page.goto(address("/"+lang+"/products/one")); await settled(page);
    await page.locator("article a[href^='https://maker.example/']").first().waitFor();
    assert.deepEqual([await page.locator("article strong").evaluateAll((list,names) => list.map(node => node.innerText).filter(name => names.includes(name)),names[lang]),
      await page.locator("article a[href^='https://maker.example/']").count()],[names[lang],1],where+" product page");
    await ctx.close();
  }
});

// The renderer has just read the list. A page opened by a link shows it at once, and the first live read comes with the clock.
const pages = [["/tr/catalog","li[id^=card-]","products"],["/tr/products/one","main h1","products/one"],["/tr/compare","main h2","comparisons"]];
/** Note in every frame whether the header stands without the content, whether the content is still fading in, and whether the wave shows. */
const watchFrames = (ctx,content) => ctx.addInitScript(content => {
  const seen = window.frames = { drawn:0, bare:0, faint:0, wave:0 }, there = box => !!box && box.checkVisibility() && box.getBoundingClientRect().height > 0;
  requestAnimationFrame(function look() {
    if (there(document.querySelector("header"))) { seen.drawn++; if (!there(document.querySelector(content))) seen.bare++; if
      (document.getAnimations().some(motion => !motion.effect.pseudoElement && motion.effect.target?.contains(document.querySelector(content)))) seen.faint++; if (there(document.querySelector("[data-loading]"))) seen.wave++; }
    requestAnimationFrame(look);
  });
},content);
/** Move the clock of a page to a time after its document was asked for. */
const until = async (page,time) => page.clock.runFor(Math.max(0,Math.round(time-await page.evaluate(() => Date.now()-Number(document.documentElement.dataset.fresh)))));
/** A page whose own scripts wait until `start`. What it shows until then comes from the document and its head alone. */
async function halted(path,options = {},answer) {
  const ctx = await site.context("guest",{viewport:{width:1280,height:800},hasTouch:false,...options},answer), page = await ctx.newPage(), files = [];
  let start; const held = new Promise(done => { start = done; });
  page.on("request",request => files.push(new URL(request.url()).pathname));
  await page.route(/\/assets\/[\w.-]+\.js$/,async route => { await held; await route.fallback(); });
  if (options.clock) await clocked(page);
  await page.goto(path.includes("#") ? address(path.split("#")[0])+"#"+path.split("#")[1] : address(path),{waitUntil:"commit"});
  await page.locator("header nav").first().waitFor();
  if (options.javaScriptEnabled !== false) await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  const shows = async () => [await page.locator(options.content ?? "li[id^=card-]").first().isVisible(),await page.locator("main [data-loading]").first().isVisible().catch(() => false)];
  return { ctx,page,files,start,shows };
}
check("a page opened by a link shows its content in its first frame and reads nothing twice",async () => {
  for (const [path,content,read] of pages) for (const width of [390,1280]) {
    const ctx = await site.context("guest",{viewport:{width,height:800},hasTouch:false}), page = await ctx.newPage(), at = path+" "+width;
    const reads = [];
    page.on("request",request => { const { pathname } = new URL(request.url()); if (pathname === "/api/v1/"+read) reads.push(pathname); });
    await watchFrames(ctx,content);
    await page.goto(address("/tr")); await settled(page);
    await page.evaluate(href => { const link = document.createElement("a"); link.href = href; document.body.append(link); link.click(); },address(path));
    await page.waitForURL(address(path)); await settled(page);
    await page.waitForFunction(() => document.documentElement.dataset.opened === "");
    await page.waitForTimeout(400);
    const { drawn, bare, faint, wave } = await page.evaluate(() => window.frames);
    assert.ok(drawn > 5,at+" frames "+drawn);
    assert.deepEqual([bare,faint,wave,reads],[0,0,0,[]],at);
    // The page has taken the content over: nothing of it hangs on the word in the head any more.
    assert.equal(await page.locator("main [hidden]").filter({ has:page.locator(content) }).count(),0,at);
    // After a look at another tab the content is read again, and it stands meanwhile.
    await conceal(page,true); await conceal(page,false); await page.waitForTimeout(400);
    const now = await page.evaluate(() => window.frames);
    assert.deepEqual([now.bare,now.faint,now.wave,reads.length],[0,0,0,1],at);
    await ctx.close();
  }
});
check("the content of a new document stands before the page starts, with quiet buttons and no photograph file",async () => {
  const photo = { kind:"original", url:"/media/products/one/"+"c".repeat(64)+".jpg", width:640, height:480, original:{ width:640, height:480, sha256:"c".repeat(64) },
    source:"https://photo.example/p", credit:"Studio", license:"https://photo.example/l" };
  const {ctx,page,files,start,shows} = await halted("/tr/catalog",{viewport:{width:1280,height:1100}},async (request,url) => url.pathname.startsWith("/media/") ?
    { contentType:"image/svg+xml", body:'<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="640" height="480" fill="#fff"/></svg>' } :
    listed(() => [invented("one","Reference 01",{photo}),invented("two","Monitor 02")])(request,url));
  const boxes = () => page.evaluate(() => [...document.querySelectorAll("li[id^=card-], li[id^=card-] [data-artwork]")].map(node => { const box = node.getBoundingClientRect(); return [box.x,box.y,box.width,box.height].map(Math.round); }));
  const more = page.locator("#card-one [aria-controls]"), answers = () => more.evaluate(button => {
    const box = button.getBoundingClientRect(), hit = document.elementFromPoint(box.x+box.width/2,box.y+box.height/2);
    return hit ? button.contains(hit) : "outside the window"; });
  assert.deepEqual(await shows(),[true,false]);
  assert.deepEqual([await page.locator("#card-one [data-artwork]").getAttribute("data-artwork"),files.filter(file => file.startsWith("/media/"))],["pending",[]]);
  assert.equal(await page.locator("#card-one [data-artwork] svg").count(),0,"no wave of its own");
  const before = await boxes();
  assert.equal(await answers(),false,"a button that cannot answer yet takes no press");
  start();
  await page.locator("#card-one [data-artwork=ready]").waitFor();
  assert.equal(files.filter(file => file.startsWith("/media/")).length,1);
  assert.deepEqual(await boxes(),before,"nothing moves when the page starts");
  assert.equal(await answers(),true);
  await ctx.close();
});
check("a product and a comparison stand where they stay when the page starts",async () => {
  for (const [path,content] of pages.slice(1)) for (const [width,height] of [[1440,900],[390,844],[320,568]]) {
    const {ctx,page,start} = await halted(path,{viewport:{width,height},content}), at = [path,width].join(" ");
    const place = () => page.evaluate(() => ["header","main h1","main article","main article [data-artwork]"].map(name => { const box = document.querySelector(name).getBoundingClientRect(); return [box.x,box.y,box.width].map(Math.round); }));
    const before = await place();
    assert.ok(before[1][1] < 300,at+" "+before);
    start();
    await page.waitForFunction(() => document.documentElement.dataset.opened === "");
    assert.deepEqual(await place(),before,at);
    await ctx.close();
  }
});
check("a reader who chose the list never meets the cards first",async () => {
  const ctx = await site.context("guest",{viewport:{width:1280,height:800},hasTouch:false}), page = await ctx.newPage();
  await ctx.addInitScript(() => { window.cards = 0; requestAnimationFrame(function look() {
    const grid = document.querySelector("ul:has(>li[id^=card-])"); if (grid?.checkVisibility() && grid.dataset.list === "false") window.cards++; requestAnimationFrame(look); }); });
  await page.goto(address("/tr/catalog")); await settled(page);
  assert.ok(await page.evaluate(() => window.cards) > 0);
  await page.getByRole("button",{name:"Liste",exact:true}).click();
  await page.getByRole("link",{name:"Kulak çevreleyen",exact:true}).click();
  await page.waitForURL(url => url.searchParams.get("form") === "over-ear"); await settled(page);
  assert.deepEqual([await page.locator("ul:has(>li[id^=card-])").getAttribute("data-list"),await page.evaluate(() => window.cards)],["true",0]);
  // Also while the page is still loading its scripts, which takes long on a slow line.
  let go; const held = new Promise(done => { go = done; });
  await page.route(/\/assets\/[\w.-]+\.js$/,async route => { await held; await route.fallback(); });
  await page.reload({waitUntil:"commit"});
  await page.locator("header nav").first().waitFor();
  await page.evaluate(href => { const link = document.createElement("a"); link.href = href; document.body.append(link); link.click(); },address("/tr/catalog?form=over-ear"));
  await page.waitForURL(address("/tr/catalog?form=over-ear"),{waitUntil:"commit"});
  await page.locator("header nav").first().waitFor(); await page.waitForTimeout(200);
  assert.deepEqual([await page.locator("li[id^=card-]").first().isVisible(),await page.evaluate(() => window.cards)],[false,0]);
  go(); await settled(page);
  await page.unroute(/\/assets\/[\w.-]+\.js$/);
  // A product has one look, so it opens at once here as well.
  await page.goto(address("/tr/products/one")); await settled(page);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.opened),"");
  await ctx.close();
});
check("a search before the page has started keeps the market and the filters, and a card leaves the writing hand alone",async () => {
  const {ctx,page,start} = await halted("/tr/catalog?form=over-ear&sort=name#card-one"), search = page.getByRole("searchbox");
  await search.click(); await page.keyboard.type("stu");
  start();
  await page.waitForFunction(() => document.documentElement.dataset.opened === "");
  await page.waitForTimeout(200);
  assert.deepEqual(await search.evaluate(field => [document.activeElement === field,field.value]),[true,"stu"]);
  await ctx.close();
  const early = await halted("/tr/catalog?form=over-ear&sort=name");
  const here = [...new URL(early.page.url()).searchParams];
  await early.page.getByRole("searchbox").fill("studio");
  await early.page.keyboard.press("Enter");
  await early.page.waitForURL(url => url.searchParams.has("q"),{waitUntil:"commit"});
  assert.deepEqual([...new URL(early.page.url()).searchParams].map(String).sort(),[...here,["q","studio"]].map(String).sort());
  await early.ctx.close();
  // Enter without a word opens the list as it was.
  const empty = await halted("/tr/catalog?form=over-ear&sort=name"); empty.start();
  await empty.page.waitForFunction(() => document.documentElement.dataset.opened === "");
  await empty.page.evaluate(() => document.querySelector("form[role=search], form:has([type=search])").submit());
  await empty.page.waitForURL(url => url.searchParams.has("q")); await settled(empty.page);
  assert.equal(new URL(empty.page.url()).searchParams.get("q"),"");
  assert.ok(await empty.page.locator("li[id^=card-]").first().isVisible());
  await empty.ctx.close();
});
check("a page that never starts hides its content again at its deadline, and at the latest when a read is due",async () => {
  for (const [life,early] of [[60_000,14_000],[5000,4000]]) {
    const {ctx,page,shows} = await halted("/tr/catalog",{clock:true},(request,url) => {
      if (url.pathname !== "/api/v1/products") return;
      const reply = listed(() => [invented("one","Reference 01")])(request,url);
      return {...reply,json:{...reply.json,displayUntil:new Date(Date.parse(reply.json.asOf)+life).toISOString()}};
    });
    assert.deepEqual(await shows(),[true,false],life+" at first");
    await until(page,early);
    assert.deepEqual(await shows(),[true,false],life+" early");
    await page.clock.runFor(1500);
    assert.deepEqual(await shows(),[false,true],life+" late");
    await ctx.close();
  }
  // The time on the way counts: an answer that was good for three seconds as it left has less than that when it arrives.
  {
    const {ctx,page} = await halted("/tr/catalog",{},async (request,url) => {
      if (url.pathname !== "/api/v1/products") return;
      const reply = listed(() => [invented("one","Reference 01")])(request,url);
      await new Promise(done => setTimeout(done,1200));
      return {...reply,json:{...reply.json,displayUntil:new Date(Date.parse(reply.json.asOf)+3000).toISOString()}};
    });
    await page.waitForFunction(() => document.documentElement.dataset.fresh === undefined);
    const gone = await page.evaluate(() => performance.now());
    assert.ok(gone > 2000 && gone < 3900,"hidden after "+gone);
    await ctx.close();
  }
  // The browser may keep the page as it leaves it. A look at another tab leaves it as it is.
  for (const [type,left] of [["pagehide",[false,true]],["visibilitychange",[true,false]]]) {
    const {ctx,page,shows} = await halted("/tr/catalog");
    await page.evaluate(type => (type === "pagehide" ? window : document).dispatchEvent(new Event(type)),type);
    assert.deepEqual(await shows(),left,type);
    await ctx.close();
  }
});
check("Back, a reload and a browser without scripts show no content before a read",async () => {
  const quietServer = () => undefined;
  for (const way of ["reload","back","no scripts"]) {
    let release; const read = {};
    const {ctx,page,start,shows} = await halted("/tr/catalog",{ server:quietServer, javaScriptEnabled:way !== "no scripts" },
      async (request,url) => { if (url.pathname === "/api/v1/products") await read.held; });
    if (way === "reload" || way === "back") {
      start(); await settled(page);
      read.held = new Promise(done => { release = done; });
      if (way === "reload") await page.reload({waitUntil:"commit"});
      else { await page.goto(address("/tr/products/one")); await settled(page); await page.goBack({waitUntil:"commit"}); }
      await page.waitForURL(url => url.pathname === "/tr/catalog");
      await page.locator("header nav").first().waitFor();
    }
    assert.deepEqual(await shows(),[false,true],way);
    if (way !== "no scripts") {
      start();
      await page.waitForFunction(() => document.querySelector("header nav") && Object.keys(document.querySelector("header")).some(key => key.startsWith("__react")));
      await page.waitForTimeout(300);
      assert.deepEqual(await shows(),[false,true],way+", started");
      release();
      await page.locator("li[id^=card-]").first().waitFor();
      assert.deepEqual(await shows(),[true,false],way+", read");
    }
    await ctx.close();
  }
});
check("a model withdrawn after the document was made leaves with the first live read",async () => {
  let shelf = ["one","two"]; const reads = [];
  const ctx = await site.context("guest",{viewport:{width:1280,height:800},hasTouch:false,server:undefined},(request,url) => {
    if (url.pathname === "/api/v1/products" && !url.searchParams.has("inStock")) reads.push(shelf.length);
    return listed(() => shelf.map(id => invented(id,"Model "+id)))(request,url);
  }), page = await ctx.newPage();
  await clocked(page);
  await page.goto(address("/tr/catalog")); await settled(page);
  await page.waitForFunction(() => document.documentElement.dataset.opened === "");
  shelf = ["one"]; reads.length = 0;
  await page.evaluate(() => { window.again = 0; addEventListener("animationstart",event => { if (event.animationName.includes("dawn")) window.again++; }); });
  await until(page,14_000);
  assert.deepEqual([reads.length,await page.locator("li[id^=card-]").count()],[0,2]);
  await page.clock.runFor(1500);
  await page.locator("#card-two").waitFor({state:"detached"});
  await page.waitForTimeout(100);
  assert.deepEqual([reads.length,await page.locator("#card-one").isVisible(),await page.evaluate(() => window.again)],[1,true,0]);
  await ctx.close();
});
check("the drum of the home page comes in once the page has changed, and stands still meanwhile",async () => {
  const {ctx,page} = await open("guest",{},"/tr/collection"), seen = [];
  await page.exposeFunction("report",value => seen.push(value));
  await page.addInitScript(() => addEventListener("pagereveal",event => event.viewTransition?.finished.then(() => {
    const drum = document.querySelector("[data-cylinder]"), opacity = () => Number(getComputedStyle(drum).opacity), at = window.places = [];
    window.report(opacity());
    requestAnimationFrame(function look() {
      const { left, top, width } = drum.getBoundingClientRect(); at.push([left,scrollY+top,width].map(size => size.toFixed(1)).join(" "));
      if (opacity() < 1) requestAnimationFrame(look);
    });
  })));
  await page.locator("header a[data-place=home]").click();
  await page.waitForURL("**/tr"); await settled(page);
  await page.waitForFunction(() => getComputedStyle(document.querySelector("[data-cylinder]")).opacity === "1");
  assert.ok(seen.length === 1 && seen[0] < .3,"at the end of the change "+seen);
  const places = await page.evaluate(() => window.places);
  assert.ok(places.length >= 10,places.length+" looks");
  assert.equal(new Set(places).size,1);
  await ctx.close();
});
check("a part of the home page below the window waits without a movement and comes in with one, scrolled to or entered by the keyboard",async () => {
  const {ctx,page} = await open("guest",{},"/tr/collection");
  await page.addInitScript(() => { window.moves = [];
    addEventListener("transitionrun",event => { if (event.target.parentElement?.matches("[class*=_story_]") && !event.pseudoElement) window.moves.push([event.target,event.propertyName]); },true); });
  await page.locator("header a[data-place=home]").click();
  await page.waitForURL("**/tr"); await settled(page);
  const waiting = page.locator("[class*=_story_][data-wait]");
  await waiting.nth(1).waitFor({state:"attached"});
  await page.waitForTimeout(200);
  const near = await waiting.first().elementHandle(), far = await waiting.last().elementHandle();
  const look = part => part.evaluate(box => ({ shown:[...box.children].map(child => getComputedStyle(child).opacity).join(" "),
    moves:[...box.children].map(child => [...new Set(window.moves.filter(([node]) => node === child).map(([,name]) => name))].sort().join(" ")) }));
  const shown = part => page.waitForFunction(box => [...box.children].every(child => getComputedStyle(child).opacity === "1"),part);
  for (const part of [near,far]) assert.deepEqual(await look(part),{shown:"0 0",moves:["",""]},"it waits");
  await far.evaluate(box => box.querySelector("a[href]").focus({preventScroll:true}));
  await shown(far);
  assert.ok(await far.evaluate(box => box.hasAttribute("data-wait")),"it is still below the window");
  assert.deepEqual((await look(far)).moves,["opacity transform","opacity transform"],"entered by the keyboard");
  await near.evaluate(box => box.scrollIntoView({block:"center",behavior:"instant"}));
  await shown(near);
  assert.deepEqual((await look(near)).moves,["opacity transform","opacity transform"],"scrolled to");
  await ctx.close();
});
check("a page whose scripts come late reads fifteen seconds after it was asked for, not after they came",async () => {
  const {ctx,page,files,start} = await halted("/tr/catalog",{clock:true}), reads = () => files.filter(file => file === "/api/v1/products").length;
  await until(page,10_000);
  start();
  await page.waitForFunction(() => document.documentElement.dataset.opened === "");
  await until(page,14_000);
  assert.equal(reads(),0);
  await page.clock.runFor(1500);
  await page.waitForTimeout(200);
  assert.equal(reads(),1);
  await ctx.close();
});
check("a linked card stands in the window from the first frame on and takes the keyboard",async () => {
  const shelf = Array.from({length:30},(_,i) => invented("shelf-"+i,"Shelf "+i));
  for (const [width,height] of [[1280,800],[390,844]]) {
    const {ctx,page,start} = await halted("/tr/catalog#card-shelf-20",{viewport:{width,height}},listed(() => shelf));
    const card = page.locator("#card-shelf-20"), place = () => card.evaluate(node => { const { top, bottom } = node.getBoundingClientRect(); return { top, inside:top >= 0 && bottom <= innerHeight, off:Math.abs(top+bottom-innerHeight)/2 }; });
    await page.waitForFunction(() => scrollY > 0);
    const before = await place();
    assert.ok(before.inside && before.off < 100,width+" at first "+JSON.stringify(before));
    start();
    await page.waitForFunction(() => document.activeElement?.id === "card-shelf-20");
    await settled(page);
    const after = await place();
    assert.ok(after.inside && near(after.top,before.top),width+" "+before.top+" then "+after.top);
    await ctx.close();
    // A reader who has scrolled on in the meantime stays there.
    const moved = await halted("/tr/catalog#card-shelf-20",{viewport:{width,height}},listed(() => shelf));
    await moved.page.waitForFunction(() => scrollY > 0);
    const top = await moved.page.evaluate(() => { scrollBy({top:-400,behavior:"instant"}); return scrollY; });
    moved.start();
    await moved.page.waitForFunction(() => document.activeElement?.id === "card-shelf-20");
    assert.ok(near(await moved.page.evaluate(() => scrollY),top),width+" thrown back");
    await moved.ctx.close();
    // Nor does a reader lose the place who opens a card before the page has started, and then comes back.
    const early = await halted("/tr/catalog",{viewport:{width,height}},listed(() => shelf));
    const left = await early.page.evaluate(() => { document.getElementById("card-shelf-20").scrollIntoView({block:"start",behavior:"instant"}); return scrollY; });
    assert.ok(left > 500,width+" "+left);
    await early.page.locator("#card-shelf-20 a[href*='/products/']").first().click();
    await early.page.waitForURL(url => url.pathname.includes("/products/"),{waitUntil:"commit"});
    early.start(); await settled(early.page);
    await early.page.goBack(); await settled(early.page);
    await early.page.waitForFunction(left => Math.abs(scrollY-left) < 2,left);
    await early.ctx.close();
  }
});

// The page empties itself while it is out of sight, so the browser alone would show its top again.
check("a reader who comes back to a list stands where the reading stopped",async () => {
  // The model in the middle has a page of its own here.
  const shelf = Array.from({length:30},(_,i) => i === 14 ? invented("one","Reference 01") : invented("shelf-"+i,"Shelf "+i));
  for (const width of [1280,390]) {
    const {ctx,page} = await open("guest",{viewport:{width,height:800}},"/tr/catalog",listed(() => shelf));
    const cards = page.locator("li[id^=card-]"), at = () => page.evaluate(() => Math.round(scrollY));
    const stand = async (top,step) => {
      await cards.nth(29).waitFor();
      await page.waitForFunction(top => Math.abs(scrollY-top) <= 1,top,{timeout:3000}).catch(() => {});
      assert.ok(near(await at(),top),width+" "+step+" "+await at()+" instead of "+top);
    };
    await cards.nth(29).waitFor();
    await page.evaluate(() => scrollTo({top:1300,behavior:"instant"}));
    // Back before the product is there, and Back after a look at it, which leaves a later place in the tab.
    for (const looked of [false,true]) {
      // The link of a card is pressed where it is, so the press itself moves nothing.
      await page.locator("li[id^=card-] a:has(h2)").nth(14).evaluate(link => link.click());
      await page.waitForURL(url => url.pathname.includes("/products/"));
      if (looked) await page.getByRole("heading",{level:1,name:"Reference 01"}).waitFor();
      await page.goBack();
      await page.waitForURL(url => url.pathname === "/tr/catalog");
      await stand(1300,"a product and Back, looked "+looked);
    }
    await page.evaluate(() => scrollTo({top:1500,behavior:"instant"}));
    await conceal(page,true);
    assert.equal(await cards.count(),30);
    await conceal(page,false);
    await stand(1500,"another tab and back");
    await page.reload();
    await stand(1500,"a reload");
    // A link from the page to itself opens it at its top, and the tab keeps places without an address.
    await page.goto(address("/tr/catalog"));
    await stand(0,"a new visit");
    const stored = await page.evaluate(() => sessionStorage.getItem("catalog.places"));
    assert.ok(JSON.parse(stored).length && !/http|TRY/.test(stored),stored);
    await ctx.close();
  }
});

/** A catalog with a number of models that a scenario may change. It counts them unless it is told to be silent, and one of its models has a page of its own. */
const leaves = state => (request,url) => {
  if (!/^\/api\/v1\/(products|search)$/.test(url.pathname)) return undefined;
  const words = url.searchParams, limit = +(words.get("limit") ?? 24), from = +(words.get("after") ?? (+(words.get("page") ?? 1)-1)*limit);
  const all = Array.from({length:state.count},(_,i) => i === 40 ? invented("one","Reference 01") : invented("leaf-"+i,"Leaf "+i)), reply = productReply(url,{id:"none",brand:"Studio",model:"None",form:"over-ear"});
  return {...reply,json:{...reply.json,data:all.slice(from,from+limit),nextCursor:from+limit < state.count ? String(from+limit) : null,...(state.silent ? {} : {total:state.count})}};
};
/** What the row under the list offers: each word or number with the page it leads to, "now" for this page and null for a way that is closed. */
const steps = page => page.getByRole("navigation",{name:/^(Sayfalar|Pages)$/}).locator(":scope > *").evaluateAll(nodes => nodes.map(node => [node.innerText.trim(),
  node.ariaCurrent === "page" ? "now" : node.ariaDisabled === "true" || !node.hasAttribute("href") ? null : new URL(node.href).searchParams.get("page") ?? "first"]));
/** How far the top of the list stands under the top of the window. */
const listTop = page => page.locator("#list").evaluate(node => node.getBoundingClientRect().top);

check("the catalog leads through its pages by their numbers, each from its first model on",async () => {
  for (const [lang,width] of [["tr",1280],["en",1280],["tr",390],["tr",320],["en",320]]) {
    const tr = lang === "tr", [back,on] = tr ? ["Önceki","Sonraki"] : ["Previous","Next"], where = lang+" "+width;
    const {ctx,page} = await open("guest",{viewport:{width,height:800}},"/"+lang,leaves({count:100}));
    const own = "&brand=studio&form=over-ear&sort=price-asc", first = address("/"+lang+"/catalog")+own;
    const nav = page.getByRole("navigation",{name:tr ? "Sayfalar" : "Pages",exact:true}), press = name => nav.getByRole("link",{name,exact:true}).click();
    /** The page stands at its first model, and every link of the row keeps the filters, the order and the market. */
    const stands = async (number,count,row) => {
      await page.waitForURL(url => (url.searchParams.get("page") ?? "1") === String(number));
      await settled(page);
      assert.deepEqual([await steps(page),await page.locator("article").count(),await page.locator("li[id^=card-]").first().getAttribute("id")],[row,count,"card-leaf-"+(number-1)*36],where+" page "+number);
      const bare = link => { const url = new URL(link); url.searchParams.delete("page"); return [...url.searchParams].map(String).sort(); };
      for (const link of await nav.locator("a[href]").evaluateAll(nodes => nodes.map(node => node.href))) assert.deepEqual([bare(link),new URL(link).hash],[bare(first),"#list"],link);
      const boxes = await nav.locator(":scope > *").evaluateAll(nodes => nodes.map(node => { const {left,right,top,width,height} = node.getBoundingClientRect(); return {left,right,top,width,height}; }));
      assert.ok(boxes.every(box => box.width >= 43.99 && box.height >= 43.99 && near(box.top,boxes[0].top) && box.left >= 0 && box.right <= width),where+" "+JSON.stringify(boxes));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),where+" overflow");
    };
    const atList = async () => { const top = await listTop(page); assert.ok(top >= 0 && top <= 30 && await page.evaluate(() => scrollY) > 0,where+" list at "+top); };
    const closed = name => nav.getByRole("link",{name,exact:true,disabled:true}).count();
    await page.goto(first);
    assert.deepEqual([await closed(back),await closed(on)],[1,0],where);
    await stands(1,36,[[back,null],["1","now"],["2","2"],[on,"2"]]);
    await press(on);
    await stands(2,36,[[back,"first"],["1","first"],["2","now"],["3","3"],[on,"3"]]); await atList();
    // The other language opens the same page. A filter that is taken back and a new search start at the first one.
    const other = new URL(await page.locator("header a[hreflang]").getAttribute("href"),first);
    assert.deepEqual([other.pathname,other.searchParams.get("page"),other.searchParams.get("brand")],["/"+(tr ? "en" : "tr")+"/catalog","2","studio"],where);
    const fresh = await page.locator("main a[aria-label*=studio], a[aria-label*=studio]").first().getAttribute("href");
    assert.ok(!/page=/.test(fresh),fresh);
    assert.equal(await page.locator("form[role=search] input[name=page]").count(),0);
    // The place inside a numbered page survives a reload and the way back from a model.
    const held = async (way,step) => { await way(); await page.waitForFunction(() => Math.abs(scrollY-1500) <= 1,undefined,{timeout:3000}).catch(() => {});
      assert.ok(near(await page.evaluate(() => scrollY),1500),where+" "+step+" at "+await page.evaluate(() => scrollY)); };
    await held(() => page.evaluate(() => scrollTo({top:1500,behavior:"instant"})),"a scroll");
    await held(() => page.reload(),"a reload");
    await page.locator("#card-one a:has(h2)").evaluate(link => link.click());
    await page.waitForURL(url => url.pathname.includes("/products/")); await settled(page);
    await held(() => page.goBack(),"a model and Back");
    await press((tr ? "Sayfa " : "Page ")+3);
    await stands(3,28,[[back,"2"],["2","2"],["3","now"],[on,null]]); await atList();
    assert.deepEqual([await closed(back),await closed(on)],[0,1],where);
    await press(back); await stands(2,36,[[back,"first"],["1","first"],["2","now"],["3","3"],[on,"3"]]); await atList();
    await press((tr ? "Sayfa " : "Page ")+1); await stands(1,36,[[back,null],["1","now"],["2","2"],[on,"2"]]); await atList();
    assert.equal(page.url(),first.split("?")[0]+"?"+new URLSearchParams([...new URL(first).searchParams].sort(([a],[b]) => a < b ? -1 : 1))+"#list");
    // A reader who went up to the top of the page finds the top again.
    await page.evaluate(() => scrollTo({top:0,behavior:"instant"}));
    await page.reload(); await settled(page); await page.locator("article").nth(35).waitFor();
    assert.equal(await page.evaluate(() => scrollY),0,where);
    // Only a way that leads on meets the pointer, and the current number differs from the others without its colour too.
    assert.deepEqual(await nav.locator(":scope>*").evaluateAll(nodes => { nodes[0].scrollIntoView({block:"center",behavior:"instant"});
      return nodes.map(node => { const {left,top,width,height} = node.getBoundingClientRect(); return [node.hasAttribute("href"),node.contains(document.elementFromPoint(left+width/2,top+height/2))]; }).filter(([href,met]) => href !== met); }),[],where);
    await page.emulateMedia({forcedColors:"active"});
    const rims = await nav.locator(":scope>:not([data-step])").evaluateAll(nodes => nodes.map(node => [node.hasAttribute("aria-current"),getComputedStyle(node).borderTopColor]));
    assert.equal(new Set(rims.filter(([now]) => !now).map(([,rim]) => rim)).size,1,where); assert.notEqual(rims.find(([now]) => now)[1],rims.find(([now]) => !now)[1],where+" "+rims);
    await page.emulateMedia({forcedColors:"none"});
    // A list that waits for a read of its own, here in the wide layout, opens at its first model as well.
    await page.evaluate(() => sessionStorage.setItem("catalog.layout","list"));
    await press(on); await stands(2,36,[[back,"first"],["1","first"],["2","now"],["3","3"],[on,"3"]]); await atList();
    assert.equal(await page.locator("#list").getAttribute("data-list"),"true");
    await ctx.close();
  }
});

check("a list of one page has no numbers, a service that does not count names the page after this one, and an old link goes on by its cursor",async () => {
  const state = {count:36}, {ctx,page} = await open("guest",{},"/en",leaves(state)), list = address("/en/catalog");
  const at = async link => { await page.goto(link); await settled(page); await page.locator("article").first().waitFor(); return steps(page); };
  assert.deepEqual(await at(list),[]);
  state.count = 37;
  assert.deepEqual(await at(list),[["Previous",null],["1","now"],["2","2"],["Next","2"]]);
  Object.assign(state,{count:100,silent:true});
  assert.deepEqual(await at(list),[["Previous",null],["1","now"],["2","2"],["Next","2"]]);
  assert.deepEqual(await at(list+"&page=3"),[["Previous","2"],["2","2"],["3","now"],["Next",null]]);
  for (state.silent of [true,false]) {
    assert.equal((await at(list+"&after=36")).length,1);
    const next = page.getByRole("link",{name:"Next",exact:true});
    assert.equal(new URL(await next.getAttribute("href"),list).searchParams.get("after"),"72");
    assert.equal(new URL(await page.getByRole("link",{name:"First page",exact:true}).getAttribute("href"),list).href,list);
  }
  await ctx.close();
});

check("a page past the end of the list leads to the last one, and a number that is none is refused",async () => {
  for (const [lang,said,name] of [["tr","Bu sayfada model kalmadı","Son sayfayı aç"],["en","No models are left on this page","Open the last page"]]) {
    const state = {count:100}, {ctx,page} = await open("guest",{},"/"+lang,leaves(state)), list = address("/"+lang+"/catalog");
    const word = page.getByRole("heading",{name:said,exact:true}), way = page.getByRole("link",{name,exact:true});
    await clocked(page);
    assert.equal((await page.goto(list+"&page=9")).status(),200); await settled(page);
    await word.waitFor();
    assert.deepEqual([await page.locator("article").count(),await steps(page)],[0,[]]);
    await way.click();
    await page.waitForURL(url => url.searchParams.get("page") === "3" && url.hash === "#list");
    await page.locator("article").nth(27).waitFor();
    // The list becomes shorter while its last page is open.
    state.count = 30;
    await page.clock.fastForward(60_000);
    await word.waitFor();
    await way.click();
    await page.waitForURL(url => !url.searchParams.has("page"));
    await page.locator("article").nth(29).waitFor();
    // A filter that no model matches says so on every page.
    state.count = 0;
    await page.goto(list+"&brand=acme&page=2"); await settled(page);
    const none = page.getByRole("heading",{name:lang === "tr" ? "Eşleşme bulunamadı" : "No results",exact:true});
    await none.waitFor();
    // The way back up reaches the words that stand in the place of the models.
    await page.setViewportSize({width:1280,height:330});
    await page.evaluate(() => scrollTo({top:document.documentElement.scrollHeight,behavior:"instant"}));
    const low = await page.evaluate(() => scrollY);
    await page.getByRole("button",{name:lang === "tr" ? "Başa dön" : "Back to top",exact:true}).click();
    await page.waitForFunction(low => scrollY < low,low);
    await page.waitForFunction(() => { const top = document.getElementById("list").getBoundingClientRect().top; return top >= 0 && top <= 30; });
    const words = await none.boundingBox(); assert.ok(words.y >= 0 && words.y+words.height <= 330,JSON.stringify(words));
    await page.setViewportSize({width:1280,height:800});
    for (const bad of ["page=0","page=1.5","page=two","page=2&after=36"]) {
      assert.equal((await page.goto(list+"&"+bad)).status(),400,bad);
      assert.equal(await page.locator("article").count(),0,bad);
    }
    await ctx.close();
  }
});

check("the way back up glides to the first model and takes the keyboard there, and jumps where motion is unwelcome",async () => {
  for (const [width,reducedMotion] of [[1280,"no-preference"],[390,"no-preference"],[1280,"reduce"]]) {
    const {ctx,page} = await open("guest",{viewport:{width,height:800},reducedMotion},"/tr",leaves({count:100})), where = width+" "+reducedMotion;
    await page.goto(address("/tr/catalog")); await settled(page);
    const up = page.getByRole("button",{name:"Başa dön",exact:true});
    await page.locator("article").nth(35).waitFor();
    for (const key of [false,true]) {
      await page.evaluate(() => scrollTo({top:document.documentElement.scrollHeight,behavior:"instant"}));
      await up.focus();
      await page.evaluate(() => {
        window.way = [scrollY];
        const read = () => { window.way.push(scrollY); if (window.way.length < 400) requestAnimationFrame(read); };
        addEventListener("scroll",() => requestAnimationFrame(read),{once:true});
      });
      if (key) await page.keyboard.press("Enter"); else await up.click();
      // The place is reached once the glide has ended. A second one that starts before would be a different case.
      await page.waitForFunction(() => { const {top} = document.getElementById("list").getBoundingClientRect(); return top >= 0 && top <= 30 && window.way.length > 9 && window.way.at(-1) === window.way.at(-9); });
      const way = await page.evaluate(() => window.way), between = new Set(way.filter(y => y < way[0]-1 && y > way.at(-1)+1)).size;
      assert.ok(way.every((y,i) => !i || y <= way[i-1]+1),where+" turned round "+way.join());
      if (reducedMotion === "reduce") assert.equal(between,0,where+" "+way.join()); else assert.ok(between >= 5,where+" jumped "+way.join());
      // The place is the list and not the top of the page.
      assert.ok(await page.evaluate(() => scrollY) > 50,where);
      assert.equal(await page.evaluate(() => document.activeElement.id),"card-leaf-0",where);
    }
    await page.keyboard.press("Tab");
    assert.ok(await page.evaluate(() => document.activeElement !== document.body && document.activeElement.closest("li")?.id === "card-leaf-0" && document.activeElement.matches("a,button")),where);
    await ctx.close();
  }
});

check("a model leads back to the page, the filters and the card it was opened from",async () => {
  for (const [lang,name] of [["tr","Kataloğa dön"],["en","Back to catalog"]]) {
    const other = lang === "tr" ? "en" : "tr", {ctx,page} = await open("guest",{},"/"+lang,leaves({count:100}));
    const whole = address("/"+lang+"/catalog"), words = link => { const url = new URL(link,whole); return [url.pathname,url.hash,...[...url.searchParams].map(String).sort()]; };
    const back = page.getByRole("link",{name,exact:true}).first(), leads = async (link,where) => {
      await page.waitForFunction(([name,hash]) => [...document.querySelectorAll("a")].find(node => node.innerText.trim() === name)?.hash === hash,[name,new URL(link).hash]);
      assert.deepEqual(words(await back.getAttribute("href")),words(link),where);
    };
    // Without a list in this tab the whole catalog is the way back.
    await page.goto(address("/"+lang+"/products/one")); await settled(page);
    await leads(whole,"no list");
    const list = whole+"&brand=studio&q=reference&page=2";
    await page.goto(list); await settled(page);
    await page.locator("#card-one a:has(h2)").click();
    await page.waitForURL(url => url.pathname.includes("/products/one")); await settled(page);
    await leads(list+"#card-one","a model");
    await back.click();
    await page.waitForURL(url => url.searchParams.get("page") === "2"); await settled(page);
    const {top,bottom} = await page.locator("#card-one").evaluate(node => node.getBoundingClientRect().toJSON());
    assert.ok(top >= 0 && bottom <= 800,lang+" card at "+top+" to "+bottom);
    // A comparison has no card of its own. The other language and a missing model keep the list, and another market does not.
    await page.goto(address("/"+lang+"/compare")); await settled(page);
    await leads(list,"a comparison");
    await page.goto(address("/"+lang+"/products/none")); await settled(page);
    await leads(whole,"a model that was not in the list");
    // A second model for a comparison comes from the whole catalog.
    await page.goto(address("/"+lang+"/products/one")); await settled(page);
    await leads(list+"#card-one","the model again");
    await page.getByRole("button",{name:lang === "tr" ? /^Karşılaştır/ : /^Compare/}).first().click();
    const second = page.getByRole("link",{name:lang === "tr" ? "Bir model daha seç" : "Choose one more",exact:true});
    assert.deepEqual(words(await second.getAttribute("href")),words(whole));
    await page.goto(origin+"/"+lang+"/products/one?market=DE&shipTo=FR&currency=EUR"); await settled(page);
    await leads(origin+"/"+lang+"/catalog?market=DE&shipTo=FR&currency=EUR","another market");
    await page.goto(address("/"+other+"/products/one")); await settled(page);
    await page.waitForFunction(() => [...document.querySelectorAll("a")].some(node => node.hash === "#card-one"));
    assert.equal(new URL(await page.locator("a[href$='#card-one']").first().getAttribute("href"),whole).pathname,"/"+other+"/catalog");
    await ctx.close();
  }
});

check("a row of the wide list opens its model from every empty place, and what has a use of its own keeps it",async () => {
  const seen = "2026-12-20T11:00:00Z", later = "2026-12-20T13:00:00Z";
  const proofs = kind => ["a","b"].map(source => ({source,sourceVersion:1,fieldVersion:1,license:"Test",observedAt:seen,expiresAt:later,url:"https://"+source+".example/"+kind,digest:source.repeat(64)}));
  const rich = {identitySources:[{variantId:"one",source:"Index",manufacturer:false,url:"https://identity.example/one",checkedAt:seen,expiresAt:later}],
    fields:[["device-plug","3.5mm"],["wireless","bluetooth"]].map(([kind,label]) => ({value:{kind,label,unit:"category",revision:"v1",number:null,curve:null},incompatibleWith:[],proofs:proofs(kind)}))};
  const rows = [invented("one","Reference 01",rich),invented("two","A longer name that takes two lines on a phone"),invented("three","Third")];
  for (const [width,lang] of [[1280,"tr"],[1000,"en"],[700,"tr"],[390,"tr"],[320,"en"]]) {
    const tr = lang === "tr", where = lang+" "+width, {ctx,page} = await open("guest",{viewport:{width,height:900}},"/"+lang,listed(() => rows)), list = address("/"+lang+"/catalog");
    const wide = async () => { await page.goto(list); await settled(page); await page.locator("article").nth(2).waitFor();
      if (await page.locator("#list").getAttribute("data-list") !== "true") await page.getByRole("button",{name:tr ? "Liste" : "List",exact:true}).click();
      await page.locator("#list[data-list=true]").waitFor(); };
    await wide();
    // What lies on top at every fourth pixel of a row: the link of the name, or a control that a reader can see there.
    const read = () => page.locator("article").evaluateAll(cards => cards.map(card => {
      card.scrollIntoView({block:"center",behavior:"instant"});
      const {left,top,right,bottom} = card.getBoundingClientRect(), link = card.querySelector("a:has(h2)"), lost = [], empty = [], own = new Set();
      for (let y = Math.ceil(top)+2; y < bottom-2; y += 4) for (let x = Math.ceil(left)+2; x < right-2; x += 4) {
        const hit = document.elementFromPoint(x,y)?.closest("a,button,label,summary,details");
        if (hit === link) { const r = link.getBoundingClientRect(); if (x < r.left || x > r.right || y < r.top || y > r.bottom) empty.push([x,y]); }
        else if (hit && card.contains(hit)) own.add(hit); else lost.push([x,y]);
      }
      const uses = [...card.querySelectorAll("a[href]:not(:has(h2)),button,label,summary")].filter(node => node.checkVisibility());
      return {lost,empty,covered:uses.filter(node => { const {left,top,width,height} = node.getBoundingClientRect(); const at = document.elementFromPoint(left+width/2,top+height/2); return !node.contains(at); }).map(node => node.innerText || node.ariaLabel),uses:uses.length,own:own.size};
    }));
    // The maker, the name and the fit stand under each other from one edge, and the maker keeps one line beside a long name.
    const words = await page.locator("article a:has(h2)").evaluateAll(links => links.map(link => { const [maker,name,fit] = [...link.children].filter(node => node.localName !== "svg").map(node => node.getBoundingClientRect());
      return [maker.left === name.left && name.left === fit.left,maker.bottom <= name.top && name.bottom <= fit.top,maker.height < 24]; }));
    assert.deepEqual(words,Array(3).fill([true,true,true]),where);
    const said = await read();
    assert.deepEqual(said.map(({lost,covered}) => [lost.length,covered]),[[0,[]],[0,[]],[0,[]]],where+" "+JSON.stringify(said.map(({lost,covered}) => [lost.slice(0,3),covered])));
    assert.ok(said.every(({empty,own}) => empty.length > 20 && own >= 4) && said[0].uses > said[1].uses,where+" "+JSON.stringify(said.map(({empty,uses,own}) => [empty.length,uses,own])));
    // An empty place shows the hand, lights the arrow of the name and opens the model. The middle button opens it beside this page.
    const {empty} = (await read())[0], [x,y] = empty[Math.floor(empty.length/2)];
    await page.locator("article").first().evaluate(card => card.scrollIntoView({block:"center",behavior:"instant"}));
    assert.equal(await page.evaluate(([x,y]) => getComputedStyle(document.elementFromPoint(x,y)).cursor,[x,y]),"pointer",where);
    await page.mouse.click(x,y);
    await page.waitForURL(url => url.pathname === "/"+lang+"/products/one");
    // Each control does its own work and the page stays.
    await wide();
    const card = page.locator("article").first(), stays = async step => assert.equal(new URL(page.url()).pathname,"/"+lang+"/catalog",where+" "+step);
    await card.locator("summary").click(); await card.locator("details[open]").waitFor(); await stays("connections");
    assert.deepEqual((await read())[0].covered,[],where+" open connections");
    await card.locator("label").click(); assert.ok(await card.locator("input[type=checkbox]").isChecked()); await stays("comparison");
    for (const name of [tr ? "Hızlı bak" : "Quick view",(tr ? "Hızlı incele " : "Quick view ")+"Reference 01"]) {
      await card.getByRole("button",{name,exact:true}).click();
      await page.locator("dialog[open]").waitFor(); await stays(name);
      await page.keyboard.press("Escape"); await page.locator("dialog[open]").waitFor({state:"detached"});
    }
    // The cards of the grid keep the link on the name alone.
    await page.getByRole("button",{name:tr ? "Izgara" : "Grid",exact:true}).click();
    await page.locator("#list[data-list=false]").waitFor();
    assert.ok(await page.locator("article").first().evaluate(card => { const facts = card.querySelector("[class*=_facts_]").getBoundingClientRect(); return !document.elementFromPoint(facts.right-3,facts.bottom-3)?.closest("a"); }),where+" grid");
    await ctx.close();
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
      const first = node.querySelector("input,select,textarea");
      return [first.name,first.type,first.closest("label")?.innerText.trim()];
    }),["inStock","checkbox",words]);
    await ctx.close();
  }
});

// What the renderer asks before it draws the filter form. `held` lists the groups that a model can answer, and `fail` answers a group in another way.
const facts = (held,{price = null,fail = {},asked = []} = {}) => (url,request) => {
  if (url.searchParams.get("limit") !== "1") return undefined;
  const group = everyFact.find(key => url.searchParams.has(key));
  asked.push(url.pathname+" "+[...url.searchParams].map(pair => pair.join("=")).sort().join(" "));
  const { headers, json } = productReply(url,{id:"none",brand:"Studio",model:"None",form:"over-ear"});
  return fail[group]?.() ?? Response.json({...json,data:held.includes(group) ? [{...json.data,lowestTotal:group === "inStock" ? price : null}] : []},{headers});
};
const everyFact = ["inStock","connection","driver","enclosure","maxWeight"], everyField = ["inStock","brand","form","connection","driver","enclosure","maxWeight","maxTotal"];
// Each form opens in a market of its own, because the renderer keeps what it has learned about a market.
let markets = 0;
const ownMarket = () => "?market=TR&shipTo="+String.fromCharCode(65+markets/26,65+markets++%26)+"&currency=TRY";
/** The names of the fields in the open filter form, the choices it carries and the number of lists for the order. */
const filterForm = async (lang,server,own = ownMarket(),act,answer) => {
  const w = lang === "tr" ? { open:"Filtreler",sort:"Sırala" } : { open:"Filters",sort:"Sort" };
  await learn("/"+lang+"/catalog"+own,server);
  const {ctx,page} = await open("guest",{viewport:{width:390,height:844},server},"/"+lang+"/catalog"+own,answer);
  try {
    await page.locator("article").first().waitFor();
    const sort = page.getByRole("combobox",{name:w.sort,exact:true});
    if (answer) { await conceal(page,true); await conceal(page,false); await sort.waitFor(); }
    const sorts = await sort.count();
    // The line in front of the two views parts them from the order, so it leaves with it.
    assert.equal(await page.getByRole("button",{name:lang === "tr" ? "Izgara" : "Grid",exact:true}).evaluate(node => getComputedStyle(node.parentElement,"::before").content !== "none"),sorts > 0,"line");
    await page.getByRole("button",{name:w.open,exact:true}).click();
    const form = page.locator("dialog[open] form"); await form.waitFor();
    const fields = await form.locator("input").evaluateAll(nodes => nodes.map(node => [node.name,node.type === "checkbox" ? node.checked && node.value : node.value]));
    return { names:[...new Set(fields.map(([name]) => name))], marked:fields.filter(([,value]) => value).map(pair => pair.join("=")), sorts, left:await act?.(page,form) };
  } finally { await ctx.close(); }
};
check("the filter form asks only what some model can answer, and keeps a choice that the address carries",async () => {
  for (const lang of ["tr","en"]) {
    // Nobody can answer: the brands and the fits stay, and there is no order to choose.
    const asked = [], place = ownMarket(), named = place.slice(1).split("&");
    assert.deepEqual(await filterForm(lang,facts([],{asked}),place),{names:["brand","form"],marked:[],sorts:0,left:undefined},lang+" no data");
    // One question for each group, for one model and for every value, in the market of the page.
    const question = (place,...more) => "/api/v1/products "+[...place,"lang="+lang,"limit=1",...more].sort().join(" ");
    const questions = place => [question(place,"inStock=true","sort=price-asc"),question(place,"maxWeight=1000000"),question(place,"connection=wireless"),
      ...["driver","enclosure"].map(key => question(place,...Object.keys(options[key]).map(value => key+"="+value)))].sort();
    assert.deepEqual(asked.splice(0).sort(),questions(named),lang+" questions");
    // An old address still shows its choices, and each can be taken back. It narrows no question.
    const old = await filterForm(lang,facts([],{asked}),"?brand=studio&currency=EUR&driver=planar&inStock=true&market=DE&maxTotal=900&maxWeight=300&shipTo="+(lang === "tr" ? "FR" : "IT")+"&sort=price-asc",async (page,form) => {
      for (const checked = form.locator("input[type=checkbox]:checked"); await checked.count();) await checked.first().uncheck();
      for (const field of await form.locator("input[type=number]").all()) await field.fill("");
      await page.getByRole("button",{name:lang === "tr" ? "Uygula" : "Apply filters",exact:true}).click();
      await page.waitForURL(url => !url.searchParams.has("driver"));
      return [...new URL(page.url()).searchParams.keys()].sort();
    });
    assert.deepEqual([old.names,old.marked.sort(),old.sorts,old.left],[everyField.filter(name => !["connection","enclosure"].includes(name)),
      ["brand=studio","driver=planar","inStock=true","maxTotal=900","maxWeight=300"],1,["currency","market","shipTo","sort"]],lang+" old address");
    assert.deepEqual(asked.slice(0,5).sort(),questions(["market=DE","shipTo="+(lang === "tr" ? "FR" : "IT"),"currency=EUR"]),lang+" questions of an old address");
  }
});
check("each group of the filter form returns with the first model that has its fact",async () => {
  for (const group of everyFact)
    assert.deepEqual((await filterForm("tr",facts([group]))).names,everyField.filter(name => ["brand","form",group].includes(name)),group);
  // An offer without a delivered price fills the stock and gives no total to limit or to sort by.
  const offer = await filterForm("tr",facts(["inStock"])), priced = await filterForm("tr",facts(["inStock"],{price:100}));
  assert.deepEqual([offer.sorts,priced.sorts,priced.names],[0,1,["inStock","brand","form","maxTotal"]]);
  assert.deepEqual((await filterForm("tr",facts(everyFact,{price:100}))).names,everyField);
  // A question that fails leaves out its own group only.
  assert.deepEqual((await filterForm("tr",facts(everyFact,{price:100,fail:{driver:() => Response.json({},{status:503})}}))).names,everyField.filter(name => name !== "driver"));
  // The page was made without a price and reads its first one while it stands open.
  const first = listed(() => [invented("first","First",{lowestTotal:100,lowestOffer:{source:"Studio shop",currency:"TRY",condition:"new",observedAt:"2026-12-20T11:00:00Z"}})]);
  const later = await filterForm("tr",facts([]),undefined,undefined,first);
  assert.deepEqual([later.names,later.sorts],[["inStock","brand","form","maxTotal"],1]);
});
// The filter panel over a list of its own: 60 models of twelve brands, four fits and weights from 10 to 600 grams. Every question that counts models is kept.
const panelRows = Array.from({length:60},(_,i) => ({brand:["Alder","beyerdynamic","Cedar","Audio-Technica","Elm","Fir","Austrian Audio","Hazel","Ivy","Juniper","Kapok","Larch"][i%12],form:["in-ear","on-ear","over-ear","wireless-in-ear"][i%4],weight:10+i*10}));
const panelStays = asked => panelRows.filter(({brand,form,weight}) => (!asked.has("brand") || asked.getAll("brand").includes(brand.toLowerCase())) && (!asked.has("form") || asked.getAll("form").includes(form)) &&
  (!asked.has("maxWeight") || weight <= +asked.get("maxWeight")) && (!asked.has("inStock") || weight%20) && !asked.has("driver"));
// Like the catalog, the filter answer names only what the asked list holds. `less` takes models away and makes a new state of the catalog.
const panelList = (questions,late = () => undefined,more = [],less = () => 0) => async (request,url) => {
  const data = url.pathname === "/api/v1/filters" ? {brands:[...new Set(panelStays(url.searchParams).map(row => row.brand)),...more].sort(),forms:[...new Set(panelStays(url.searchParams).map(row => row.form))].sort()} : undefined, reply = productReply(url,{id:"none",brand:"Studio",model:"None",form:"over-ear"}); reply.json.publicationVersion += less();
  if (data) return {...reply,json:{...reply.json,data}};
  if (!/^\/api\/v1\/(products|search)$/.test(url.pathname)) return undefined;
  const stay = panelStays(url.searchParams).slice(less()), counted = url.searchParams.get("limit") === "1";
  if (counted) { questions.push([...url.searchParams].filter(([key]) => ["inStock","brand","form","driver","maxWeight"].includes(key)).map(pair => pair.join("=")).join(" ")); const other = await late(url.searchParams,questions.length); if (other) return other === "no total" ? {...reply,json:{...reply.json,data:[],total:null}} : other; }
  return {...reply,json:{...reply.json,data:stay.slice(0,counted ? 1 : 4).map((row,i) => ({...reply.json.data,variant:{id:"row-"+i,brand:row.brand,model:"Row "+i,form:row.form}})),total:stay.length}};
};
const panelWords = { tr:{open:"Filtreler",show:n => n+" modeli göster",none:"Bu seçimle model yok",apply:"Uygula",clear:"Temizle",chosen:n => n+" seçili",many:"En çok 16 marka seçilebilir",weight:"En fazla ağırlık (g)",shut:"Kapat"},
  en:{open:"Filters",show:n => "Show "+n+(n === 1 ? " model" : " models"),none:"No model matches",apply:"Apply filters",clear:"Clear",chosen:n => n+" chosen",many:"Choose at most 16 brands",weight:"Maximum weight (g)",shut:"Close"} };
/** Opens the panel and gives short ways to its parts. The renderer has learned that weights and drivers can be asked. */
const panelOn = async (lang,options,answer,more = "") => {
  const place = ownMarket()+more, server = facts(everyFact), w = panelWords[lang]; await learn("/"+lang+"/catalog"+place,server);
  const {ctx,page} = await open("guest",{server,...options},"/"+lang+"/catalog"+place,answer); await page.locator("article").first().waitFor();
  // The document of the page counts nothing. The list that the browser reads does.
  await conceal(page,true); await conceal(page,false); await page.waitForTimeout(100);
  const opener = page.getByRole("button",{name:w.open,exact:true}), form = page.locator("dialog[open] form"), go = form.locator("footer button");
  const said = (text,timeout = 8000) => page.waitForFunction(text => document.querySelector("dialog[open] footer button").innerText.trim() === text,text,{timeout}).catch(async () => assert.fail(lang+" button says "+await go.innerText()+", expected "+text));
  const pick = value => form.locator(`input[value="${value}"]`).click(); await opener.click(); await form.waitFor();
  return {ctx,page,w,opener,form,go,said,pick,status:() => form.locator("header p").textContent(),heard:() => form.getByRole("status").textContent(),// Choices of one hand, a tenth of a second apart by the clock of the page.
    both:(...values) => form.evaluate(async (node,values) => { for (const value of values) { node.querySelector(`input[value="${value}"]`).click(); await new Promise(ok => setTimeout(ok,100)); } },values),group:key => form.locator(`[data-group=${key}] legend b`).innerText()};
};
check("the filter panel says how many models would stay, with one question for each pause of the hand",async () => {
  for (const lang of ["tr","en"]) {
    const questions = [], {ctx,page,w,form,go,said,pick,both,status,heard,group} = await panelOn(lang,{},panelList(questions),"&sort=price-asc&page=2"+(lang === "en" ? "&q=row" : ""));
    await said(w.show(60)); assert.deepEqual([questions,await status()],[[],""],lang+" opening asks nothing");
    // The brands stand in the order of the alphabet, whatever their first letter is.
    assert.deepEqual((await form.locator("[data-group=brand] label").allInnerTexts()).map(text => text.trim()).slice(0,5),["Alder","Audio-Technica","Austrian Audio","beyerdynamic","Cedar"]);
    await both("beyerdynamic","cedar"); await said(w.show(10)); assert.deepEqual([questions.splice(0),await status(),await group("brand"),await group("form")],[["brand=beyerdynamic brand=cedar"],w.chosen(2),"2",""],lang+" two choices"); assert.equal(await heard(),w.chosen(2)+", "+w.show(10));
    await pick("true"); await said(w.show(5)); await pick("true"); await said(w.show(10)); assert.deepEqual(questions.splice(0),["brand=beyerdynamic brand=cedar inStock=true","brand=beyerdynamic brand=cedar"]);
    // A press on a ready weight fills the field, and a typed weight presses the ready one.
    const field = form.getByLabel(w.weight,{exact:true}), ready = form.getByRole("button",{name:"50 g",exact:true}); await ready.click(); await said(w.show(2)); assert.deepEqual([await field.inputValue(),await ready.getAttribute("aria-pressed"),await group("maxWeight")],["50","true","1"]);
    await field.fill("300"); await said(w.show(6)); assert.deepEqual([await ready.getAttribute("aria-pressed"),await form.getByRole("button",{name:"300 g",exact:true}).getAttribute("aria-pressed")],["false","true"]);
    await form.getByRole("button",{name:"300 g",exact:true}).click(); await said(w.show(10)); assert.equal(await field.inputValue(),""); assert.deepEqual(questions.splice(0),["brand=beyerdynamic brand=cedar maxWeight=50","brand=beyerdynamic brand=cedar maxWeight=300","brand=beyerdynamic brand=cedar"]);
    // Nothing stays: the button says so and leads nowhere.
    await pick("planar"); await said(w.none); assert.equal(await go.getAttribute("aria-disabled"),"true"); const here = page.url(); await go.click({force:true}); await page.waitForTimeout(150); assert.equal(page.url(),here,lang+" no model");
    const light = color => { const [r,g,b] = color.match(/[\d.]+/g).map(part => +part/255).map(part => part <= .04045 ? part/12.92 : ((part+.055)/1.055)**2.4); return .2126*r+.7152*g+.0722*b; }, tones = (await go.evaluate(node => { const css = getComputedStyle(node); return [css.color,css.backgroundColor,css.opacity]; }));
    assert.equal(tones[2],"1"); const [dim,bright] = tones.slice(0,2).map(light).sort((a,b) => a-b); assert.ok((bright+.05)/(dim+.05) >= 4.5,lang+" contrast without a match "+tones);
    // The next choice opens the button again at once, before its number is there.
    assert.deepEqual(await form.evaluate(async node => { node.querySelector('input[value="planar"]').click(); await new Promise(ok => setTimeout(ok)); const go = node.querySelector("footer button"); return [go.getAttribute("aria-disabled"),go.dataset.asking]; }),["false","true"],lang+" after no model"); await said(w.show(10));
    // One press takes everything back, keeps the keyboard where it is and asks nothing.
    await ready.click(); await said(w.show(2)); questions.length = 0; const clear = form.getByRole("button",{name:w.clear,exact:true}); await clear.press("Enter"); await said(w.show(60)); await page.waitForTimeout(350);
    assert.deepEqual([questions,await status(),await form.locator("input:checked").count(),await clear.evaluate(node => node === document.activeElement),await clear.getAttribute("aria-disabled"),await field.inputValue()],[[],"",0,true,"true",""],lang+" clear"); assert.equal(await heard(),w.show(60));
    await pick("alder"); await said(w.show(5)); await field.fill("10"); await said(w.show(1)); await go.click(); await page.waitForURL(url => url.searchParams.getAll("brand").join() === "alder"); const there = new URL(page.url()); assert.deepEqual([there.pathname,there.searchParams.get("maxWeight"),there.searchParams.get("sort"),there.searchParams.has("page"),there.searchParams.get("q")],["/"+lang+"/catalog","10","price-asc",false,lang === "en" ? "row" : null]);
    // The panel of a list that is already narrowed knows its choices and its number.
    questions.length = 0; await page.locator("article").first().waitFor(); await conceal(page,true); await conceal(page,false); await page.waitForTimeout(100); await page.getByRole("button",{name:w.open,exact:true}).click(); await said(w.show(1)); await page.waitForTimeout(350);
    assert.deepEqual([questions,await status(),await group("brand"),await group("maxWeight"),await form.locator("input:checked").evaluateAll(nodes => nodes.map(node => node.value))],[[],w.chosen(2),"1","1",["alder"]],lang+" a list already narrowed");
    // It still offers every brand and fit, so another one can take the place of the chosen one.
    assert.deepEqual([await form.locator("[data-group=brand] input").count(),await form.locator("[data-group=form] input").count()],[12,4],lang+" beside a narrowed list"); await form.getByRole("button",{name:w.clear,exact:true}).click(); await pick("juniper"); await said(w.show(5));
    await ctx.close();
  }
});
check("a filter panel without a number still applies, and a late number of an older choice is not told",async () => {
  const down = {status:503,headers:{"Content-Type":"application/json"},json:{}};
  for (const silent of [down,"no total"]) { const {ctx,page,w,go,said,pick} = await panelOn("tr",{},panelList([],() => silent)); await pick("elm"); await said(w.apply); assert.notEqual(await go.getAttribute("aria-disabled"),"true"); await go.click(); await page.waitForURL(url => url.searchParams.get("brand") === "elm"); await ctx.close(); }
  let free; const held = new Promise(ok => { free = ok; }), questions = [];
  const {ctx,page,w,form,go,said,pick,status,heard} = await panelOn("en",{},panelList(questions,(asked,n) => n === 1 ? held : undefined));
  await pick("elm"); for (let i = 0; i < 200 && !questions.length; i++) await page.waitForTimeout(20); assert.deepEqual([(await go.innerText()).trim(),await go.getAttribute("data-asking")],[w.show(60),"true"],"while the number is on its way"); assert.equal(await heard(),"","an old number is not heard");
  // The question that a new choice takes back tells nothing.
  assert.equal(await form.evaluate(async node => { node.querySelector('input[value="fir"]').click(); await new Promise(ok => setTimeout(ok,80)); return node.querySelector("footer button").innerText.trim(); }),w.show(60),"a question taken back"); await said(w.show(10)); free(); await page.waitForTimeout(200); assert.deepEqual([(await go.innerText()).trim(),questions,await go.getAttribute("data-asking")],[w.show(10),["brand=elm","brand=elm brand=fir"],null]);
  // A number that no list reads leads nowhere, and the choices beside it can still be taken back. One in another writing is read.
  const field = form.getByLabel(w.weight,{exact:true}), here = page.url(); for (const wrong of ["-5","0","0.0000001"]) { await field.fill(wrong); await said(w.apply); assert.equal(await status(),w.chosen(3)); assert.equal(await field.evaluate(node => node.validity.rangeUnderflow),true,wrong+" is named by the browser"); await go.click(); await page.waitForTimeout(150); assert.equal(page.url(),here,wrong); }
  await field.fill("1e2"); await said(w.show(2)); await field.fill("-5"); await form.getByRole("button",{name:w.clear,exact:true}).click(); await said(w.show(60)); assert.deepEqual([await status(),await field.inputValue(),await form.locator("input:checked").count()],["","",0]);
  await ctx.close();
  // A question that nobody answers does not hold the button for long.
  let end; const never = new Promise(ok => { end = ok; }), slow = await panelOn("tr",{},panelList([],() => never)); await slow.pick("elm"); await slow.said(slow.w.apply,5000); assert.equal(await slow.heard(),slow.w.chosen(1)+", "+slow.w.apply); end(down); await slow.ctx.close();
});
check("the filter panel follows a list that changes behind it",async () => {
  let less = 0, free; const held = new Promise(ok => { free = ok; }), questions = [], {ctx,page,w,go,said,heard,pick} = await panelOn("tr",{},panelList(questions,(asked,n) => n === 2 ? held : undefined,[],() => less)), again = async () => { await conceal(page,true); await conceal(page,false); };
  await said(w.show(60)); less = 1; await again(); await said(w.show(59)); assert.deepEqual(questions,[],"the list itself brings its number");
  await pick("elm"); await said(w.show(4)); less = 2; await again(); for (let i = 0; i < 200 && questions.length < 2; i++) await page.waitForTimeout(20);
  assert.deepEqual([(await go.innerText()).trim(),await go.getAttribute("data-asking"),await heard()],[w.show(4),"true",""],"the old number waits for the new one"); free(); await said(w.show(3)); assert.deepEqual(questions,["brand=elm","brand=elm"]); await ctx.close();
});
check("the filter panel takes sixteen brands and says so to the next one",async () => {
  for (const lang of ["tr","en"]) { const more = ["Mica","Nox","Onyx","Pine","Quill","Rune"], {ctx,page,w,form,go,said,pick,both} = await panelOn(lang,{},panelList([],undefined,more)), brands = await form.locator("[data-group=brand] input").evaluateAll(nodes => nodes.map(node => node.value)); assert.equal(brands.length,18);
    await both(...brands.slice(0,17)); await said(w.many); assert.equal(await go.getAttribute("aria-disabled"),"true"); await pick(brands[0]); await page.waitForFunction(() => !document.querySelector("dialog[open] footer button[aria-disabled=true]")); assert.match(await go.innerText(),/\d+/); await go.click(); await page.waitForURL(url => url.searchParams.getAll("brand").length === 16); await ctx.close(); }
});
check("the filter panel stands in even columns, scrolls in one place and shows a choice by more than its color",async () => {
  for (const [lang,theme,width,height] of [["tr","light",1440,900],["tr","dark",1440,900],["en","light",1280,640],["tr","dark",390,844],["en","light",320,568],["tr","dark",320,568]]) {
    const {ctx,page,form,pick,both} = await panelOn(lang,{theme,viewport:{width,height},hasTouch:width < 600},panelList([])), at = [lang,theme,width].join(" "); await pick("elm"); if (width === 320) await both("alder","beyerdynamic","cedar","audio-technica","fir","austrian audio","ivy","juniper","kapok"); await form.getByRole("button",{name:"250 g",exact:true}).click(); await page.waitForTimeout(400);
    // On a busy computer a tick starts late, so its way is waited for to the end.
    await form.evaluate(form => Promise.all(form.getAnimations({subtree:true}).filter(way => way instanceof CSSTransition).map(way => way.finished.catch(() => {}))));
    const seen = await form.evaluate(form => { const dialog = form.closest("dialog"), box = node => node.getBoundingClientRect(), rows = [...form.querySelectorAll("[data-group] label,[data-group] button")], part = [...form.querySelectorAll("[data-group=brand] label")];
      const on = form.querySelector("label:has(:checked)"), off = part.find(label => !label.querySelector(":checked")), tick = label => getComputedStyle(label.querySelector("svg")).opacity, paper = label => getComputedStyle(label).backgroundColor + getComputedStyle(label).backgroundImage;
      const edges = [box(dialog),box(form.querySelector("footer"))];
      return { small:rows.filter(row => box(row).height < 43.5 || box(row).width < 43.5).length, widths:new Set(part.map(label => Math.round(box(label).width))).size, lines:new Set(part.map(label => Math.round(box(label).left))).size,
        scrolls:[dialog,...dialog.querySelectorAll("*")].filter(node => /auto|scroll/.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight+1).length, wide:[dialog,...dialog.querySelectorAll("*")].filter(node => !node.matches("svg,svg *,input,span,b,p,button") && node.scrollWidth > node.clientWidth+1 && node.clientWidth > 1).map(node => node.className || node.tagName),
        ticks:[tick(on),tick(off),tick(form.querySelector("button[aria-pressed=true]")),tick(form.querySelector("button[aria-pressed=false]"))],
        // A name breaks between words only, and the heading stays on one line.
        torn:[...form.querySelectorAll("h2,header>p,header button,legend,label>span,[data-group] button")].filter(node => { const words = document.createRange(); words.selectNodeContents(node); const lines = new Set([...words.getClientRects()].filter(row => row.width > 1).map(row => Math.round(row.bottom/8))).size; return lines > (node.closest("header") ? 1 : node.textContent.trim().split(/[ -]/).length); }).map(node => node.textContent),
        crowd:[...form.querySelectorAll("header>:not([role=status])"),dialog.querySelector(":scope>button")].map(box).filter((part,i,all) => i && part.left < all[i-1].right-.5).length,
        heads:[...form.querySelectorAll("legend")].map(node => { const {left,top} = box(node); return [Math.round(left),Math.round(top)]; }), other:paper(on) !== paper(off), names:part.every(label => label.querySelector("span").getClientRects().length), low:edges[0].bottom-edges[1].bottom, sheet:[Math.round(edges[0].left),Math.round(innerHeight-edges[0].bottom)] }; });
    assert.deepEqual([seen.small,seen.widths,seen.ticks,seen.other,seen.names,seen.wide,seen.torn,seen.crowd],[0,1,["1","0","1","0"],true,true,[],[],0],at);
    // The two columns start on one line.
    const lefts = [...new Set(seen.heads.map(([left]) => left))]; assert.equal(lefts.length,width < 732 ? 1 : 2,at+" columns of groups"); if (lefts.length > 1) { const tops = lefts.map(left => Math.min(...seen.heads.filter(head => head[0] === left).map(head => head[1]))); assert.ok(Math.abs(tops[0]-tops[1]) <= 1,at+" heads "+tops); } assert.ok(seen.lines >= 2,at+" columns "+seen.lines); assert.ok(Math.abs(seen.low) <= 1.5,at+" the button stays at the end "+seen.low);
    assert.equal(seen.scrolls,width === 1440 ? 0 : 1,at+" scrolling places"); if (width < 600) assert.deepEqual(seen.sheet,[0,0],at+" sheet");
    // A choice under the pointer keeps the rim of one that is not chosen.
    if (width === 1440) { const rim = value => form.locator(`label:has([value="${value}"])`).evaluate(node => getComputedStyle(node).backgroundImage.split("conic")[1]), rest = await rim("hazel"); await form.locator('label:has([value="hazel"])').hover(); await page.waitForTimeout(300); assert.equal(await rim("hazel"),rest,at+" under a pointer"); assert.notEqual(await rim("elm"),rest,at+" the rim of a chosen one");
      // The keyboard lights the rim, also where the pointer rests.
      await form.locator('input[value="fir"]').focus(); await page.keyboard.press("Tab"); await page.waitForTimeout(300); assert.equal(await rim("hazel"),await rim("elm"),at+" under the keyboard"); }
    await ctx.close();
  }
});
check("the filter panel is made before the press, leaves softly and drops what was not applied",async () => {
  for (const reducedMotion of ["no-preference","reduce"]) {
    const questions = [], {ctx,page,w,opener,form,pick,status} = await panelOn("tr",{reducedMotion},panelList(questions),"&inStock=false"), shut = () => page.waitForFunction(() => !document.querySelector("dialog[open]"));
    // What moves in the frame after a press: the window and the veil behind it, or nothing.
    const moves = way => page.evaluate(async way => { (way === "in" ? [...document.querySelectorAll("button")].find(node => node.textContent.trim() === "Filtreler") : document.querySelector("dialog[open]>button")).click(); await new Promise(ok => setTimeout(ok)); return document.getAnimations().filter(one => one.effect.target.matches("dialog") && one.playState === "running").map(one => one.effect.pseudoElement ?? "window").sort(); },way), both = reducedMotion === "reduce" ? [] : ["::backdrop","window"], back = () => opener.evaluate(node => node === document.activeElement);
    await pick("elm"); await page.waitForTimeout(400); await page.keyboard.press("Escape"); await shut(); assert.equal(await back(),true,"the keyboard returns");
    assert.deepEqual(await moves("in"),both,reducedMotion+" way in"); await form.waitFor(); await page.waitForTimeout(350); assert.deepEqual(await moves("out"),both,reducedMotion+" way out"); await shut();
    // A press on the page behind it and the cross shut it as well.
    for (const way of [() => page.mouse.click(5,5),() => form.locator("xpath=..").getByRole("button",{name:w.shut,exact:true}).click()]) { await opener.click(); await form.waitFor(); assert.deepEqual([await form.locator("input:checked").count(),await status()],[0,""]); await page.waitForTimeout(350); await way(); await shut(); assert.equal(await back(),true,"the keyboard returns from "+way); }
    questions.length = 0;
    // The pointer over the button makes the window, and no question leaves for it.
    await page.locator("h1").click(); await page.evaluate(() => document.activeElement?.blur()); await page.reload(); await settled(page); await page.locator("article").first().waitFor(); assert.equal(await page.locator("dialog form").count(),0); await opener.hover(); await page.locator("dialog:not([open]) form").waitFor({state:"attached"}); assert.equal(await form.count(),0);
    await page.reload(); await settled(page); await page.locator("article").first().waitFor(); assert.equal(await page.locator("dialog form").count(),0); await opener.focus(); await page.locator("dialog:not([open]) form").waitFor({state:"attached"}); await page.waitForTimeout(350); assert.deepEqual(questions,[]);
    await ctx.close();
  }
});
check("four Turkish fits share one line of a phone 375 px wide",async () => {
  const {ctx,page} = await open("guest",{viewport:{width:375,height:812},isMobile:true,hasTouch:true},"/tr/catalog");
  const last = page.getByRole("link",{name:"Kulak içi",exact:true}); await last.waitFor();
  const tops = await last.evaluate(link => [...link.parentElement.children].map(fit => Math.round(fit.getBoundingClientRect().top)));
  assert.ok(tops.length === 4 && Math.max(...tops)-Math.min(...tops) < 10,JSON.stringify(tops));
  await ctx.close();
});

check("a phone shows the edge of the third compared model, and two models fill the row",async () => {
  for (const width of [320,390,760]) {
    const later = new Date(Date.now()+86400000).toISOString(), seen = "2026-12-20T11:00:00Z";
    const {ctx,page} = await open("guest",{viewport:{width,height:844}},"/tr/compare",(request,url) => {
      if (url.pathname !== "/api/v1/comparisons") return undefined;
      const reply = productReply(url,{id:"none",brand:"Studio",model:"None",form:"over-ear"});
      return {...reply,json:{...reply.json,data:request.postDataJSON().ids.map(id => ({...invented(id,modelName(id).replace("Studio ","")),
        reviews:[{variantId:id,revision:"r1",category:"community",source:"Listeners",url:"https://forum.example.invalid/"+id,license:"community.listeners.example",observedAt:seen,expiresAt:later}]}))}};
    });
    const place = () => page.getByRole("region",{name:"Ürün karşılaştırması"}).evaluate(row => { const end = row.getBoundingClientRect().right;
      return { hidden:row.scrollWidth-row.clientWidth,edges:[...row.querySelectorAll(":scope > article")].map(column => Math.round(end-column.getBoundingClientRect().left)),
        rest:Math.round(end-row.lastElementChild.getBoundingClientRect().right) }; });
    const two = await place();
    assert.deepEqual([two.hidden,two.edges.length,two.rest],[0,2,0],width+" two");
    for (const more of [["three"],["three","four"]]) {
    await page.goto(address("/tr/compare")+more.map(id => "&id="+id).join("")); await settled(page);
    await page.locator("article").nth(more.length+1).waitFor();
    const three = await place();
    // A site keeps its words whole in the narrower columns: a piece between two dots stands on one line. A wide column shows it on one line.
    const lines = await page.locator("article a[href^='https://forum.example.invalid/'] span").evaluateAll(sites => sites.map(site => [...site.childNodes]
      .filter(node => node.nodeType === 3).map(node => { const range = document.createRange(); range.selectNodeContents(node); return [...range.getClientRects()].map(box => Math.round(box.top)); })));
    assert.deepEqual([lines.length,...new Set(lines.map(pieces => pieces.map(tops => tops.length).join()))],[more.length+2,"1,1,1"],width+" the words of a site");
    if (width === 760) assert.ok(lines.every(pieces => new Set(pieces.flat()).size === 1),"a site on one line "+JSON.stringify(lines));
    // Enough to see the border and the first letters, never so much that it reads as a column of its own.
    assert.ok(three.hidden > 40 && three.edges[2] >= 15 && three.edges[2] <= 40,width+" "+JSON.stringify(three));
    }
    await ctx.close();
  }
});

check("the selection tray keeps 44 px wide targets and moves the reference",async () => {
  const short = ["one","two","three","four","five"], long = short.map((id,i) => "gtin-0426075221053"+i);
  for (const [width,height,all] of [[320,568,short],[390,844,short],[768,1024,short],[1440,900,short],[320,568,long],[360,640,long],[768,1024,long],[1440,900,long]])
    for (const lang of ["tr","en"]) {
    const folded = width <= 1180, where = [width,lang,all[0]].join(" "), {ctx,page} = await open("guest",{viewport:{width,height}},"/"+lang);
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
    if (folded) {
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
    // Four reference arrows, five removals and the compare button, in the one-row form also the count.
    assert.equal(boxes.length,folded ? 11 : 10,where);
    for (const box of boxes) assert.ok(box.right-box.left >= 44 && box.bottom-box.top >= 44,where+" "+JSON.stringify(box));
    for (const [i,a] of boxes.entries()) for (const b of boxes.slice(i+1))
      assert.ok(a.right <= b.left+.5 || b.right <= a.left+.5 || a.bottom <= b.top+.5 || b.bottom <= a.top+.5,
        where+" overlap "+JSON.stringify([a,b]));
    // The tray and all its controls are in view, and no name is cut.
    for (const box of [await area(tray),...boxes])
      assert.ok(box.left >= 0 && box.right <= width && box.top >= 0 && box.bottom <= height,where+" outside "+JSON.stringify(box));
    assert.deepEqual(await names.locator("[id^=tray-pick-]").evaluateAll(nodes => nodes.map(node => { const {left,right,top,bottom} = node.getBoundingClientRect();
      return [left+1,right-1].every(x => node.contains(document.elementFromPoint(x,(top+bottom)/2))); })),all.map(() => true),where+" cut");
    if (folded && all === long) {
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
  assert.deepEqual(seen,["HIFIMAN SUSVARA UNVEILED","Meze Audio Elite","Sennheiser HD 660S2","Focal Stellia","Audeze LCD-3","HIFIMAN SUSVARA UNVEILED"]);
  await ctx.close();
});

check("two drawings that are left keep taking turns on the sign-in page",async () => {
  const ctx = await site.context("guest",{viewport:{width:1280,height:800},hasTouch:false}), page = await ctx.newPage();
  // Only the first two drawings arrive. The drawing that leaves is then also the next one.
  const allowed = new Set(), refused = new Set();
  await page.route(url => url.pathname.endsWith(".webp") && !markFiles.has(url.pathname),route => {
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
      request => state === "error" && request.resourceType() === "image" && !markFiles.has(new URL(request.url()).pathname) && {status:404,body:""});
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
    const {ctx,page} = await open("guest",{viewport:{width,height:730}},"/tr/products/one?sourceCurrency=USD");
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

check("the logo follows the theme, nods without end and stands still where motion is unwelcome",async () => {
  const source = name => readFileSync("app/assets/mark/"+name+"/hero.webp");
  for (const reducedMotion of ["no-preference","reduce"]) {
    const {ctx,page} = await open("free",{reducedMotion,theme:"light"},"/tr/catalog"), mark = page.getByRole("link",{name:"The Audiophile Catalog",exact:true}).locator("[class*=_crest_]");
    const seen = () => mark.evaluate(node => [node.checkVisibility({checkVisibilityCSS:true,checkOpacity:true}),getComputedStyle(node).backgroundColor]);
    for (const theme of ["day","night"]) {
      const file = await mark.evaluate(node => /assets\/([\w.-]+)"\)$/.exec(getComputedStyle(node).backgroundImage)[1]);
      const picture = readFileSync("build/client/assets/"+file), still = reducedMotion === "reduce";
      assert.ok(picture.equals(source(theme+(still ? "-still" : ""))),reducedMotion+" "+theme);
      const read = await page.evaluate(async text => {
        const decoder = new ImageDecoder({type:"image/webp",data:Uint8Array.from(atob(text),c => c.charCodeAt(0))}); await decoder.tracks.ready;
        const {frameCount,repetitionCount} = decoder.tracks.selectedTrack; return [frameCount,frameCount > 1 && repetitionCount === Infinity]; },picture.toString("base64"));
      assert.deepEqual(read,still ? [1,false] : [40,true],reducedMotion+" "+theme);
      // With forced colors the picture keeps the ground it is drawn for.
      const ground = await page.locator("header").evaluate(node => getComputedStyle(node).backgroundColor);
      assert.deepEqual(await seen(),[true,"rgba(0, 0, 0, 0)"],theme);
      await page.emulateMedia({forcedColors:"active"}); assert.deepEqual(await seen(),[true,ground],theme+" forced colors"); await page.emulateMedia({forcedColors:"none"});
      await page.locator("header button[aria-pressed]").click();
    }
    await page.goto(address("/tr/research")); await settled(page);
    assert.equal(await page.locator("main [class*=_toolbar_] [class*=_crest_]").evaluate(node => node.getBoundingClientRect().width),38);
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
      const rows = node => { const words = document.createRange(); words.selectNodeContents(node); return new Set([...words.getClientRects()].filter(r => r.height < 30).map(r => Math.round(r.top))).size; };
      const items = [...head.querySelectorAll("a,button")].map(node => ({name:node.ariaLabel ?? node.innerText,box:box(node),clip:node.scrollWidth-node.clientWidth}));
      const overlaps = items.flatMap((a,i) => items.slice(i+1).filter(b =>
        a.box[0] < b.box[2]-.5 && b.box[0] < a.box[2]-.5 && a.box[1] < b.box[3]-.5 && b.box[1] < a.box[3]-.5).map(b => a.name+" / "+b.name));
      return {items,overlaps,overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth,view:document.documentElement.clientWidth,
        logo:head.querySelector("a").getBoundingClientRect().height,mark:head.querySelector("[class*=_crest_]").getBoundingClientRect().width,lines:rows(head.querySelector("a")),bar:parseFloat(getComputedStyle(head).getPropertyValue("--bar"))};
    });
    const where = lang+" "+width+" "+JSON.stringify(report);
    assert.ok(report.overflow <= 0 && !report.overlaps.length,where);
    assert.ok(report.items.every(({box:[left,top,right,bottom]}) => left >= 0 && right <= report.view && right-left >= 43.99 && bottom-top >= 43.99),where);
    // A phone sets the name on two lines beside the mark. Every wider window keeps it on one.
    assert.deepEqual([report.lines,report.mark],width <= 600 ? [2,width <= 360 ? 38 : 46] : [1,width <= 960 ? 50 : width <= 1180 ? 56 : 60],where);
    // The focus ring takes 4 px above and below the link.
    assert.ok(report.logo <= report.bar-8,where);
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
