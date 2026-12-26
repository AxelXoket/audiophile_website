import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { documentFor, openSite, origin, parallel } from "./local-site.mjs";

// Pointer, touch and keyboard must open the same exact card. A drag, a similar model and an outage must not.
const capture = process.env.WEB_CAPTURE;
const only = process.env.ORBIT_ONLY && new RegExp(process.env.ORBIT_ONLY);
const drawn = "gtin-04010118474743", lower = "gtin-04010118483660", higher = "gtin-04010118459047";
const title = "beyerdynamic DT 770 PRO";
const filler = Array.from({length:9},(_,i) => "filler-"+i);

// The gateway answers the document and the live read from the same published list.
function results(url,ids) {
  const context = Object.fromEntries([...url.searchParams].filter(([key]) => ["lang","market","shipTo","currency"].includes(key)));
  return { context, synthetic:true, asOf:"2026-12-20T12:00:00Z", displayUntil:"2026-12-20T12:01:00Z", rightsVersion:1, publicationVersion:1,
    data:ids.map(id => ({ variant:{ id, brand:"beyerdynamic", model:"DT 770 PRO", form:"over-ear" }, formLabel:"Over-ear", lowestTotal:null })) };
}
// Scenarios run side by side, so each document is rendered with the list of its own page.
const published = new AsyncLocalStorage();
const other = globalThis.fetch;
globalThis.fetch = async request => {
  const url = new URL(request.url);
  return url.pathname === "/api/v1/search" ? Response.json(results(url,published.getStore())) : other(request);
};

const site = await openSite();
const drum = "[data-cylinder]", panel = "section[data-running]", name = panel+" [data-model] > button";

async function home(path,{ ids = [lower,...filler,drawn,higher], status = 200, broken, ...options } = {}) {
  const searches = [], state = { status };
  const context = await site.context("guest",{ viewport:{width:1280,height:800}, reducedMotion:"reduce", ...options },(request,url) => {
    if (broken && url.pathname.endsWith("/"+broken)) return { status:404, body:"" };
    if (request.isNavigationRequest()) return published.run(ids,() => documentFor(request.url()));
    if (url.pathname !== "/api/v1/search") return;
    searches.push(url.searchParams.get("q"));
    return state.status === 200 ? { json:results(url,ids) } : { status:state.status, body:"" };
  });
  const page = await context.newPage();
  await page.goto(origin+path);
  await page.waitForFunction(count => document.querySelectorAll('[data-cylinder] [data-state="ready"]').length === 24-count,+!!broken);
  return { page, context, searches, state };
}

const shown = page => page.locator(panel+" [data-model]").getAttribute("data-model");

// Repeat one step until the drawing is named. The next step waits for the previous one to finish.
async function reach(page,key,step) {
  for (let i = 0, last; (last = await shown(page)) !== key; i++) {
    assert.ok(i < 24,"The drum never reached "+key);
    await step();
    await page.waitForFunction(old => document.querySelector("[data-model]").dataset.model !== old,last);
  }
}

// Turn the drum with its own buttons until the drawing is in front, then return a point on it.
async function face(page,key) {
  const next = page.locator(panel+" button").filter({has:page.locator("path[d^='M2 9']")}).last();
  await reach(page,key,() => next.click());
  await page.waitForTimeout(100);
  await page.locator(drum).scrollIntoViewIfNeeded();
  const point = await page.locator(`${drum} [data-art="${key}"]`).evaluate(el => {
    const r = el.getBoundingClientRect(), x = r.x+r.width/2, y = r.y+r.height/2;
    return { x, y, hit:document.elementFromPoint(x,y)?.closest("[data-art]")?.dataset.art };
  });
  assert.equal(point.hit,key);
  return point;
}

/** A drawing beside the front one, with a point that hits it. */
const side = page => page.evaluate(() => {
  for (const el of document.querySelectorAll("[data-cylinder] [data-art]")) {
    const r = el.getBoundingClientRect(), x = r.x+r.width/2, y = r.y+r.height/2;
    const front = document.querySelector("[data-model]").dataset.model;
    if (el.dataset.art !== front && document.elementFromPoint(x,y)?.closest("[data-art]") === el) return { x, y, key:el.dataset.art, alt:el.querySelector("img").alt };
  }
});

const turn = page => page.locator(drum).evaluate(el => parseFloat(el.style.getPropertyValue("--turn")) || 0);
const label = page => page.locator(name).innerText().then(text => text.replace(/\s+/g," ").trim());
const note = page => page.locator(panel+" [data-model] > div");
const quiet = page => page.waitForTimeout(450);

async function landed(page,lang) {
  await page.waitForURL(url => url.pathname === `/${lang}/catalog`);
  const url = new URL(page.url());
  assert.deepEqual(Object.fromEntries(url.searchParams),{ market:"TR", shipTo:"TR", currency:"TRY", q:title });
  assert.equal(url.hash,"#card-"+drawn);
  await page.waitForFunction(() => document.activeElement?.closest("li"));
  const card = await page.evaluate(() => {
    const li = document.activeElement.closest("li"), r = li.getBoundingClientRect(), tile = getComputedStyle(li.firstElementChild);
    return { id:li.id, visible:r.top >= 0 && r.top < innerHeight-100, target:li.matches(":target"), shadow:tile.boxShadow,
      plain:getComputedStyle([...li.parentElement.children].find(el => el !== li).firstElementChild).boxShadow };
  });
  assert.equal(card.id,"card-"+drawn);
  assert.ok(card.visible && card.target,JSON.stringify(card));
  assert.notEqual(card.shadow,card.plain);
}

async function stayed(page,path,text) {
  await note(page).getByText(text).waitFor();
  await quiet(page);
  assert.equal(new URL(page.url()).pathname,path);
}

async function touch(page,points) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type,point) => cdp.send("Input.dispatchTouchEvent",{ type, touchPoints:point ? [point] : [] });
  await send("touchStart",points[0]);
  for (const point of points.slice(1)) await send("touchMove",point);
  await send("touchEnd");
}

const scenarios = {
  async "mouse opens the exact card and Back restores it"() {
    const { page, searches } = await home("/tr",{reducedMotion:"no-preference"});
    await page.locator(panel+'[data-running="true"]').waitFor();
    await page.locator(panel+" button[aria-label='Dönüşü durdur']").click();
    const at = await face(page,"dt");
    // The dot under the named drawing wears a ring in the colour of the page, so it reads on a drawing behind it.
    const dot = await page.locator(`${drum} [data-art=dt][data-named]`).evaluate(el => {
      const probe = el.appendChild(document.createElement("i"));
      probe.style.color = "var(--ground)";
      const ground = getComputedStyle(probe).color;
      probe.remove();
      return { ring:getComputedStyle(el,"::after").boxShadow, ground };
    });
    const ring = /^(rgba?\([^)]+\)) 0px 0px 0px ([\d.]+)px$/.exec(dot.ring);
    assert.ok(ring && ring[1] === dot.ground && +ring[2] >= 1.5,JSON.stringify(dot));
    const image = page.locator(`${drum} [data-art=dt] img`);
    const width = () => image.evaluate(el => el.getBoundingClientRect().width);
    const before = await width();
    await page.mouse.move(at.x,at.y);
    await page.waitForFunction(() => document.querySelector("[data-art=dt]").hasAttribute("data-active"));
    await page.locator(name+"[data-card=ready]").waitFor();
    await quiet(page);
    const grown = await width()/before;
    assert.ok(grown > 1.05 && grown < 1.15,"slight growth, not "+grown);
    assert.equal(await label(page),title+" 80 Ω");
    assert.deepEqual(searches,[title]);
    await page.mouse.click(at.x,at.y);
    await landed(page,"tr");
    await page.goBack();
    await page.waitForURL(origin+"/tr");
    await page.locator(name).waitFor();
    assert.equal(await note(page).locator("[data-signal]").count(),0);
  },
  async "a press on a side drawing never opens the front one"() {
    const { page, searches } = await home("/tr");
    await face(page,"dt");
    const at = await side(page);
    await page.mouse.click(at.x,at.y);
    await stayed(page,"/tr","Katalogda henüz yok.");
    assert.equal(await shown(page),at.key);
    assert.ok(searches.every(query => query !== title) && searches.length < 2,"searches "+searches);
  },
  async "a drawing that failed to load still opens its card"() {
    const { size } = await stat("app/assets/collection/dt/hero.webp");
    let broken;
    for (const file of await readdir("build/client/assets")) if (/^hero-.*webp$/.test(file) && (await stat("build/client/assets/"+file)).size === size) broken = file;
    const { page } = await home("/tr",{broken});
    const at = await face(page,"dt");
    assert.equal(await page.locator(drum+" [data-art=dt]").getAttribute("data-state"),"error");
    await page.mouse.click(at.x,at.y);
    await landed(page,"tr");
  },
  async "hover names a side model and holds the drum"() {
    const { page } = await home("/en",{reducedMotion:"no-preference"});
    await page.locator(panel+'[data-running="true"]').waitFor();
    const at = await side(page);
    await page.mouse.move(at.x,at.y);
    await page.locator(panel+'[data-running="false"]').waitFor();
    assert.equal(await page.locator(panel+" [data-model]").getAttribute("data-model"),at.key);
    assert.ok((await label(page)).startsWith(at.alt));
    const held = await turn(page);
    await quiet(page);
    assert.equal(await turn(page),held);
    const corner = await page.evaluate(() => {
      const box = el => document.querySelector(el).getBoundingClientRect();
      const drum = box("[data-cylinder]"), label = box("[data-model] > button");
      return { left:label.x < drum.x+drum.width/2, low:label.bottom > drum.y+drum.height/2 };
    });
    assert.deepEqual(corner,{left:true,low:true});
    await page.mouse.move(2,2);
    await page.locator(panel+'[data-running="true"]').waitFor();
  },
  async "the drum marks the drawing that the name belongs to"() {
    const { page } = await home("/en");
    const next = page.locator(panel+" button").filter({has:page.locator("path[d^='M2 9']")}).last();
    // Every loaded drawing that draws a mark, with the size of the mark on the screen.
    const marks = () => page.locator(drum+' [data-state="ready"]').evaluateAll(list => list.flatMap(el => {
      const mark = getComputedStyle(el,"::after");
      if (mark.content === "none") return [];
      const scale = Math.hypot(...getComputedStyle(el).transform.match(/-?[\d.]+/g).slice(0,2).map(Number));
      return [{ key:el.dataset.art, size:parseFloat(mark.width)*scale, colour:mark.backgroundColor, low:parseFloat(mark.top) > el.offsetHeight*.8 }];
    }));
    const seen = async key => {
      const list = await marks();
      assert.deepEqual(list.map(mark => mark.key),[key],"one mark, under the named drawing");
      assert.ok(list[0].size >= 6 && list[0].size <= 8 && list[0].colour !== "rgba(0, 0, 0, 0)" && list[0].low,"the mark can be seen under the drawing: "+JSON.stringify(list[0]));
    };
    for (let step = 0; step < 3; step++) {
      const key = await shown(page);
      await seen(key);
      await next.click();
      await page.waitForFunction(old => document.querySelector("[data-model]").dataset.model !== old,key);
    }
    // A pointer names a smaller drawing at the side. The mark goes with the name and keeps its size.
    await quiet(page);
    const at = await page.locator(drum+' [data-state="ready"]').evaluateAll(list => list.map(el => {
      const r = el.getBoundingClientRect(), x = r.x+r.width/2, y = r.y+r.height/2;
      return { x, y, key:el.dataset.art, scale:Math.hypot(...getComputedStyle(el).transform.match(/-?[\d.]+/g).slice(0,2).map(Number)),
        hit:document.elementFromPoint(x,y)?.closest("[data-art]") === el };
    }).filter(piece => piece.hit).sort((a,b) => a.scale-b.scale)[0]);
    assert.ok(at.scale < .85,"a drawing clearly smaller than the front one can be reached: "+JSON.stringify(at));
    await page.mouse.move(at.x,at.y);
    await page.waitForFunction(key => document.querySelector("[data-model]").dataset.model === key,at.key);
    await seen(at.key);
  },
  async "keyboard opens the same card"() {
    const { page, searches } = await home("/en");
    await page.locator(name).focus();
    await reach(page,"dt",() => page.keyboard.press("ArrowRight"));
    await page.locator(name+"[data-card=ready]").waitFor();
    assert.ok(await page.locator(name).evaluate(el => el === document.activeElement && parseFloat(getComputedStyle(el).outlineWidth) >= 2));
    assert.ok(await page.locator(drum+" [data-art=dt]").evaluate(el => el.hasAttribute("data-active")));
    assert.equal(searches.at(-1),title);
    await page.keyboard.press("Enter");
    await landed(page,"en");
  },
  async "tap opens the same card"() {
    const { page } = await home("/tr",{viewport:{width:390,height:844},isMobile:true});
    const at = await face(page,"dt");
    await page.touchscreen.tap(at.x,at.y);
    await landed(page,"tr");
  },
  async "only other impedances are published"() {
    // A finger has no hover, so only the press can bring the answer.
    const { page } = await home("/tr",{ids:[lower,higher],viewport:{width:390,height:844},isMobile:true});
    const at = await face(page,"dt");
    await page.touchscreen.tap(at.x,at.y);
    await stayed(page,"/tr","Katalogda henüz yok.");
    assert.equal(await note(page).getByRole("link").getAttribute("href"),"https://global.beyerdynamic.com/p/dt-770-pro-80-ohm");
    assert.equal(await label(page),title+" 80 Ω");
  },
  async "a mouse drag turns the drum without opening"() {
    const { page, searches } = await home("/tr");
    const at = await face(page,"dt"), before = await turn(page);
    await page.mouse.move(at.x,at.y);
    await page.mouse.down();
    await page.mouse.move(at.x+90,at.y+4,{steps:6});
    assert.ok(await turn(page) > before+5);
    await page.mouse.move(at.x+1,at.y,{steps:6});
    await page.mouse.up();
    await page.mouse.move(2,2);
    await quiet(page);
    assert.equal(new URL(page.url()).pathname,"/tr");
    assert.ok(searches.length <= 1);
    assert.equal(await note(page).innerText(),"");
  },
  async "a finger drag turns, a vertical swipe scrolls, neither opens"() {
    const { page } = await home("/tr",{viewport:{width:390,height:844},isMobile:true});
    const at = await face(page,"dt"), before = await turn(page);
    await touch(page,[at,...[20,45,70].map(dx => ({x:at.x+dx,y:at.y+2}))]);
    await quiet(page);
    const turned = await turn(page);
    assert.ok(turned > before+5);
    const top = await page.evaluate(() => scrollY);
    await touch(page,[at,...[15,45,90,140].map(dy => ({x:at.x+1,y:at.y-dy}))]);
    await quiet(page);
    assert.equal(await turn(page),turned);
    assert.ok(await page.evaluate(() => scrollY) > top);
    assert.equal(new URL(page.url()).pathname,"/tr");
  },
  async "an outage offers a retry"() {
    const { page, state } = await home("/en",{status:503});
    const at = await face(page,"dt");
    await page.mouse.click(at.x,at.y);
    await stayed(page,"/en","Catalog unavailable.");
    state.status = 200;
    await note(page).getByRole("button",{name:"Retry",exact:true}).click();
    await landed(page,"en");
  },
  async "the keyboard reaches the maker link and the retry button"() {
    const focused = page => page.evaluate(() => document.activeElement.innerText.trim());
    const { page } = await home("/en",{ids:[lower,higher]});
    await page.locator(name).focus();
    await reach(page,"dt",() => page.keyboard.press("ArrowRight"));
    await stayed(page,"/en","Not in the catalog yet.");
    await page.keyboard.press("Tab");
    assert.equal(await focused(page),"Manufacturer page");
    assert.ok(await note(page).getByRole("link").isVisible());
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")),"Turn left");
    const down = await home("/en",{status:503});
    await down.page.locator(name).focus();
    await reach(down.page,"dt",() => down.page.keyboard.press("ArrowRight"));
    await stayed(down.page,"/en","Catalog unavailable.");
    await down.page.keyboard.press("Tab");
    assert.equal(await focused(down.page),"Retry");
    // A second failure must leave the keyboard on the name, and an arrow key must not lose it either.
    await down.page.keyboard.press("Enter");
    await stayed(down.page,"/en","Catalog unavailable.");
    assert.ok(await down.page.locator(name).evaluate(el => el === document.activeElement));
    await down.page.keyboard.press("Tab");
    await down.page.keyboard.press("ArrowRight");
    await down.page.locator(panel+" [data-model]:not([data-model=dt])").waitFor();
    assert.ok(await down.page.locator(name).evaluate(el => el === document.activeElement));
    await reach(down.page,"dt",() => down.page.keyboard.press("ArrowLeft"));
    await stayed(down.page,"/en","Catalog unavailable.");
    down.state.status = 200;
    await down.page.keyboard.press("Tab");
    await down.page.keyboard.press("Enter");
    await landed(down.page,"en");
  },
  async "a card withdrawn after hover does not open"() {
    const { page, state } = await home("/tr");
    const at = await face(page,"dt");
    await page.mouse.move(at.x,at.y);
    await page.locator(name+"[data-card=ready]").waitFor();
    state.status = 503;
    await page.mouse.click(at.x,at.y);
    await stayed(page,"/tr","Kataloğa ulaşılamadı.");
  },
  async "the outline of the maker link and the retry button stays above the round buttons"() {
    for (const [status,text] of [[200,"Katalogda henüz yok."],[503,"Kataloğa ulaşılamadı."]]) for (const width of [320,390,1280]) {
      const { page, context } = await home("/tr",{ids:[lower,higher],status,viewport:{width,height:730}});
      await page.locator(name).focus();
      await reach(page,"dt",() => page.keyboard.press("ArrowRight"));
      await stayed(page,"/tr",text);
      await page.keyboard.press("Tab");
      // The straight part of the lower line, with the round buttons and without them. Without the outline it must differ.
      const at = await page.evaluate(() => { const box = document.activeElement.getBoundingClientRect(); return {x:Math.round(box.left)+8,y:Math.round(box.bottom)+4,width:Math.round(box.width)-16,height:2}; });
      const line = async style => (await page.screenshot({clip:at,animations:"disabled",style})).toString("base64");
      const whole = await line();
      assert.notEqual(await line(":focus-visible{outline-color:transparent!important}"),whole,"the line is not in the picture at "+width);
      assert.equal(await line("section[data-running] [data-model]+div{visibility:hidden!important}"),whole,"a round button covers the line at "+width+" with status "+status);
      await context.close();
    }
  }
};

const names = Object.keys(scenarios).filter(key => !only || only.test(key));
assert.ok(names.length);
const outcomes = [];
try {
  const attempt = async key => {
    const started = Date.now();
    try { await scenarios[key](); outcomes.push({key,ok:true,ms:Date.now()-started}); }
    catch (error) { outcomes.push({key,ok:false,ms:Date.now()-started,error:String(error.message).slice(0,600),line:error.stack?.match(/orbit-browser\.mjs:(\d+)/)?.[1]}); }
  };
  // `published` is shared by document renders, so the scenario with another list runs alone.
  const alone = names.filter(key => key.startsWith("only other"));
  await parallel(names.filter(key => !alone.includes(key)),4,attempt);
  for (const key of alone) await attempt(key);
  assert.deepEqual(site.rejected,[]);
  assert.deepEqual(site.errors,[]);
} finally {
  await site.close();
  for (const row of outcomes) console.log((row.ok ? "ok   " : "FAIL ")+row.key+" ("+row.ms+" ms)"+(row.ok ? "" : "\n     line "+row.line+" "+row.error));
  if (capture) { await mkdir(capture,{recursive:true}); await writeFile(join(capture,"orbit.json"),JSON.stringify(outcomes,null,2)); }
}
assert.ok(outcomes.length === names.length && outcomes.every(row => row.ok),"Carousel scenarios failed");
