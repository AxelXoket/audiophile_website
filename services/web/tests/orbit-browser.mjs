import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { documentFor, openSite, origin, parallel, productReply } from "./local-site.mjs";
import { drumTurn } from "./screen-matrix.mjs";

// Pointer, touch and keyboard must open the quick view of the same exact model over the home page, and it leads to that card in the catalog.
// A drag, a similar model and an outage must not.
const capture = process.env.WEB_CAPTURE;
const only = process.env.ORBIT_ONLY && new RegExp(process.env.ORBIT_ONLY);
const drawn = "gtin-04010118474743", lower = "gtin-04010118483660", higher = "gtin-04010118459047";
const title = "beyerdynamic DT 770 PRO";
const filler = Array.from({length:9},(_,i) => "filler-"+i);
// The second drawing of the guide, whose variant is written with the same model on the drum.
const guided = { id:"gtin-00819343015028", brand:"Audeze", model:"LCD-3" };
// One drawing that the catalog may keep under either of two codes.
const codes = ["gtin-04044155207576","gtin-00615104270992"].map(id => ({ id, brand:"Sennheiser", model:"HD 599" }));
const named = one => typeof one === "string" ? { id:one, brand:"beyerdynamic", model:"DT 770 PRO" } : one;

// The gateway answers the document and the live read from the same published list.
function results(url,ids) {
  const context = Object.fromEntries([...url.searchParams].filter(([key]) => ["lang","market","shipTo","currency"].includes(key)));
  return { context, synthetic:true, asOf:"2026-12-20T12:00:00Z", displayUntil:"2026-12-20T12:01:00Z", rightsVersion:1, publicationVersion:1,
    data:ids.map(one => ({ variant:{ ...named(one), form:"over-ear" }, formLabel:"Over-ear", lowestTotal:null })) };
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

const headers = { "Cache-Control":"private, no-store", "X-Session-Scope":"F".repeat(64) };
async function home(path,{ ids = [lower,...filler,drawn,higher], status = 200, broken, role = "guest", account, down, fields, ...options } = {}) {
  const searches = [], state = { ids, status, product:200, saved:[], calls:[] };
  const context = await site.context(role,{ viewport:{width:1280,height:800}, reducedMotion:"reduce", ...options },async (request,url) => {
    const own = url.pathname.slice(8);
    if (url.pathname.startsWith("/api/v1/")) state.calls.push(request.method()+" "+own);
    if (own === "me") { await account; return down && { status:503, headers, body:"" }; }
    if (own.startsWith("products/")) {
      const one = state.ids.map(named).find(one => one.id === own.slice(9)), status = one ? state.product : 404;
      const reply = productReply(url,{ ...one, form:"over-ear" });
      if (fields) reply.json.data.fields = fields;
      return status === 200 ? reply : { status, headers, body:"" };
    }
    if (own.startsWith("comments/")) return { headers, json:{ items:[], next:null } };
    if (own.startsWith("member-comments/")) return { headers, json:{ items:[], next:null, myName:null, remainingMs:55000 } };
    if (own === "collection" && role !== "guest") return { headers, json:state.saved.map(variantId => ({ variantId, available:true })) };
    if (own.startsWith("collection/")) {
      await state.save;
      if (state.refused) return { status:503, headers, body:"" };
      state.saved = [own.slice(11)];
      return { status:204, headers, body:"" };
    }
    if (broken && url.pathname.endsWith("/"+broken)) return { status:404, body:"" };
    if (request.isNavigationRequest()) return published.run(ids,() => documentFor(request.url()));
    if (url.pathname !== "/api/v1/search") return;
    searches.push(url.searchParams.get("q"));
    await state.search;
    return state.status === 200 ? { json:results(url,state.ids) } : { status:state.status, body:"" };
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

const turn = page => page.evaluate(drumTurn);
const label = page => page.locator(name).innerText().then(text => text.replace(/\s+/g," ").trim());
const note = page => page.locator(panel+" [data-model] > div");
const quiet = page => page.waitForTimeout(450);

/** The shadow of the card that a link names: without the link, when the ring starts, near its end and after it. The link is opened once more, so the ring starts under this script. */
const ring = page => page.evaluate(id => {
  const tile = document.getElementById(id).firstElementChild, look = () => getComputedStyle(tile).boxShadow, seen = [];
  tile.style.transition = "none";
  location.replace("#"); seen.push(look());
  location.replace("#"+id); look();
  const [motion] = tile.getAnimations();
  motion?.pause();
  for (const part of [0,0.9]) { if (motion) motion.currentTime = part*motion.effect.getComputedTiming().duration; seen.push(look()); }
  motion?.finish();
  return [...seen,look()];
},"card-"+drawn);

async function landed(page,lang) {
  await page.waitForURL(url => url.pathname === `/${lang}/catalog`);
  const url = new URL(page.url());
  assert.deepEqual(Object.fromEntries(url.searchParams),{ market:"TR", shipTo:"TR", currency:"TRY", q:title });
  assert.equal(url.hash,"#card-"+drawn);
  await page.waitForFunction(() => document.activeElement?.closest("li"));
  const card = await page.evaluate(() => {
    const li = document.activeElement.closest("li"), r = li.getBoundingClientRect();
    return { id:li.id, visible:r.top >= 0 && r.top < innerHeight-100, target:li.matches(":target"), still:matchMedia("(prefers-reduced-motion:reduce)").matches };
  });
  assert.equal(card.id,"card-"+drawn);
  assert.ok(card.visible && card.target,JSON.stringify(card));
  // Among others the card wears a ring for a moment. It fades, or leaves at once where nothing may move.
  const [rest,start,late,end] = await ring(page);
  assert.deepEqual([start !== rest,late === start,late !== rest,end === rest],[true,card.still,true,true],JSON.stringify([rest,start,late,end]));
}

async function stayed(page,path,text,at = note(page)) {
  await at.getByText(text).waitFor();
  await quiet(page);
  assert.equal(new URL(page.url()).pathname,path);
}

const view = page => page.locator("dialog[open]");
const gate = () => { let open; return { shut:new Promise(done => { open = done; }), open }; };
const shut = async page => { await page.keyboard.press("Escape"); await view(page).waitFor({ state:"detached" }); };
const conceal = (page,value) => page.evaluate(value => {
  Object.defineProperty(document,"hidden",{ configurable:true, value }); document.dispatchEvent(new Event("visibilitychange"));
},value);
const place = page => page.evaluate(() => [scrollY,document.querySelector("section[data-running]").getBoundingClientRect().top,document.documentElement.scrollHeight]);
/** The quick view of the drawn model stands over the home page, and the page behind it has not moved. */
async function viewed(page,lang,stood) {
  await view(page).getByRole("heading",{ name:"DT 770 PRO", exact:true }).waitFor();
  assert.deepEqual([await view(page).getAttribute("aria-label"),new URL(page.url()).pathname],[title,"/"+lang]);
  if (stood) assert.deepEqual(await place(page),stood);
}
const way = (page,lang) => view(page).getByRole("link",{ name:lang === "tr" ? "Katalogda göster" : "Show in catalog", exact:true });
/** From the quick view to the exact card in the catalog. */
async function leads(page,lang,press = link => link.click()) {
  await viewed(page,lang);
  await press(way(page,lang));
  await landed(page,lang);
}

async function touch(page,points) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type,point) => cdp.send("Input.dispatchTouchEvent",{ type, touchPoints:point ? [point] : [] });
  await send("touchStart",points[0]);
  for (const point of points.slice(1)) await send("touchMove",point);
  await send("touchEnd");
}

const look = async (page,clip,style) => (await page.screenshot({clip,style})).toString("base64");

/** The largest change of a tone that a style makes on the ink of the front drawing, away from its edges. The ink is a trace short of solid, so a layer behind it may move a tone by a step or two. */
async function change(page,style) {
  const image = page.locator(drum+" [data-named] img"), box = await image.boundingBox();
  const at = Object.fromEntries(Object.entries(box).map(([key,value]) => [key,Math.round(value)]));
  return image.evaluate(async (image,[at,...pictures]) => {
    const read = source => { const ink = new OffscreenCanvas(at.width,at.height).getContext("2d"); ink.drawImage(source,0,0,at.width,at.height); return ink.getImageData(0,0,at.width,at.height).data; };
    const [one,two] = await Promise.all(pictures.map(async text => read(await createImageBitmap(new Blob([Uint8Array.from(atob(text),c => c.charCodeAt(0))])))));
    const ink = read(image), solid = (x,y) => ink[(y*at.width+x)*4+3] >= 249;
    let most = 0, count = 0;
    for (let y = 4; y < at.height-4; y++) for (let x = 4; x < at.width-4; x++) {
      if (![-4,0,4].every(dy => [-4,0,4].every(dx => solid(x+dx,y+dy)))) continue;
      count++;
      for (let i = (y*at.width+x)*4, end = i+3; i < end; i++) most = Math.max(most,Math.abs(one[i]-two[i]));
    }
    return { most, count };
  },[at,await look(page,at),await look(page,at,style)]);
}

const scenarios = {
  async "mouse opens the quick view, which leads to the exact card, and Back restores the page"() {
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
    const stood = await place(page);
    await page.mouse.click(at.x,at.y);
    await viewed(page,"tr",stood);
    // What the pointer had asked for already is not asked again.
    assert.deepEqual(searches,[title]);
    await leads(page,"tr");
    await page.goBack();
    await page.waitForURL(origin+"/tr");
    await page.locator(name).waitFor();
    assert.equal(await view(page).count(),0);
  },
  async "the quick view holds the drum, and the drum goes on from its place"() {
    const { page, searches } = await home("/tr",{reducedMotion:"no-preference"}), runs = on => page.locator(panel+`[data-running="${on}"]`).waitFor();
    await page.evaluate("window.drumTurn="+drumTurn);
    const ways = [["Escape",() => page.keyboard.press("Escape")],["the button",() => view(page).getByRole("button",{ name:"Kapat", exact:true }).click()],["beside it",() => page.mouse.click(4,4)]];
    for (const [how,close] of ways) {
      await page.mouse.move(2,2);
      await runs(true);
      // The drum turns, so the press goes to whatever stands in front.
      const at = await page.locator(drum+" [data-named]").evaluate(el => { const r = el.getBoundingClientRect(); return { x:r.x+r.width/2, y:r.y+r.height/2 }; });
      await page.mouse.click(at.x,at.y);
      await view(page).waitFor();
      await runs(false);
      const held = await turn(page), stood = await place(page);
      await quiet(page);
      assert.equal(await turn(page),held,how);
      await page.mouse.move(2,2);
      await close();
      await view(page).waitFor({ state:"detached" });
      // Read in the frame in which the drum goes on.
      const [next] = await (await page.waitForFunction(panel => document.querySelector(panel).dataset.running === "true" && [window.drumTurn()],panel)).jsonValue();
      assert.ok(next > held-0.001 && next-held < 3,how+" "+[held,next]);
      assert.deepEqual(await place(page),stood,how);
    }
    // A press on the name takes the focus back and the drum still goes on. A drum that the reader stopped stays stopped.
    for (const stopped of [false,true]) {
      if (stopped) await page.locator(panel+" button[aria-label='Dönüşü durdur']").click();
      await runs(!stopped);
      await page.locator(name).click();
      await view(page).waitFor();
      await runs(false);
      await page.keyboard.press("Escape");
      await view(page).waitFor({ state:"detached" });
      assert.ok(await page.locator(name).evaluate(el => el === document.activeElement));
      await runs(!stopped);
      await quiet(page);
      assert.equal(await page.locator(panel).getAttribute("data-running"),String(!stopped));
      if (stopped) continue;
      // The name goes on with the drum and still has the focus. No model that passes is looked for.
      const asked = searches.length, passing = await shown(page);
      await page.waitForFunction(old => document.querySelector("[data-model]").dataset.model !== old,passing,{ timeout:9000 });
      await quiet(page);
      assert.equal(searches.length,asked);
    }
  },
  async "the window opens before the catalog answers"() {
    const { page, state, searches } = await home("/tr",{ viewport:{width:390,height:844}, isMobile:true });
    let answer; state.search = new Promise(done => { answer = done; });
    const at = await face(page,"dt");
    // The drawing goes to the upper edge of the screen, so the place of the tap lies beside the window.
    const y = 6;
    await page.evaluate(by => scrollBy(0,by),at.y-y);
    await page.touchscreen.tap(at.x,y);
    await view(page).locator("[role=status] [data-signal]").waitFor();
    assert.equal(await view(page).getAttribute("aria-label"),title);
    // The click that follows a tap must not close it.
    await quiet(page);
    assert.equal(await view(page).count(),1);
    assert.ok(await view(page).evaluate((dialog,at) => document.elementFromPoint(...at) === dialog,[at.x,y]));
    answer();
    await viewed(page,"tr");
    assert.deepEqual(searches,[title]);
    await view(page).getByRole("button",{ name:"Kapat", exact:true }).tap();
    await view(page).waitFor({ state:"detached" });
    assert.equal(new URL(page.url()).pathname,"/tr");
  },
  async "a finger opens a drawing of the guide, and a second tap leaves the window open"() {
    const { page } = await home("/tr",{ ids:[drawn,guided], viewport:{ width:390, height:844 }, isMobile:true, hasTouch:true });
    const figure = page.locator("#guide figure").nth(1);
    await figure.scrollIntoViewIfNeeded();
    await quiet(page);
    // The place lies above the window, where a tap of its own closes it.
    await page.evaluate(() => scrollBy(0,document.querySelectorAll("#guide figure")[1].getBoundingClientRect().top+20));
    const x = 195, y = 6;
    await page.touchscreen.tap(x,y);
    await page.touchscreen.tap(x,y);
    await view(page).getByRole("heading",{ name:guided.model, exact:true }).waitFor();
    await quiet(page);
    assert.equal(await view(page).count(),1);
    assert.ok(await view(page).evaluate((dialog,at) => document.elementFromPoint(...at) === dialog,[x,y]));
    await page.touchscreen.tap(x,y);
    await view(page).waitFor({ state:"detached" });
  },
  async "a double press opens the window and leaves it open"() {
    const { page } = await home("/tr",{ viewport:{ width:1440, height:900 } });
    const at = await page.locator(name).evaluate(el => { const r = el.getBoundingClientRect(); return { x:r.x+8, y:r.y+r.height/2 }; });
    await page.mouse.dblclick(at.x,at.y);
    await view(page).waitFor();
    await quiet(page);
    assert.equal(await view(page).count(),1);
    // The place lies beside the window, where a press of its own closes it.
    assert.ok(await view(page).evaluate((dialog,at) => at.x < dialog.getBoundingClientRect().x && document.elementFromPoint(at.x,at.y) === dialog,at));
    await page.waitForTimeout(600);
    await page.mouse.click(at.x,at.y);
    await view(page).waitFor({ state:"detached" });
  },
  async "a late answer stays out of the next window, and a return to the tab leaves the window open"() {
    const { page, state, searches } = await home("/tr"), search = gate();
    state.search = search.shut;
    const at = await face(page,"dt");
    await page.mouse.click(at.x,at.y);
    await view(page).locator("[role=status] [data-signal]").waitFor();
    await shut(page);
    const next = await side(page);
    await page.mouse.click(next.x,next.y);
    await view(page).waitFor();
    search.open();
    await view(page).getByText("Katalogda henüz yok.").waitFor();
    await quiet(page);
    assert.deepEqual([await view(page).getAttribute("aria-label"),await view(page).getByRole("heading",{ name:"DT 770 PRO", exact:true }).count()],[next.alt,0]);
    await shut(page);
    // The first answer was kept, so the same drawing opens without another search.
    const asked = searches.length, again = await face(page,"dt");
    await page.mouse.click(again.x,again.y);
    await viewed(page,"tr");
    assert.equal(searches.filter(query => query === title).length,1);
    assert.ok(searches.length <= asked+1);
    await conceal(page,true); await quiet(page); await conceal(page,false);
    await viewed(page,"tr");
    await way(page,"tr").waitFor();
  },
  async "a save goes on when the window closes, and a refusal is told where the press was"() {
    for (const place of ["drum","guide"]) {
      const save = gate(), { page, state } = await home("/tr",{ role:"free", ids:[drawn,guided] }), mark = view(page).locator("[class*=_save_]");
      const said = page.getByText("Koleksiyon güncellenemedi."), id = place === "drum" ? drawn : guided.id;
      await page.getByText("Henüz kayıtlı model yok.").waitFor({ state:"attached" });
      const open = async () => {
        if (place === "drum") { const at = await face(page,"dt"); await page.mouse.click(at.x,at.y); }
        else await page.locator("#guide figure").nth(1).getByRole("button").click();
        await mark.waitFor();
      };
      await open();
      state.save = save.shut; state.refused = true;
      await mark.click();
      await shut(page);
      const stood = await page.evaluate(() => scrollY);
      save.open();
      await said.waitFor();
      assert.equal(await page.evaluate(() => scrollY),stood);
      assert.ok(await said.evaluate((node,place) => !!node.closest(place === "drum" ? "[data-model]" : "#guide section:nth-child(2)"),place),"beside the press, "+place);
      const slow = gate();
      state.refused = false; state.save = slow.shut;
      await page.getByRole("alert").getByRole("button",{ name:"Yeniden dene", exact:true }).click();
      await said.waitFor({ state:"detached" });
      slow.open();
      await page.getByText("1 model kayıtlı.").waitFor({ state:"attached" });
      assert.deepEqual(state.calls.filter(call => !call.startsWith("GET")),Array(2).fill("PUT collection/"+id));
      // The next window knows it at once.
      await open();
      assert.equal(await mark.getAttribute("aria-pressed"),"true");
      await page.context().close();
    }
  },
  async "a refusal belongs to its own model, in the window and on the page"() {
    const { page, state } = await home("/tr",{ role:"free", ids:[drawn,guided] }), said = page.getByText("Koleksiyon güncellenemedi.");
    await page.getByText("Henüz kayıtlı model yok.").waitFor({ state:"attached" });
    const at = await face(page,"dt");
    await page.mouse.click(at.x,at.y);
    state.refused = true;
    await view(page).locator("[class*=_save_]").click();
    await said.waitFor();
    await shut(page);
    const own = page.locator(panel).getByRole("alert").getByText(title+" · Koleksiyon güncellenemedi.");
    await own.waitFor();
    // The name under the drum moves on, and the words keep their own.
    await page.mouse.move(2,2);
    await page.locator(name).focus();
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(() => document.querySelector("[data-model]").dataset.model !== "dt");
    assert.equal(await own.count(),1);
    // The window of another model neither tells it nor stands lower for it.
    await page.locator("#guide figure").nth(1).getByRole("button").click();
    await view(page).getByRole("heading",{ name:guided.model, exact:true }).waitFor();
    await quiet(page);
    assert.deepEqual([await said.count(),await view(page).locator("[class*=_copy_]").evaluate(copy => copy.scrollTop)],[0,0]);
    await shut(page);
    assert.deepEqual([await own.count(),await page.getByRole("alert").count()],[1,1]);
    // The other way to ask again sends this model alone, once the other one is refused as well.
    await page.locator("#guide figure").nth(1).getByRole("button").click();
    await view(page).locator("[class*=_save_]").click();
    await said.waitFor();
    const sent = state.calls.length;
    await view(page).getByRole("alert").getByRole("button").click();
    await page.waitForTimeout(100);
    await said.waitFor();
    assert.deepEqual(state.calls.slice(sent).filter(call => call.startsWith("PUT")),["PUT collection/"+guided.id]);
    await shut(page);
    assert.equal(await page.getByRole("alert").count(),2);
    // Its own window tells it again, where the reader starts to read. On a very low screen the words lie further down.
    await page.setViewportSize({ width:1280, height:200 });
    await page.locator(name).focus();
    await reach(page,"dt",() => page.keyboard.press("ArrowLeft"));
    await page.keyboard.press("Enter");
    await said.waitFor();
    assert.deepEqual([await view(page).locator("[class*=_copy_]").evaluate(copy => copy.scrollTop),await said.innerText()],[0,"Koleksiyon güncellenemedi."]);
    assert.ok(await view(page).locator("[class*=_copy_]").evaluate(copy => copy.querySelector("[role=alert]").getBoundingClientRect().bottom > copy.getBoundingClientRect().bottom),"the words lie below the first screen");
    await page.setViewportSize({ width:1280, height:800 });
    // On the page the button leaves with its press, and the focus goes to the model of the same place.
    await shut(page);
    state.refused = false;
    for (const place of [panel,"#guide section:nth-child(2)"]) {
      await page.locator(place).getByRole("alert").getByRole("button").click();
      assert.ok(await page.locator(place+" button").first().evaluate(button => button === document.activeElement),place);
      await page.locator(place).getByRole("alert").waitFor({ state:"detached" });
    }
  },
  async "the three buttons show at once above a long list, and a refusal is told right under them"() {
    const proofs = [["Fixture","b"],["Other","c"]].map(([source,digest]) => ({ source, license:"Test", url:"https://example.org/"+source, observedAt:"2026-12-20T11:00:00Z", expiresAt:"2026-12-22T12:00:00Z", digest:digest.repeat(64), sourceVersion:1, fieldVersion:1 }));
    const fields = [["driver","category",null,"dynamic"],["driver-size","mm",40,null],["enclosure","category",null,"open"],["impedance","ohm",55,null],["sensitivity","dB/mW",104,null],
      ["frequency-range","Hz",null,"5-28000"],["weight","g",450,null],["device-plug","category",null,"3.5mm+xlr-4"],["headphone-plug","category",null,"dual-3.5mm"],["cable","m",3,null],
      ["wireless","category",null,"bluetooth"],["bluetooth","version",null,"5.3"],["codecs","category",null,"aac+aptx-hd+sbc"],["battery","h",30,null]]
      .map(([kind,unit,number,label]) => ({ incompatibleWith:[], value:{ kind, unit, number, label, revision:"r1", curve:null }, proofs }));
    for (const [width,height,theme] of [[1440,900,"light"],[2560,1300,"dark"],[390,844,"light"],[320,568,"dark"]]) {
      const { page, state, context } = await home("/tr",{ role:"free", fields, theme, viewport:{ width, height } }), at = [width,height,theme].join(" ")+" ";
      await page.getByText("Henüz kayıtlı model yok.").waitFor({ state:"attached" });
      await page.locator(name).focus();
      await reach(page,"dt",() => page.keyboard.press("ArrowRight"));
      await page.keyboard.press("Enter");
      await viewed(page,"tr");
      await page.waitForTimeout(400);
      const seen = () => view(page).locator("[class*=_copy_]").evaluate(copy => {
        const box = matchMedia("(min-width:761px)").matches ? copy : copy.closest("dialog"), whole = node => { const r = node.getBoundingClientRect(); return [r.top+3,r.bottom-3].every(y => node.contains(document.elementFromPoint(r.left+r.width/2,y))); };
        const [row,said] = ["[class*=_controls_]","[role=alert]"].map(name => copy.querySelector(name));
        return { top:box.scrollTop, longer:box.scrollHeight-box.clientHeight > 200, buttons:[...row.children].map(whole),
          told:said && [...said.children].map(whole).concat(Math.round(said.getBoundingClientRect().top-row.getBoundingClientRect().bottom)) };
      });
      assert.deepEqual(await seen(),{ top:0, longer:true, buttons:[true,true,true], told:null },at);
      state.refused = true;
      await view(page).locator("[class*=_save_]").click();
      await page.getByText("Koleksiyon güncellenemedi.").waitFor();
      await page.waitForTimeout(400);
      if (capture) { await mkdir(capture,{ recursive:true }); await page.screenshot({ path:join(capture,"orbit-buttons-"+at.trim().replaceAll(" ","-")+".png") }); }
      assert.deepEqual(await seen(),{ top:0, longer:true, buttons:[true,true,true], told:[true,true,width === 320 ? 8 : 14] },at+"refused");
      // The words leave with the first press and the list moves up under the pointer. The second one opens nothing.
      const sent = state.calls.length, wait = gate();
      state.save = wait.shut;
      await view(page).getByRole("alert").getByRole("button").dblclick();
      await page.getByText("Koleksiyon güncellenemedi.").waitFor({ state:"detached" });
      await page.waitForTimeout(300);
      assert.deepEqual([page.url(),await view(page).count(),state.calls.slice(sent).filter(call => call.startsWith("PUT")).length],[origin+"/tr",1,1],at+"a double press");
      wait.open();
      await context.close();
    }
  },
  async "an account that cannot be read is told in the window alone"() {
    for (const width of [390,1280]) {
      const { page, context } = await home("/tr",{ down:true, viewport:{ width, height:800 } });
      await page.locator("#guide figure").nth(1).scrollIntoViewIfNeeded();
      await quiet(page);
      const stood = await place(page);
      for (const from of ["guide","drum"]) {
        if (from === "guide") await page.locator("#guide figure").nth(1).getByRole("button").click();
        else { const at = await face(page,"dt"); await page.mouse.click(at.x,at.y); await viewed(page,"tr"); }
        await view(page).waitFor();
        await quiet(page);
        if (from === "drum") await view(page).getByRole("alert").getByText("Koleksiyon alınamadı.").waitFor();
        await shut(page);
        await quiet(page);
        assert.deepEqual([await page.getByRole("alert").count(),(await place(page))[2]],[0,stood[2]],"width "+width);
      }
      await context.close();
    }
  },
  async "a model that leaves the catalog under an open window comes back with the typed words"() {
    const { page, state } = await home("/tr",{ role:"free" }), at = await face(page,"dt"), glance = async () => { await conceal(page,true); await quiet(page); await conceal(page,false); };
    await page.mouse.click(at.x,at.y);
    await viewed(page,"tr");
    const field = view(page).locator("textarea").first();
    await field.fill("Half a thought");
    state.product = 404;
    await glance();
    const lost = view(page).getByRole("alert");
    await lost.getByText("Bu ürün katalogda yok.").waitFor();
    assert.deepEqual([await lost.count(),await lost.getByRole("link").getAttribute("href")],[1,"https://global.beyerdynamic.com/p/dt-770-pro-80-ohm"]);
    assert.deepEqual([await field.inputValue(),await field.evaluate(field => field === document.activeElement)],["Half a thought",true]);
    state.product = 200;
    await glance();
    await viewed(page,"tr");
    assert.equal(await field.inputValue(),"Half a thought");
  },
  async "a drawing whose product changed its code shows the one that the catalog has now"() {
    const { page, state, searches } = await home("/tr",{ ids:[codes[0]] }), more = view(page).getByRole("link",{ name:"Ürünü incele", exact:true });
    const open = async () => { const at = await face(page,"hd599"); await page.mouse.click(at.x,at.y); await more.waitFor(); };
    const shows = one => page.waitForFunction(id => document.querySelector("dialog a[class*=_primary_]")?.getAttribute("href").includes(id),one.id);
    await open();
    await shows(codes[0]);
    await shut(page);
    state.ids = [codes[1]];
    await open();
    await shows(codes[1]);
    assert.equal(await way(page,"tr").getAttribute("href").then(href => href.endsWith("#card-"+codes[1].id)),true);
    // Once for each opening, and once more for the code that had gone.
    assert.deepEqual(searches,Array(2).fill("Sennheiser HD 599"));
  },
  async "the drum goes on when the reader returns from another program"() {
    const { page } = await home("/tr",{ reducedMotion:"no-preference" }), runs = page.locator("section[data-running=true]");
    await runs.waitFor();
    await page.locator(name).evaluate(el => { const r = el.getBoundingClientRect(); return { x:r.x+20, y:r.y+r.height/2 }; }).then(at => page.mouse.click(at.x,at.y));
    await view(page).waitFor();
    await shut(page);
    await page.mouse.move(2,2);
    await page.waitForFunction(() => document.activeElement.matches("[data-model]>button"));
    // The browser takes the focus from the page and gives it back, and the page keeps its element all the while.
    const back = () => page.evaluate(() => { for (const kind of ["focusout","focusin"]) document.activeElement.dispatchEvent(new FocusEvent(kind,{ bubbles:true })); });
    await runs.waitFor();
    await back();
    await quiet(page);
    assert.equal(await runs.count(),1);
    // A focus that comes from another element stops it, as before.
    await page.keyboard.press("Tab");
    await runs.waitFor({ state:"detached" });
  },
  async "a save pressed before the account is known is sent after the window has closed"() {
    const account = gate(), { page, state } = await home("/tr",{ role:"free", account:account.shut }), at = await face(page,"dt");
    await page.mouse.click(at.x,at.y);
    await viewed(page,"tr");
    await view(page).locator("[class*=_save_]").click();
    await shut(page);
    assert.deepEqual(state.calls.filter(call => !call.startsWith("GET")),[]);
    account.open();
    await page.getByText("1 model kayıtlı.").waitFor({ state:"attached" });
    assert.deepEqual(state.calls.filter(call => !call.startsWith("GET")),["PUT collection/"+drawn]);
  },
  async "a drawing of the guide leads to its own exact card"() {
    const { page, searches } = await home("/tr",{ ids:[drawn,guided] });
    await page.locator("#guide figure").nth(1).getByRole("button").click();
    await view(page).getByRole("heading",{ name:guided.model, exact:true }).waitFor();
    await way(page,"tr").click();
    await page.waitForURL(url => url.pathname === "/tr/catalog" && url.hash === "#card-"+guided.id);
    assert.deepEqual(searches,[guided.brand+" "+guided.model]);
  },
  async "the wait of the window counts from the press and not from the answer"() {
    const { page, state } = await home("/tr",{ reducedMotion:"no-preference" }), search = gate();
    state.search = search.shut;
    await page.locator(name).focus();
    await reach(page,"dt",() => page.keyboard.press("ArrowRight"));
    await page.keyboard.press("Enter");
    await view(page).locator("[role=status] [data-signal]").waitFor();
    await page.waitForTimeout(700);
    // From here on a timer of the page never ends, so the content must not need one.
    await page.evaluate(() => { const own = window.setTimeout; window.setTimeout = (work,ms,...rest) => own(work,ms > 300 ? 1e6 : ms,...rest); });
    search.open();
    await viewed(page,"tr");
  },
  async "each drawing of the guide opens its quick view and keeps the link of its maker"() {
    for (const lang of ["tr","en"]) {
      const { page, searches } = await home("/"+lang), figures = page.locator("#guide figure"), words = ["Focal Clear MG","Audeze LCD-3","Meze Audio 109 PRO","Sennheiser HD 660S2"];
      const makers = await figures.locator("figcaption a").evaluateAll(all => all.map(link => link.href));
      assert.equal(makers.length+await figures.count(),8);
      for (const [i,word] of words.entries()) {
        const figure = figures.nth(i), press = figure.getByRole("button",{ name:(lang === "tr" ? "Hızlı incele " : "Quick view ")+word, exact:true });
        await figure.scrollIntoViewIfNeeded();
        await figure.locator('xpath=self::*[@data-state="ready"]').waitFor();
        await quiet(page);
        const stood = await place(page), hit = await figure.locator("img").evaluate(img => { const r = img.getBoundingClientRect(); return { x:r.x+r.width/2, y:r.y+r.height/2 }; });
        if (i % 2) { await press.focus(); await page.keyboard.press("Enter"); } else await page.mouse.click(hit.x,hit.y);
        await view(page).waitFor();
        assert.equal(await view(page).getAttribute("aria-label"),word);
        assert.deepEqual(await place(page),stood);
        await view(page).getByText(lang === "tr" ? "Katalogda henüz yok." : "Not in the catalog yet.").waitFor();
        assert.equal(await view(page).getByRole("link").getAttribute("href"),makers[i]);
        await page.keyboard.press("Escape");
        await view(page).waitFor({ state:"detached" });
        assert.ok(await press.evaluate(el => el === document.activeElement),"the focus is back on "+word);
        assert.deepEqual(await place(page),stood);
      }
      // Each of them names its exact variants, so the catalog is asked for all four.
      assert.deepEqual(searches,words);
    }
  },
  async "a guest who saves returns to the page of the model, and a member saves in place"() {
    const { page } = await home("/tr"), at = await face(page,"dt");
    await page.mouse.click(at.x,at.y);
    await viewed(page,"tr");
    await Promise.all([page.waitForURL(url => url.pathname === "/tr/login"),view(page).getByRole("button",{ name:/Kaydetmek için giriş yap/ }).click()]);
    const back = new URLSearchParams(new URL(page.url()).hash.slice(1)).get("back") ?? new URLSearchParams(new URL(page.url()).hash.split("?")[1]).get("back");
    assert.match(back,new RegExp("^/tr/products/"+drawn+"\\?"));
    const member = await home("/tr",{ role:"free" }), count = member.page.getByText("Henüz kayıtlı model yok.");
    await count.waitFor();
    const there = await face(member.page,"dt");
    await member.page.mouse.click(there.x,there.y);
    await viewed(member.page,"tr");
    const save = view(member.page).locator("[class*=_save_]");
    await save.click();
    await member.page.waitForFunction(() => document.querySelector("dialog [class*=_save_]").getAttribute("aria-pressed") === "true");
    assert.deepEqual(member.state.calls.filter(call => !call.startsWith("GET")),["PUT collection/"+drawn]);
    // The page behind counts the new model.
    await member.page.getByText("1 model kayıtlı.").waitFor({ state:"attached" });
    // Half a comment waits for the next opening of the window.
    const field = view(member.page).locator("textarea").first();
    await field.fill("Half a thought");
    await member.page.keyboard.press("Escape");
    await view(member.page).waitFor({ state:"detached" });
    await member.page.mouse.click(there.x,there.y);
    await viewed(member.page,"tr");
    assert.equal(await field.inputValue(),"Half a thought");
    await member.page.waitForFunction(() => document.querySelector("dialog [class*=_save_]").getAttribute("aria-pressed") === "true");
    // A refusal is told in the window, over the page.
    member.state.refused = true;
    await save.click();
    await view(member.page).getByRole("alert").getByText("Koleksiyon güncellenemedi.").waitFor();
    assert.equal(await save.getAttribute("aria-pressed"),"true");
    assert.equal(new URL(member.page.url()).pathname,"/tr");
  },
  async "the window is the one of the catalog, in both languages, themes and at every width"() {
    const parts = page => view(page).evaluate(dialog => {
      const box = node => { const r = node.getBoundingClientRect(); return [r.x,r.y,r.width,r.height].map(Math.round); };
      const { backgroundColor, borderRadius, overflow } = getComputedStyle(dialog), all = [...dialog.querySelectorAll("a,button")].filter(node => node.checkVisibility());
      return { box:box(dialog), copy:box(dialog.querySelector("[class*=_copy_]")).slice(0,3), look:[backgroundColor,borderRadius,overflow], wide:dialog.scrollWidth > dialog.clientWidth,
        out:all.filter(node => { const r = node.getBoundingClientRect(), own = dialog.getBoundingClientRect(); return r.left < own.left-1 || r.right > own.right+1; }).map(node => node.textContent.trim()),
        broken:all.filter(node => node.closest("[class*=_controls_]") && node.textContent.trim() && node.getBoundingClientRect().height > 46).map(node => node.textContent.trim()),
        lined:all.filter(node => node.closest("[class*=_controls_]") && getComputedStyle(node).textDecorationLine !== "none").map(node => node.textContent.trim()),
        small:all.filter(node => node.closest("[class*=_controls_]") && node.getBoundingClientRect().height < 44).map(node => node.textContent.trim()) };
    });
    for (const width of [320,390,1440,2560]) for (const [lang,theme] of [["tr","light"],["en","dark"]]) {
      const at = [width,lang,theme].join(" "), { page, context } = await home("/"+lang,{ theme, viewport:{ width, height:width < 600 ? 780 : 900 } });
      await page.locator(name).focus();
      await reach(page,"dt",() => page.keyboard.press("ArrowRight"));
      await page.keyboard.press("Enter");
      await viewed(page,lang);
      const here = await parts(page);
      if (capture) { await mkdir(capture,{ recursive:true }); await page.screenshot({ path:join(capture,"window-"+at.replaceAll(" ","-")+".png") }); }
      await way(page,lang).click();
      await page.waitForURL(url => url.hash === "#card-"+drawn);
      await page.locator("#card-"+drawn+" [class*=_photo_]>button").click();
      await view(page).getByRole("heading",{ name:"DT 770 PRO", exact:true }).waitFor();
      const there = await parts(page);
      assert.deepEqual([here.box,here.copy,here.look],[there.box,there.copy,there.look],at);
      assert.deepEqual([here.wide,here.out,here.small,here.broken,here.lined],[false,[],[],[],[]],at);
      // Only the home page offers the way to the catalog.
      assert.equal(await way(page,lang).count(),0);
      await context.close();
    }
  },
  async "a card reached from the drum wears no frame until the keyboard moves on from it"() {
    const framed = page => page.evaluate(() => [...document.querySelectorAll("main *,li *,li")].filter(el => getComputedStyle(el).outlineStyle !== "none").map(el => el.localName+" "+el.className));
    for (const how of ["mouse","keyboard"]) for (const ids of [[drawn],[lower,drawn]]) {
      const at = how+" with "+ids.length, { page } = await home("/tr",{ids,reducedMotion:"no-preference"});
      await page.locator(panel+" button[aria-label='Dönüşü durdur']").click();
      const point = await face(page,"dt");
      if (how === "mouse") await page.mouse.move(point.x,point.y); else await page.locator(name).focus();
      await page.locator(name+"[data-card=ready]").waitFor();
      if (how === "mouse") await page.mouse.click(point.x,point.y); else await page.keyboard.press("Enter");
      await viewed(page,"tr");
      if (how === "mouse") await way(page,"tr").click(); else { await way(page,"tr").focus(); await page.keyboard.press("Enter"); }
      await page.waitForURL(url => url.hash === "#card-"+drawn);
      await page.waitForFunction(id => document.activeElement?.id === id,"card-"+drawn);
      assert.deepEqual(await framed(page),[],at);
      const corner = () => page.evaluate(id => getComputedStyle(document.getElementById(id).firstElementChild).borderRadius,"card-"+drawn), round = await corner();
      await page.keyboard.press("Tab");
      assert.deepEqual(await page.evaluate(id => { const now = document.activeElement, card = document.getElementById(id); return [now === card.querySelector("a[href],button"),getComputedStyle(now).outlineStyle]; },"card-"+drawn),[true,"solid"],at+" next stop");
      assert.equal(round,await corner(),at+" corners");
      const [rest,start,,end] = await ring(page);
      assert.deepEqual([start !== rest,end === rest],[ids.length > 1,true],at+" ring");
      await page.context().close();
    }
  },
  async "the light and the stars on the orbits lie behind the drawings and hold with the drum"() {
    // Only the motions without an end. The drum also plays its entrance once, and the marks of the drawings have motions of their own.
    const motions = page => page.evaluate(() => document.getAnimations().filter(motion => motion.effect.getTiming().iterations === Infinity && motion.effect.target.closest("[data-cylinder]") && !motion.effect.target.closest("[data-art]"))
      .map(motion => ({ state:motion.playState, moves:motion.effect.getKeyframes().flatMap(({offset,computedOffset,easing,composite,...rest}) => Object.keys(rest)) })));
    const lights = page => page.locator(drum+" [data-tier]").evaluateAll(rows => rows.map(row => getComputedStyle(row,"::before").content));
    const { page } = await home("/tr",{reducedMotion:"no-preference"});
    await page.locator(panel+'[data-running="true"]').waitFor();
    const moving = await motions(page);
    assert.deepEqual(moving.map(motion => motion.state),Array(8).fill("running"));
    // A browser moves these three without painting again.
    assert.deepEqual([...new Set(moving.flatMap(motion => motion.moves))].sort(),["opacity","transform","translate"]);
    assert.deepEqual(await lights(page),Array(3).fill('""'));
    await page.locator(panel+" button[aria-label='Dönüşü durdur']").click();
    await page.locator(panel+'[data-running="false"]').waitFor();
    assert.deepEqual((await motions(page)).map(motion => motion.state),Array(8).fill("paused"));
    // The drum plays its entrance once. Two pictures only compare after it.
    await page.locator(drum).evaluate(drum => Promise.allSettled(drum.getAnimations({subtree:true}).filter(motion => motion.effect.getTiming().iterations !== Infinity).map(motion => motion.finished)));
    // Bring every light to the front of its orbit, where it passes the headband of the front drawing.
    await page.evaluate(() => {
      for (const motion of document.getAnimations()) {
        const { delay, duration } = motion.effect.getTiming(), sideways = motion.effect.getKeyframes().some(frame => "translate" in frame);
        if (motion.effect.target.matches("[data-tier]")) motion.currentTime = delay+(sideways ? duration/2 : 0);
      }
    });
    const dark = "[data-tier]::before{visibility:hidden}", whole = await page.locator(drum).boundingBox();
    assert.notEqual(await look(page,whole,dark),await look(page,whole),"the light is not in the picture");
    const behind = await change(page,dark);
    assert.ok(behind.count > 1000 && behind.most <= 2,"the light lies over the drawing "+JSON.stringify(behind));
    const flood = "[data-tier]::before{inset:0!important;width:auto!important;height:auto!important;margin:0!important;rotate:none!important;translate:none!important;transform:none!important;opacity:1!important;background:#808080!important}";
    const under = await change(page,flood), over = await change(page,flood+"[data-tier]::before{z-index:999!important}");
    assert.ok(under.most <= 8 && over.most > 60,"the layer of the light "+JSON.stringify([under,over]));
    const calm = await home("/tr");
    assert.deepEqual(await motions(calm.page),[]);
    assert.deepEqual(await lights(calm.page),Array(3).fill("none"));
  },
  async "each theme has its own mist, and it lies behind the drawings"() {
    const { page } = await home("/tr"), seen = [];
    for (const theme of ["light","dark"]) {
      if (theme === "dark") await page.locator("header button[aria-pressed]").click();
      await page.waitForFunction(theme => document.documentElement.dataset.theme === theme,theme);
      const files = await page.locator(drum+" > span").evaluate(async mist => {
        const files = [undefined,"::before","::after"].map(part => getComputedStyle(mist,part).backgroundImage.slice(5,-2)), sizes = [];
        for (const src of files) { const image = new Image(); image.src = src; await image.decode(); sizes.push(image.naturalWidth); }
        return { files, sizes };
      });
      assert.ok(files.sizes.every(width => width > 0),JSON.stringify(files));
      seen.push(...new Set(files.files));
      const hidden = "[data-cylinder]>span{visibility:hidden}", front = "[data-cylinder]>span{z-index:999}", whole = await page.locator(drum).boundingBox();
      assert.notEqual(await look(page,whole,hidden),await look(page,whole),"the mist is not in the picture, "+theme);
      const behind = await change(page,hidden), over = await change(page,front);
      assert.ok(behind.count > 1000 && behind.most <= 2,"the mist lies over the drawing, "+theme+" "+JSON.stringify(behind));
      assert.ok(over.most > 8,"the check sees no mist over a drawing, "+theme+" "+JSON.stringify(over));
    }
    assert.equal(new Set(seen).size,4,"two files for each theme");
  },
  async "a press on a side drawing never opens the front one"() {
    const { page, searches } = await home("/tr");
    await face(page,"dt");
    const at = await side(page);
    await page.mouse.click(at.x,at.y);
    await stayed(page,"/tr","Katalogda henüz yok.",view(page));
    assert.equal(await view(page).getAttribute("aria-label"),at.alt);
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
    await leads(page,"tr");
  },
  async "the compositor turns the drum, and the name follows it"() {
    const { browser } = site;
    await browser.startTracing(undefined,{ categories:["blink.animations","blink.user_timing","devtools.timeline"] });
    const { page } = await home("/en",{reducedMotion:"no-preference"}), before = await shown(page);
    await page.locator(panel+'[data-running="true"]').waitFor();
    // The next drawing comes to the front after half a step, and the name goes with it.
    await page.waitForFunction(old => {
      const passed = document.querySelector("[data-model]").dataset.model !== old;
      if (passed) performance.mark("the name has passed on");
      return passed;
    },before,{ timeout:9000 });
    const at = await turn(page), front = await page.locator(drum+" [data-named]").evaluate(el => [Number(getComputedStyle(el).opacity),el.getBoundingClientRect().width/el.offsetWidth]);
    assert.ok(at >= 7.5 && at < 22.5 && front[0] === 1 && front[1] > 0.98,JSON.stringify([at,front]));
    // Two seconds later the name has settled, and the next one is still more than half a step away. For a second and a half only the drum turns.
    await page.waitForTimeout(3600);
    const { traceEvents } = JSON.parse((await browser.stopTracing()).toString()), { pid, ts:passed } = traceEvents.find(event => event.name === "the name has passed on"), ts = passed+2e6, end = ts+15e5;
    const own = traceEvents.filter(event => event.pid === pid), key = event => event.id2?.local ?? event.id, motions = own.filter(event => event.name === "Animation");
    const spins = motions.filter(event => /_piece_/.test(event.args.data?.nodeName) && /orbit/.test(event.args.data.displayName)), ids = new Set(spins.map(key));
    assert.equal(new Set(spins.map(event => event.args.data.nodeId+event.args.data.displayName)).size,72,"three movements for each drawing");
    assert.deepEqual(motions.filter(event => ids.has(key(event)) && event.args.data?.compositeFailed).map(event => event.args.data),[]);
    // A turn drawn by the page, by a script or by a style, would work in every frame: about ninety times.
    const work = name => own.filter(event => event.name === name && event.ts > ts && event.ts < end).length;
    assert.ok(work("FireAnimationFrame") === 0 && work("UpdateLayoutTree") < 20,"the page does no work for the turn "+[work("FireAnimationFrame"),work("UpdateLayoutTree")]);
  },
  async "the turn follows the way that the drawings stand on"() {
    for (const width of [390,1440]) for (const theme of ["light","dark"]) {
      const { page, context } = await home("/en",{ reducedMotion:"no-preference", theme, viewport:{ width, height:900 } });
      await page.locator(panel+'[data-running="true"]').waitFor();
      await page.locator(drum).evaluate(el => Promise.all(el.getAnimations().map(motion => motion.finished)));
      const far = await page.locator(drum).evaluate(drum => {
        const pieces = [...drum.querySelectorAll("[data-art]")], motions = pieces.flatMap(piece => piece.getAnimations().filter(motion => motion instanceof CSSAnimation));
        const read = () => pieces.map(piece => { const { x, y, width } = piece.getBoundingClientRect(); return [x,y,width,Number(getComputedStyle(piece).opacity)]; });
        const all = put => Array.from({ length:72 },(_,i) => { put(i*5); return read(); });
        const turned = all(at => { for (const motion of motions) motion.currentTime = at/180*motion.effect.getTiming().duration; });
        drum.removeAttribute("data-turning");
        const stood = all(at => drum.style.setProperty("--turn",at+"deg"));
        return [0,1,2,3].map(k => Math.max(...turned.flatMap((row,i) => row.map((one,j) => Math.abs(one[k]-stood[i][j][k])))));
      });
      // In pixels, and in shares of the opacity.
      assert.ok(far[0] < 0.4 && far[1] < 0.4 && far[2] < 0.4 && far[3] < 0.04 && far[0] > 0,[width,theme,...far].join());
      await context.close();
    }
  },
  async "a drawing never stands square to the pixels, at rest, in a turn, stopped or chosen"() {
    // Firefox sets a square one on whole pixels, so it stands still and hops. It takes less than 1/4096 for square. The lean is a part of a pixel from edge to edge.
    for (const reducedMotion of ["reduce","no-preference"]) for (const width of [390,2560]) {
      const { page, context } = await home("/en",{ reducedMotion, viewport:{ width, height:900 } }), at = reducedMotion+" "+width;
      const lean = async state => {
        const found = await page.locator(drum+" [data-art]").evaluateAll(list => list.map(el => { const css = getComputedStyle(el), way = new DOMMatrix().rotate(parseFloat(css.rotate) || 0).multiply(new DOMMatrix(css.transform)); return [Math.abs(way.b),el.offsetWidth]; }));
        assert.equal(found.length,24);
        assert.ok(found.every(([lean,width]) => lean > 1/4096 && lean*width < 0.3),at+" "+state+" "+JSON.stringify(found));
      };
      await lean("rest");
      if (reducedMotion !== "reduce") {
        await page.locator(panel+'[data-running="true"]').waitFor(); await page.waitForTimeout(300); await lean("turn");
        await page.locator(panel).getByRole("button",{ name:"Pause rotation", exact:true }).click(); await lean("stopped");
      }
      await page.locator(panel+" [data-model] > button").focus(); await page.locator(drum+" [data-active]").waitFor(); await lean("chosen");
      await context.close();
    }
  },
  async "pause, arrows, a drag and play go on from the place of the drum"() {
    const { page } = await home("/en",{reducedMotion:"no-preference"}), near = (a,b,off = 1.5) => Math.abs(a-b) <= off, seen = [];
    const press = name => page.locator(panel).getByRole("button",{ name, exact:true }).click(), step = async () => { seen.push(await turn(page)); return seen.at(-1); };
    const reach = async want => { for (let i = 0; i < 60 && !near(await turn(page),want,0.01); i++) await page.waitForTimeout(50); };
    await page.locator(panel+'[data-running="true"]').waitFor();
    await page.waitForTimeout(1500);
    // Where the drum stands at the moment of an event, before the page answers it.
    await page.evaluate("window.drumTurn="+drumTurn);
    const mark = kind => page.evaluate(kind => document.addEventListener(kind,() => { window.met = window.drumTurn(); },{ capture:true, once:true }),kind), met = () => page.evaluate(() => window.met);
    // The press itself stops the drum: the button takes the keyboard before it is clicked.
    await mark("pointerdown");
    await press("Pause rotation");
    const held = await step();
    assert.ok(held > 1.5 && near(held,await met(),0.01),"the drum had turned "+held);
    await quiet(page);
    assert.equal(await turn(page),held);
    await press("Turn right"); await reach(held+15);
    assert.ok(near(await step(),held+15,0.01),seen.join());
    await press("Turn left"); await press("Turn left"); await press("Turn left"); await reach(held-30);
    assert.ok(near(await step(),held-30,0.01),seen.join());
    await page.mouse.move(2,2);
    await press("Play rotation"); await page.waitForTimeout(400);
    // Below nothing the drum goes on from a whole turn.
    const [before,after] = [await step(),await step()];
    assert.ok(before > held+330 && near(before,held+330,3) && after >= before,seen.join());
    // The hand takes the drum while it turns, at the place where it is now.
    const gap = await page.evaluate(() => { const r = document.querySelector("[data-cylinder]").getBoundingClientRect(); for (let y = r.y+4; y < r.bottom; y += 6) for (let x = r.x+40; x < r.right-140; x += 10) if (document.elementFromPoint(x,y)?.matches("[data-cylinder]")) return { x, y, width:r.width }; });
    await page.waitForTimeout(1200);
    await page.mouse.move(gap.x,gap.y);
    await page.mouse.down();
    await page.waitForTimeout(500);
    await mark("pointermove");
    // One long move: it stops the turn and must count all the same.
    await page.mouse.move(gap.x+60,gap.y);
    const drawn = await step()-60*142/gap.width;
    assert.ok(drawn > after+1.5 && near(drawn,await met(),0.01),[gap.width,drawn,...seen].join());
    await page.mouse.up();
    const rest = await turn(page), named = await shown(page);
    await quiet(page);
    assert.equal(await turn(page),rest);
    // A nearer drawing lies over one that is further away, wherever the drum stands.
    const order = await page.locator(drum+" [data-art]:not([data-named])").evaluateAll(list => list.map(el => [Number(getComputedStyle(el).zIndex),el.getBoundingClientRect().width/el.offsetWidth]).sort((a,b) => b[0]-a[0]).map(([,size]) => size));
    assert.ok(order.length === 23 && order.every((size,i) => !i || size <= order[i-1]+0.01),order.map(size => size.toFixed(2)).join(" "));
    assert.equal(await page.locator(drum+" [data-named]").getAttribute("data-art"),named);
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
    await viewed(page,"en");
    // The keyboard stays inside the window, and Escape gives it back to the name.
    assert.ok(await view(page).evaluate(dialog => dialog.contains(document.activeElement)));
    await page.keyboard.press("Escape");
    await view(page).waitFor({ state:"detached" });
    assert.ok(await page.locator(name).evaluate(el => el === document.activeElement));
    // The name is marked as before, and what the catalog holds is known again.
    await page.locator(name+"[data-card=ready]").waitFor();
    assert.ok(await page.locator(drum+" [data-art=dt]").evaluate(el => el.hasAttribute("data-active")));
    await page.keyboard.press("Enter");
    await viewed(page,"en");
    for (let i = 0; !await way(page,"en").evaluate(link => link === document.activeElement); i++) { assert.ok(i < 30,"Tab never reached the link"); await page.keyboard.press("Tab"); }
    await leads(page,"en",() => page.keyboard.press("Enter"));
  },
  async "tap opens the same card"() {
    const { page } = await home("/tr",{viewport:{width:390,height:844},isMobile:true});
    const at = await face(page,"dt");
    await page.touchscreen.tap(at.x,at.y);
    await leads(page,"tr",link => link.tap());
  },
  async "only other impedances are published"() {
    // A finger has no hover, so only the press can bring the answer.
    const { page } = await home("/tr",{ids:[lower,higher],viewport:{width:390,height:844},isMobile:true});
    const at = await face(page,"dt");
    await page.touchscreen.tap(at.x,at.y);
    await stayed(page,"/tr","Katalogda henüz yok.",view(page));
    assert.equal(await view(page).getByRole("link").getAttribute("href"),"https://global.beyerdynamic.com/p/dt-770-pro-80-ohm");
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
    assert.deepEqual([await view(page).count(),await note(page).innerText()],[0,""]);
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
    assert.deepEqual([await view(page).count(),new URL(page.url()).pathname],[0,"/tr"]);
  },
  async "an outage offers a retry"() {
    const { page, state } = await home("/en",{status:503});
    const at = await face(page,"dt");
    await page.mouse.click(at.x,at.y);
    await stayed(page,"/en","Catalog unavailable.",view(page));
    state.status = 200;
    await view(page).getByRole("button",{name:"Retry",exact:true}).click();
    await leads(page,"en");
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
    await stayed(down.page,"/en","Catalog unavailable.",view(down.page));
    await down.page.keyboard.press("Escape");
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
    await viewed(down.page,"en");
    // What the note said is over once the catalog has answered.
    await shut(down.page);
    await down.page.locator(name+"[data-card=ready]").waitFor();
    assert.equal(await note(down.page).innerText(),"");
    await down.page.keyboard.press("Enter");
    await leads(down.page,"en");
  },
  async "a model withdrawn after hover is named as gone"() {
    const { page, state, searches } = await home("/tr");
    const at = await face(page,"dt");
    await page.mouse.move(at.x,at.y);
    await page.locator(name+"[data-card=ready]").waitFor();
    state.product = 404;
    await page.mouse.click(at.x,at.y);
    await stayed(page,"/tr","Bu ürün katalogda yok.",view(page));
    assert.equal(await view(page).getByRole("alert").getByRole("link").getAttribute("href"),"https://global.beyerdynamic.com/p/dt-770-pro-80-ohm");
    await shut(page);
    // The catalog was asked once more for another product of the drawing. The next press has that answer.
    state.product = 200;
    await page.mouse.click(at.x,at.y);
    await viewed(page,"tr");
    assert.deepEqual(searches,[title,title]);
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
    catch (error) { outcomes.push({key,ok:false,ms:Date.now()-started,error:String(error.message).slice(0,600),line:error.stack?.match(/(?<=orbit-browser\.mjs:)\d+/g)?.join(" ")}); }
  };
  // `published` is shared by document renders, so the scenario with another list runs alone.
  const alone = names.filter(key => key.startsWith("only other"));
  await parallel(names.filter(key => !alone.includes(key)),3,attempt);
  for (const key of alone) await attempt(key);
  assert.deepEqual(site.rejected,[]);
  assert.deepEqual(site.errors,[]);
} finally {
  await site.close();
  for (const row of outcomes) console.log((row.ok ? "ok   " : "FAIL ")+row.key+" ("+row.ms+" ms)"+(row.ok ? "" : "\n     line "+row.line+" "+row.error));
  if (capture) { await mkdir(capture,{recursive:true}); await writeFile(join(capture,"orbit.json"),JSON.stringify(outcomes,null,2)); }
}
assert.ok(outcomes.length === names.length && outcomes.every(row => row.ok),"Carousel scenarios failed");
