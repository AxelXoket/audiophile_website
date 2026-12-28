import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { documentFor, openSite, origin, parallel } from "./local-site.mjs";
import { drumTurn } from "./screen-matrix.mjs";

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
  async "a card reached from the drum wears no frame until the keyboard moves on from it"() {
    const framed = page => page.evaluate(() => [...document.querySelectorAll("main *,li *,li")].filter(el => getComputedStyle(el).outlineStyle !== "none").map(el => el.localName+" "+el.className));
    for (const how of ["mouse","keyboard"]) for (const ids of [[drawn],[lower,drawn]]) {
      const at = how+" with "+ids.length, { page } = await home("/tr",{ids,reducedMotion:"no-preference"});
      await page.locator(panel+" button[aria-label='Dönüşü durdur']").click();
      const point = await face(page,"dt");
      if (how === "mouse") await page.mouse.move(point.x,point.y); else await page.locator(name).focus();
      await page.locator(name+"[data-card=ready]").waitFor();
      if (how === "mouse") await page.mouse.click(point.x,point.y); else await page.keyboard.press("Enter");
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
  async "the compositor turns the drum, and the name follows it"() {
    const { browser } = site;
    await browser.startTracing(undefined,{ categories:["blink.animations","blink.user_timing","devtools.timeline"] });
    const { page } = await home("/en",{reducedMotion:"no-preference"}), before = await shown(page);
    await page.locator(panel+'[data-running="true"]').waitFor();
    // The drum comes in and its drawings appear first. After that nothing on the page asks for a frame.
    await page.waitForTimeout(2500);
    await page.evaluate(() => performance.mark("only the turn"));
    await page.waitForTimeout(1500);
    await page.evaluate(() => performance.mark("end of the turn"));
    const { traceEvents } = JSON.parse((await browser.stopTracing()).toString()), mark = name => traceEvents.find(event => event.name === name), { pid, ts } = mark("only the turn"), end = mark("end of the turn").ts;
    const own = traceEvents.filter(event => event.pid === pid), key = event => event.id2?.local ?? event.id, motions = own.filter(event => event.name === "Animation");
    const spins = motions.filter(event => /_piece_/.test(event.args.data?.nodeName) && /orbit/.test(event.args.data.displayName)), ids = new Set(spins.map(key));
    assert.equal(new Set(spins.map(event => event.args.data.nodeId+event.args.data.displayName)).size,72,"three movements for each drawing");
    assert.deepEqual(motions.filter(event => ids.has(key(event)) && event.args.data?.compositeFailed).map(event => event.args.data),[]);
    // A turn drawn by the page, by a script or by a style, would work in every frame: about ninety times.
    const work = name => own.filter(event => event.name === name && event.ts > ts && event.ts < end).length;
    assert.ok(work("FireAnimationFrame") === 0 && work("UpdateLayoutTree") < 20,"the page does no work for the turn "+[work("FireAnimationFrame"),work("UpdateLayoutTree")]);
    // The next drawing comes to the front after half a step, and the name goes with it.
    await page.waitForFunction(old => document.querySelector("[data-model]").dataset.model !== old,before,{ timeout:9000 });
    const at = await turn(page), front = await page.locator(drum+" [data-named]").evaluate(el => [Number(getComputedStyle(el).opacity),el.getBoundingClientRect().width/el.offsetWidth]);
    assert.ok(at >= 7.5 && at < 22.5 && front[0] === 1 && front[1] > 0.98,JSON.stringify([at,front]));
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
