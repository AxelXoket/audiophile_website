import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { drawnModel, address, clocked, conceal, openSite, parallel, settled } from "./local-site.mjs";
import { money } from "../app/catalogDesign.ts";

// The opened catalog card scrolls inside its own size. Replies stay under the comment they answer.
const capture = process.env.WEB_CAPTURE;
const only = process.env.CARD_ONLY && new RegExp(process.env.CARD_ONLY);
const headers = { "Cache-Control":"private, no-store", "X-Session-Scope":"F".repeat(64) };
const seen = "2026-12-20T11:00:00Z", later = "2026-12-22T12:00:00Z";
const describe = "A closed studio headphone with a firm low range and a light headband.";

const proof = path => ({ variantId:"one", revision:"r1", source:"Fixture", license:"Test", url:"https://example.org/"+path,
  observedAt:seen, expiresAt:later });
const voice = path => ({ ...proof(path), variantId:undefined, revision:undefined, ...path === "threads/12" && { summary:"Light clamp, dull low end.", posted:"2019-12-18" } });
const story = ({ lang, market },body = describe) => ({
  editorial:[{ ...proof("text"), observedAt:undefined, lang, kind:"description", body, digest:"a".repeat(64), reviewedAt:seen }],
  reviews:[{ ...proof("threads/12"), category:"community" }, { ...proof("reviews/34"), category:"expert" }],
  opinions:[["comfort","glasses",1,1,["threads/12","threads/56"]],["bass","unspecified",0,1,["threads/12"]]].map(([topic,setting,positive,negative,paths]) =>
    ({ variantId:"one", revision:"r1", category:"community", topic, setting, positive, mixed:0, negative, references:paths.map(voice) })),
  fields:["impedance","weight"].map((kind,i) => ({ value:{ kind, number:[80,270][i], unit:["ohm","g"][i], revision:"r1", label:null, curve:null },
    proofs:[{ ...proof(kind), digest:"b".repeat(64), grantVersion:1 }] })),
  reviewVideo:{ variantId:"one", revision:"r1", market, videoId:"abcdefghijk", channel:"Review desk", lang:"en",
    publishedAt:"2026-12-01T12:00:00Z", checkedAt:seen, expiresAt:later, method:"listening", disclosure:"independent" }
});

// A maker link is the last stop of the front, a few pixels above its lower edge.
const sources = [{ variantId:"one", source:"Reference", manufacturer:true, url:"https://identity.example/0", checkedAt:seen, expiresAt:later }];
const uuid = n => "019f2868-2100-7001-9000-" + n.toString(16).padStart(12,"0");
/** The same rules as accounts.comment_action: newest first, 25 per page, one like per member, a deleted comment stays empty while it has replies. */
function conversation(rows = []) {
  const list = rows.map(([name,parent = null],i) => ({ n:i+1, id:uuid(i+1), text:"Note "+(i+1)+" by "+name, name, parent:parent && uuid(parent), likes:new Set() }));
  const calls = [];
  const state = { list, calls, refuse:undefined, vanish:undefined, lost:false, hold:undefined, wait:undefined, ahead:0, version:1, myName:"Reader Me", down:false, remaining:55000,
    remove(id) {
      const row = list.find(item => item.id === id);
      if (list.some(item => item.parent === id)) return Object.assign(row,{ text:null, name:null, likes:new Set() });
      list.splice(list.indexOf(row),1);
      const above = list.find(item => item.id === row.parent);
      if (above?.text === null) state.remove(above.id);
    } };
  state.answer = async (request,url) => {
    const match = url.pathname.match(/^\/api\/v1\/(member-)?comments\/one(?:\/([\w-]+)(\/like|\/report)?)?$/);
    if (!match) return ["two","three","five",drawnModel.variant.id].some(id => url.pathname.endsWith("comments/"+id)) ? { headers, json:{ items:[], next:null, myName:null, remainingMs:55000 } } : undefined;
    const [, member, id, action] = match, method = request.method();
    const parent = url.searchParams.get("parent"), after = url.searchParams.get("after");
    calls.push({ method, member:!!member, id, action, parent, after, body:method === "POST" ? request.postDataJSON() : undefined });
    const status = code => ({ status:code, headers, body:"" });
    if (method === "GET") {
      // A pause may choose its reads by the comment whose replies they ask for.
      if (member) await (typeof state.pause === "function" ? state.pause(parent) : state.pause);
      if (state.down) return status(503);
      if (state.out && member) return status(401);
      if (after && state.vanish) { state.vanish = undefined; state.remove(after); }
      if (parent && !list.some(row => row.id === parent)) return status(404);
      if (after && !list.some(row => row.id === after)) return status(409);
      const found = list.filter(row => row.parent === parent && (!after || row.id < after)).sort((a,b) => a.id < b.id ? 1 : -1);
      const items = found.slice(0,25).map(row => ({ id:row.id, parent:row.parent, text:row.text, createdAt:"2026-12-20T01:01:01Z",
        likes:row.likes.size, replies:list.filter(other => other.parent === row.id).length,
        ...(member ? { name:row.name, mine:row.name === state.myName, liked:row.likes.has("me") } : {}) }));
      return { headers, json:{ items, next:found.length > 25 ? items.at(-1).id : null, ...(member ? { myName:state.myName, remainingMs:state.remaining } : {}) } };
    }
    if (state.refuse) return status(state.refuse);
    if (method === "POST") {
      const body = request.postDataJSON();
      await state.hold;
      if (body.parent && !list.some(row => row.id === body.parent && row.text !== null)) return status(404);
      const n = Math.max(0,...list.map(row => row.n)) + 1;
      state.myName ??= body.name;
      list.push({ n, id:uuid(n), text:body.text, name:state.myName, parent:body.parent ?? null, likes:new Set() });
      await state.late;
      return state.lost ? status(503) : { status:201, headers, json:{ id:uuid(n) } };
    }
    await state.hold;
    const row = list.find(item => item.id === id);
    if (!row || row.text === null) return status(404);
    if (action === "/like") row.likes[method === "PUT" ? "add" : "delete"]("me"); else if (method === "DELETE") state.remove(id);
    return status(204);
  };
  return state;
}

/** One value of a model with the page that states it. */
const stated = (kind,unit,number,label,page = "spec") => ({ incompatibleWith:[], value:{ kind, unit, number, label, revision:"r1", curve:null },
  proofs:[{ ...proof(page), license:"example.org", digest:"b".repeat(64), sourceVersion:1, fieldVersion:1 }] });

const site = await openSite();
const item = (id,model,more) => ({ variant:{ id, brand:"Studio", model, form:"over-ear" }, formLabel:"Over-ear", lowestTotal:null, ...more });
async function visit(path,{ role = "free", talk = conversation(), clock = false, early, ...options } = {}) {
  const context = await site.context(role,{ viewport:{width:1280,height:800}, reducedMotion:"reduce", ...options },async (request,url) => {
    // A white picture is the hardest background for an outline.
    if (url.pathname.startsWith("/media/products/one/")) return { contentType:"image/svg+xml", body:'<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="640" height="480" fill="#fff"/></svg>' };
    const context = Object.fromEntries([...url.searchParams].filter(([key]) => ["lang","market","shipTo","currency","sourceCurrency"].includes(key)));
    const send = data => ({ headers, json:{ context, synthetic:true, asOf:"2026-12-20T12:00:00Z", displayUntil:"2026-12-20T12:01:00Z",
      rightsVersion:1, publicationVersion:talk.version, data } });
    if (url.pathname === "/api/v1/me") {
      await talk.me;
      if (talk.left) return { status:401, headers, body:"" };
      // Another session answers with its own tag.
      if (talk.other) return { headers:{ ...headers, "X-Session-Scope":"E".repeat(64) }, json:{ plan:"free", csrfToken:"synthetic" } };
    }
    // A scenario may give the second model the same story.
    const told = { "/api/v1/products/one":["one","Reference 01"], ...talk.pair && { "/api/v1/products/two":["two","Monitor 02"] } }[url.pathname];
    if (told) {
      await talk.wait;
      const answer = send(item(...told,{ ...story(context,talk.words), photo:talk.picture, ...talk.price?.(context) }));
      if (told[0] !== "one") answer.json = JSON.parse(JSON.stringify(answer.json).replaceAll('"variantId":"one"',`"variantId":"${told[0]}"`));
      if (talk.clip) Object.assign(answer.json.data.reviewVideo,talk.clip);
      if (talk.early) delete answer.json.data.opinions;
      answer.json.publicationVersion += talk.ahead;
      return talk.missing ? { status:404, headers, body:"" } : talk.gone ? { status:503, headers, body:"" } : answer;
    }
    // A scenario may bring the offers and the measured curves of the model.
    const part = /^\/api\/v1\/products\/\w+\/(offers|measurements)$/.exec(url.pathname)?.[1];
    const listed = part && talk[part]?.(context);
    if (part && talk[part]) return listed ? send(listed) : { status:503, headers, body:"" };
    // A scenario may bring the compared models, and keep a collection that the member's writes change.
    if (talk.rows && url.pathname === "/api/v1/comparisons") return send(talk.rows(context));
    const kept = talk.kept && /^\/api\/v1\/collection(?:\/(\w+))?$/.exec(url.pathname);
    if (kept && !kept[1]) {
      talk.reads = (talk.reads ?? 0)+1;
      return talk.unread ? { status:503, headers, body:"" } : { headers, json:talk.kept.map(variantId => ({ variantId, available:true })) };
    }
    if (kept) {
      talk.writes = (talk.writes ?? 0)+1;
      if (talk.refuseSave) return { status:503, headers, body:"" };
      talk.kept = request.method() === "PUT" ? [...talk.kept,kept[1]] : talk.kept.filter(id => id !== kept[1]);
      return { status:204, headers, body:"" };
    }
    if (talk.unlisted && url.pathname === "/api/v1/products") return { status:503, headers, body:"" };
    if (talk.shelf && url.pathname === "/api/v1/products") return send(talk.shelf(context));
    // A later publication replaces the list, the filters and the product together.
    if (talk.version > 1 && url.pathname === "/api/v1/filters") return send({ brands:["Studio"], forms:["over-ear"] });
    if (talk.version > 1 && /^\/api\/v1\/(products|search)$/.test(url.pathname)) return send([item("one","Reference 01",{photo:talk.photo,identitySources:talk.sources,...(talk.sources && priced(context))}),item("two","Monitor 02")]);
    return talk.answer(request,url);
  });
  const page = await context.newPage();
  if (clock) await clocked(page);
  if (early) await page.addInitScript(early);
  // The box that a part of the page scrolls in.
  await page.addInitScript(() => { window.boxOf = node => {
    do node = node.parentElement; while (node !== document.documentElement && !/auto|scroll/.test(getComputedStyle(node).overflowY));
    return node;
  }; });
  await page.goto(address(path));
  return { page, talk };
}
/** How far the page can be pushed sideways: nothing when it fits its screen. The root's own widths differ by the room kept for the scroll bar, so the page is pushed instead. */
const sideways = page => page.evaluate(() => { scrollTo({ left:1e6, behavior:"instant" }); const far = scrollX; scrollTo({ left:0, behavior:"instant" }); return far; });
/** The contrast between a text and the ground behind it, by the WCAG formula. A canvas reads the channels of any colour notation. */
const legible = place => place.evaluate(node => {
  const dot = new OffscreenCanvas(1,1).getContext("2d",{ willReadFrequently:true });
  const channels = colour => { dot.clearRect(0,0,1,1); dot.fillStyle = colour; dot.fillRect(0,0,1,1); return [...dot.getImageData(0,0,1,1).data]; };
  const light = colour => colour.slice(0,3).map(value => (value /= 255) <= 0.04045 ? value/12.92 : ((value+0.055)/1.055)**2.4)
    .reduce((sum,value,i) => sum+value*[0.2126,0.7152,0.0722][i],0);
  let ground = node;
  while (ground.parentElement && channels(getComputedStyle(ground).backgroundColor)[3] < 255) ground = ground.parentElement;
  const paint = channels(getComputedStyle(node).color), back = channels(getComputedStyle(ground).backgroundColor);
  // A text that lets its ground through counts as the mix that the eye sees.
  const [high,low] = [light(paint.map((value,i) => (value*paint[3]+back[i]*(255-paint[3]))/255)),light(back)].sort((a,b) => b-a);
  return (high+0.05)/(low+0.05);
});
/** One page of a model in both languages and both themes, on the narrowest phone and on a wide desk. No screen may scroll sideways. */
async function screens(path,talk,look) {
  for (const lang of ["tr","en"]) for (const width of [320,1440]) for (const theme of ["light","dark"]) {
    const fail = part => [path,lang,width,theme,part].join(" | ");
    const { page } = await visit("/"+lang+path,{ viewport:{width,height:800}, theme, talk });
    await settled(page);
    // The page has its data and wears the theme that the visit asked for.
    assert.deepEqual([await page.getByRole("alert").filter({ visible:true }).count(),await page.evaluate(() => document.documentElement.dataset.theme)],[0,theme],fail("page"));
    await look(page,fail,lang === "tr");
    assert.equal(await sideways(page),0,fail("sideways scroll"));
    await page.context().close();
  }
}
const note = (page,n) => page.locator("#comment-" + uuid(n));
const press = (place,name) => place.locator(":scope > div > button").filter({hasText:name}).click();
const text = place => place.locator(":scope > p").first();
const settle = page => page.waitForTimeout(350);
/** End the window of a phone right under a place, so what follows the place starts out of view. */
const endUnder = async (page,place) => { const { y, height } = await place.boundingBox(); await page.setViewportSize({ width:320, height:Math.ceil(y+height) }); };
async function talkPage(rows,options) {
  const opened = await visit("/en/products/one",{ talk:conversation(rows), ...options });
  await opened.page.locator("section[aria-label='Product comments'] article").first().waitFor();
  return opened;
}
/** Let the page live through one refresh without waiting for it. */
async function refresh(page) { await page.clock.fastForward(15100); await settle(page); }
/** One failed check keeps the content. The words of an outage come when the time of the content ends. */
async function outlast(page,words) { for (let i = 0; i < 6 && !await page.getByText(words,{ exact:true }).count(); i++) await refresh(page); await page.getByText(words,{ exact:true }).waitFor(); }
/** The next list leaves the member five seconds, and every later one the usual time. The answer itself is awaited: a slow
    machine reads the list long after the pause of a refresh, and would then be told the usual time. */
async function shorten(page,talk) {
  const answer = page.waitForResponse(reply => reply.url().includes("/api/v1/member-comments/"));
  talk.remaining = 5000;
  await refresh(page);
  await (await answer).finished();
  talk.remaining = 55000;
  await settle(page);
}
/** Stop the clock of the page, so a deadline passes only when the scenario says so, however slow the machine is. */
async function freeze(page) { await page.clock.pauseAt(await page.evaluate(() => Date.now())+3000); }
/** Wait until the server got a request of this kind and, if asked, the read that follows its answer. */
async function arrived(page,talk,method,read = false) {
  for (let i = 0; i < 100; i++) {
    const from = talk.calls.findLastIndex(call => call.method === method);
    if (from >= 0 && (!read || talk.calls.slice(from).some(call => call.method === "GET"))) return;
    await page.waitForTimeout(50);
  }
  assert.fail("no "+method+" reached the server");
}
const chain = [["Ada"],["Bo",1],["Cy",2],["Di",3],["Ed",4],["Flo",5]];

/** Positions of every catalog card and the height of the document. On a phone an open card leaves its place in the grid, so the place is measured. */
const sizes = page => page.evaluate(() => ({ height:document.documentElement.scrollHeight, wide:document.documentElement.scrollWidth-innerWidth,
  cards:[...document.querySelectorAll("li[id^=card-]")].map(li => {
    const { x, y, width, height } = (innerWidth > 600 ? li.firstElementChild : li).getBoundingClientRect();
    return [x,y+scrollY,width,height].map(value => Math.round(value*10)/10);
  }) }));
// A white picture is the hardest background for an outline.
const photo = { kind:"original", url:"/media/products/one/"+"c".repeat(64)+".jpg", width:640, height:480, original:{ width:640, height:480, sha256:"c".repeat(64) },
  source:"https://camera.example/photo", credit:"Studio", license:"https://camera.example/license" };
/** Two more pictures of the same model. */
const others = [1,2].map(n => ({ ...photo, url:photo.url.replace("ccc",n+"cc"), original:{ ...photo.original, sha256:n+photo.original.sha256.slice(1) } }));
/** Read a strip of the screen as rows of colours. */
const pixels = async (page,x,y,width,height) => page.evaluate(async png => {
  const bitmap = await createImageBitmap(await (await fetch("data:image/png;base64,"+png)).blob());
  const ctx = new OffscreenCanvas(bitmap.width,bitmap.height).getContext("2d");
  ctx.drawImage(bitmap,0,0);
  return Array.from({length:bitmap.height},(_,row) => Array.from({length:bitmap.width},(_,i) => [...ctx.getImageData(i,row,1,1).data.slice(0,3)]));
},(await page.screenshot({ clip:{ x, y, width, height } })).toString("base64"));
const focusColour = (theme,spread = 12) => pixel => pixel.every((value,i) => Math.abs(value-(theme === "dark" ? [166,220,238] : [46,114,136])[i]) < spread);
const first = page => page.locator("li[id=card-one]");
// A lowest price for the synthetic model, the words of a page for a price and for the lack of one, and where the lists of measures in a place start.
const priced = context => ({ lowestTotal:515, lowestOffer:{ currency:context.currency, condition:"new", source:"Proof shop", observedAt:seen } });
// A current list price, the last one of a model that is no longer made, and the two reasons for having none.
const lists = [{ country:"DE", currency:"EUR", amount:499, taxIncluded:true, seller:"Studio", url:"https://maker.example/de/one", seen:"2026-12-20", status:"available" },
  { country:"US", currency:"USD", amount:1234.5, taxIncluded:false, seller:"Studio", url:"https://maker.example/us/two", seen:"2026-12-20", status:"discontinued" },
  { country:"TR", currency:null, amount:null, taxIncluded:null, seller:"Studio", url:"https://maker.example/tr/three", seen:"2026-12-20", status:"discontinued" },
  { country:"DE", currency:null, amount:null, taxIncluded:null, seller:"Studio", url:"https://maker.example/de/four", seen:"2026-12-20", status:"unpublished" }];
const unknown = tr => tr ? "Doğrulanmış üretici fiyatı henüz yok." : "No verified maker's price yet.";
const listWords = tr => tr ? [["Üretici fiyatı: €499","Almanya, 20 Ara 2026"],["Son liste fiyatı: $1.234,50","ABD, 20 Ara 2026"],["Üretimden kalktı."],["Üretici fiyat yayımlamıyor."]] :
  [["Maker's price: €499","Germany, 20 Dec 2026"],["Last list price: $1,234.50","US, 20 Dec 2026"],["Discontinued."],["The maker publishes no price."]];
const priceWords = tr => tr ? ["Teslimat dahil en düşük fiyat","Teslimat dahil fiyat yok."] : ["Lowest delivered total","No delivered price yet."];
const measureTops = (place,tr) => place.locator("dl").filter({ hasText:tr ? "Yerleşim" : "Fit" }).evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().top));
const more = (page,name = "More Studio Reference 01") => page.getByRole("button",{ name, exact:true });
const opened = (page,id = "one") => page.locator("#story-"+id+"[data-open]");
async function openCard(page) {
  await more(page).click();
  const inside = opened(page);
  await inside.getByText(describe).waitFor();
  await inside.locator("section[aria-label='Product comments'] article").first().waitFor();
  return inside;
}
async function swipe(page,at,by) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type,y) => cdp.send("Input.dispatchTouchEvent",{ type, touchPoints:y === undefined ? [] : [{ x:at.x, y }] });
  await send("touchStart",at.y);
  for (let i = 1; i <= 8; i++) { await send("touchMove",at.y-by*i/8); await page.waitForTimeout(16); }
  await send("touchEnd");
  await settle(page);
}
/** The centre of the part that is on screen, above the buttons of the card. */
const middle = place => place.evaluate(el => {
  const r = el.getBoundingClientRect(), top = Math.max(r.top,0), bottom = Math.min(r.bottom-60,innerHeight);
  return { x:r.x+r.width/2, y:(top+bottom)/2 };
});

/**
 * Keep moving at the end of the story until the page follows. The browser gives a whole gesture to the
 * first area that can still move, so a leftover fraction of a pixel may cost one gesture. Three is the limit.
 */
async function follow(page,move) {
  const held = await page.evaluate(() => scrollY);
  for (let i = 0; i < 3; i++) {
    await move();
    await page.waitForTimeout(700);
    if (await page.evaluate(() => scrollY) > held) return;
  }
  assert.fail("the page stays held at the end of the story");
}

/** A finger on any side of the middle still presses the button, also where its rim is smaller. */
const misses = button => button.evaluate(el => {
  el.scrollIntoView({block:"nearest"});
  const { left, right, top, bottom } = el.getBoundingClientRect(), x = (left+right)/2, y = (top+bottom)/2;
  return [[-21.5,0],[21.5,0],[0,-21.5],[0,21.5]].filter(([dx,dy]) => !el.contains(document.elementFromPoint(x+dx,y+dy))).join(" ");
});

/** The panels of a place, each with its heading, its count, whether it is open and whether its inside can be read. */
const panels = place => place.locator("details:has(>summary>h2)").evaluateAll(all => all.map(panel => [panel.querySelector("h2").textContent,panel.querySelector("summary>span")?.textContent ?? "",panel.open,
  panel.lastElementChild.checkVisibility({ contentVisibilityAuto:true, opacityProperty:true })]));
/** What holds the keyboard: a field with its words, the inside of a panel with its name, and anything else with its text. */
const keyboard = page => page.evaluate(() => { const at = document.activeElement; return at.localName+" "+(at.value ?? (at.localName === "section" ? at.ariaLabel : at.textContent)); });
const panel = (place,name) => place.locator("details").filter({ has:place.page().getByRole("heading",{ name, exact:true }) });
/** The three places of the panels: the page of a model, its open card and its quick view. */
const places = { product:async page => page.locator("main article").first(),
  card:async page => { await more(page).click(); return opened(page); },
  quick:async page => { await more(page).click(); await opened(page).getByRole("button",{ name:"Open wide Studio Reference 01" }).click(); return page.getByRole("dialog"); } };
async function placed(where,options) {
  const { page, talk } = await visit(where === "product" ? "/en/products/one" : "/en/catalog",{ folded:true, ...options });
  const place = await places[where](page);
  await panel(place,"Comments").waitFor();
  await panel(place,"Description").waitFor();
  return { page, talk, place };
}

const scenarios = {
  async "the texts of a model stand in panels, and only the description is open at first"() {
    for (const where of Object.keys(places)) for (const width of [1280,390]) {
      const { page, place } = await placed(where,{ viewport:{ width, height:800 }, talk:conversation([["Ada"],["Bo"],["Cy",1]]) }), fail = where+" "+width;
      await place.locator("summary",{ hasText:"Comments· 2" }).waitFor();
      assert.deepEqual(await panels(place),[["Description","",true,true],["Forum opinions","· 3",false,false],["Video review","",false,false],["Comments","· 2",false,false]],fail);
      const rows = await place.locator("summary:has(>h2)").evaluateAll(all => all.map(row => Math.round(row.getBoundingClientRect().height)));
      assert.ok(rows.every(height => height >= 44),fail+" "+rows);
      await page.context().close();
    }
    // A model that only professionals wrote about has no forum heading, and a part without content has no panel.
    for (const [lang,names] of [["tr",["Uzman incelemeleri","Yorumlar"]],["en",["Expert reviews","Comments"]]]) {
      const { page } = await visit("/"+lang+"/products/one",{ folded:true, talk:Object.assign(conversation(),{ price:() => ({ editorial:undefined, opinions:undefined, reviewVideo:undefined, reviews:[{ ...proof("reviews/34"), category:"expert" }] }) }) });
      await page.getByRole("heading",{ name:names[1], exact:true }).waitFor();
      assert.deepEqual((await panels(page.locator("main"))).map(row => row[0]),names,lang);
      await page.context().close();
    }
  },
  async "a panel answers the mouse, a finger and the keyboard, says its state and leaves the others alone"() {
    for (const where of Object.keys(places)) {
      const { page, place } = await placed(where), forum = panel(place,"Forum opinions"), row = forum.locator("summary"), cdp = await page.context().newCDPSession(page);
      const state = async () => {
        const { result } = await cdp.send("Runtime.evaluate",{ expression:"document.activeElement" });
        const { nodes } = await cdp.send("Accessibility.getPartialAXTree",{ objectId:result.objectId, fetchRelatives:false });
        return [nodes[0].name.value,nodes[0].properties.find(item => item.name === "expanded")?.value.value];
      };
      const ways = { mouse:() => row.click(), finger:() => row.tap(), enter:() => page.keyboard.press("Enter"), space:() => page.keyboard.press("Space") };
      let open = false;
      for (const [way,press] of Object.entries(ways)) for (let i = 0; i < 2; i++) {
        if (way === "enter" || way === "space") await row.focus();
        await press();
        open = !open;
        assert.deepEqual((await panels(place)).map(item => item[2]),[true,open,false,false],[where,way,i].join(" "));
      }
      await row.focus();
      const names = [await state()];
      await page.keyboard.press("Enter");
      names.push(await state());
      assert.deepEqual(names,[["Forum opinions · 3",false],["Forum opinions · 3",true]],where);
      await page.context().close();
    }
  },
  async "the heading of a panel is words over a line, which brightens while the panel is open, and a pointer brings the stars of the buttons"() {
    for (const where of Object.keys(places)) for (const theme of ["light","dark"]) {
      const { page, place } = await placed(where,{ theme, hasTouch:false }), row = panel(place,"Forum opinions").locator("summary"), fail = where+" "+theme;
      const look = () => row.evaluate(node => { const css = getComputedStyle(node); return { box:[css.backgroundColor,css.boxShadow,css.borderRadius,css.borderTopWidth,css.backgroundSize].join(" | "), line:css.backgroundImage, stars:getComputedStyle(node,"::after").opacity }; });
      const shut = await look();
      assert.deepEqual([shut.box,shut.stars],["rgba(0, 0, 0, 0) | none | 0px | 0px | 100% 1px","0"],fail);
      await row.click();
      await settle(page);
      // The heading may have gone to the top of its box, away from the pointer.
      await row.hover();
      await settle(page);
      const lit = await look();
      assert.deepEqual([lit.box,lit.stars],[shut.box,"1"],fail+" under the pointer");
      assert.ok(shut.line.startsWith("linear-gradient") && lit.line.startsWith("linear-gradient") && lit.line !== shut.line,fail+" open line "+lit.line);
      // The other headings keep the look of a closed or an open panel each.
      assert.equal(await panel(place,"Description").locator("summary").evaluate(node => getComputedStyle(node).backgroundImage),lit.line,fail);
      await page.context().close();
    }
  },
  async "a panel grows step by step under its heading, and stands at once with less motion"() {
    for (const where of Object.keys(places)) {
      const { page, place } = await placed(where,{ reducedMotion:"no-preference" }), forum = panel(place,"Forum opinions"), cdp = await page.context().newCDPSession(page);
      await settle(page);
      await forum.scrollIntoViewIfNeeded();
      await settle(page);
      // Ten times slower, so a busy machine still paints many steps of the third of a second.
      await cdp.send("Animation.enable");
      await cdp.send("Animation.setPlaybackRate",{ playbackRate:0.1 });
      const seen = await forum.evaluate(async node => {
        const row = node.firstElementChild, top = () => Math.round(row.getBoundingClientRect().top), at = [top()], shut = node.offsetHeight;
        const run = async () => {
          const heights = [node.offsetHeight], end = () => node.open ? node.lastElementChild.scrollHeight+shut : shut, from = performance.now();
          row.click();
          while (Math.abs(node.offsetHeight-end()) > 1 && performance.now()-from < 6000) { await new Promise(requestAnimationFrame); heights.push(node.offsetHeight); at.push(top()); }
          return heights;
        };
        const opening = await run(), up = [...new Set(at)];
        return { opening, closing:await run(), up };
      });
      const steps = (heights,way) => heights.slice(1).every((height,i) => (height-heights[i])*way >= 0) && new Set(heights).size >= 7;
      assert.ok(steps(seen.opening,1),where+" opens "+seen.opening);
      assert.ok(steps(seen.closing,-1),where+" closes "+seen.closing);
      // The heading stays, or it goes up to the top of its box.
      assert.ok(seen.up.every((y,i) => !i || where !== "product" && y < seen.up[i-1]),where+" heading at "+seen.up);
      await page.context().close();
    }
    const { page, place } = await placed("product"), still = await panel(place,"Forum opinions").evaluate(node => { node.firstElementChild.click(); const from = node.offsetHeight, inside = node.lastElementChild; return inside.offsetHeight >= inside.scrollHeight && from > inside.offsetHeight; });
    assert.equal(still,true,"less motion");
    await page.context().close();
  },
  async "a closed panel keeps the words in progress, and the end of a session never closes it under a writer"() {
    for (const where of Object.keys(places)) {
      const { page, place, talk } = await placed(where,{ talk:conversation([["Ada"]]), clock:true }), comments = panel(place,"Comments"), row = comments.locator("summary");
      await row.click();
      const field = comments.getByLabel("Comment",{ exact:true });
      await field.fill("Half a thought");
      await row.click();
      assert.equal(await field.isVisible(),false,where);
      // The panel reads the list again when it opens. The time of the next read counts from that answer.
      await Promise.all([page.waitForResponse(reply => reply.url().includes("/api/v1/member-comments/")),row.click()]);
      await settle(page);
      assert.equal(await field.inputValue(),"Half a thought",where);
      // The conversation ends under the reader, who types on. The next space must not hide the reason.
      await field.focus();
      talk.out = true;
      await refresh(page);
      const why = comments.getByText("Your session ended.",{ exact:true });
      await why.waitFor();
      assert.equal(await comments.evaluate(node => node.lastElementChild === document.activeElement),true,where+" focus");
      await page.keyboard.press("Space");
      await page.keyboard.press("Enter");
      assert.deepEqual([await comments.evaluate(node => node.open),await why.isVisible()],[true,true],where+" stays open");
      await page.context().close();
    }
  },
  async "a page that hides and returns shows its panels and its place as the reader left them"() {
    for (const where of Object.keys(places)) {
      const talk = () => conversation(Array.from({length:9},(_,i) => ["Reader "+i])), { page, place } = await placed(where,{ clock:true, talk:talk() });
      const left = [["Description",false],["Forum opinions",true],["Video review",false],["Comments",true]], turn = async place => { for (const name of ["Description","Forum opinions","Comments"]) await panel(place,name).locator("summary").click(); };
      await turn(place);
      await note(page,4).last().scrollIntoViewIfNeeded();
      await settle(page);
      const state = async () => (await panels(place)).map(([name,,open]) => [name,open]), at = async () => Math.round((await note(page,4).last().boundingBox()).y);
      assert.deepEqual(await state(),left,where);
      const before = await at();
      // The time of the content runs out behind another tab.
      await conceal(page,true); await page.clock.runFor(61_000);
      await note(page,4).first().waitFor({ state:"detached" });
      await conceal(page,false);
      await note(page,4).last().waitFor();
      await settle(page);
      assert.deepEqual(await state(),left,where+" after a return");
      if (where !== "quick") assert.ok(Math.abs(await at()-before) <= 1,where+" place "+before+" "+await at());
      await page.context().close();
      if (where === "product") {
        const { page, place } = await placed(where,{ talk:talk() }), state = async () => (await panels(place)).map(([name,,open]) => [name,open]);
        await turn(place);
        // The browser tells of a panel a moment after its press, and only then the page keeps it.
        await page.waitForFunction(() => JSON.parse(sessionStorage.getItem("catalog.panels") ?? "[]").at(-1)?.[1]["one/comments"]);
        await page.reload();
        await note(page,4).waitFor();
        assert.deepEqual(await state(),left,"after a reload");
        // A link opens the page as it comes.
        await page.goto(address("/en/products/one"));
        await panel(place,"Comments").waitFor();
        assert.deepEqual((await state()).map(row => row[1]),[true,false,false,false],"a new visit");
        await page.context().close();
      }
    }
  },
  async "the first document holds every panel, and one that a reader opens before the page starts stays open"() {
    const names = ["Description","Forum opinions","Video review","Comments"], { page:still } = await visit("/en/products/one",{ folded:true, javaScriptEnabled:false });
    assert.deepEqual((await panels(still.locator("main"))).map(row => [row[0],row[2]]),names.map((name,i) => [name,!i]),"without a script");
    await still.context().close();
    // The reader is faster than the script of the page: this panel opens while the document still arrives.
    const { page, place } = await placed("product",{ early:() => { new MutationObserver((_,watch) => {
      const panel = [...document.querySelectorAll("details:has(>summary>h2)")].find(item => item.textContent.startsWith("Forum opinions"));
      if (panel) { panel.open = true; watch.disconnect(); }
    }).observe(document,{ childList:true, subtree:true }); } });
    await settle(page);
    assert.deepEqual((await panels(place)).map(row => row[2]),[true,true,false,false],"opened early");
    await page.context().close();
  },
  async "the heading of the comments counts what can be read, and says when there is more"() {
    const talk = conversation([["Ada"],["Bo",1],["Cy"]]);
    talk.remove(uuid(1));
    for (const [rows,count] of [[talk,"· 1"],[conversation(Array.from({ length:26 },(_,i) => ["Reader "+i])),"· 25+"]]) {
      const { page, place } = await placed("product",{ talk:rows });
      await place.locator("summary",{ hasText:"Comments"+count }).waitFor();
      await page.context().close();
    }
  },
  async "the buttons of a quick view stand right under its name, in the first screen however long the list of values is"() {
    const fields = [["driver","category",null,"dynamic"],["driver-size","mm",40,null],["enclosure","category",null,"open"],["impedance","ohm",55,null],["sensitivity","dB/mW",104,null],
      ["frequency-range","Hz",null,"5-28000"],["weight","g",450,null],["device-plug","category",null,"3.5mm+xlr-4"],["headphone-plug","category",null,"dual-3.5mm"],["cable","m",3,null],
      ["wireless","category",null,"bluetooth"],["bluetooth","version",null,"5.3"],["codecs","category",null,"aac+aptx-hd+sbc"],["battery","h",30,null]].map(row => stated(...row));
    // With five other models chosen the way to the comparison joins the buttons, and a narrow window has three rows of them.
    const five = () => sessionStorage.setItem("catalog.compare",JSON.stringify(["two","three","four","five","six"]));
    // The hardest window also has several pictures and a name of two lines.
    const hard = { gallery:others, variant:{ id:"one", brand:"Studio", model:"Reference 01 Second Generation", form:"over-ear" } };
    for (const [width,height,theme,early,more] of [[1440,900,"light"],[1440,900,"dark",five],[2560,1300,"dark"],[800,600,"light",five],[390,844,"dark"],[320,568,"light"],[320,568,"dark",five],[320,568,"light",five,hard]]) {
      const talk = Object.assign(conversation([["Ada"]]),{ price:() => ({ fields, ...more }) }, more && { picture:photo });
      const { page, place } = await placed("quick",{ theme, early, viewport:{ width, height }, talk }), at = [width,height,theme,early && "five",more && "hard"].filter(Boolean).join(" ")+" ";
      await place.locator("[class*=_controls_]").waitFor();
      await settle(page);
      const look = await place.evaluate(dialog => {
        const copy = dialog.querySelector("[class*=_copy_]"), row = copy.querySelector("[class*=_controls_]"), buttons = [...row.querySelectorAll("a,button")], box = matchMedia("(min-width:761px)").matches ? copy : dialog;
        const rect = node => node.getBoundingClientRect(), whole = node => { const r = rect(node); return [r.top+3,r.bottom-3].every(y => node.contains(document.elementFromPoint(r.left+r.width/2,y))); };
        return { buttons:buttons.length, seen:buttons.filter(whole).length, top:box.scrollTop, order:[copy.querySelector("h2"),row,copy.querySelector("dl"),copy.querySelector("[class*=_quote_]")].map(node => Math.round(rect(node).top)),
          tall:buttons.filter(node => rect(node).height > 46).map(node => node.textContent), under:row.previousElementSibling.localName, lines:Math.round(rect(copy.querySelector("h2")).height/parseFloat(getComputedStyle(copy.querySelector("h2")).lineHeight)), angles:dialog.querySelectorAll("[class*=_angles_] button").length,
          rows:new Set(buttons.map(node => Math.round(rect(node).top))).size, more:box.scrollHeight-box.clientHeight };
      });
      if (capture) await page.screenshot({ path:join(capture,"card-buttons-"+at.trim().replaceAll(" ","-")+".png") });
      const count = early ? 4 : 3;
      assert.deepEqual([look.buttons,look.seen,look.top,look.under,look.tall],[count,count,0,"h2",[]],at+JSON.stringify(look));
      assert.deepEqual(look.order,look.order.toSorted((a,b) => a-b),at+"the name, the buttons, the values and the price "+look.order);
      assert.ok(look.more > 200 && (width > 800 || !early || look.rows === 3) && (!more || look.lines === 2 && look.angles > 0),at+"a case that proves too little "+JSON.stringify(look));
      await page.context().close();
    }
  },
  async "nothing of a quick view passes under its closing button"() {
    for (const width of [1440,800]) {
      const { page, place } = await placed("quick",{ viewport:{ width, height:800 } });
      const room = await place.getByRole("region",{ name:"Product information" }).evaluate(node => {
        const shut = node.closest("dialog").querySelector("button[aria-label=Close]").getBoundingClientRect(), scrolls = node.scrollHeight > node.clientHeight;
        node.scrollTop = 1e6;
        return [scrolls,Math.round(node.getBoundingClientRect().top-shut.bottom)];
      });
      assert.ok(room[0] && room[1] >= 0,width+" "+room);
      await page.context().close();
    }
  },
  async "the comments ask for nothing before the model is on the screen"() {
    const { page } = await talkPage([["Ada"]]), asked = [];
    let free;
    const held = new Promise(done => { free = done; });
    await page.route("**/api/v1/products/one*",async route => { await held; await route.fallback(); });
    page.on("request",request => { if (/comments/.test(request.url())) asked.push(request.url()); });
    await page.reload();
    await page.locator("[role=status] canvas").first().waitFor();
    await page.waitForTimeout(500);
    assert.deepEqual(asked,[]);
    free();
    await note(page,1).waitFor();
    assert.ok(asked.length);
    await page.context().close();
  },
  async "a panel that the reader opens shows its text from the start"() {
    for (const where of Object.keys(places)) for (const [width,height] of [[1280,800],[390,700]]) for (const reducedMotion of ["reduce","no-preference"]) {
      const { page, place } = await placed(where,{ viewport:{ width, height }, reducedMotion, hasTouch:width === 390 && reducedMotion === "reduce", talk:conversation(Array.from({length:9},(_,i) => ["Reader "+i])) });
      const fail = part => [where,width,reducedMotion,part].join(" ");
      await note(page,4).waitFor({ state:"attached" });
      await page.waitForTimeout(700);
      /** How far the heading stands under the top of the box it scrolls in, and whether a bar covers it. Then how far that box and the page were scrolled. */
      const at = name => panel(place,name).evaluate(node => {
        const box = boxOf(node);
        const row = node.firstElementChild.getBoundingClientRect(), top = box === document.documentElement ? 0 : box.getBoundingClientRect().top;
        const clear = [2,row.height/2,row.height-4].every(y => node.firstElementChild.contains(document.elementFromPoint(row.left+20,row.top+y)));
        return { head:Math.round(row.top-Math.max(0,top)), clear, box:Math.round(box.scrollTop), room:Math.round(box.scrollHeight-box.clientHeight-box.scrollTop), page:Math.round(scrollY) };
      });
      /** Puts the heading in the lower half of its box, and the top of a card at that height of the window. */
      const lower = (name,height) => panel(place,name).evaluate((node,height) => {
        const box = boxOf(node);
        const place = () => box === document.documentElement ? { top:0, height:innerHeight } : box.getBoundingClientRect();
        if (box !== document.documentElement && !box.closest("dialog")) scrollBy(0,place().top-height);
        box.scrollTop += node.firstElementChild.getBoundingClientRect().top-place().top-place().height*.6;
      },height);
      const press = async (name,key) => { const row = panel(place,name).locator("summary"); if (key === "tap") await row.tap(); else if (key) await row.press(key); else await row.click(); await page.waitForTimeout(800); };
      // A card and a window on a phone keep their own bar above the text.
      const first = where === "card" || where === "quick" && width === 390 ? 60 : 12, top = ({ head, clear }) => clear && head >= 0 && head <= first;
      const start = await at("Description");
      assert.equal(start.box,where === "card" ? await place.evaluate(box => box.clientHeight) : 0,fail("nothing moves at first"));
      // The comments are longer than any of the boxes, so their heading reaches the top.
      await lower("Comments",40);
      const before = await at("Comments");
      assert.ok(before.head > 20,fail("the heading stands below the top "+before.head));
      await press("Comments",width === 1280 ? undefined : reducedMotion === "reduce" ? "tap" : "Enter");
      const read = await at("Comments");
      assert.ok(top(read),fail("comments "+JSON.stringify(read)));
      if (where !== "product") {
        assert.equal(read.page,before.page,fail("the page behind stays"));
        for (const name of ["Forum opinions","Video review"]) {
          await lower(name,40);
          await press(name);
          const now = await at(name);
          assert.ok(top(now),fail(name+" "+JSON.stringify(now)));
        }
      }
      // Closed and opened again, the description starts at the top too. Closing moves nothing.
      await lower("Description",where === "card" ? -120 : 40);
      // A card rises a little under the pointer, so the pointer comes first.
      await panel(place,"Description").locator("summary").hover();
      await page.waitForTimeout(500);
      const open = await at("Description");
      await press("Description");
      assert.equal((await at("Description")).head,open.head,fail("closing"));
      if (where === "product") {
        // The whole text stands in the window, so the page stays where it is.
        await panel(place,"Description").evaluate(node => node.scrollIntoView({ block:"center" }));
        const still = await at("Description");
        await press("Description");
        assert.deepEqual([await at("Description").then(now => now.head),await panel(place,"Description").evaluate(node => node.getBoundingClientRect().bottom <= innerHeight)],[still.head,true],fail("a text that fits"));
      } else {
        // The top of the card stands above the window now. The heading goes to the top of what is seen.
        await press("Description");
        const again = await at("Description");
        assert.ok(top(again),fail("description "+JSON.stringify(again)));
        assert.equal(again.page,open.page,fail("the page behind stays still"));
      }
      // The way there is seen in steps, or not at all with less motion. A move of the reader ends it.
      await panel(place,"Comments").evaluate(node => { node.firstElementChild.click(); });
      await page.waitForTimeout(500);
      await lower("Comments",40);
      const way = await panel(place,"Comments").evaluate(async (node,stop) => {
        const seen = [], from = performance.now();
        node.firstElementChild.click();
        while (performance.now()-from < 800) {
          await new Promise(requestAnimationFrame);
          seen.push(Math.round(node.firstElementChild.getBoundingClientRect().top));
          if (stop && seen.length === 5) dispatchEvent(new WheelEvent("wheel"));
        }
        return seen;
      },reducedMotion === "no-preference" && width === 390);
      // A press that gives the heading no keyboard of its own, as in some browsers, gets it from the page.
      assert.ok(await panel(place,"Comments").locator("summary").evaluate(node => node === document.activeElement),fail("the heading holds the keyboard"));
      const steps = new Set(way).size;
      if (where === "card" && width === 1280 && reducedMotion === "no-preference") {
        // A panel that leaves the page on its way ends the move. Its card stands still.
        await press("Comments");
        await lower("Comments",40);
        const still = await panel(place,"Comments").evaluate(async node => {
          const box = node.closest("[id^=story-]"), frames = async count => { while (count--) await new Promise(requestAnimationFrame); };
          node.firstElementChild.click();
          await frames(6);
          const mark = document.createComment("");
          node.replaceWith(mark);
          await frames(2);
          const from = box.scrollTop;
          await frames(30);
          const to = box.scrollTop;
          mark.replaceWith(node);
          return [from,to];
        });
        assert.ok(still[0] > 0 && still[0] === still[1],fail("the card moves without its panel "+still));
      }
      if (reducedMotion === "reduce") assert.ok(steps <= 2,fail("at once "+[...new Set(way)]));
      else if (width === 390) assert.ok(way.at(-1) === way[8] && way.at(-1) > 60,fail("the reader ends it "+[...new Set(way)]));
      else assert.ok(steps > 5,fail("in steps "+[...new Set(way)]));
      await page.context().close();
    }
  },
  async "a video plays in its place, asks for nothing before the press and stops with its panel, its card and its window"() {
    for (const where of Object.keys(places)) {
      const { page, place } = await placed(where,{ talk:Object.assign(conversation(),{ pair:where === "card" }) }), video = panel(place,"Video review"), row = video.locator("summary"), player = video.locator("iframe"), asked = [], loaded = Promise.withResolvers();
      await page.context().route("https://www.youtube-nocookie.com/**",async route => { asked.push(route.request().url()); await loaded.promise; return route.fulfill({ contentType:"text/html", body:"<p>player</p>" }); });
      const way = page.url(), open = video.getByRole("button",{ name:"Open video review" });
      await row.click();
      await settle(page);
      assert.ok(await video.getByText("Opening the player connects your browser to YouTube.").isVisible(),where+" says where the browser connects");
      assert.deepEqual([asked,await video.getByRole("link").count()],[[],1],where+" waits for the press");
      await open.press("Enter");
      await player.waitFor();
      // The wait stands inside the button, so the player keeps its place when it is ready.
      const stands = () => player.evaluate(node => Math.round(node.getBoundingClientRect().top-node.closest("details").getBoundingClientRect().top));
      await video.locator("button[aria-busy]").waitFor();
      const early = await stands();
      loaded.resolve();
      await video.locator("button[aria-busy]").waitFor({ state:"detached" });
      assert.equal(await stands(),early,where+" player moves");
      // The whole player stands in sight.
      await page.waitForTimeout(600);
      const seen = await player.evaluate(node => {
        const { top, bottom } = node.getBoundingClientRect();
        const box = boxOf(node);
        const edge = box === document.documentElement ? { top:0, bottom:innerHeight } : box.getBoundingClientRect();
        return [top >= Math.max(0,edge.top)-1,bottom <= Math.min(innerHeight,edge.bottom)+1,[top,bottom,edge.top,edge.bottom].map(Math.round).join(" ")];
      });
      assert.deepEqual(seen.slice(0,2),[true,true],where+" player in sight "+seen[2]);
      const gap = await player.evaluate(node => { const button = node.parentElement.querySelector("button").getBoundingClientRect(); return [button.top-node.parentElement.querySelectorAll("p")[1].getBoundingClientRect().bottom,node.getBoundingClientRect().top-button.bottom]; });
      assert.ok(gap.every(room => room >= 8),where+" room around the button "+gap);
      await settle(page);
      assert.deepEqual([asked,page.url()],[["https://www.youtube-nocookie.com/embed/abcdefghijk"],way],where+" plays in its place");
      // YouTube refuses a player under 200 by 200 pixels, and none may stand out of its box.
      for (const width of [320,390,600,761,921,1181,1440]) {
        await page.setViewportSize({ width, height:800 });
        await settle(page);
        const size = await player.evaluate(node => { const { width, height, left, right } = node.getBoundingClientRect(), box = node.closest("section").parentElement.getBoundingClientRect(); return [width >= 200,height >= 200,left >= box.left-1 && right <= box.right+1,Math.round(width)+"x"+Math.round(height)]; });
        assert.deepEqual(size.slice(0,3),[true,true,true],where+" at "+width+" "+size[3]);
      }
      // A scrollbar that takes room of its own makes a narrow card narrower still.
      const slim = await video.evaluate(node => { node.parentElement.style.width = "190px"; const { width } = node.querySelector("iframe").getBoundingClientRect(); node.parentElement.style.width = ""; return width; });
      assert.ok(slim >= 200,where+" beside a scrollbar "+slim);
      if (capture) await page.screenshot({ path:join(capture,"video-"+where+".png") });
      await video.getByRole("button",{ name:"Close player" }).click();
      assert.equal(await player.count(),0,where+" closes");
      await open.click();
      await player.waitFor();
      await row.click();
      await player.waitFor({ state:"detached" });
      await row.click();
      assert.equal(await open.getAttribute("aria-expanded"),"false",where+" stays closed in a panel that opens again");
      await open.click();
      await player.waitFor();
      if (where === "card") {
        // The pointer over the filter button only makes its window, so the player goes on. It closes when the window shows.
        const filters = page.getByRole("button",{ name:"Filters", exact:true });
        await filters.hover();
        await page.locator("dialog:not([open]) form").waitFor({ state:"attached" });
        await settle(page);
        assert.equal(await player.count(),1,"a window that is only made stops nothing");
        await filters.click();
        await player.waitFor({ state:"detached" });
        await page.keyboard.press("Escape");
        await page.locator("dialog[open]").waitFor({ state:"detached" });
        await open.click();
        await player.waitFor();
        // A player behind a window could not be stopped, so it closes when the window opens. The window has its own.
        await page.getByRole("button",{ name:"Quick view Monitor 02" }).click();
        const dialog = page.getByRole("dialog"), other = panel(dialog,"Video review");
        await other.locator("summary").click();
        await other.getByRole("button",{ name:"Open video review" }).waitFor();
        assert.equal(await page.locator("iframe").count(),0,"nothing plays behind the window");
        await other.getByRole("button",{ name:"Open video review" }).click();
        await other.locator("iframe").waitFor();
        assert.equal(await page.locator("iframe").count(),1);
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state:"detached" });
        assert.equal(await page.locator("iframe").count(),0,"the window took its player along");
        await open.click();
        await player.waitFor();
        // Two cards stand open, and one player runs.
        await more(page,"More Studio Monitor 02").click();
        await panel(opened(page,"two"),"Video review").getByRole("button",{ name:"Open video review" }).click();
        await opened(page,"two").locator("iframe").waitFor();
        assert.equal(await player.count(),0,"one player at a time");
        await open.click();
        await player.waitFor();
        assert.equal(await page.locator("iframe").count(),1);
        await page.getByRole("button",{ name:"Close Studio Reference 01", exact:true }).click();
        await page.locator("iframe").waitFor({ state:"detached" });
      }
      await page.context().close();
    }
  },
  async "on a phone an open card takes the whole row and leaves its front and its neighbour in place"() {
    for (const width of [320,390,600]) for (const [id,name,beside] of [["one","Reference 01","two"],["two","Monitor 02","one"]]) {
      const at = name+" at "+width, { page } = await visit("/en/catalog",{ viewport:{width,height:844}, hasTouch:false, talk:conversation() }), open = more(page,"More Studio "+name);
      const card = page.locator("#card-"+id), inside = opened(page,id), seen = () => page.locator("#card-"+beside).evaluate(li => li.checkVisibility({checkVisibilityCSS:true}));
      await open.waitFor();
      // A press scrolls its button into view first. The places are read after that.
      await open.scrollIntoViewIfNeeded();
      const before = await sizes(page), from = await page.evaluate(() => scrollY);
      // The left edge and the width of what the front shows: the picture, the name and the bookmark.
      const front = () => card.evaluate(li => [...li.querySelectorAll("[class*=_photo_],[class*=_title_],[class*=_facts_],[class*=_save_]")].map(el => { const {x,width} = el.getBoundingClientRect(); return [x,width].map(Math.round); }));
      const parts = await front(), wide = async () => { const [box,row] = await Promise.all([card.locator("article"),page.locator("ul:has(> #card-one)")].map(place => place.boundingBox())); return Math.round(box.x) === Math.round(row.x) && Math.round(box.width) === Math.round(row.width); };
      assert.ok(parts.length >= 4,at+" front "+parts.length);
      await open.click();
      await inside.waitFor();
      await settle(page);
      assert.deepEqual([await wide(),await seen(),await page.evaluate(() => scrollY)],[true,false,from],at+" opens over its neighbour");
      assert.deepEqual([await front(),await sizes(page)],[parts,before],at+" moves nothing");
      // The ring under a pointer goes around the whole card.
      await card.locator("article").hover();
      assert.deepEqual(await card.evaluate(li => { const css = getComputedStyle(li.lastElementChild), box = li.getBoundingClientRect(), tile = li.firstElementChild.getBoundingClientRect();
        return [box.left+parseFloat(css.left)-tile.left,tile.right-box.right+parseFloat(css.right)].map(Math.round); }),[-1,-1],at+" ring");
      // A field in use keeps the card open at its front. The front takes one column, so the neighbour shows again until the story returns.
      await inside.getByRole("textbox").first().focus();
      for (const [top,state] of [[0,[false,true]],[9999,[true,false]]]) {
        await inside.evaluate((box,top) => { box.scrollTop = top; },top);
        await settle(page);
        assert.deepEqual([await wide(),await seen()],state,at+" scrolled to "+top);
      }
      await page.getByRole("button",{ name:"Close Studio "+name, exact:true }).click();
      await inside.waitFor({ state:"detached" });
      assert.deepEqual([await seen(),await front(),await sizes(page)],[true,parts,before],at+" closes");
      await page.context().close();
    }
  },
  async "card keeps every outer size and holds the whole story in order"() {
    for (const [width,height] of [[1280,800],[768,1024],[390,844],[320,568]]) {
      const { page } = await visit("/en/catalog",{ viewport:{width,height}, talk:conversation(chain) });
      await more(page).waitFor();
      const before = await sizes(page);
      assert.equal(await misses(more(page)),"","press area at "+width);
      // The tallest front decides the height. No card keeps empty room above its buttons on top of that.
      const spare = await page.locator("li[id^=card-] article").evaluateAll(cards => cards.map(card =>
        card.lastElementChild.getBoundingClientRect().top - Math.max(...[...card.querySelectorAll("[id^=story-] > :not(:last-child) :is(small,p),[class*=_facts_]")].map(el => {
          // The line of facts keeps a place of its own, however little it says.
          const { top, bottom } = el.getBoundingClientRect();
          return el.matches("[class*=_facts_]") ? top+parseFloat(getComputedStyle(el).minHeight) : bottom;
        }))));
      assert.ok(Math.min(...spare) <= 20,"room above the buttons at "+width+" "+spare);
      const inside = await openCard(page);
      assert.deepEqual(await sizes(page),before,"outer size at "+width);
      assert.ok(before.wide <= 0);
      // On a phone the open card lies over the one beside it, so its text gets the whole row.
      const row = await inside.evaluate(el => { const wide = node => Math.round(node.getBoundingClientRect().width);
        return [wide(el.closest("article")) === wide(el.closest("ul")),el.closest("li").nextElementSibling.checkVisibility({checkVisibilityCSS:true})]; });
      assert.deepEqual(row,width <= 600 ? [true,false] : [false,true],"open card at "+width);
      const read = await inside.evaluate((el,body) => {
        const top = node => node.getBoundingClientRect().top;
        const find = value => [...el.querySelectorAll("p,h2,h3")].find(node => node.textContent.includes(value));
        return { start:top(el.lastElementChild), order:[el.querySelector("[data-artwork]"),el.querySelector("dl"),find(body),find("Forum opinions"),find("Video review"),find("Comments")].map(top),
          room:el.scrollHeight-el.clientHeight, wide:el.scrollWidth-el.clientWidth, focus:el.lastElementChild === document.activeElement,
          frames:document.querySelectorAll("iframe").length, box:el.getBoundingClientRect().toJSON(), card:el.parentElement.getBoundingClientRect().toJSON() };
      },describe);
      assert.deepEqual(read.order,read.order.toSorted((a,b) => a-b),"content order");
      assert.ok(Math.abs(read.start-read.box.top) <= 1,"the story opens at its first line "+read.start);
      assert.equal(new Set(read.order).size,6);
      assert.ok(read.room > 300 && read.wide <= 0,"inner scroll at "+width+" "+JSON.stringify(read));
      assert.ok(read.focus && read.frames === 0);
      assert.ok(read.box.top >= read.card.top-1 && read.box.bottom <= read.card.bottom-40,"the buttons stay visible");
      assert.equal(await first(page).locator("article").first().evaluate(card => [...card.children].filter(el => el.checkVisibility({checkVisibilityCSS:true})).length),2,"the inside and the buttons");
      if (capture) await page.screenshot({path:join(capture,"card-"+width+".png")});
      const box = await inside.boundingBox();
      await note(page,1).scrollIntoViewIfNeeded();
      await press(note(page,1),"Reply");
      const field = note(page,1).getByLabel("Reply",{exact:true});
      const area = await field.boundingBox();
      assert.ok(area.width >= 0.6*box.width && area.x >= box.x && area.x+area.width <= box.x+box.width,"reply field at "+width);
      await page.keyboard.type("1/2 inch");
      assert.equal(await field.inputValue(),"1/2 inch","the search shortcut stays out of a text field");
      for (let n = 1; n < 6; n++) { await press(note(page,n),"Show replies"); await note(page,n+1).waitFor(); }
      const line = await note(page,6).evaluate(el => [el.getBoundingClientRect().width,el.closest("[id^=story-]").clientWidth,el.closest("[id^=story-]").scrollWidth]);
      assert.ok(line[0] >= 0.6*line[1] && line[2] <= line[1],"the deepest reply in a card at "+width+" "+line);
      if (capture) await page.screenshot({path:join(capture,"card-"+width+"-reply.png")});
      assert.deepEqual(await sizes(page),before);
      await page.context().close();
    }
  },
  async "opinions show counts by topic and every document once"() {
    for (const [path,lines,label] of [["/en/products/one",["Comfort with glasses · 1 positive, 1 negative · community","Bass · 1 negative · community"],"Forum opinions"],
      ["/tr/products/one",["Konfor gözlükle · 1 olumlu, 1 olumsuz · topluluk","Bas · 1 olumsuz · topluluk"],"Forum yorumları"]]) {
      const { page } = await visit(path);
      const part = page.locator("section[aria-label='"+label+"']");
      await part.waitFor();
      assert.deepEqual((await part.locator("li").allTextContents()).map(line => line.replace(/\s+/g," ").trim()),lines);
      assert.deepEqual(await part.locator("a").evaluateAll(links => links.map(link => link.href)),["threads/12","reviews/34","threads/56"].map(name => "https://example.org/"+name));
      assert.equal(await part.getByText("Light clamp, dull low end.").count(),1);
      // Every opinion ends with its source, the day it was written if the record knows it, and the day of the last check. Only the word of a professional is announced.
      const day = path.startsWith("/tr") ? "Son kontrol: 20 Ara 2026" : "Last checked: 20 Dec 2026", expert = path.startsWith("/tr") ? "Uzman incelemesi · " : "Expert review · ",
        written = path.startsWith("/tr") ? "Yazıldı: 18 Ara 2019 · " : "Written: 18 Dec 2019 · ";
      assert.deepEqual(await part.locator("p").allInnerTexts(),["Light clamp, dull low end.\nFixture Test · "+written+day,expert+"Fixture Test · "+day,"Fixture Test · "+day],"the line of an opinion");
      assert.equal(await page.getByText(/^(Catalog ID|Katalog kodu)/).count(),0,"no internal number");
      if (capture) await part.screenshot({path:join(capture,"opinions-"+path.slice(1,3)+".png")});
      await page.context().close();
    }
    // An earlier server sends the links alone.
    const { page } = await visit("/en/products/one",{ talk:Object.assign(conversation(),{ early:true }) });
    const part = page.locator("section[aria-label='Forum opinions']");
    await part.waitFor();
    assert.deepEqual(await part.locator("a").evaluateAll(links => links.map(link => link.href)),["threads/12","reviews/34"].map(name => "https://example.org/"+name));
    assert.equal(await part.locator("li").count(),0);
    await page.context().close();
  },
  async "a record that knows only its day shows no hour and keeps its day in every zone"() {
    const day = "2026-12-20T00:00:00+00:00";
    for (const [timezoneId,hour] of [["Europe/Istanbul","20 Dec 2026, 04:01 GMT+3"],["America/New_York","19 Dec 2026, 20:01 GMT-5"]]) {
      const talk = Object.assign(conversation(["Ada"].map(name => [name])),{ price:context => {
        const { lowestOffer, ...rest } = priced(context);
        const group = { variantId:"one", revision:"r1", category:"community", topic:"bass", setting:"unspecified", positive:1, mixed:0, negative:0 };
        return { ...rest, lowestOffer:{ ...lowestOffer, observedAt:day }, reviews:[], opinions:[{ ...group, references:[{ ...voice("threads/12"), observedAt:day }] }] };
      } });
      const { page } = await visit("/en/products/one",{ timezoneId, talk });
      const comment = page.locator("section[aria-label='Product comments'] article time").first(), offer = page.getByText("Lowest delivered total").locator("time");
      await comment.waitFor();
      const told = place => place.evaluate(node => [node.textContent,node.title]);
      const opinion = page.locator("section[aria-label='Forum opinions'] time");
      assert.equal(await opinion.count(),2);
      assert.deepEqual([await told(offer),await told(opinion.first()),await told(opinion.last()),(await told(comment))[0]],
        [["20 Dec 2026",day],["18 Dec 2019","2019-12-18"],["20 Dec 2026",day],hour],timezoneId);
      await page.context().close();
    }
  },
  async "an empty list of measures speaks only where no description stands"() {
    for (const [path,line] of [["/en/products/one","No verified specifications available."],["/tr/products/one","Doğrulanmış teknik veri bulunmuyor."]]) for (const told of [true,false]) {
      const { page } = await visit(path,{ talk:Object.assign(conversation(),{ price:() => ({ fields:[], ...!told && { editorial:undefined } }) }) });
      await page.locator("section[aria-label='Forum opinions'],section[aria-label='Forum yorumları']").waitFor();
      assert.equal(await page.getByText(line).count(),told ? 0 : 1,[path,told].join(" "));
      await page.context().close();
    }
  },
  async "the picture of a model stays beside a long description on a wide screen"() {
    for (const [width,stays] of [[1280,true],[390,false]]) {
      const { page } = await visit("/en/products/one",{ viewport:{ width, height:800 }, talk:Object.assign(conversation(),{ picture:photo, words:(describe+" ").repeat(60) }) });
      const picture = page.locator("article > [class*=pictures]");
      await picture.waitFor();
      const [room,top] = await picture.evaluate(async node => {
        const text = node.parentElement, room = text.offsetHeight-node.offsetHeight;
        scrollTo({ top:text.getBoundingClientRect().top+scrollY+room/2, behavior:"instant" });
        await new Promise(requestAnimationFrame);
        return [room,node.getBoundingClientRect().top];
      });
      assert.ok(room > 400,"the description is longer than the picture, "+width);
      if (stays) assert.equal(top,24,"beside the text"); else assert.ok(top < -100,"scrolls away on a phone, "+top);
      await page.context().close();
    }
  },
  async "a page that answers in another tab stops waiting"() {
    const { page } = await visit("/en/products/one?sourceCurrency=EUR",{ clock:true });
    const ask = page.getByRole("button",{ name:"View offers", exact:true }), waits = page.locator("[data-loading]");
    await ask.waitFor();
    await freeze(page);
    const [tab] = await Promise.all([page.context().waitForEvent("page"),ask.click({ modifiers:["Control"] })]);
    await tab.close();
    await waits.waitFor();
    assert.ok(await ask.isVisible());
    await page.clock.fastForward(9000);
    assert.equal(await waits.count(),1);
    await page.clock.fastForward(1100);
    await waits.waitFor({ state:"detached" });
    await page.context().close();
  },
  async "the keyboard frame of a name keeps clear of the words around it"() {
    for (const width of [1280,390]) {
      const { page } = await visit("/en/catalog",{ viewport:{ width, height:900 }, talk:Object.assign(conversation(),{ shelf:() => [item("one","Reference 01",{ listPrice:lists[0] })] }) });
      const name = first(page).locator("a:has(h2)");
      await name.waitFor();
      await name.focus();
      const [style,above,below,within] = await name.evaluate(link => {
        const css = getComputedStyle(link), edge = parseFloat(css.outlineOffset)+parseFloat(css.outlineWidth), box = link.getBoundingClientRect(), lines = node => { const words = document.createRange(); words.selectNodeContents(node); return words.getBoundingClientRect(); };
        const own = lines(link), price = lines(link.closest("article").querySelector("[class*=listed]"));
        return [css.outlineStyle,own.top-(box.top-edge),price.top-(box.bottom+edge),box.bottom+edge-parseFloat(css.outlineWidth)-own.bottom];
      });
      assert.equal(style,"solid");
      assert.ok(above > 2 && below >= 0 && within > 1,[width,above,below,within].join(" "));
      await page.context().close();
    }
  },
  async "a card that closes over a comment gives the keyboard back to its button"() {
    const { page } = await visit("/en/catalog",{ talk:conversation([["Reader One"]]) });
    await more(page).click();
    const words = note(page,1);
    await words.waitFor();
    await words.focus();
    assert.equal(await words.evaluate(el => el === document.activeElement),true);
    await page.keyboard.press("Escape");
    await opened(page).waitFor({ state:"detached" });
    assert.ok(await more(page).evaluate(el => el === document.activeElement));
    await page.context().close();
  },
  async "a card reached from a link keeps the keyboard when the page has loaded"() {
    const { page } = await visit("/en"); let release;
    const held = new Promise(done => { release = done; });
    // The page is ready long before its last file, so the browser goes to the linked place after the page has.
    await page.route("**/*.ttf",async route => { await held; await route.fallback(); });
    await page.goto(address("/en/catalog")+"#card-one",{ waitUntil:"commit" });
    await page.waitForFunction(() => document.activeElement?.closest("li"));
    const state = () => page.evaluate(() => [document.readyState,document.activeElement.id]);
    assert.deepEqual(await state(),["interactive","card-one"]);
    release();
    await page.waitForFunction(() => document.readyState === "complete");
    await settle(page);
    assert.deepEqual(await state(),["complete","card-one"]);
    await page.keyboard.press("Tab");
    assert.ok(await first(page).evaluate(card => document.activeElement === card.querySelector("a[href],button")),"the keyboard goes on into the card");
  },
  async "a wheel over a card reached from a link draws no frame"() {
    const { page } = await visit("/en/catalog",{ viewport:{ width:1280, height:700 }, hasTouch:false });
    await page.evaluate(() => { location.hash = "card-one"; });
    await page.reload();
    await page.waitForFunction(() => document.activeElement?.closest("#card-one"));
    const point = await middle(first(page));
    await page.mouse.move(point.x,point.y);
    await settle(page);
    await page.mouse.wheel(0,200);
    await opened(page).waitFor();
    await settle(page);
    // The keyboard is still at the place of the link, and Escape works from there.
    await page.keyboard.press("Escape");
    await opened(page).waitFor({ state:"detached" });
    await page.mouse.wheel(0,200);
    await opened(page).waitFor();
    await settle(page);
    await page.mouse.wheel(0,-600);
    await opened(page).waitFor({ state:"detached" });
    assert.deepEqual(await first(page).evaluate(card => [document.activeElement.localName,document.activeElement.ariaLabel,...[card,...card.querySelectorAll("*")].filter(el => getComputedStyle(el).outlineStyle !== "none").map(el => el.localName)]),["li","Studio Reference 01"]);
    await page.context().close();
  },
  async "the picture of a product page fills its column and stays whole in the window"() {
    for (const gallery of [undefined,others]) for (const [width,height] of [[1366,768],[1440,900],[1536,730],[1920,1080],[2560,1440],[1280,600],[390,844]]) {
      const { page } = await visit("/en/products/one",{ viewport:{ width, height }, talk:Object.assign(conversation(),{ picture:photo, price:() => ({ gallery }) }) });
      const picture = page.locator("article > [class*=pictures]"), at = [width,height,gallery ? "three pictures" : "one picture"].join(" ");
      await picture.locator("[data-artwork=ready]").waitFor();
      assert.equal(await picture.getByRole("button").count(),gallery ? 5 : 0,at);
      // Only the sample carries this line above the product.
      await page.getByRole("note").filter({hasText:"Sample product"}).evaluate(line => line.remove());
      const [share,wide,tall,...ends] = await picture.evaluate(node => { const [frame,all,name] = [node.querySelector("[data-artwork]"),node,node.parentElement.querySelector("h1")].map(el => el.getBoundingClientRect()); return [frame.width/name.width,frame.width,frame.height,frame.bottom,all.bottom]; });
      // The buttons of the angles must be in the window too. The line of a single picture may follow with the first scroll.
      const left = height-ends[gallery ? 1 : 0];
      assert.ok(width < 761 ? share === 1 : Math.abs(share-0.46) < 0.005,at+" share "+share);
      if (width < 761) assert.equal(tall,170,"a phone keeps its size");
      else if (gallery && height < 700) assert.equal(tall,256,"a short window keeps the least height");
      // Either the picture has its full shape, or it goes down as far as the window lets it.
      else assert.ok(left >= 8 && (Math.abs(wide/tall-1.08) < 0.01 || left < (gallery ? 48 : 32)),[at,wide,tall,left].join(" "));
      await page.context().close();
    }
  },
  async "a photo never hides the keyboard outline"() {
    for (const theme of ["light","dark"]) {
      const talk = conversation();
      Object.assign(talk,{ photo, version:2 });
      const { page } = await visit("/en/catalog",{ talk, theme });
      await first(page).locator("figcaption").waitFor();
      await page.keyboard.press("Tab");
      const strip = (...at) => pixels(page,...at), near = focusColour(theme);
      const preview = page.getByRole("button",{name:"Quick view Reference 01"});
      await preview.scrollIntoViewIfNeeded();
      await preview.focus();
      const box = await preview.boundingBox(), middle = Math.round(box.x+box.width/2)-20;
      for (const edge of [box.y,box.y+box.height-6]) {
        const rows = await strip(middle,Math.round(edge),40,6);
        assert.equal(rows.filter(row => row.every(near)).length,2,"both lines of the outline at "+edge+" in "+theme);
      }
      const save = first(page).getByRole("button",{name:/Save to collection$/});
      await save.focus();
      await settle(page);
      const at = await save.boundingBox(), column = (await strip(Math.round(at.x+at.width/2),Math.round(at.y+at.height),1,10)).map(row => row[0]);
      const light = ([r,g,b]) => [r,g,b].map(v => v/255).map(v => v <= 0.04045 ? v/12.92 : ((v+0.055)/1.055)**2.4).reduce((sum,v,i) => sum+v*[0.2126,0.7152,0.0722][i],0);
      const contrast = (a,b) => { const [high,low] = [light(a),light(b)].sort((x,y) => y-x); return (high+0.05)/(low+0.05); };
      const ring = column.findIndex(near), end = column.findLastIndex(near);
      assert.ok(ring > 0 && end < 9,"outline below the save button "+JSON.stringify(column));
      assert.ok(contrast(column[ring],column[ring-1]) >= 3 && contrast(column[end],column[end+1]) >= 3,"contrast in "+theme+" "+JSON.stringify(column));
      await page.context().close();
    }
  },
  async "a wheel scrolls the inside of a card without a button and then the page"() {
    const { page, talk } = await visit("/en/catalog",{ viewport:{width:1280,height:520}, hasTouch:false, talk:conversation(chain) });
    const products = [];
    page.on("request",request => { if (request.url().includes("/api/v1/products/one")) products.push(request.url()); });
    await more(page).waitFor();
    const top = () => page.evaluate(() => scrollY), depth = () => page.locator("#story-one").evaluate(el => el.scrollTop);
    const { x, y } = await first(page).boundingBox();
    // The pointer rests above the cards. They glide under it and must not catch the wheel.
    await page.mouse.move(x+60,Math.max(80,y-20));
    for (const goal of [120,240]) {
      await page.mouse.wheel(0,120);
      await page.waitForTimeout(700);
      assert.equal(await top(),goal,"the page keeps moving over a resting pointer");
    }
    assert.ok(await page.evaluate(([x,y]) => !!document.elementFromPoint(x,y)?.closest("#story-one"),[x+60,Math.max(80,y-20)]),"the card is under the pointer");
    assert.equal(await depth(),0);
    assert.deepEqual([products.length,talk.calls.length],[0,0],"nothing is read before the first scroll");
    const point = await middle(first(page));
    await page.mouse.move(point.x,point.y);
    await settle(page);
    await page.mouse.wheel(0,200);
    const inside = opened(page);
    await inside.getByText(describe).waitFor();
    await settle(page);
    assert.equal(await depth(),200);
    assert.equal(await top(),240,"the page waits while the card moves");
    assert.equal(await page.evaluate(() => document.activeElement.localName),"body","a wheel leaves the keyboard alone");
    await page.mouse.wheel(0,150);
    await settle(page);
    assert.equal(await depth(),350);
    // The name of the story sticks to the top. Its button needs no room above it, however the focus arrives.
    await page.mouse.wheel(0,150);
    await settle(page);
    assert.equal(await depth(),500);
    await inside.getByRole("button",{name:"Open wide Studio Reference 01"}).focus();
    await settle(page);
    assert.equal(await depth(),500,"a focused button of the sticky name leaves the card in place");
    // A wheel opens the next card. The reader and the keyboard stay in this one.
    const next = await middle(page.locator("li[id=card-two]"));
    await page.mouse.move(next.x,next.y);
    await settle(page);
    await page.mouse.wheel(0,120);
    await opened(page,"two").waitFor();
    assert.deepEqual([await depth(),await page.evaluate(() => document.activeElement.ariaLabel)],[500,"Open wide Studio Reference 01"],"the first card stays as it is");
    await inside.evaluate(el => el.scrollTo(0,el.scrollHeight));
    await settle(page);
    const end = await middle(first(page));
    await page.mouse.move(end.x,end.y);
    await follow(page,() => page.mouse.wheel(0,40));
    // A control in use would keep the story.
    await inside.evaluate(el => { document.activeElement.blur(); el.scrollTo(0,0); });
    await inside.waitFor({state:"detached"});
    assert.equal(await page.locator("#story-one section").count(),0,"the front stands alone again");
  },
  async "a card that arrives under a pointer lets the page move on"() {
    const { page } = await visit("/en/catalog",{ viewport:{width:1280,height:520}, hasTouch:false });
    await more(page).scrollIntoViewIfNeeded();
    await settle(page);
    // The pointer moves over the buttons. The next card then glides under it.
    const box = await more(page).boundingBox();
    await page.mouse.move(box.x+20,box.y+10);
    await page.mouse.move(box.x+box.width+10,box.y+box.height/2);
    for (let i = 0; i < 4; i++) {
      const held = await page.evaluate(() => scrollY);
      await page.mouse.wheel(0,60);
      await page.waitForTimeout(500);
      assert.equal(await page.evaluate(() => scrollY),held+60,"step "+i);
    }
    const at = [box.x+box.width+10,box.y+box.height/2];
    assert.ok(await page.evaluate(([x,y]) => !!document.elementFromPoint(x,y)?.closest("[id^=story-]"),at),"the next card is under the pointer");
    assert.equal(await page.locator("[id^=story-][data-open]").count(),0);
  },
  async "a finger scrolls the page over a closed card and past the end of an open one"() {
    const { page } = await visit("/en/catalog",{ viewport:{width:390,height:600}, isMobile:true, talk:conversation(chain) });
    await more(page).waitFor();
    const top = () => page.evaluate(() => scrollY);
    await first(page).scrollIntoViewIfNeeded();
    const start = await top();
    await swipe(page,await middle(first(page)),90);
    const moved = await top();
    assert.ok(moved > start+40,"page scroll over a closed card");
    const inside = await openCard(page);
    const held = await top();
    await swipe(page,await middle(inside),120);
    assert.ok(await inside.evaluate(el => el.scrollTop) > 40);
    assert.equal(await top(),held);
    // Read to the end with the finger. The next swipe must then belong to the page.
    await inside.evaluate(el => el.scrollTo(0,el.scrollHeight-el.clientHeight-60));
    await settle(page);
    const point = await middle(inside);
    await swipe(page,point,120);
    const end = await inside.evaluate(el => [el.scrollTop,el.scrollHeight-el.clientHeight]);
    assert.ok(end[1]-end[0] <= 1,"end of the story "+end);
    await follow(page,() => swipe(page,point,90));
  },
  async "keyboard opens, scrolls, closes and widens a card"() {
    const { page } = await visit("/en/catalog",{ talk:conversation(chain) });
    const button = more(page);
    await button.focus();
    await page.keyboard.press("Enter");
    const inside = opened(page);
    await inside.getByText(describe).waitFor();
    await settle(page);
    const before = await inside.evaluate(el => el.scrollTop);
    await page.keyboard.press("PageDown");
    await settle(page);
    assert.ok(await inside.evaluate(el => el.scrollTop) > before + 50,"the keyboard scrolls the story");
    await page.keyboard.press("Escape");
    assert.equal(await inside.count(),0);
    assert.ok(await button.evaluate(el => el === document.activeElement && el.getAttribute("aria-expanded") === "false"));
    await button.click();
    await inside.waitFor();
    await inside.getByText(describe).waitFor();
    await inside.getByRole("button",{name:"Open wide Studio Reference 01"}).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText(describe).waitFor();
    await dialog.locator("section[aria-label='Product comments'] article").first().waitFor();
    assert.equal(await page.locator("#comment-" + uuid(1)).count(),1,"the conversation is drawn once");
    await page.keyboard.press("Escape");
    assert.equal(await dialog.count(),0);
    assert.ok(await button.evaluate(el => el === document.activeElement));
    await button.click();
    await inside.waitFor();
    await page.getByRole("button",{name:"List",exact:true}).click();
    await page.getByRole("button",{name:"Grid",exact:true}).click();
    assert.equal(await inside.count(),0,"a layout change closes the card");
  },
  async "the keyboard sees the open card and goes on into its story"() {
    for (const [width,theme] of [[1280,"light"],[390,"dark"],[320,"light"]]) {
      const talk = conversation(chain);
      Object.assign(talk,{ photo, version:2, sources });
      const { page } = await visit("/en/catalog",{ viewport:{width,height:800}, theme, talk });
      // The edge of a circle is softened, so its outer line may stand a little off the ink.
      const near = focusColour(theme,20), inside = opened(page), button = more(page), story = inside.getByRole("region",{name:"Studio Reference 01",exact:true});
      // The story starts at a fraction of a pixel, so one pixel of difference is the same place.
      const top = () => inside.evaluate(el => el.scrollTop), same = async depth => Math.abs(await top()-depth) <= 1;
      // Count the two lines of an outline at the middle of one side, the one place where a round button is as flat as a square one. The strip reaches six pixels to both sides of the edge.
      const lines = async (box,side) => {
        const upright = side === "left" || side === "right", edge = Math.round(side === "left" ? box.x : side === "right" ? box.x+box.width : side === "top" ? box.y : box.y+box.height);
        const along = Math.round(upright ? box.y+box.height/2-.5 : box.x+box.width/2-.5);
        const rows = await (upright ? pixels(page,edge-6,along,12,1) : pixels(page,along,edge-6,1,12));
        return (upright ? rows[0].map((_,i) => rows.map(row => row[i])) : rows).filter(line => line.every(near)).length;
      };
      const whole = async (place,name) => {
        const box = await place.boundingBox();
        for (const side of ["top","right","bottom","left"]) assert.equal(await lines(box,side),2,side+" line of "+name+" at "+width);
      };
      await button.focus();
      await page.keyboard.press("Enter");
      await inside.getByText(describe).waitFor();
      // The whole card stands on the screen, so every side can be read.
      await first(page).evaluate(el => el.scrollIntoView({block:"center"}));
      await settle(page);
      await whole(inside,"the card outline");
      assert.ok(await story.evaluate(el => el === document.activeElement),"the keyboard waits at the named story");
      const box = await inside.boundingBox();
      assert.ok(await page.evaluate(([x,y]) => !!document.elementFromPoint(x,y)?.closest("[id^=story-]"),[box.x+box.width/2,box.y+box.height/2]),"a pointer reaches the story through the outline");
      const depth = await top();
      assert.ok(depth > 50);
      await page.keyboard.press("Tab");
      const wide = inside.getByRole("button",{name:"Open wide Studio Reference 01"});
      assert.ok(await wide.evaluate(el => el === document.activeElement),"the story is the next stop at "+width);
      await settle(page);
      assert.ok(await same(depth),"the card stays at its story at "+width+", "+await top()+" for "+depth);
      await whole(wide,"the wide button outline");
      // Backwards the keyboard reaches the bookmark on the front, with no stop on the box. Forwards the story starts at its top again.
      await page.keyboard.press("Shift+Tab");
      await settle(page);
      assert.ok(await first(page).getByRole("button",{name:/Save to collection$/}).evaluate(el => el === document.activeElement),"the bookmark comes before the story at "+width);
      assert.equal(await inside.evaluate(el => el.scrollTop),0,"the front shows its bookmark");
      await page.keyboard.press("Tab");
      await settle(page);
      assert.ok(await wide.evaluate(el => el === document.activeElement));
      assert.ok(await same(depth),"the story starts at its top again at "+width+", "+await top()+" for "+depth);
      // A link that lies under the sticky name comes out below it.
      const link = story.getByRole("link").first(), name = story.locator(":scope > div").first();
      await link.evaluate(el => { const box = el.closest("[id^=story-]"); box.scrollTop += el.getBoundingClientRect().top-box.getBoundingClientRect().top-10; });
      await settle(page);
      const edge = async place => (await place.boundingBox());
      assert.ok((await edge(link)).y < (await edge(name)).y+(await edge(name)).height,"the link starts under the name");
      await link.focus();
      await settle(page);
      assert.ok((await edge(link)).y >= (await edge(name)).y+(await edge(name)).height,"a focused link stands below the name at "+width);
      // From the end of the story back to that link: the browser centres it, and the card still shows the story alone.
      await story.getByRole("link").last().focus();
      await inside.evaluate(el => { el.scrollTop = el.scrollHeight; });
      await settle(page);
      assert.ok((await edge(link)).y < (await edge(name)).y,"the link lies above the card before the keyboard returns to it");
      await link.focus();
      await settle(page);
      assert.ok(await top() >= depth-1,"no part of the front shows above the story at "+width+", "+await top()+" for "+depth);
      assert.ok((await edge(link)).y >= (await edge(name)).y+(await edge(name)).height,"the link still stands below the name at "+width);
      // From the story straight to the last link of the front: the front shows whole, not its lower part over the story.
      const maker = inside.locator(":scope > :not([role=region]) a").last();
      assert.equal(await maker.textContent(),"Reference");
      await maker.focus();
      await settle(page);
      assert.equal(await top(),0,"the front shows whole at "+width);
      await wide.focus();
      await settle(page);
      assert.ok(await same(depth),"and the story starts at its top after it at "+width);
      // A narrow card shows the whole name in the same strip.
      assert.ok(await name.locator("strong").evaluate(el => el.scrollHeight <= el.clientHeight+1),"no part of the name is cut at "+width);
      assert.ok((await edge(name)).height <= 46,"the strip keeps its height at "+width);
      await page.keyboard.press("Escape");
      await page.keyboard.press("Enter");
      await inside.getByText(describe).waitFor();
      await settle(page);
      // One page up shows the picture. The outline stays whole over it.
      await page.keyboard.press("PageUp");
      await settle(page);
      assert.ok(await inside.evaluate(el => el.scrollTop > 0 && el.scrollTop < el.clientHeight/2),"part of the front shows at "+width);
      await whole(inside,"the card outline over the front");
      assert.equal(await lines(await story.boundingBox(),"top"),0,"the story draws no second outline at "+width);
      // Back at the front with nothing in use, the card closes and the button holds the keyboard.
      await page.keyboard.press("Home");
      await inside.waitFor({state:"detached"});
      assert.ok(await button.evaluate(el => el === document.activeElement));
      await page.context().close();
    }
  },
  async "open cards keep their places side by side until each is closed by itself"() {
    for (const width of [1280,390]) {
      // On a phone an open card covers the one beside it, so the second card is one of another row.
      const [id,name] = width > 600 ? ["two","Monitor 02"] : ["three","İz 03"];
      const { page, talk } = await visit("/en/catalog",{ viewport:{ width, height:900 }, talk:conversation(chain), clock:true, reducedMotion:"no-preference" });
      await more(page).waitFor();
      const before = await sizes(page), inside = opened(page), other = opened(page,id), depth = box => box.evaluate(el => Math.round(el.scrollTop)), both = async () => [await inside.count(),await other.count()];
      await openCard(page);
      await settle(page);
      await settle(page);
      await page.keyboard.press("PageDown");
      await settle(page);
      await settle(page);
      const read = await depth(inside);
      assert.ok(read > await inside.evaluate(el => el.clientHeight)+50,"the reader is inside the story");
      await more(page,"More Studio "+name).click();
      await settle(page);
      await settle(page);
      assert.deepEqual([...await both(),await depth(inside)],[1,1,read],"a second card at "+width);
      assert.ok(await other.evaluate(el => el.lastElementChild === document.activeElement),"the second card takes the keyboard");
      assert.deepEqual(await sizes(page),before,"no card changes its size at "+width);
      // The quick view of a third model comes and goes above them.
      await page.getByRole("button",{ name:"Quick view Studio 05" }).click();
      await page.getByRole("dialog").getByRole("heading",{ name:"Studio 05" }).waitFor();
      await page.keyboard.press("Escape");
      assert.deepEqual([...await both(),await depth(inside)],[1,1,read],"after a quick view at "+width);
      // So does an outage. The cards come back open, and none of them takes the keyboard or moves the page.
      talk.unlisted = true;
      await outlast(page,"Catalog unavailable.");
      talk.unlisted = false;
      await refresh(page);
      await other.waitFor();
      await page.waitForFunction(read => Math.abs(document.getElementById("story-one").scrollTop-read) <= 1,read);
      assert.deepEqual([await depth(other) === await other.evaluate(el => el.clientHeight),await page.evaluate(() => document.activeElement.localName)],[true,"body"],"after an outage at "+width);
      // Pressing the layout that is on closes nothing.
      await page.getByRole("button",{ name:"Grid", exact:true }).click();
      assert.deepEqual([...await both(),await depth(inside)],[1,1,read],"the same layout at "+width);
      await page.getByRole("button",{ name:"Close Studio "+name, exact:true }).press("Escape");
      await other.waitFor({ state:"detached" });
      assert.deepEqual(await both(),[1,0],"one closes, the other stays at "+width);
      await more(page,"More Studio "+name).click();
      await page.getByRole("button",{ name:"List", exact:true }).click();
      await page.getByRole("button",{ name:"Grid", exact:true }).click();
      assert.deepEqual([...await both(),await page.locator("#story-one").evaluate(el => el.scrollTop)],[0,0,0],"another layout closes them all");
      await page.context().close();
    }
  },
  async "a card closes after its story has moved back to the front"() {
    for (const reducedMotion of ["no-preference","reduce"]) for (const way of ["button","Escape"]) {
      const { page } = await visit("/en/catalog",{ talk:conversation(chain), reducedMotion }), inside = opened(page);
      await openCard(page);
      await settle(page);
      await settle(page);
      await page.evaluate(() => {
        const box = document.getElementById("story-one"), seen = window.__way = [];
        box.scrollTop = box.clientHeight+300;
        (function look() { seen.push([Math.round(box.scrollTop),"open" in box.dataset]); if ("open" in box.dataset) requestAnimationFrame(look); })();
      });
      if (way === "button") await page.getByRole("button",{ name:"Close Studio Reference 01", exact:true }).click(); else await page.keyboard.press("Escape");
      await inside.waitFor({ state:"detached" });
      await page.waitForFunction(() => !window.__way.at(-1)[1]);
      const seen = await page.evaluate(() => window.__way), [[from]] = seen, steps = [...new Set(seen.map(([at]) => at))].filter(at => at > 0 && at < from), at = [reducedMotion,way,JSON.stringify(steps)].join(" ");
      assert.deepEqual(seen.at(-1),[0,false],at);
      assert.ok(reducedMotion === "reduce" ? !steps.length : steps.length > 1 && steps.every((step,i) => !i || step < steps[i-1]),at);
      assert.ok(await more(page).evaluate(el => el === document.activeElement),at);
      await page.context().close();
    }
  },
  async "a card that comes back to its place lets go at the first touch"() {
    const { page, talk } = await visit("/en/catalog",{ talk:conversation(chain), clock:true, reducedMotion:"no-preference", hasTouch:false });
    const inside = await openCard(page), at = async () => Math.round(await inside.evaluate(el => el.scrollTop-el.clientHeight));
    let free;
    // The cards leave with the list and come back with it, but the story of the open one is still on its way.
    const away = async () => {
      talk.wait = new Promise(done => { free = done; });
      talk.unlisted = true;
      await outlast(page,"Catalog unavailable.");
      talk.unlisted = false;
      await refresh(page);
      await inside.waitFor();
      await settle(page);
      assert.ok(await at() <= 1,"the card waits at its story");
    };
    const settled = () => page.waitForFunction(() => { const el = document.getElementById("story-one"); return Math.abs(el.scrollTop-el.clientHeight-300) <= 1; });
    await settle(page);
    await settle(page);
    await inside.evaluate(el => { el.scrollTop = el.clientHeight+300; });
    await settle(page);
    // The page leaves once more before the story is back. The place is still known.
    await away();
    await away();
    free();
    await settled();
    // A wheel says that the reader goes on from here.
    await away();
    const point = await middle(first(page));
    await page.mouse.move(point.x,point.y);
    await page.mouse.wheel(0,40);
    await settle(page);
    free();
    await inside.getByText(describe).waitFor();
    await settle(page);
    assert.ok(await at() <= 1,"the story grows under the reader and stays");
    await inside.evaluate(el => { el.scrollTop = el.clientHeight+300; });
    await settle(page);
    // The card closes although its story arrives while it moves back.
    await away();
    await page.getByRole("button",{ name:"Close Studio Reference 01", exact:true }).click();
    free();
    await inside.waitFor({ state:"detached" });
  },
  async "a window that opens while a comment is on its way reads nothing as a guest"() {
    const { page, talk } = await visit("/en/catalog",{ talk:conversation([["Ada"]]) }), inside = await openCard(page), dialog = page.getByRole("dialog"), warning = "It may be saved. Check the list before trying again.";
    let answer;
    Object.assign(talk,{ lost:true, hold:new Promise(done => { answer = done; }) });
    await inside.getByLabel("Comment",{ exact:true }).fill("On its way");
    await Promise.all([page.waitForRequest(request => request.method() === "POST"),inside.getByRole("button",{ name:"Post comment" }).click()]);
    // The window over the card shows the same model in the name of the same login when the answer to the card is lost.
    await page.getByRole("button",{ name:"Quick view Monitor 02" }).click();
    await dialog.getByRole("button",{ name:"Previous model" }).click();
    await dialog.getByRole("heading",{ name:"Reference 01" }).waitFor();
    await dialog.getByRole("heading",{ name:"Comments" }).waitFor();
    const before = talk.calls.length, reads = () => talk.calls.slice(before).filter(call => call.method === "GET");
    answer();
    await inside.getByText(warning).waitFor();
    await dialog.getByText(warning).waitFor();
    assert.equal(await dialog.getByLabel("Comment",{ exact:true }).inputValue(),"On its way");
    // One read of the card and one of the window: the warning asks the reader to check the list, so both follow at once.
    for (let i = 0; i < 40 && reads().length < 2; i++) await page.waitForTimeout(100);
    assert.deepEqual(reads().map(call => call.member),[true,true]);
  },
  async "two open cards in one row of a narrow window show one after the other"() {
    const { page } = await visit("/en/catalog",{ talk:conversation(chain) });
    await openCard(page);
    await more(page,"More Studio Monitor 02").click();
    await opened(page,"two").waitFor();
    await page.setViewportSize({ width:390, height:800 });
    const seen = () => Promise.all(["one","two"].map(id => page.locator("#card-"+id).evaluate(li => li.checkVisibility({ checkVisibilityCSS:true }))));
    assert.deepEqual(await seen(),[true,false]);
    await page.getByRole("button",{ name:"Close Studio Reference 01", exact:true }).click();
    assert.deepEqual([await seen(),await opened(page,"two").count()],[[false,true],1]);
    await page.getByRole("button",{ name:"Close Studio Monitor 02", exact:true }).click();
    assert.deepEqual(await seen(),[true,true]);
  },
  async "a model that is open in its card and in the quick view keeps one draft"() {
    const { page, talk } = await visit("/en/catalog",{ talk:Object.assign(conversation([["Ada"],["Bo"]]),{ myName:null }) }), dialog = page.getByRole("dialog");
    const inside = await openCard(page), field = (place,name = "Comment") => place.getByLabel(name,{ exact:true });
    await field(inside).fill("Begun in the card");
    await field(inside,"Display name").fill("Ada");
    // The pager reaches the model of the open card from its neighbour.
    await page.getByRole("button",{ name:"Quick view Monitor 02" }).click();
    await dialog.getByRole("button",{ name:"Previous model" }).click();
    await field(dialog).waitFor();
    assert.deepEqual([await field(dialog).inputValue(),await field(dialog,"Display name").inputValue()],["Begun in the card","Ada"]);
    await field(dialog).fill("Finished in the quick view");
    await field(dialog,"Display name").fill("Eda");
    // The keyboard goes to the comment in the window, not to the same one in the card under it.
    const talked = dialog.locator("#comment-"+uuid(1));
    await press(talked,"Reply");
    await talked.getByRole("button",{ name:"Cancel" }).click();
    assert.ok(await talked.evaluate(el => el === document.activeElement),"the keyboard stays in the window");
    await page.keyboard.press("Escape");
    assert.equal(await dialog.count(),0);
    assert.deepEqual([await field(inside).inputValue(),await field(inside,"Display name").inputValue()],["Finished in the quick view","Eda"],"the card shows the newer words");
    await page.getByRole("button",{ name:"Quick view Monitor 02" }).click();
    await dialog.getByRole("button",{ name:"Previous model" }).click();
    await dialog.getByRole("button",{ name:"Post comment" }).click();
    await dialog.getByText("Finished in the quick view").waitFor();
    assert.equal(await field(dialog).inputValue(),"");
    await page.keyboard.press("Escape");
    assert.equal(await field(inside).inputValue(),"","words that were sent leave the card too");
    // The card would read its list by itself only after fifteen seconds.
    await inside.locator("#comment-"+uuid(3)).waitFor({ timeout:5000 });
    // The window closes while a comment is on its way. The words stay in the card, with the warning beside them.
    // No list comes after it, so only the news between the two views can bring the warning.
    talk.hold = new Promise(() => {});
    await page.getByRole("button",{ name:"Quick view Monitor 02" }).click();
    await dialog.getByRole("button",{ name:"Previous model" }).click();
    await field(dialog).fill("On its way");
    await Promise.all([page.waitForRequest(request => request.method() === "POST"),dialog.getByRole("button",{ name:"Post comment" }).click()]);
    talk.down = true;
    await page.keyboard.press("Escape");
    await inside.getByText("It may be saved. Check the list before trying again.").waitFor({ timeout:5000 });
    assert.equal(await field(inside).inputValue(),"On its way");
  },
  async "a card closed deep in its story leaves the page still and opens at the story again"() {
    const { page } = await visit("/en/catalog",{ viewport:{width:1280,height:520}, talk:conversation(chain) });
    const inside = opened(page), button = more(page), shut = page.getByRole("button",{name:"Close Studio Reference 01",exact:true});
    const place = () => page.evaluate(() => [scrollY,Math.round(document.querySelector("#card-one [aria-controls]").getBoundingClientRect().top)]);
    await button.focus();
    for (const leave of [() => page.keyboard.press("Escape"),() => shut.click()]) {
      await page.keyboard.press("Enter");
      await inside.getByText(describe).waitFor();
      await settle(page);
      assert.ok(await inside.getByRole("region",{name:"Studio Reference 01",exact:true}).evaluate(el => el === document.activeElement),"the keyboard waits at the story");
      assert.ok(await first(page).evaluate(el => el.getBoundingClientRect().top < 0),"the top of the card is above the screen");
      const start = await inside.evaluate(el => el.scrollTop);
      for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowDown");
      await settle(page);
      assert.ok(await inside.evaluate(el => el.scrollTop) > start + 50);
      const before = await place();
      await leave();
      await inside.waitFor({state:"detached"});
      await settle(page);
      assert.deepEqual(await place(),before,"the page and the button stay where they were");
      assert.equal(await page.locator("#story-one").evaluate(el => el.scrollTop),0);
      await button.focus();
    }
  },
  async "the first line of a comment being written stays below the sticky name"() {
    for (const width of [1280,390,320]) {
      // Enough comments follow the field for it to pass under the name.
      const { page } = await visit("/en/catalog",{ viewport:{width,height:800}, talk:conversation(Array.from({length:9},(_,i) => ["Reader "+i])) });
      const inside = await openCard(page);
      const field = inside.locator("section[aria-label='Product comments'] textarea").first();
      const name = inside.getByRole("region",{name:"Studio Reference 01",exact:true}).locator(":scope > div").first();
      const strip = async () => { const box = await name.boundingBox(); return box.y+box.height; };
      // Where the first written line starts, inside the border and the padding of the field.
      const line = () => field.evaluate(el => { const style = getComputedStyle(el); return el.getBoundingClientRect().top+parseFloat(style.borderTopWidth)+parseFloat(style.paddingTop); });
      // A reader scrolls on while writing, until the first line lies under the name.
      const hide = () => field.evaluate(el => { const box = el.closest("[id^=story-]"); box.scrollTop += el.getBoundingClientRect().top-box.getBoundingClientRect().top-8; });
      await field.click();
      await page.keyboard.type("first words");
      for (const [key,move] of [["a letter",() => page.keyboard.type("x")],["an arrow key",() => page.keyboard.press("ArrowLeft")]]) {
        await hide();
        await settle(page);
        assert.ok(await line() < await strip(),"the line starts under the name at "+width);
        await move();
        await settle(page);
        assert.ok(await line() >= await strip()-1,key+" brings the line out below the name at "+width+": "+await line()+" for "+await strip());
      }
      await page.context().close();
    }
  },
  async "the light around a box under the pointer is turned by the screen, and the page paints nothing for it"() {
    const { page } = await visit("/en/catalog",{ reducedMotion:"no-preference", hasTouch:false }), { browser } = site;
    const looks = box => box.evaluate(box => [...box.children].filter(part => part.localName === "i").map(part => {
      const css = getComputedStyle(part), light = getComputedStyle(part,"::before"), own = part.getBoundingClientRect(), side = parseFloat(light.width);
      return { seen:css.visibility === "visible" && Number(light.opacity) > 0, angle:light.rotate, whole:side >= Math.hypot(own.width,own.height) && parseFloat(light.height) >= side-1 };
    }));
    for (const [where,path,box] of [["grid","/en/catalog","li[id^=card-]"],["list","/en/catalog","li[id^=card-]"],["home","/en","[class*=_paths_] a"]]) {
      if (where === "list") await page.getByRole("button",{ name:"List", exact:true }).click();
      else { await page.goto(address(path)); await settled(page); }
      const one = page.locator(box).first();
      await one.scrollIntoViewIfNeeded();
      await page.mouse.move(2,2);
      await page.waitForTimeout(500);
      assert.deepEqual((await looks(one)).map(part => part.seen),[false,false],where+" at rest");
      const { x, y, height } = await one.boundingBox();
      // The middle of the box keeps its colour, and the words beside the box keep the drawing of their letters.
      const words = where === "grid" && await page.locator(box).nth(1).locator("[class*=_facts_]").boundingBox();
      const still = () => Promise.all([{ x:x+5, y:y+height*.7, width:8, height:20 }, ...words ? [{ ...words, x:words.x+10, width:words.width-20 }] : []]
        .map(async clip => (await page.screenshot({ clip })).toString("base64")));
      const resting = await still();
      await browser.startTracing(page,{ categories:["blink.user_timing","devtools.timeline","blink.animations"] });
      await page.mouse.move(x+30,y+8);
      // The card has risen and its picture has grown. From here on only the light moves.
      await page.waitForTimeout(900);
      const before = await looks(one);
      await page.evaluate(() => performance.mark("only the light"));
      await page.waitForTimeout(1000);
      await page.evaluate(() => performance.mark("end of the light"));
      const after = await looks(one), { traceEvents } = JSON.parse((await browser.stopTracing()).toString());
      assert.deepEqual([...before,...after].map(part => part.seen && part.whole),[true,true,true,true],where+" "+JSON.stringify([before,after]));
      assert.ok(before.every((part,i) => part.angle !== after[i].angle),where+" the light goes on "+JSON.stringify([before,after]));
      const mark = name => traceEvents.find(event => event.name === name), from = mark("only the light"), to = mark("end of the light").ts;
      const work = name => traceEvents.filter(event => event.pid === from.pid && event.name === name && event.ts > from.ts && event.ts < to).length;
      // A light painted by the page would come up in every frame, about sixty times.
      assert.ok(work("Paint") < 12,where+" "+work("Paint")+" paints in a second");
      if (where === "grid") {
        // An open window takes the light away. It comes back to the card that is still under the pointer.
        await one.getByRole("button",{ name:/^Quick view / }).focus();
        await page.keyboard.press("Enter");
        await page.locator("dialog[open]").waitFor();
        assert.deepEqual((await looks(one)).map(part => part.seen),[false,false],"under an open window");
        await page.keyboard.press("Escape");
        await page.locator("dialog[open]").waitFor({ state:"detached" });
        await page.waitForTimeout(500);
        assert.deepEqual((await looks(one)).map(part => part.seen),[true,true],"after the window");
      }
      if (where !== "list") for (const quarter of [0,1,2,3]) {
        await page.evaluate(at => { for (const turn of document.getAnimations()) if (turn.animationName?.includes("run")) { turn.pause(); turn.currentTime = at; } },quarter*900);
        assert.ok((await still()).every((part,i) => part === resting[i]),where+" the light stays outside at "+quarter);
      }
    }
    await page.context().close();
  },
  async "the light covers a tall row and a card over two columns, and stands still with less motion"() {
    for (const [width,layout] of [[390,"Grid"],[320,"List"]]) {
      const { page } = await visit("/en/catalog",{ viewport:{ width, height:900 }, hasTouch:false }), card = page.locator("#card-one");
      // A row that long facts have stretched is taller than wide.
      if (layout === "List") { await page.getByRole("button",{ name:"List", exact:true }).click(); await card.locator("article").evaluate(tile => { tile.style.minHeight = "520px"; }); }
      else await card.getByRole("button",{ name:/^More / }).click();
      await page.waitForTimeout(400);
      await card.locator("article").hover({ position:{ x:6, y:6 } });
      const look = () => card.evaluate(card => { const tile = card.querySelector("article").getBoundingClientRect();
        return [...card.children].filter(part => part.localName === "i").map(part => {
          const frame = part.getBoundingClientRect(), light = getComputedStyle(part,"::before"), across = Math.hypot(frame.width,frame.height);
          return [getComputedStyle(part).visibility,frame.left <= tile.left && frame.right >= tile.right && frame.top <= tile.top && frame.bottom >= tile.bottom,
            parseFloat(light.width) >= across && parseFloat(light.height) >= across,light.rotate];
        }); });
      const expected = Array(2).fill(["visible",true,true,"none"]);
      assert.deepEqual(await look(),expected,layout+" "+width);
      await page.waitForTimeout(300);
      assert.deepEqual(await look(),expected,layout+" "+width+" later");
      await page.context().close();
    }
  },
  async "Escape on the button under an open card closes it"() {
    const { page } = await visit("/en/catalog",{ talk:conversation(chain) });
    const inside = await openCard(page);
    const close = page.getByRole("button",{name:"Close Studio Reference 01",exact:true});
    await close.focus();
    await page.keyboard.press("Escape");
    await inside.waitFor({state:"detached"});
    assert.ok(await more(page).evaluate(el => el === document.activeElement),"the button keeps the keyboard");
  },
  async "in a short wide window the name of the story stays on the screen"() {
    const { page } = await visit("/en/catalog",{ viewport:{width:844,height:390}, talk:conversation(chain) });
    const inside = opened(page), wide = inside.getByRole("button",{name:"Open wide Studio Reference 01"});
    await more(page).focus();
    await page.keyboard.press("Enter");
    await inside.getByText(describe).waitFor();
    await settle(page);
    // To the front and forward again. The card is taller than the window, so the page has to follow.
    await page.keyboard.press("Shift+Tab");
    await settle(page);
    assert.equal(await inside.evaluate(el => el.scrollTop),0,"the front shows whole");
    await page.keyboard.press("Tab");
    await settle(page);
    assert.ok(await wide.evaluate(el => el === document.activeElement));
    assert.ok(await wide.evaluate(el => { const box = el.getBoundingClientRect();
      return box.top >= 0 && box.bottom <= innerHeight && el.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)); }),
      "the focused button lies on the screen: "+JSON.stringify(await wide.boundingBox()));
  },
  async "a card names its comments in the size of its other headings"() {
    for (const width of [1280,320]) {
      const { page } = await visit("/en/catalog",{ viewport:{width,height:800}, talk:conversation(chain) });
      const inside = await openCard(page);
      const size = name => inside.getByRole("heading",{name,exact:true}).evaluate(el => {
        const style = getComputedStyle(el), range = document.createRange();
        range.selectNodeContents(el);
        return { font:style.fontSize, lines:range.getClientRects().length };
      });
      const [comments,opinions] = [await size("Comments"),await size("Forum opinions")];
      assert.deepEqual(comments,{ font:"17px", lines:1 },width+" "+JSON.stringify(comments));
      assert.equal(opinions.font,"17px");
      await page.context().close();
    }
  },
  async "a small quick view ends its picture at the credit and shows the name above the pager"() {
    for (const [width,height] of [[568,320],[667,375],[390,844]]) {
      const talk = conversation(chain);
      Object.assign(talk,{ photo, picture:photo, version:2 });
      const { page } = await visit("/en/catalog",{ talk, viewport:{width,height} });
      await page.getByRole("button",{name:"Quick view Reference 01"}).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByText(describe).waitFor();
      await dialog.locator("figcaption").first().waitFor();
      await settle(page);
      const about = dialog.getByRole("region",{name:"Product information"});
      // The picture side ends where its last line ends. No empty band follows the credit.
      const band = await about.evaluate(el => { const stage = el.previousElementSibling;
        return stage.getBoundingClientRect().bottom-stage.lastElementChild.getBoundingClientRect().bottom; });
      const name = await dialog.getByRole("heading",{name:"Reference 01",exact:true}).boundingBox();
      const pager = await dialog.getByRole("button",{name:"Next model"}).evaluate(el => el.parentElement.getBoundingClientRect().top);
      const picture = await dialog.locator("[data-artwork]").first().evaluate(el => el.getBoundingClientRect().height);
      const where = width+"x"+height+" "+JSON.stringify({band,name,pager,picture});
      assert.ok(Math.abs(band) <= 1,where);
      // A phone held sideways leaves a line of room between the name and the pager.
      assert.ok(name.y >= 0 && name.y+name.height <= pager-(height < 420 ? 16 : 0),where);
      // An upright phone keeps the larger picture.
      if (height > 420) assert.ok(picture > height*.33,where);
      // Sideways, the frame is low. The picture still takes most of it.
      else assert.ok(await dialog.locator("[data-artwork] img").first().evaluate(el => {
        const style = getComputedStyle(el), box = el.getBoundingClientRect().height;
        return (box-parseFloat(style.paddingTop)-parseFloat(style.paddingBottom))/box;
      }) >= .7,where);
      await page.context().close();
    }
  },
  async "a quick view that cannot load fills its window and keeps the pager across it"() {
    for (const [width,height] of [[1440,900],[390,844]]) {
      const talk = conversation(chain);
      Object.assign(talk,{ version:2, gone:true });
      const { page } = await visit("/en/catalog",{ talk, viewport:{width,height} });
      await page.getByRole("button",{name:"Quick view Reference 01"}).click();
      const dialog = page.getByRole("dialog"), alert = dialog.getByRole("alert");
      await alert.getByText("Product unavailable.").waitFor();
      await settle(page);
      const view = await dialog.getByRole("region",{name:"Quick view"}).boundingBox(), box = await alert.boundingBox();
      const [prev,next] = [await dialog.getByRole("button",{name:"Previous model"}).boundingBox(),await dialog.getByRole("button",{name:"Next model"}).boundingBox()];
      const pager = await dialog.getByRole("button",{name:"Next model"}).evaluate(el => { const { y, height } = el.parentElement.getBoundingClientRect(); return { y, height }; });
      const where = width+"x"+height+" "+JSON.stringify({box,view,pager,prev,next,line:await alert.evaluate(el => getComputedStyle(el).borderBottomWidth)});
      // The message block takes the whole window, or all of it above a pager that has its own row. Its words sit in the middle.
      const filled = box.height+(pager.y >= box.y+box.height-1 ? pager.height : 0);
      assert.ok(Math.abs(box.y-view.y) <= 1 && Math.abs(filled-view.height) <= 1 && Math.abs(box.width-view.width) <= 1,where);
      // No line crosses the window.
      assert.ok(where.includes('"line":"0px"'),where);
      // The words and the way to ask again stand together in the middle.
      const pair = await alert.evaluate(el => {
        const range = document.createRange();
        range.selectNodeContents(el.firstChild);
        const words = range.getBoundingClientRect(), again = el.querySelector("button").getBoundingClientRect(), all = el.getBoundingClientRect();
        return { apart:again.top-words.bottom, off:(words.top+again.bottom)/2-(all.top+all.bottom)/2, wide:again.width };
      });
      assert.ok(pair.apart >= 0 && pair.apart <= 24 && Math.abs(pair.off) <= 2 && pair.wide >= 44,where+" "+JSON.stringify(pair));
      // The pager spans the window, on a phone too.
      assert.ok(prev.x-view.x < 20 && view.x+view.width-(next.x+next.width) < 20,where);
      await page.context().close();
    }
  },
  async "asking again in a card brings the product back in place"() {
    const talk = conversation(chain);
    talk.gone = true;
    const { page } = await visit("/en/catalog",{ talk });
    await more(page).click();
    const inside = opened(page), again = inside.getByRole("button",{name:"Retry",exact:true});
    await inside.getByText("Product unavailable.").waitFor();
    assert.ok((await again.boundingBox()).width >= 44,"a finger finds the button");
    const here = page.url();
    // While the new answer is on its way, the card waits. The old failure does not stay on show.
    let release;
    talk.gone = false;
    talk.wait = new Promise(done => { release = done; });
    await again.click();
    await inside.getByText("Product unavailable.").waitFor({ state:"detached", timeout:3000 });
    release();
    await inside.getByText(describe).waitFor();
    assert.equal(page.url(),here,"the reader stays on the catalog");
    assert.equal(await again.count(),0);
    assert.ok(await inside.getByRole("region",{name:"Studio Reference 01",exact:true}).evaluate(el => el === document.activeElement),"the story holds the keyboard");
  },
  async "a description in five labelled parts shows five blocks and any other text stays whole"() {
    const [, en, tr] = /x-parts: \{ en: \[([^\]]+)\], tr: \[([^\]]+)\] \}/.exec(await readFile(new URL("../../../contracts/public-api.yaml",import.meta.url),"utf8"));
    const words = ["A closed studio model.","Opinions split: some find it sharp.","Light on the head.","Studio work.","Maker data: 80 ohms."];
    const blocks = inside => inside.locator("p:has(> strong:first-child)").evaluateAll(list => list.map(el => el.innerText));
    let inside;
    // Each language splits at its own names.
    for (const [lang,names,source,button] of [["en",en,"Our summary. Technical data:","More"],["tr",tr,"Özetimiz. Teknik veri:","Devamı"]]) {
      const listed = names.split(", "), talk = conversation(chain);
      talk.words = listed.map((name,i) => name+": "+words[i]).join(" ");
      const { page } = await visit("/"+lang+"/catalog",{ talk });
      await more(page,button+" Studio Reference 01").click();
      inside = opened(page);
      await inside.getByText(words[0]).waitFor();
      assert.deepEqual(await blocks(inside),listed.map((name,i) => name+"\n"+words[i]),lang);
      assert.equal(await inside.getByText(talk.words).count(),0,"the line of five parts is not shown whole as well");
      assert.equal(await inside.locator("p:has(> strong:first-child)").last().evaluate(el => el.nextElementSibling.innerText),source+" Fixture Test","the source follows the blocks");
    }
    // Two parts that say the same share one block, in the place of the first.
    const listed = en.split(", "), again = conversation(chain);
    again.words = listed.map((name,i) => name+": "+words[i === 3 ? 1 : i]).join(" ");
    const shared = await visit("/en/catalog",{ talk:again });
    await more(shared.page).click();
    inside = opened(shared.page);
    await inside.getByText(words[0]).waitFor();
    assert.deepEqual(await blocks(inside),[[0],[1,3],[2],[4]].map(at => at.map(i => listed[i]).join(" · ")+"\n"+words[at[0]]),"one block for the same words");
    const plain = await visit("/en/catalog",{ talk:conversation(chain) });
    inside = await openCard(plain.page);
    assert.deepEqual(await blocks(inside),[]);
    assert.ok((await inside.getByText(describe).innerText()).startsWith(describe+"\nOur summary. Technical data: Fixture Test"));
  },
  async "a card of a product that left the catalog offers no second try"() {
    const talk = conversation(chain);
    talk.missing = true;
    const { page } = await visit("/en/catalog",{ talk });
    await more(page).click();
    const inside = opened(page);
    await inside.getByText("This product is not in the catalog.").waitFor();
    assert.equal(await inside.getByRole("button",{name:"Retry",exact:true}).count(),0,"asking again cannot bring it back");
    assert.equal(await inside.getByText("Product unavailable.").count(),0);
  },
  async "a press in a field leaves a card that shows both faces where it is"() {
    // Without the product the story is short, so the field can show while the front still does.
    const talk = conversation([]);
    talk.gone = true;
    const { page } = await visit("/en/catalog",{ talk });
    const inside = opened(page), field = inside.locator("section[aria-label='Product comments'] textarea").first();
    // The keyboard was used last, so the field would show its ring for a press as well.
    await more(page).focus();
    await page.keyboard.press("Enter");
    await field.waitFor();
    await settle(page);
    // As far down as the field needs, and never so far that the front is gone.
    const [half,whole] = await field.evaluate(el => {
      const box = el.closest("[id^=story-]"), down = el.getBoundingClientRect().top-box.getBoundingClientRect().top+box.scrollTop;
      box.scrollTop = Math.min(box.clientHeight-24,down-box.clientHeight+90);
      return [box.scrollTop,box.clientHeight];
    });
    await settle(page);
    assert.ok(half > 0 && half < whole-1 && await inside.evaluate(el => el.scrollTop) === half,"both faces show: "+half+" of "+whole);
    const card = await inside.boundingBox(), box = await field.boundingBox();
    assert.ok(box.y >= card.y && box.y+12 < card.y+card.height,"the field shows in the card: "+JSON.stringify([card,box]));
    await page.mouse.move(box.x+box.width/2,box.y+8);
    await page.mouse.down();
    await settle(page);
    assert.equal(await inside.evaluate(el => el.scrollTop),half,"the card stays under the pointer");
    await page.mouse.up();
    assert.ok(await field.evaluate(el => el === document.activeElement));
  },
  async "the window coming back leaves the reading place"() {
    const talk = conversation(chain);
    Object.assign(talk,{ version:2, sources });
    const { page } = await visit("/en/catalog",{ talk });
    const inside = opened(page), mark = first(page).getByRole("button",{name:/Save to collection$/});
    await more(page).focus();
    await page.keyboard.press("Enter");
    await inside.getByText(describe).waitFor();
    await settle(page);
    await page.keyboard.press("Shift+Tab");
    await settle(page);
    assert.ok(await mark.evaluate(el => el === document.activeElement));
    // The reader wheels into the story, leaves the window and returns. The browser then tells the bookmark again that it holds the focus.
    const deep = await inside.evaluate(el => { el.scrollTop = el.clientHeight+40; return el.scrollTop; });
    await settle(page);
    await mark.evaluate(el => { for (const [type,bubbles] of [["blur",false],["focusout",true],["focus",false],["focusin",true]]) el.dispatchEvent(new FocusEvent(type,{bubbles})); });
    await settle(page);
    assert.equal(await inside.evaluate(el => el.scrollTop),deep,"the story stays where it was read");
    // The keyboard leaves the card and later reaches the same stop again. That is a new arrival, and the front shows whole.
    const last = inside.locator(":scope > :not([role=region]) a").last();
    await last.focus();
    await settle(page);
    assert.equal(await inside.evaluate(el => el.scrollTop),0);
    await page.locator("a[href]").first().focus();
    await inside.evaluate(el => { el.scrollTop = el.clientHeight+40; });
    await settle(page);
    assert.ok(await inside.evaluate(el => !el.contains(document.activeElement) && el.scrollTop > el.clientHeight),"the keyboard is outside and the card shows the story");
    await last.focus();
    await settle(page);
    assert.equal(await inside.evaluate(el => el.scrollTop),0,"the front shows whole when the keyboard returns to it");
  },
  async "a bookmark rests while the collection is read and asks nobody to sign in meanwhile"() {
    const talk = conversation();
    let answer;
    talk.me = new Promise(done => { answer = done; });
    const { page } = await visit("/en/catalog",{ talk });
    const save = first(page).getByRole("button",{name:/Save to collection$/});
    await save.waitFor();
    await page.waitForTimeout(600);
    assert.deepEqual([await save.getAttribute("aria-busy"),await save.getAttribute("aria-pressed"),await save.isEnabled()],[null,"false",true]);
    assert.equal(await page.getByRole("button",{name:/Sign in to save$/}).count(),0);
    answer();
    await page.locator("header").getByRole("link",{name:"Account",exact:true}).waitFor();
    assert.deepEqual([await save.count(),await save.getAttribute("aria-busy"),await save.isEnabled()],[1,null,true]);
    await page.context().close();
  },
  async "in a list the bookmark follows the compare box"() {
    for (const width of [1280,768,390,320]) {
      const { page } = await visit("/en/catalog",{ viewport:{width,height:800} });
      await more(page).waitFor();
      await page.getByRole("button",{name:"List",exact:true}).click();
      const box = page.getByRole("checkbox",{name:"Compare Reference 01",exact:true});
      const mark = page.locator("#card-one button[aria-pressed]:enabled");
      await mark.waitFor();
      await box.focus();
      await page.keyboard.press("Tab");
      assert.ok(await mark.evaluate(el => el === document.activeElement),"the bookmark is the next stop at "+width);
      // The eye reads rows from the top and each row from the left. The keyboard must take the same way.
      const [from,to] = await Promise.all([box,mark].map(item => item.boundingBox()));
      assert.ok(to.y >= from.y+from.height-1 || to.y+to.height > from.y+1 && to.x > from.x,"and it stands after the box at "+width+" "+JSON.stringify([from,to]));
      const quick = await first(page).getByRole("button",{name:"Quick view",exact:true}).boundingBox();
      assert.ok(Math.abs(quick.y+quick.height/2-from.y-from.height/2) < 8 && quick.x < from.x,"the buttons share one row at "+width+" "+JSON.stringify([quick,from]));
      await page.keyboard.press("Shift+Tab");
      assert.ok(await box.evaluate(el => el === document.activeElement));
      if (capture) await first(page).screenshot({path:join(capture,"list-"+width+".png")});
      await page.context().close();
    }
  },
  async "unsent words survive every way out of a card"() {
    const { page, talk } = await visit("/en/catalog",{ talk:conversation([["Ada"],["Bo"]]), clock:true });
    await more(page).waitFor();
    const inside = opened(page), field = place => place.getByLabel("Comment",{exact:true}), words = "Not sent yet";
    await field(await openCard(page)).fill(words);
    await press(note(page,1),"Reply");
    await note(page,1).getByLabel("Reply",{exact:true}).fill("An answer in progress");
    await press(note(page,2),"Reply");
    const button = name => page.getByRole("button",{name,exact:true});
    for (const [name,leave] of Object.entries({
      close:() => button("Close Studio Reference 01").click(),
      escape:async () => { await field(inside).focus(); await page.keyboard.press("Escape"); },
      front:() => inside.evaluate(el => { document.activeElement.blur(); el.scrollTo(0,0); }),
      layout:async () => { await button("List").click(); await button("Grid").click(); }
    })) {
      await leave();
      await inside.waitFor({state:"detached"});
      assert.equal(await field(await openCard(page)).inputValue(),words,name);
    }
    talk.unlisted = true;
    await outlast(page,"Catalog unavailable.");
    talk.unlisted = false;
    await refresh(page);
    assert.equal(await field(inside).inputValue(),words,"outage");
    // The conversation cannot be read when the card opens again. The words wait for it.
    talk.down = true;
    await button("Close Studio Reference 01").click();
    await more(page).click();
    await inside.getByText("Comments unavailable. Reopen this discussion.").waitFor();
    assert.equal(await inside.getByRole("link",{name:"Sign in again"}).count(),0,"an outage is no reason to sign in");
    talk.down = false;
    await inside.getByRole("button",{name:"Reopen comments"}).click();
    await note(page,1).waitFor();
    assert.equal(await keyboard(page),"section Product comments","the button left, the heading took the keyboard");
    assert.equal(await field(inside).inputValue(),words,"comments outage");
    await press(note(page,1),"Reply");
    assert.equal(await note(page,1).getByLabel("Reply",{exact:true}).inputValue(),"An answer in progress");
    await inside.getByRole("button",{name:"Open wide Studio Reference 01"}).click();
    const wide = field(page.getByRole("dialog"));
    await wide.waitFor();
    assert.equal(await wide.inputValue(),words,"wide view");
    await page.keyboard.press("Escape");
    // Another account must never find them.
    await page.evaluate(() => new BroadcastChannel("account-change").postMessage(1));
    await settle(page);
    assert.equal(await field(await openCard(page)).inputValue(),"");
  },
  async "a comment that leaves under a reply gives the words back"() {
    const { page, talk } = await talkPage([["Ada"],["Bo"],["Cy"]],{ clock:true });
    const field = page.getByLabel("Reply",{exact:true}), settled = () => page.waitForFunction(() => !document.querySelector("section[aria-label='Product comments'] [aria-busy=true]"));
    await press(note(page,1),"Reply");
    await field.fill("A long answer");
    talk.remove(uuid(1));
    await refresh(page);
    await page.getByText("This comment is gone. Your reply is still here.").waitFor();
    assert.equal(await note(page,1).count(),0);
    assert.equal(await field.inputValue(),"A long answer");
    assert.ok(await field.evaluate(el => el === document.activeElement));
    // Another comment that leaves is still reported.
    talk.remove(uuid(3));
    await press(note(page,3),"Like");
    await page.getByText("This comment is no longer available.").waitFor();
    // A refusal of the reply is told as well.
    talk.refuse = 429;
    await page.getByRole("button",{name:"Post reply"}).click();
    await page.getByText("Wait a minute, then try again.").waitFor();
    talk.refuse = undefined;
    // Sending it changes nothing: the comment is still gone, and one line says so. The wait shows while the answer is on its way.
    let free;
    talk.hold = new Promise(done => { free = done; });
    await page.getByRole("button",{name:"Post reply"}).click();
    const waits = page.locator("section[aria-label='Product comments'] button[aria-busy=true]");
    await waits.waitFor();
    assert.deepEqual(await waits.evaluateAll(all => all.map(button => [button.textContent.trim(),!!button.querySelector("[data-signal]"),button.nextElementSibling.textContent])),[["Post reply",true,"Loading"]]);
    free();
    await settled();
    assert.equal(talk.calls.filter(call => call.method === "POST").length,2);
    assert.deepEqual(await page.locator("section[aria-label='Product comments'] > [role=status]").allInnerTexts(),["This comment is gone. Your reply is still here."]);
    assert.equal(await field.inputValue(),"A long answer");
    await page.getByRole("button",{name:"Cancel"}).click();
    assert.equal(await field.count(),0);
    assert.equal(await page.locator("section[aria-label='Product comments'] > [role=status]").count(),0,"news that was already told does not come back");
    assert.equal(await page.evaluate(() => document.activeElement.localName),"section");
  },
  async "words written while a comment is on its way stay"() {
    const { page, talk } = await talkPage([["Ada"]]);
    const field = page.getByLabel("Comment",{exact:true});
    let release;
    talk.hold = new Promise(done => { release = done; });
    await field.fill("First part");
    await page.getByRole("button",{name:"Post comment"}).click();
    await field.fill("First part and more");
    release();
    await note(page,2).waitFor();
    await settle(page);
    assert.equal(await text(note(page,2)).innerText(),"First part");
    assert.equal(await field.inputValue(),"First part and more");
  },
  async "a new snapshot keeps the draft and the keyboard"() {
    const { page, talk } = await visit("/en/catalog",{ talk:conversation([["Ada"]]), clock:true });
    await more(page).waitFor();
    const inside = await openCard(page), region = opened(page);
    const field = place => place.getByLabel("Comment",{exact:true});
    await field(inside).fill("Written in the card");
    await inside.getByRole("link",{name:"Fixture Test"}).first().focus();
    assert.equal(await page.evaluate(() => document.activeElement.localName),"a");
    talk.version = 2;
    await refresh(page);
    await inside.getByText(describe).waitFor();
    assert.equal(await field(inside).inputValue(),"Written in the card");
    assert.ok(await region.evaluate(el => el.lastElementChild === document.activeElement),"focus stays at the story");
    await page.keyboard.press("Escape");
    assert.equal(await region.count(),0);
    await page.getByRole("button",{name:"Quick view Reference 01"}).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText(describe).waitFor();
    await field(dialog).fill("Written in the wide view");
    let release;
    talk.wait = new Promise(done => { release = done; });
    talk.version = 3;
    await refresh(page);
    assert.equal(await dialog.getByText(describe).count(),0,"the earlier snapshot is gone");
    assert.ok(await dialog.getByRole("status",{name:"Loading"}).isVisible());
    release();
    await dialog.getByText(describe).waitFor();
    assert.equal(await field(dialog).inputValue(),"Written in the wide view");
    assert.ok(await field(dialog).evaluate(el => el === document.activeElement));
    // The product can be read just before the list learns about a new publication.
    talk.ahead = 1;
    await refresh(page);
    assert.equal(await dialog.getByRole("alert").count(),0,"a newer product is a wait, not a failure");
    talk.ahead = 0;
    await refresh(page);
    await dialog.getByText(describe).waitFor();
    // One failed check says nothing. After a change of the catalog the failure is told.
    talk.gone = true;
    await refresh(page);
    assert.deepEqual([await dialog.getByText(describe).count(),await dialog.getByRole("alert").count()],[1,0]);
    talk.version = 4;
    await refresh(page);
    await dialog.getByRole("alert").waitFor();
    assert.equal(await dialog.getByText(describe).count(),0);
    assert.equal(await field(dialog).inputValue(),"Written in the wide view");
    // The message shares the window with the words written here, so the pager keeps to its own side.
    const frame = await dialog.getByRole("region",{name:"Quick view"}).boundingBox(), forward = await dialog.getByRole("button",{name:"Next model"}).boundingBox();
    const where = JSON.stringify({frame,forward});
    assert.ok(forward.x+forward.width < frame.x+frame.width/2,where);
  },
  async "replies open under a visible parent and stay readable at any depth"() {
    for (const width of [1280,320]) {
      const { page } = await talkPage(chain,{ viewport:{width,height:800} });
      const lefts = [];
      for (let n = 1; n <= 6; n++) {
        const place = note(page,n);
        await place.waitFor();
        if (n > 1) assert.ok(await note(page,n-1).evaluate((el,id) => el.contains(document.getElementById(id)),"comment-"+uuid(n)));
        for (let up = 1; up <= n; up++) assert.ok(await text(note(page,up)).isVisible(),"comment "+up+" left the page");
        lefts.push(await place.evaluate(el => el.getBoundingClientRect().left));
        if (n < 6) await press(place,"Show replies (1)");
      }
      for (const n of [1,2,3]) assert.ok(lefts[n] >= lefts[n-1]+6,"level "+n+" moves in "+lefts);
      const lines = await page.locator("[id^=replies-]").evaluateAll(rows => rows.map(row => parseFloat(getComputedStyle(row).borderInlineStartWidth)));
      assert.deepEqual(lines,[0,0,0,0,0],"no line beside a reply");
      assert.ok(lefts[4] === lefts[3] && lefts[5] === lefts[3],"deep levels keep the line length "+lefts);
      assert.equal(await text(note(page,5)).innerText(),"↳ Di · Note 4 by Di");
      assert.ok((await text(note(page,4)).innerText()).startsWith("Note 4"));
      const room = await note(page,6).evaluate(el => [el.getBoundingClientRect().width/el.closest("section > article").getBoundingClientRect().width,
        document.documentElement.scrollWidth-innerWidth]);
      assert.ok(room[0] > 0.68 && room[1] <= 0,"line length "+room);
      if (capture) await page.screenshot({path:join(capture,"thread-"+width+".png"),fullPage:true});
      await press(note(page,2),"Hide replies");
      assert.equal(await note(page,3).count(),0);
      assert.ok(await note(page,2).isVisible());
      await page.context().close();
    }
  },
  async "a reply lands under its comment and keeps the other draft"() {
    const { page, talk } = await talkPage([["Ada"],["Bo"],["Cy",1]]);
    await page.getByLabel("Comment",{exact:true}).fill("Unsent thought");
    await press(note(page,1),"Reply");
    const field = note(page,1).getByLabel("Reply",{exact:true});
    assert.ok(await field.evaluate(el => el === document.activeElement));
    await field.fill("I agree");
    await note(page,1).getByRole("button",{name:"Post reply"}).click();
    await note(page,4).waitFor();
    assert.deepEqual(talk.calls.find(call => call.method === "POST").body,{ text:"I agree", name:"Reader Me", parent:uuid(1) });
    assert.ok(await note(page,1).evaluate((el,id) => el.contains(document.getElementById(id)),"comment-"+uuid(4)));
    await page.waitForFunction(id => document.activeElement?.id === id,"comment-"+uuid(4));
    assert.equal(await note(page,3).count(),1);
    assert.equal(await field.count(),0);
    assert.equal(await note(page,1).getByRole("button",{name:"Hide replies (2)"}).count(),1);
    assert.equal(await page.getByLabel("Comment",{exact:true}).inputValue(),"Unsent thought");
    await press(note(page,4),"Reply");
    await note(page,4).getByLabel("Reply",{exact:true}).fill("A reply to a reply");
    await note(page,4).getByRole("button",{name:"Post reply"}).click();
    await note(page,5).waitFor();
    assert.ok(await note(page,4).evaluate((el,id) => el.contains(document.getElementById(id)),"comment-"+uuid(5)));
  },
  async "an answer that arrives late leaves the next draft alone"() {
    const { page, talk } = await talkPage([["Ada"],["Bo"],["Cy",1]]);
    const field = n => note(page,n).getByLabel("Reply",{exact:true});
    await press(note(page,1),"Show replies");
    await press(note(page,2),"Reply");
    await field(2).fill("First answer");
    let release;
    talk.hold = new Promise(done => { release = done; });
    await note(page,2).getByRole("button",{name:"Post reply"}).dblclick();
    await press(note(page,3),"Reply");
    await field(3).fill("Second thought");
    // Another comment does not wait for this answer. Its replies fold and open meanwhile.
    await press(note(page,1),"Hide replies");
    assert.equal(await note(page,3).count(),0);
    await press(note(page,1),"Show replies");
    await note(page,3).waitFor();
    await press(note(page,3),"Reply");
    assert.equal(await field(3).inputValue(),"Second thought");
    release();
    await note(page,4).waitFor();
    assert.equal(talk.calls.filter(call => call.method === "POST").length,1,"a double press sends one reply");
    assert.equal(await field(3).inputValue(),"Second thought");
    assert.ok(await field(3).evaluate(el => el === document.activeElement));
    assert.equal(await field(2).count(),0);
    await press(note(page,1),"Reply");
    assert.equal(await field(3).count(),0);
    await press(note(page,3),"Reply");
    assert.equal(await field(3).inputValue(),"Second thought","another reply field keeps this draft");
    await press(note(page,1),"Hide replies");
    await press(note(page,1),"Show replies");
    await note(page,3).waitFor();
    assert.equal(await field(3).count(),0,"a hidden field does not come back by itself");
  },
  async "new comments and a short outage leave the reader in place"() {
    const { page, talk } = await talkPage(Array.from({length:25},(_,i) => ["Reader "+(i+1)]),{ clock:true });
    const field = note(page,1).getByLabel("Reply",{exact:true});
    await press(note(page,1),"Reply");
    await field.fill("Slow answer");
    talk.list.push({ n:26, id:uuid(26), text:"Note 26 by Zed", name:"Zed", parent:null, likes:new Set() });
    await refresh(page);
    await note(page,26).waitFor();
    assert.equal(await field.inputValue(),"Slow answer");
    talk.down = true;
    await refresh(page);
    await refresh(page);
    assert.ok(await note(page,26).isVisible());
    assert.equal(await field.inputValue(),"Slow answer");
    assert.ok(await field.evaluate(el => el === document.activeElement));
    talk.down = false;
    talk.list.push({ n:27, id:uuid(27), text:"Note 27 by Zed", name:"Zed", parent:null, likes:new Set() });
    await refresh(page);
    await note(page,27).waitFor();
    assert.equal(await field.inputValue(),"Slow answer");
    // Member names and open fields still leave the screen with the last confirmed read.
    talk.down = true;
    for (let i = 0; i < 4; i++) await refresh(page);
    await page.getByText("Comments unavailable. Reopen this discussion.").waitFor();
    assert.equal(await page.locator("article[id^=comment-], form textarea").count(),0);
  },
  async "a like counts once and can be taken back"() {
    const { page, talk } = await talkPage([["Ada"],["Bo",1]]);
    await press(note(page,1),"Show replies");
    for (const n of [2,1]) {
      const button = name => note(page,n).locator(":scope > div > button[aria-pressed]").filter({hasText:name});
      await button(/^Like$/).click();
      await button(/^Unlike$/).waitFor();
      assert.equal(await note(page,n).locator(":scope > div > span").first().innerText(),"Likes 1");
      assert.ok(await button(/^Unlike$/).evaluate(el => el === document.activeElement && el.getAttribute("aria-pressed") === "true"));
      await button(/^Unlike$/).click();
      await button(/^Like$/).waitFor();
      assert.equal(await note(page,n).locator(":scope > div > span").first().innerText(),"Likes 0");
    }
    assert.deepEqual(talk.calls.filter(call => call.action === "/like").map(call => call.method+call.id),
      ["PUT"+uuid(2),"DELETE"+uuid(2),"PUT"+uuid(1),"DELETE"+uuid(1)]);
  },
  async "a press in the conversation waits inside its own button and leaves every other one alone"() {
    for (const width of [1280,320]) {
      const { page, talk } = await talkPage([["Ada"],["Bo"],["Cy"],["Reader Me"]],{ viewport:{width,height:900} });
      await page.getByLabel("Comment",{exact:true}).fill("Unsent thought");
      const heart = n => note(page,n).locator(":scope > div > button[aria-pressed]"), inside = page.locator("section[aria-label='Product comments']");
      const places = () => inside.locator("article,form,button").evaluateAll(all => all.map(node => { const { x, y, width, height } = node.getBoundingClientRect(); return [x,y+scrollY,width,height].map(Math.round).join(" "); }));
      const states = () => inside.locator("button").evaluateAll(all => all.filter(node => node.disabled || node.ariaDisabled || node.ariaBusy || getComputedStyle(node).opacity !== "1").map(node =>
        [node.closest("article")?.id.at(-1),node.textContent.trim(),node.disabled && "shut",node.ariaDisabled && "rests",node.ariaBusy && "waits"].filter(Boolean).join(" ")));
      let free;
      talk.hold = new Promise(done => { free = done; });
      const before = await places(), reads = talk.calls.filter(call => call.method === "GET").length;
      await heart(1).click();
      await page.waitForTimeout(300);
      assert.deepEqual([await states(),await places()],[["1 Like waits"],before],"one press "+width);
      // A second press on the same button sends nothing. One on another comment goes out at once, and so does a report of a third.
      await heart(1).click(); await heart(2).click();
      await note(page,3).getByRole("button",{name:"Report comment"}).click();
      await page.waitForTimeout(200);
      assert.deepEqual([await states(),await places()],[["3 Report waits","2 Like waits","1 Like waits"],before],"three presses "+width);
      assert.deepEqual(talk.calls.filter(call => call.method !== "GET").map(call => call.method+call.id.at(-1)+call.action),["PUT1/like","PUT2/like","PUT3/report"]);
      if (capture) await inside.screenshot({ path:join(capture,"waits-"+width+".png"), caret:"initial" });
      // The members of another tab liked the first comment meanwhile. The number still moves by the one press only, and the list is not read for it.
      free();
      await heart(1).filter({hasText:"Unlike"}).waitFor(); await heart(2).filter({hasText:"Unlike"}).waitFor();
      await note(page,3).getByText("Report sent.",{exact:true}).waitFor();
      assert.deepEqual([await states(),await note(page,1).locator(":scope > div > span").first().innerText(),talk.calls.filter(call => call.method === "GET").length],[[],"Likes 1",reads],"answered "+width);
      // The news next to one comment stays when another one is pressed.
      await heart(1).click(); await heart(1).filter({hasText:/^Like$/}).waitFor();
      assert.equal(await note(page,3).getByText("Report sent.",{exact:true}).count(),1);
      assert.equal(await page.getByLabel("Comment",{exact:true}).inputValue(),"Unsent thought");
      await page.context().close();
    }
  },
  async "two failed presses are both told, each under its own comment"() {
    const { page, talk } = await talkPage([["Ada"],["Bo"]]);
    const like = n => note(page,n).locator(":scope > div > button[aria-pressed]"), told = n => note(page,n).getByText("Not completed. Try again.",{exact:true});
    let free;
    talk.hold = new Promise(done => { free = done; });
    await page.route("**/like",async route => { await talk.hold; await route.abort(); });
    await like(1).click(); await like(2).click();
    free();
    await told(1).waitFor(); await told(2).waitFor();
    await page.unroute("**/like"); talk.hold = undefined;
    // Pressed again, one of them succeeds and takes its own line away.
    await like(1).click(); await like(1).filter({hasText:"Unlike"}).waitFor();
    assert.deepEqual([await told(1).count(),await told(2).count()],[0,1]);
    // Two buttons of one comment are answered side by side, and the good news does not hide the bad.
    talk.hold = new Promise(done => { free = done; });
    await page.route("**/like",route => route.abort());
    await note(page,2).getByRole("button",{name:"Report comment"}).click(); await like(2).click();
    await told(2).waitFor();
    free(); talk.hold = undefined;
    await note(page,2).getByText("Report sent.",{exact:true}).waitFor();
    assert.equal(await told(2).count(),1);
    await page.context().close();
  },
  async "a failed press on a reply that is hidden meanwhile is told under the conversation"() {
    const { page } = await talkPage([["Ada"],["Bo",1]]);
    await press(note(page,1),"Show replies");
    let free;
    const hold = new Promise(done => { free = done; });
    await page.route("**/like",async route => { await hold; await route.abort(); });
    await note(page,2).getByRole("button",{name:"Like",exact:true}).click();
    await press(note(page,1),"Hide replies");
    free();
    await page.getByText("Not completed. Try again.",{exact:true}).waitFor();
    await page.context().close();
  },
  async "a like that comes after its own comment was deleted says nothing"() {
    const { page, talk } = await talkPage([["Ada"],["Reader Me"],["Bo"]]);
    page.on("dialog",dialog => dialog.accept());
    let free;
    const hold = new Promise(done => { free = done; });
    await page.route("**/like",async route => { await hold; await route.fallback(); });
    const like = n => note(page,n).getByRole("button",{name:"Like",exact:true}), gone = page.getByText("This comment is no longer available.",{exact:true});
    await like(2).click();
    await note(page,2).getByRole("button",{name:"Delete comment"}).click();
    await note(page,2).waitFor({state:"detached"});
    const answered = page.waitForResponse(/\/like$/);
    free();
    assert.equal((await answered).status(),404);
    await settle(page);
    assert.equal(await gone.count(),0);
    // A comment that somebody else took away is still told.
    talk.remove(uuid(3));
    await like(3).click();
    await gone.waitFor();
    await page.context().close();
  },
  async "replies that were hidden while more of them were read stay hidden"() {
    const { page, talk } = await talkPage([["Ada"],...Array.from({length:30},(_,i) => ["Reader "+i,1])]);
    await press(note(page,1),"Show replies");
    const more = page.getByRole("button",{name:"More replies"});
    await more.waitFor();
    for (const down of [false,true]) {
      let free;
      talk.pause = parent => parent ? new Promise(done => { free = done; }) : undefined;
      await more.click();
      await page.waitForFunction(() => document.querySelector("button[aria-busy=true]")?.textContent.includes("More replies"));
      await press(note(page,1),"Hide replies");
      talk.pause = undefined; talk.down = down;
      free();
      await settle(page);
      talk.down = false;
      // A new comment reads every open list again, and this one is not open.
      await page.getByLabel("Comment",{exact:true}).fill("After the reading "+down);
      await page.getByRole("button",{name:"Post comment"}).click();
      await page.getByText("After the reading "+down,{exact:true}).waitFor();
      await settle(page);
      assert.equal(await page.locator("[id^=replies-]").count(),0,"hidden "+down);
      assert.equal(await page.getByText("This comment is no longer available.").count(),0,"nothing is gone "+down);
      await press(note(page,1),"Show replies");
      await more.waitFor();
    }
    await page.context().close();
  },
  async "a comment and a like that cross each other both show"() {
    const { page, talk } = await talkPage([["Ada"],["Bo"]]);
    // The list that follows the comment is on its way when the like is answered, so it is older than the like.
    let read, reads = 0;
    const slow = new Promise(done => { read = done; });
    await page.getByLabel("Comment",{exact:true}).fill("A new one");
    talk.pause = () => reads++ ? undefined : slow;
    await page.getByRole("button",{name:"Post comment"}).click();
    await arrived(page,talk,"POST",true);
    await note(page,1).locator(":scope > div > button[aria-pressed]").click();
    await note(page,1).getByRole("button",{name:"Unlike",exact:true}).waitFor();
    assert.equal(await note(page,3).count(),0);
    read();
    await note(page,3).waitFor();
    assert.deepEqual([await text(note(page,3)).innerText(),await note(page,1).locator(":scope > div > span").first().innerText()],["A new one","Likes 1"]);
    // The reader went on to the like, so the new comment does not take the keyboard.
    assert.equal(await page.evaluate(() => document.activeElement.textContent),"Unlike");
    await page.context().close();
  },
  async "a long conversation loads in steps and survives a deleted boundary"() {
    const { page, talk } = await talkPage(Array.from({length:60},(_,i) => ["Reader "+(i+1)]));
    const ids = () => page.locator("section[aria-label='Product comments'] > article").evaluateAll(rows => rows.map(row => row.id));
    const older = page.getByRole("button",{name:"Older comments"});
    assert.equal((await ids()).length,25);
    assert.equal(talk.calls.filter(call => call.method === "GET").length,1,"replies and later pages wait for the reader");
    talk.vanish = true;
    await older.click();
    await page.waitForFunction(id => document.getElementById(id),"comment-"+uuid(12));
    assert.equal(talk.vanish,undefined);
    const two = await ids();
    assert.equal(two.length,50);
    await older.click();
    await note(page,1).waitFor();
    const all = await ids();
    await page.waitForFunction(id => document.activeElement?.id === id,all[50]);
    assert.equal(all.length,59);
    assert.equal(new Set(all).size,59);
    assert.deepEqual(all,all.toSorted().reverse());
    assert.equal(await older.count(),0);
  },
  async "a parent deleted meanwhile is reported and its replies stay"() {
    const { page, talk } = await talkPage([["Ada"],["Bo",1],["Cy"]]);
    await press(note(page,1),"Reply");
    await note(page,1).getByLabel("Reply",{exact:true}).fill("Too late");
    talk.remove(uuid(1));
    await note(page,1).getByRole("button",{name:"Post reply"}).click();
    await note(page,1).getByText("This comment is no longer available.").waitFor();
    assert.ok(await note(page,1).getByText("Removed comment").isVisible());
    assert.equal(await note(page,1).getByLabel("Reply",{exact:true}).inputValue(),"Too late");
    await press(note(page,1),"Show replies (1)");
    await note(page,1).locator(note(page,2)).waitFor();
    talk.remove(uuid(3));
    await press(note(page,3),"Like");
    await page.waitForFunction(id => !document.getElementById(id),"comment-"+uuid(3));
    await page.getByText("This comment is no longer available.").waitFor();
  },
  async "a deleted comment keeps its place until its last reply leaves"() {
    const { page, talk } = await talkPage([["Reader Me"],["Bo",1],["Reader Me"]],{ clock:true });
    page.on("dialog",dialog => dialog.accept());
    const focused = () => page.evaluate(() => document.activeElement.id || document.activeElement.localName);
    await press(note(page,1),"Like");
    await press(note(page,1),"Show replies (1)");
    await note(page,2).waitFor();
    await note(page,1).getByRole("button",{name:"Delete comment"}).first().click();
    await note(page,1).getByText("Removed comment").waitFor();
    assert.equal(await page.getByText("Note 1 by Reader Me").count(),0);
    assert.ok(await note(page,1).locator(note(page,2)).isVisible(),"the open reply stays under its parent");
    assert.equal(await focused(),"comment-"+uuid(1));
    const actions = note(page,1).locator(":scope > div").first();
    assert.deepEqual(await actions.getByRole("button").allInnerTexts(),["Hide replies (1)"]);
    assert.equal(await actions.innerText(),"Hide replies (1)");
    if (capture) await page.screenshot({path:join(capture,"removed.png")});
    // Nothing keeps a comment without replies.
    await note(page,3).getByRole("button",{name:"Delete comment"}).click();
    await note(page,3).waitFor({state:"detached"});
    assert.equal(await focused(),"section");
    talk.remove(uuid(2));
    await refresh(page);
    await note(page,1).waitFor({state:"detached"});
    await page.getByText("No comments yet.").waitFor();
  },
  async "a refused or interrupted comment keeps its draft, and a lost answer warns next to its words"() {
    const { page, talk } = await talkPage([["Ada"]]);
    const field = page.getByLabel("Comment",{exact:true}), send = page.getByRole("button",{name:"Post comment"});
    await field.fill("Careful words");
    for (const [code,answer] of [[429,"Wait a minute, then try again."],[409,"Check your display name."],[404,"This product no longer takes comments."],[503,"It may be saved. Check the list before trying again."]]) {
      talk.refuse = code;
      await send.click();
      await page.getByText(answer).waitFor();
      assert.equal(await field.inputValue(),"Careful words");
      assert.ok(await note(page,1).isVisible());
    }
    // Without a list there is no proof either. The words stay, and nothing claims to be saved.
    talk.refuse = 404;
    talk.down = true;
    await send.click();
    await page.getByText("This product no longer takes comments.").waitFor();
    assert.equal(await page.getByText("It may be saved. Check the list before trying again.").count(),1,"a refused try does not settle the one before");
    assert.equal(await field.inputValue(),"Careful words");
    talk.refuse = undefined;
    talk.down = false;
    await send.click();
    await note(page,2).waitFor();
    assert.equal(await field.inputValue(),"");
    assert.equal(await page.getByText("It may be saved. Check the list before trying again.").count(),0,"the words are saved and on the list");
    assert.equal(talk.list.filter(row => row.text === "Careful words").length,1);
    talk.lost = true;
    await field.fill("Lost answer");
    await send.click();
    await page.getByText("It may be saved. Check the list before trying again.").waitFor();
    assert.ok(await note(page,3).isVisible(),"the list shows what was saved");
    assert.equal(await field.inputValue(),"Lost answer");
    // The warning belongs to the words that were sent. A key that leaves them as they are keeps it, other words do not carry it.
    await field.evaluate(box => box.dispatchEvent(new InputEvent("input",{bubbles:true})));
    await settle(page);
    assert.equal(await page.getByText("It may be saved. Check the list before trying again.").count(),1);
    await field.fill("Another comment");
    assert.equal(await page.getByText("It may be saved. Check the list before trying again.").count(),0);
    await field.fill("Lost answer");
    assert.equal(await page.getByText("It may be saved. Check the list before trying again.").count(),1,"the same words are back");
    talk.refuse = 401;
    await field.fill("Signed out elsewhere");
    await send.click();
    // A refused write names the same reason as a refused read, and names it first.
    const told = page.getByText(/^(Your session ended\.|Check your session before trying again\.)$/).first();
    await told.waitFor();
    assert.equal(await told.innerText(),"Your session ended.");
    assert.equal(await page.getByText("Check your session before trying again.").count(),0);
    assert.equal(await page.locator("section[aria-label='Product comments'] article").count(),0);
    assert.equal(await page.evaluate(() => document.activeElement.localName),"section","the keyboard stays with the comments");
    assert.equal(await field.count(),0);
    // The way back in stands next to the reason, before the comments are opened again.
    const back = page.getByRole("link",{name:"Sign in again",exact:true});
    assert.equal(await back.getAttribute("href"),"/en/login");
    // The link and the button that reopens the comments stand side by side, apart. The narrowest phone puts one under the other.
    for (const width of [1280,390,320]) {
      await page.setViewportSize({width,height:800});
      const [link,reopen] = [await back.boundingBox(),await page.getByRole("button",{name:"Reopen comments"}).boundingBox()];
      assert.ok(link.height >= 44 && (width === 320 ? reopen.y-(link.y+link.height) >= 8 : reopen.y < link.y+link.height && reopen.x-(link.x+link.width) >= 8),width+" "+JSON.stringify([link,reopen]));
    }
    // The server ended the session, so the words went with it. A member who reads on in this page does not find them.
    talk.refuse = undefined;
    await page.getByRole("button",{name:"Reopen comments"}).click();
    await note(page,1).waitFor();
    assert.equal(await field.inputValue(),"");
  },
  async "a session that ends during reading says so next to the way back in"() {
    const { page, talk } = await talkPage(chain.slice(0,1),{ clock:true });
    assert.equal(await page.getByRole("link",{name:"Sign in again",exact:true}).count(),0);
    // Nothing is written. The next read of the conversation is refused.
    talk.out = true;
    await refresh(page);
    await page.getByText("Your session ended.",{exact:true}).waitFor();
    assert.equal(await page.getByRole("link",{name:"Sign in again",exact:true}).getAttribute("href"),"/en/login");
    assert.equal(await page.getByRole("button",{name:"Reopen comments"}).count(),1);
    assert.equal(await page.locator("section[aria-label='Product comments'] article").count(),0);
    assert.equal(await page.getByText("Comments unavailable. Reopen this discussion.").count(),0);
  },
  async "a comment cut off by the member deadline says that it may be saved and keeps its words"() {
    for (const outage of [false,true]) {
      const { page, talk } = await talkPage(chain.slice(0,1),{ clock:true });
      // The next read leaves the member view five more seconds.
      await freeze(page);
      await shorten(page,talk);
      // The server saves the comment. Its answer does not arrive in time.
      talk.late = new Promise(() => {});
      await page.getByLabel("Comment",{exact:true}).fill("Too late");
      await page.getByRole("button",{name:"Post comment"}).click();
      await arrived(page,talk,"POST");
      // The list that follows the deadline is late, or cannot be read at all.
      let release;
      if (outage) talk.down = true; else talk.pause = new Promise(done => { release = done; });
      await page.clock.fastForward(5100);
      await note(page,1).waitFor({state:"detached"});
      // The server still knows the session, so nothing says that it ended and no sign-in is offered.
      assert.equal(await page.getByText(/Your session ended|Check your session/).count(),0);
      assert.equal(await page.getByRole("link",{name:"Sign in again",exact:true}).count(),0);
      if (outage) {
        await page.getByText("Comments unavailable. Reopen this discussion.").waitFor();
        talk.down = false;
        await page.getByRole("button",{name:"Reopen comments"}).click();
      } else release();
      // The conversation comes back: the saved comment, and next to the words the warning that they may be saved.
      await note(page,2).waitFor();
      assert.equal(await text(note(page,2)).innerText(),"Too late");
      assert.equal(await page.getByLabel("Comment",{exact:true}).inputValue(),"Too late");
      assert.ok(await page.getByText("It may be saved. Check the list before trying again.",{exact:true}).isVisible(),"outage "+outage);
      await page.context().close();
    }
  },
  async "a like cut off by the member deadline asks to check the session and gives the field back"() {
    const { page, talk } = await talkPage(chain.slice(0,1),{ clock:true });
    await freeze(page);
    await shorten(page,talk);
    talk.hold = new Promise(() => {});
    await press(note(page,1),"Like");
    // The reader writes on while the like is on its way.
    await page.getByLabel("Comment",{exact:true}).fill("Words");
    let release;
    talk.pause = new Promise(done => { release = done; });
    await page.clock.fastForward(5100);
    await page.getByText("Check your session before trying again.",{exact:true}).waitFor();
    assert.equal(await page.getByRole("button",{name:"Reopen comments"}).count(),1);
    assert.equal(await page.getByText(/Your session ended|It may be saved/).count(),0);
    assert.equal(await page.getByRole("link",{name:"Sign in again",exact:true}).count(),0);
    release();
    await note(page,1).waitFor();
    // The conversation closed twice, for the deadline and for the like. The field in use is still remembered.
    assert.equal(await page.evaluate(() => document.activeElement.localName+" "+document.activeElement.value),"textarea Words");
    await page.context().close();
  },
  async "a comment found gone as the deadline passes is still called gone"() {
    for (const way of ["Like","Show replies"]) {
      const { page, talk } = await talkPage([["Ada"],["Bo"],["Cy",2]],{ clock:true });
      await freeze(page);
      await shorten(page,talk);
      // The comment leaves with its reply. The like or the look at its replies learns it, and the list that follows misses the deadline.
      talk.remove(uuid(3));
      talk.remove(uuid(2));
      let release, reached;
      const held = new Promise(done => { release = done; }), asked = new Promise(done => { reached = done; });
      talk.pause = parent => { if (!parent) { reached(); return held; } };
      await press(note(page,2),way);
      await asked;
      await page.clock.fastForward(5100);
      await page.getByText("This comment is no longer available.",{exact:true}).waitFor();
      assert.equal(await page.getByText(/Check your session|Your session ended|Saved/).count(),0,way);
      release();
      await note(page,1).waitFor();
      assert.equal(await note(page,2).count(),0,way);
      assert.equal(await page.getByText("This comment is no longer available.",{exact:true}).count(),1,"the list that came back does not take the answer away: "+way);
      await page.context().close();
    }
  },
  async "replies asked of a comment that left say what is known when the list that follows fails"() {
    for (const way of ["out","down"]) {
      const { page, talk } = await talkPage([["Ada"],["Bo"],["Cy",2]],{ clock:true });
      await freeze(page);
      talk.remove(uuid(3));
      talk.remove(uuid(2));
      // The read of the replies learns that the comment left. The list that follows is refused, or meets an outage.
      talk.pause = parent => { if (!parent) talk[way] = true; };
      await press(note(page,2),"Show replies");
      if (way === "out") {
        // An ended session is told at once.
        await page.getByText("Your session ended.",{exact:true}).waitFor();
        assert.equal(await page.locator("article[id^=comment-], form textarea").count(),0,"nothing of a member stays on screen");
        assert.equal(await page.getByText("This comment is no longer available.").count(),0);
      } else {
        await page.getByText("This comment is no longer available.",{exact:true}).waitFor();
        assert.equal(await page.getByText(/Not completed|Check your session|Your session ended/).count(),0);
      }
      await page.context().close();
    }
  },
  async "a saved comment whose list misses the deadline is called saved"() {
    const { page, talk } = await talkPage(chain.slice(0,1),{ clock:true });
    await freeze(page);
    await shorten(page,talk);
    // The comment is saved and answered. The list that follows does not arrive in time.
    let release;
    talk.pause = new Promise(done => { release = done; });
    await page.getByLabel("Comment",{exact:true}).fill("Saved in time");
    await page.getByRole("button",{name:"Post comment"}).click();
    // The answer has arrived once the page asks for the list again.
    await arrived(page,talk,"POST",true);
    await page.clock.fastForward(5100);
    await page.getByText("Saved. The list will refresh shortly.",{exact:true}).waitFor();
    assert.equal(await page.getByText(/Check your session|It may be saved|Your session ended/).count(),0);
    release();
    await note(page,2).waitFor();
    assert.equal(await page.getByText("Saved. The list will refresh shortly.").count(),0,"the list is here");
    assert.equal(await page.getByLabel("Comment",{exact:true}).inputValue(),"","the words were sent, so the field is empty");
    assert.equal(talk.list.filter(row => row.text === "Saved in time").length,1);
    await page.context().close();
  },
  async "a comment saved as the session ends shows the end at once"() {
    const { page, talk } = await talkPage(chain.slice(0,1),{ clock:true });
    await freeze(page);
    await page.getByLabel("Comment",{exact:true}).fill("Last words");
    // The server saves the comment and refuses the list that follows.
    talk.out = true;
    await page.getByRole("button",{name:"Post comment"}).click();
    await page.getByText("Your session ended.",{exact:true}).waitFor();
    assert.equal(await page.locator("article[id^=comment-], form textarea").count(),0,"nothing of a member stays on screen");
    assert.equal(await page.getByText(/Saved|It may be saved/).count(),0);
  },
  async "a lost answer followed by a refused read ends the session on the page"() {
    const { page, talk } = await talkPage(chain.slice(0,1),{ clock:true });
    await freeze(page);
    await page.getByLabel("Comment",{exact:true}).fill("Last words");
    Object.assign(talk,{ lost:true, out:true });
    await page.getByRole("button",{name:"Post comment"}).click();
    await page.getByText("Your session ended.",{exact:true}).waitFor();
    assert.equal(await page.locator("article[id^=comment-], form textarea").count(),0,"nothing of a member stays on screen");
    assert.equal(await page.getByText(/Saved|It may be saved/).count(),0);
  },
  async "the warning that a comment may be saved waits for the list"() {
    const { page, talk } = await talkPage(chain.slice(0,1),{ clock:true });
    const warning = page.getByText("It may be saved. Check the list before trying again.",{exact:true});
    // The answer is lost. The page reads the list and warns. Then the member deadline passes.
    talk.lost = true;
    await page.getByLabel("Comment",{exact:true}).fill("Lost answer");
    await page.getByRole("button",{name:"Post comment"}).click();
    await warning.waitFor();
    await freeze(page);
    await shorten(page,talk);
    let release;
    talk.pause = new Promise(done => { release = done; });
    await page.clock.fastForward(5100);
    await note(page,1).waitFor({state:"detached"});
    release();
    await note(page,2).waitFor();
    assert.ok(await warning.isVisible(),"the warning stands next to the list it asks for");
    assert.equal(await page.getByLabel("Comment",{exact:true}).inputValue(),"Lost answer");
  },
  async "a long outage hides the conversation and gives every unsent word back"() {
    const { page, talk } = await talkPage([["Ada"],["Bo"]],{ clock:true });
    const top = page.getByLabel("Comment",{exact:true}), answer = note(page,1).getByLabel("Reply",{exact:true});
    await press(note(page,1),"Reply");
    await answer.fill("Slow answer");
    await top.fill("Top words");
    // Four missed reads pass the member deadline.
    talk.down = true;
    for (let i = 0; i < 4; i++) await refresh(page);
    await page.getByText("Comments unavailable. Reopen this discussion.").waitFor();
    assert.equal(await page.locator("article[id^=comment-], form textarea").count(),0,"nothing of a member stays on screen");
    talk.down = false;
    await page.getByRole("button",{name:"Reopen comments"}).focus();
    await page.keyboard.press("Enter");
    await note(page,1).waitFor();
    assert.equal(await keyboard(page),"section Product comments","the button left, the heading took the keyboard");
    assert.equal(await page.getByText("Comments unavailable. Reopen this discussion.").count(),0,"the outage is over, and so is its message");
    assert.equal(await top.inputValue(),"Top words");
    // The conversation starts over from its first page, so the reply waits under its comment.
    assert.equal(await answer.count(),0);
    await press(note(page,1),"Reply");
    assert.equal(await answer.inputValue(),"Slow answer");
  },
  async "a member deadline that passes brings the words and the keyboard back"() {
    // Where the keyboard is when the deadline passes, and where it must be when the conversation is back.
    const cases = { page:"textarea Slow answer", card:"textarea Slow answer", top:"textarea Top words", pen:"input Ada B", named:"section Product comments", send:"section Product comments", away:"a Türkçe", left:"a Türkçe", idle:"body " };
    for (const [where,back] of Object.entries(cases)) {
      const talk = conversation([["Ada"],["Bo"]]), card = where === "card";
      // A member who has not written before is asked for a display name.
      if (where === "pen" || where === "named") talk.myName = null;
      const { page } = await visit(card ? "/en/catalog" : "/en/products/one",{ talk, clock:true });
      const place = card ? await openCard(page) : page;
      await note(page,1).waitFor();
      const top = place.getByLabel("Comment",{exact:true}), answer = note(page,1).getByLabel("Reply",{exact:true});
      const elsewhere = () => page.getByRole("link",{name:"Türkçe",exact:true}).focus();
      await top.fill("Top words");
      await press(note(page,1),"Reply");
      await answer.fill("Slow answer");
      // The reader writes on in the upper field or in its name field, rests on a button of the form, or goes on to another part of the page.
      if (where === "top") await top.focus();
      if (where === "pen" || where === "named") await place.getByLabel("Display name",{exact:true}).first().fill("Ada B");
      if (where === "send") await note(page,1).getByRole("button",{name:"Post reply"}).focus();
      if (where === "away") await elsewhere();
      // Or the reader lets go of the keyboard and reads.
      if (where === "idle") await page.evaluate(() => document.activeElement.blur());
      // The next read leaves the member view five more seconds, and nothing confirms it in time.
      await freeze(page);
      await shorten(page,talk);
      let release;
      talk.pause = new Promise(done => { release = done; });
      await page.clock.fastForward(5100);
      await note(page,1).waitFor({state:"detached"});
      assert.equal(await page.locator("form textarea").count(),0,where);
      // The field in use left the page. The keyboard waits inside the panel of the comments, not at the top of the card.
      assert.ok((await keyboard(page)).startsWith(where === "away" ? "a Türkçe" : where === "idle" ? "body " : "section Product comments"),where);
      // A reader who leaves that place meanwhile is at work elsewhere.
      if (where === "left") await elsewhere();
      // The name was saved from another page meanwhile, so the field that held the keyboard does not return.
      if (where === "named") talk.myName = "Ada B";
      release();
      await note(page,1).waitFor();
      assert.equal(await top.inputValue(),"Top words",where);
      assert.equal(await answer.inputValue(),"Slow answer",where);
      // The field that was in use takes the keyboard again from there, and from nowhere else.
      assert.ok((await keyboard(page)).startsWith(back),where+" "+(await keyboard(page)).slice(0,40));
      await page.context().close();
    }
  },
  async "words left by a session that ended never come back"() {
    const { page, talk } = await talkPage([["Ada"]],{ clock:true });
    const top = page.getByLabel("Comment",{exact:true}), answer = page.getByLabel("Reply",{exact:true});
    await top.fill("Private words");
    await press(note(page,1),"Reply");
    await answer.fill("A private answer");
    // The session ends on the server. The comments learn it with their next check.
    Object.assign(talk,{ left:true, out:true });
    await refresh(page);
    await page.getByText("Your session ended.",{exact:true}).waitFor();
    assert.equal(await top.count(),0);
    // The button asks who reads now, and the comments open for a guest.
    await page.getByRole("button",{name:"Reopen comments"}).click();
    await note(page,1).waitFor();
    await page.getByRole("link",{name:"Sign in to comment",exact:true}).waitFor();
    assert.equal(await top.count(),0);
    // The same page meets a member again without any sign of another account. The words are gone all the same.
    Object.assign(talk,{ left:false, out:false });
    for (const hidden of [true,false]) await conceal(page,hidden);
    await top.waitFor();
    assert.equal(await top.inputValue(),"");
    assert.equal(await answer.count(),0);
    await press(note(page,1),"Reply");
    assert.equal(await answer.inputValue(),"");
  },
  async "words of one session are not shown to the next"() {
    const { page, talk } = await talkPage([["Ada"]],{ clock:true });
    const top = page.getByLabel("Comment",{exact:true}), answer = page.getByLabel("Reply",{exact:true});
    await top.fill("Private words");
    await press(note(page,1),"Reply");
    await answer.fill("A private answer");
    talk.refuse = 503;
    await page.getByRole("button",{name:"Post comment"}).click();
    await page.getByText("It may be saved. Check the list before trying again.").waitFor();
    talk.refuse = undefined;
    // The cookie changes hands and no page says so. The reader comes back to the tab, and the page asks who reads.
    await conceal(page,true);
    talk.other = true;
    let release;
    talk.pause = new Promise(done => { release = done; });
    await conceal(page,false);
    await note(page,1).waitFor({state:"detached"});
    release();
    await note(page,1).waitFor();
    assert.equal(await top.inputValue(),"");
    assert.equal(await page.getByText("It may be saved. Check the list before trying again.").count(),0);
    // Nothing shows which comment the reader before was answering, and the words are not under it either.
    assert.equal(await answer.count(),0);
    await press(note(page,1),"Reply");
    assert.equal(await answer.inputValue(),"");
  },
  async "a look at another tab keeps the unsent words, and a page that the browser freezes drops them"() {
    const { page } = await talkPage([["Ada"]]);
    const top = page.getByLabel("Comment",{exact:true});
    await top.fill("Private words");
    for (const hidden of [true,false]) { await conceal(page,hidden); await page.waitForTimeout(200); assert.equal(await top.inputValue(),"Private words","hidden "+hidden); }
    const turn = type => page.evaluate(type => { dispatchEvent(new PageTransitionEvent(type,{ persisted:true })); },type);
    await turn("pagehide");
    assert.equal(await top.count(),0);
    await turn("pageshow");
    await note(page,1).waitFor();
    assert.equal(await top.inputValue(),"");
  },
  async "a reply sent while the reader moved on still hears that its comment left"() {
    const { page, talk } = await talkPage([["Ada"],["Bo"]]);
    await press(note(page,1),"Reply");
    await note(page,1).getByLabel("Reply",{exact:true}).fill("Too late");
    let free;
    talk.hold = new Promise(done => { free = done; });
    await note(page,1).getByRole("button",{name:"Post reply"}).click();
    // The reader gives the reply up while it is on its way, and the comment leaves.
    await note(page,1).getByRole("button",{name:"Cancel"}).click();
    talk.remove(uuid(1));
    free();
    await note(page,1).waitFor({state:"detached"});
    await page.getByText("This comment is no longer available.").waitFor();
    assert.deepEqual(await page.locator("section[aria-label='Product comments'] > [role=status]").allInnerTexts(),["This comment is no longer available."]);
  },
  async "a saved comment whose list is late leaves the keyboard with the comments or with a reader who went on"() {
    for (const where of ["page","card","away"]) {
      const rows = [["Ada"]], card = where === "card";
      const { page, talk } = card ? await visit("/en/catalog",{ talk:conversation(rows) }) : await talkPage(rows);
      const place = card ? await openCard(page) : page;
      await place.getByLabel("Comment",{exact:true}).fill("Saved words");
      talk.down = true;
      let free;
      talk.late = new Promise(done => { free = done; });
      await place.getByRole("button",{name:"Post comment"}).focus();
      await page.keyboard.press("Enter");
      // A reader who goes on while the answer is on its way is at work elsewhere.
      if (where === "away") await page.getByRole("link",{name:"Türkçe",exact:true}).focus();
      free();
      await place.getByText("Saved. The list will refresh shortly.").waitFor();
      assert.equal(await keyboard(page),where === "away" ? "a Türkçe" : "section Product comments",where);
      assert.equal(talk.list.filter(row => row.text === "Saved words").length,1);
      await page.context().close();
    }
  },
  async "a comment whose answer was lost is told so once, in its field or next to its comment"() {
    for (const way of ["open","cancel","other","typed","top"]) {
      const { page, talk } = await talkPage([["Ada"],["Bo"]]);
      const top = way === "top", rewritten = top || way === "typed";
      const warning = page.getByText("It may be saved. Check the list before trying again.",{exact:true});
      const form = top ? page.locator("section[aria-label='Product comments'] > form") : note(page,1).locator(":scope > form");
      const field = form.locator("textarea"), inField = form.getByText("It may be saved. Check the list before trying again.");
      if (!top) await press(note(page,1),"Reply");
      await field.fill("An answer");
      let free;
      Object.assign(talk,{ lost:true, hold:new Promise(done => { free = done; }) });
      await form.getByRole("button",{name:top ? "Post comment" : "Post reply"}).click();
      await arrived(page,talk,"POST");
      // While the comment is on its way the reader keeps the field, gives it up, opens another one, or writes other words.
      if (way === "cancel") await form.getByRole("button",{name:"Cancel"}).click();
      if (way === "other") await press(note(page,2),"Reply");
      if (rewritten) await field.fill("Other words");
      free();
      await warning.waitFor();
      await settle(page);
      // In the field while it holds the words that were sent, next to the comment when it does not. Never both.
      assert.equal(await warning.count(),1,way);
      assert.equal(await inField.count(),way === "open" ? 1 : 0,way);
      if (way === "cancel") {
        // The next action takes the line next to the comment away. The words that were given up keep their warning.
        await press(note(page,1),"Report");
        await note(page,1).getByText("Report sent.").waitFor();
        assert.equal(await warning.count(),0,way);
      }
      if (way === "cancel" || way === "other") await press(note(page,1),"Reply");
      if (rewritten) await field.fill("Other words and more");
      await field.waitFor();
      // The field that opens with the words that were sent takes the warning over. Other words leave it next to the comment.
      assert.equal(await warning.count(),1,way);
      assert.equal(await inField.count(),rewritten ? 0 : 1,way);
      assert.equal(await field.inputValue(),rewritten ? "Other words and more" : "An answer",way);
      // Only the warning moved. Another answer next to the comment stays.
      if (way === "cancel") assert.equal(await note(page,1).getByText("Report sent.").count(),1);
      if (rewritten) {
        // Words typed again do not repeat the warning that stands next to the comment.
        await field.fill("An answer");
        assert.equal(await warning.count(),1,way);
        assert.equal(await inField.count(),0,way);
        await field.fill("Other words and more");
      }
      if (way === "typed") {
        await form.getByRole("button",{name:"Cancel"}).click();
        await press(note(page,1),"Reply");
        await field.waitFor();
        assert.equal(await warning.count(),1,way);
        assert.equal(await inField.count(),0,way);
      }
      await page.context().close();
    }
  },
  async "the warning next to one comment stays when the reply to another opens"() {
    const { page, talk } = await talkPage([["Ada"],["Bo"]]);
    const warning = page.getByText("It may be saved. Check the list before trying again.",{exact:true});
    const [first,second] = [1,2].map(n => note(page,n).locator(":scope > form"));
    talk.lost = true;
    // The reply to the second comment loses its answer in its field and is put away.
    await press(note(page,2),"Reply");
    await second.locator("textarea").fill("Second answer");
    await second.getByRole("button",{name:"Post reply"}).click();
    await second.getByText("It may be saved. Check the list before trying again.").waitFor();
    await second.getByRole("button",{name:"Cancel"}).click();
    // The reply to the first comment is given up while it is on its way.
    await press(note(page,1),"Reply");
    await first.locator("textarea").fill("First answer");
    let free;
    talk.hold = new Promise(done => { free = done; });
    await first.getByRole("button",{name:"Post reply"}).click();
    await first.getByRole("button",{name:"Cancel"}).click();
    free();
    await note(page,1).getByText("It may be saved. Check the list before trying again.").waitFor();
    await press(note(page,2),"Reply");
    await second.getByText("It may be saved. Check the list before trying again.").waitFor();
    assert.equal(await note(page,1).locator(":scope > p[role=status]").innerText(),"It may be saved. Check the list before trying again.");
    assert.equal(await warning.count(),2);
    await page.context().close();
  },
  async "a reply cut off by the member deadline is told so once, whether its field stays or not"() {
    for (const way of ["open","cancel","other","down"]) {
      const { page, talk } = await talkPage([["Ada"],["Bo"]],{ clock:true });
      const warning = page.getByText("It may be saved. Check the list before trying again.",{exact:true});
      const form = note(page,1).locator(":scope > form"), inField = form.getByText("It may be saved. Check the list before trying again.");
      await press(note(page,1),"Reply");
      await form.locator("textarea").fill("An answer");
      await freeze(page);
      await shorten(page,talk);
      // The server saves the reply. Its answer does not arrive in time.
      talk.late = new Promise(() => {});
      await form.getByRole("button",{name:"Post reply"}).click();
      await arrived(page,talk,"POST");
      if (way === "cancel" || way === "down") await form.getByRole("button",{name:"Cancel"}).click();
      if (way === "other") await press(note(page,2),"Reply");
      // The list that follows the deadline is late, or cannot be read at all.
      let release;
      if (way === "down") talk.down = true; else talk.pause = new Promise(done => { release = done; });
      await page.clock.fastForward(5100);
      await note(page,1).waitFor({state:"detached"});
      if (way === "down") {
        await page.getByText("Comments unavailable. Reopen this discussion.").waitFor();
        talk.down = false;
        await page.getByRole("button",{name:"Reopen comments"}).click();
      } else release();
      await note(page,1).waitFor();
      // The outage took the line of the reply that was given up. Its words still carry the warning.
      if (way !== "down") await warning.waitFor();
      assert.equal(await warning.count(),way === "down" ? 0 : 1,way);
      assert.equal(await inField.count(),way === "open" ? 1 : 0,way);
      if (way !== "open") {
        await press(note(page,1),"Reply");
        await form.locator("textarea").waitFor();
        assert.equal(await form.locator("textarea").inputValue(),"An answer",way);
        assert.equal(await warning.count(),1,way);
        assert.equal(await inField.count(),1,way);
      }
      await page.context().close();
    }
  },
  async "a reply given up before its card closed warns when its words return"() {
    const { page, talk } = await visit("/en/catalog",{ talk:conversation([["Ada"],["Bo"]]) });
    await more(page).waitFor();
    const inside = await openCard(page), form = note(page,1).locator(":scope > form");
    await press(note(page,1),"Reply");
    await form.locator("textarea").fill("An answer");
    // The server saves the reply. Its answer is still on its way when the reader gives the reply up and closes the card.
    let free;
    talk.late = new Promise(done => { free = done; });
    await form.getByRole("button",{name:"Post reply"}).click();
    await arrived(page,talk,"POST");
    await form.getByRole("button",{name:"Cancel"}).click();
    await page.getByRole("button",{name:"Close Studio Reference 01",exact:true}).click();
    await inside.waitFor({state:"detached"});
    free();
    await openCard(page);
    await press(note(page,1),"Reply");
    assert.equal(await form.locator("textarea").inputValue(),"An answer");
    assert.equal(await form.getByText("It may be saved. Check the list before trying again.").count(),1);
    await page.context().close();
  },
  async "a saved comment keeps its note until a list shows it"() {
    const { page, talk } = await talkPage(chain.slice(0,1),{ clock:true });
    await freeze(page);
    // A slow read is on its way when the comment is saved, and the read that follows the comment fails.
    let release;
    talk.pause = new Promise(done => { release = done; });
    const reads = talk.calls.length;
    await page.clock.fastForward(15100);
    for (let i = 0; i < 100 && talk.calls.length === reads; i++) await page.waitForTimeout(50);
    assert.ok(talk.calls.length > reads,"the slow read has started");
    Object.assign(talk,{ pause:undefined, down:true });
    await page.getByLabel("Comment",{exact:true}).fill("Saved words");
    await page.getByRole("button",{name:"Post comment"}).click();
    const saved = page.getByText("Saved. The list will refresh shortly.",{exact:true});
    await saved.waitFor();
    // The slow read ends. It is older than the comment, so it is not shown and settles nothing.
    talk.down = false;
    const answered = page.waitForResponse(response => response.url().includes("member-comments") && response.request().method() === "GET");
    release();
    await answered;
    await settle(page);
    assert.equal(await note(page,2).count(),0);
    assert.equal(await saved.count(),1,"no list shows the comment yet");
    await refresh(page);
    await note(page,2).waitFor();
    assert.equal(await saved.count(),0);
  },
  async "a reply whose comment left leaves a reader at work elsewhere alone"() {
    const { page, talk } = await talkPage([["Ada"],["Bo"]],{ clock:true });
    await press(note(page,1),"Reply");
    await page.getByLabel("Reply",{exact:true}).fill("A long answer");
    await page.getByRole("link",{name:"Türkçe",exact:true}).focus();
    talk.remove(uuid(1));
    await refresh(page);
    await page.getByText("This comment is gone. Your reply is still here.").waitFor();
    assert.equal(await page.getByLabel("Reply",{exact:true}).inputValue(),"A long answer");
    assert.equal(await page.evaluate(() => document.activeElement.textContent),"Türkçe");
  },
  async "a comment leaves only after its writer confirms, and a short word takes a whole press"() {
    const { page, talk } = await talkPage([["Ada"],["Reader Me"]]);
    const asked = [];
    let accept = false;
    page.on("dialog",dialog => { asked.push(dialog.message()); return accept ? dialog.accept() : dialog.dismiss(); });
    const remove = note(page,2).getByRole("button",{name:"Delete comment"}), like = note(page,2).getByRole("button",{name:"Like",exact:true});
    await remove.scrollIntoViewIfNeeded();
    assert.equal(await misses(remove),"");
    // The press area of a short word stops short of the word after it.
    assert.equal(await misses(like),"");
    assert.ok(await like.evaluate(el => { const after = el.parentElement.querySelector("[aria-pressed]~button"), { left, top, height } = after.getBoundingClientRect(); return document.elementFromPoint(left+1,top+height/2) === after; }));
    // A like of the same comment that is on its way does not swallow the press.
    let free;
    talk.hold = new Promise(done => { free = done; });
    await like.click();
    await remove.click({force:true});
    await settle(page);
    assert.deepEqual(asked.splice(0),["Delete this comment? This cannot be undone."]);
    free();
    talk.hold = undefined;
    await note(page,2).getByText("Likes 1").waitFor();
    // A no from the keyboard leaves the comment, sends nothing and keeps the keyboard on the button.
    await remove.focus();
    await page.keyboard.press("Enter");
    await settle(page);
    assert.deepEqual(asked,["Delete this comment? This cannot be undone."]);
    assert.ok(await note(page,2).isVisible() && await remove.evaluate(el => el === document.activeElement));
    assert.equal(talk.calls.filter(call => call.method === "DELETE").length,0,"nothing is sent before the answer");
    accept = true;
    await remove.click();
    await note(page,2).waitFor({state:"detached"});
    assert.equal(asked.length,2);
    assert.ok(await note(page,1).isVisible());
  },
  async "in a narrow Turkish card the word that deletes takes a whole press"() {
    const { page } = await visit("/tr/catalog",{ talk:conversation([["Ada"],["Reader Me"]]), viewport:{width:320,height:568} });
    await more(page,"Devamı Studio Reference 01").click();
    const remove = opened(page).getByRole("button",{name:"Yorumu sil"});
    await remove.scrollIntoViewIfNeeded();
    // "Sil" is three letters wide. The card cuts nothing off its press area.
    assert.equal(await remove.innerText(),"Sil");
    assert.equal(await misses(remove),"");
  },
  async "a reply whose comment left while it was sent is told so once"() {
    const { page, talk } = await talkPage([["Ada"],["Bo"]]);
    await press(note(page,1),"Reply");
    await note(page,1).getByLabel("Reply",{exact:true}).fill("Too late");
    talk.remove(uuid(1));
    await note(page,1).getByRole("button",{name:"Post reply"}).click();
    await page.getByText("This comment is gone. Your reply is still here.").waitFor();
    await page.waitForFunction(() => !document.querySelector("section[aria-label='Product comments'] [aria-busy=true]"));
    assert.equal(await page.getByRole("status").filter({hasText:/gone|no longer/}).count(),1);
    assert.equal(await page.getByLabel("Reply",{exact:true}).inputValue(),"Too late");
  },
  async "a card and a quick view give their links a whole press and their words an even rhythm"() {
    const parts = ["A closed studio model.","Some find it sharp.","Light on the head.","Studio work.","Maker data."];
    const [, listed] = /x-parts: \{ en: \[([^\]]+)\]/.exec(await readFile(new URL("../../../contracts/public-api.yaml",import.meta.url),"utf8"));
    const height = link => link.evaluate(el => el.getBoundingClientRect().height);
    for (const role of ["free","guest"]) {
      const talk = conversation(chain.slice(0,1));
      talk.words = listed.split(", ").map((name,i) => name+": "+parts[i]).join(" ");
      const { page } = await visit("/en/catalog",{ role, talk, viewport:{width:390,height:844} });
      await more(page).click();
      const inside = opened(page);
      await inside.locator("section[aria-label='Product comments'] article").first().waitFor();
      const video = inside.getByRole("button",{name:"Open video review"});
      assert.ok(await height(video) >= 44,role+" card video");
      // The first line ends with a word. No lone full stop follows it onto a line of its own.
      assert.match(await video.locator("xpath=preceding-sibling::p[last()]").innerText(),/^Review desk · .+ · Listening impressions$/);
      if (role === "guest") assert.ok(await height(inside.getByRole("link",{name:"Sign in to comment"})) >= 44,"card sign-in");
      else {
        // A refused comment: the reason keeps clear of the button above it.
        talk.refuse = 429;
        await inside.getByLabel("Comment",{exact:true}).fill("Words");
        const send = inside.getByRole("button",{name:"Post comment"});
        await send.click();
        const told = inside.getByText("Wait a minute, then try again.");
        await told.waitFor();
        const apart = (await told.boundingBox()).y-await send.evaluate(el => el.getBoundingClientRect().bottom);
        assert.ok(apart >= 8,"card message "+apart);
        // The session ends at the next try. The open card takes the whole row, so the two ways back stand side by side, apart.
        talk.refuse = 401;
        await send.click();
        await inside.getByText("Your session ended.",{exact:true}).waitFor();
        const [link,reopen] = [await inside.getByRole("link",{name:"Sign in again",exact:true}).boundingBox(),await inside.getByRole("button",{name:"Reopen comments"}).boundingBox()];
        assert.ok(link.height >= 44 && Math.abs(reopen.y-link.y) <= 1 && reopen.x-(link.x+link.width) >= 8,"card ways "+JSON.stringify([link,reopen]));
      }
      await inside.getByRole("button",{name:"Open wide Studio Reference 01"}).click();
      const dialog = page.getByRole("dialog");
      await dialog.locator("section[aria-label='Product comments'] article").first().waitFor();
      assert.ok(await height(dialog.getByRole("button",{name:"Open video review"})) >= 44,role+" quick view video");
      if (role === "guest") assert.ok(await height(dialog.getByRole("link",{name:"Sign in to comment"})) >= 44,"quick view sign-in");
      // The five parts of the description follow each other at the gap of the column, and the comments are named like the panels beside them.
      const rhythm = await dialog.getByRole("region",{name:"Product information"}).evaluate(el => {
        const blocks = [...el.querySelectorAll("p:has(> strong:first-child)")].map(p => p.getBoundingClientRect());
        const size = name => getComputedStyle([...el.querySelectorAll("h2,h3")].find(h => h.textContent === name)).fontSize;
        return { count:blocks.length, gaps:blocks.slice(1).map((box,i) => Math.round(box.top-blocks[i].bottom)), column:getComputedStyle(el).rowGap,
          sizes:[size("Comments"),size("Video review"),size("Forum opinions")], model:size("Reference 01") };
      });
      assert.equal(rhythm.count,5,JSON.stringify(rhythm));
      assert.deepEqual(rhythm.gaps,Array(4).fill(parseFloat(rhythm.column)),JSON.stringify(rhythm));
      assert.deepEqual(new Set(rhythm.sizes).size,1,JSON.stringify(rhythm));
      assert.ok(parseFloat(rhythm.model) > parseFloat(rhythm.sizes[0])+8,JSON.stringify(rhythm));
      await page.context().close();
    }
  },
  async "a product that left the catalog is not called an outage"() {
    const { page, talk } = await talkPage(chain.slice(0,1),{ clock:true });
    const again = page.getByRole("button",{name:"Retry",exact:true}), back = page.getByRole("link",{name:"Back to catalog",exact:true});
    // An outage may pass, so the page offers another try.
    talk.gone = true;
    await outlast(page,"Product data unavailable.");
    assert.deepEqual([await again.count(),await back.count()],[1,1]);
    talk.missing = true;
    await refresh(page);
    await page.getByText("This product is not in the catalog.",{exact:true}).waitFor();
    assert.deepEqual([await again.count(),await back.count()],[0,1],"asking again cannot bring the product back");
    assert.match(await page.getByRole("link",{name:"Türkçe",exact:true}).getAttribute("href"),/^\/tr\/products\/one(\?|$)/,"the page it was keeps its other language");
  },
  async "guests read every level without a member name"() {
    const { page, talk } = await talkPage(chain.slice(0,3),{ role:"guest", clock:true });
    await press(note(page,1),"Show replies (1)");
    await press(note(page,2),"Show replies (1)");
    await note(page,3).waitFor();
    assert.deepEqual(await page.locator("article[id^=comment-] > strong").allInnerTexts(),["Anonymous","Anonymous","Anonymous"]);
    assert.ok(talk.calls.length >= 3 && talk.calls.every(call => !call.member && call.method === "GET"));
    assert.deepEqual(await page.locator("article[id^=comment-] > div > button").allInnerTexts(),["Hide replies (1)","Hide replies (1)"]);
    assert.equal(await page.locator("section[aria-label='Product comments'] form").count(),0);
    // A guest has no deadline of their own, so the fourth failed refresh in a row ends the page.
    talk.down = true;
    for (let i = 0; i < 3; i++) { await refresh(page); assert.ok(await note(page,3).isVisible()); }
    await refresh(page);
    await page.getByText("Comments unavailable. Reopen this discussion.").waitFor();
    assert.equal(await page.locator("article[id^=comment-]").count(),0);
  },
  async "a product and a comparison keep their two previews on one row of a 320 pixel phone"() {
    // Turkish goes first: its full names are the ones that leave the row.
    for (const path of ["/tr/products/one","/tr/compare","/en/products/one","/en/compare"]) for (const theme of ["light","dark"]) {
      const { page } = await visit(path,{ viewport:{width:320,height:568}, theme });
      await settled(page);
      const fail = part => path+" | "+theme+" | "+part;
      const [word,ending,...short] = path.startsWith("/tr/") ? ["Önizleme"," önizlemesi","Derin araştırma","Asistan"] : ["Preview"," preview","Deep research","Assistant"];
      // A link is found by the full name that a screen reader says.
      const links = short.map(name => page.getByRole("link",{name:name+ending,exact:true}));
      assert.deepEqual(await Promise.all(links.map(link => link.count())),[1,1],fail("full name"));
      // The widths are those of the page's own face. A fallback face differs by more than the room that is left.
      const faces = await links[0].evaluate(node => {
        const family = getComputedStyle(node).fontFamily.split(",")[0].replaceAll('"',"").trim();
        return [...document.fonts].filter(face => face.family.replaceAll('"',"") === family).map(face => face.status);
      });
      assert.ok(faces.includes("loaded") && !faces.includes("error"),fail("face "+faces));
      const block = links[0].locator("xpath=..");
      const [first,second,row] = await Promise.all([...links,block].map(place => place.boundingBox()));
      // One row: the block is as tall as one link and both links start at the same height.
      assert.deepEqual([Math.round(row.height),Math.round(second.y)],[Math.round(first.height),Math.round(first.y)],fail("one row"));
      // The screen shows the short words that the full name starts with.
      assert.deepEqual(await Promise.all(links.map(link => link.innerText())),short,fail("short words"));
      // The shared word is for the eye alone: the names already say it. It stands in front of both links.
      const shared = block.locator(":scope > [aria-hidden=true]");
      assert.deepEqual(await shared.allInnerTexts(),[word],fail("shared word"));
      const label = await shared.boundingBox();
      assert.ok(label?.width > 0 && Math.abs(label.y+label.height/2-first.y-first.height/2) <= 1,fail("word on the screen "+JSON.stringify(label)));
      assert.ok(await legible(shared) >= 4.5,fail("legible"));
      const edges = [row.x,label.x,label.x+label.width,first.x,first.x+first.width,second.x,second.x+second.width,row.x+row.width];
      assert.deepEqual(edges,edges.toSorted((a,b) => a-b),fail("order "+edges));
      // Each link opens its own area with the market and the models of the page.
      const targets = await Promise.all(links.map(async link => new URL(await link.getAttribute("href"),page.url())));
      const carried = new URL(page.url()).search.slice(1)+(path.endsWith("/compare") ? "" : "&id=one");
      assert.deepEqual(targets.map(target => [target.pathname,target.hash.slice(1)]),["research","assistant"].map(area => [path.slice(0,4)+area,carried]),fail("target"));
      for (const box of [first,second]) assert.ok(box.height >= 44 && box.width >= 44,fail("press area "+JSON.stringify(box)));
      assert.deepEqual([row.x >= 0 && row.x+row.width <= 320,await sideways(page)],[true,0],fail("inside the screen"));
      await page.context().close();
    }
  },
  async "a currency estimate stands on its own line under the price with its rate and date"() {
    const rate = { fromCurrency:"USD", toCurrency:"TRY", source:"Central bank", url:"https://rates.example/daily", digest:"c".repeat(64), grantVersion:1,
      digits:2, multiplier:35, publishedAt:"2026-12-20T09:30:00Z", validUntil:later, expiresAt:later };
    const talk = conversation();
    // In another currency: an offer with a rate, one without, and one with a rate but no known delivery total. In the page's own currency nothing is converted.
    talk.offers = ({ market, shipTo, currency, sourceCurrency }) => {
      const offer = (estimate,open = false) => ({ source:"Store", section:"import", grantVersion:1, expiresAt:later, total:open ? null : 120.5, alertEligible:false, estimate,
        quote:{ variantId:"one", destination:{ market, shipTo, currency:sourceCurrency ?? currency }, price:100, shipping:15, tax:5.5, stock:2,
          deliveryConfirmed:!open, observedAt:seen, condition:"new", url:"https://store.example/one" } });
      return !sourceCurrency ? [offer()] :
        [offer({ currency, price:3500, total:4217.5, rate }),offer({ currency, price:null, total:null, rate:null }),offer({ currency, price:3500, total:null, rate },true)];
    };
    const lines = async offer => (await offer.innerText()).split("\n").map(line => line.replace(/\s+/g," ").trim());
    await screens("/products/one",talk,async (page,fail,tr) => {
      const offers = page.locator("#offers").locator("xpath=..").locator("p:has(strong)");
      await offers.first().waitFor();
      assert.deepEqual(await Promise.all((await offers.all()).map(async offer => (await lines(offer)).length)),[5],fail("own currency"));
      // A list with an offer has its link at the top of the page and no sentence of an empty list.
      const jump = page.getByRole("link",{ name:tr ? "Tekliflere git" : "Go to offers" });
      assert.deepEqual([await jump.count(),await jump.first().getAttribute("href"),await page.getByText(tr ? /satış teklifi yok|bağlı bir mağaza yok/ : /No offers in|no store is connected/).count()],
        [1,"#offers",0],fail("link to the offers"));
      await page.getByLabel(tr ? "Teklif para birimi" : "Offer currency").fill("USD");
      await page.getByRole("button",{ name:tr ? "Teklifleri getir" : "View offers" }).click();
      await page.waitForURL(url => url.searchParams.get("sourceCurrency") === "USD");
      await settled(page);
      // The page of the other currency has its data too.
      assert.equal(await page.getByRole("alert").filter({ visible:true }).count(),0,fail("converted page"));
      await offers.nth(2).waitFor();
      const [converted,bare,open] = await Promise.all([0,1,2].map(i => lines(offers.nth(i))));
      const link = offers.nth(0).locator("a",{ hasText:rate.source }), source = (await link.innerText()).replace(/\s+/g," ");
      const said = (words,amount) => (words[+!tr]+money(amount,"TRY",tr)+(tr ? " · Kur " : " · Rate ")).replace(/\s+/g," ");
      // The link shows the day on which the rate was published.
      assert.deepEqual([await link.locator("time").getAttribute("datetime"),/^Central bank \S/.test(source)],[rate.publishedAt,true],fail("rate date "+source));
      // The estimate is the second line and stands alone: the amount, the source of the rate and its date. The line of the store no longer holds it.
      assert.deepEqual([converted[1],converted.at(-1),converted.length],[said(["Tahmini ","Estimated "],4217.5)+source,tr ? "Kaynak Store ürün sayfası" : "Source Store product page",6],
        fail("own line "+JSON.stringify(converted)));
      assert.deepEqual([await link.getAttribute("href"),await link.getAttribute("rel")],[rate.url,"noreferrer"],fail("rate link"));
      // An offer without a rate says so in the same place. An offer without a delivery total still converts its price.
      assert.deepEqual([bare[1],bare.length],[tr ? "Kur bilgisi yok" : "Conversion unavailable",6],fail("no rate "+JSON.stringify(bare)));
      assert.deepEqual([open[1],open.length],[said(["Tahmini fiyat ","Estimated price "],3500)+source,6],fail("price alone "+JSON.stringify(open)));
      // A screen reader gets the same words, amount and link.
      const heard = (await offers.nth(0).ariaSnapshot()).replace(/\s+/g," ");
      assert.ok(heard.includes(said(["Tahmini ","Estimated "],4217.5).trim()) && heard.includes('link "'+source+'"'),fail("heard "+heard));
      assert.ok(await legible(offers.nth(0)) >= 4.5 && await legible(link) >= 4.5,fail("legible"));
      // The line breaks inside the offer on a narrow phone.
      assert.deepEqual(await offers.evaluateAll(nodes => nodes.map(node => node.scrollWidth-node.clientWidth)),[0,0,0],fail("inside the offer"));
    });
  },
  async "a measured curve carries the ends of its data on its axes and in its name"() {
    const reading = (...pairs) => () => [{ proofs:[{ ...proof("curve"), digest:"b".repeat(64), grantVersion:1 }], incompatibleWith:[],
      value:{ kind:"frequency-response", unit:"dB", revision:"r1", number:null, label:null, curve:{ method:"Sweep", methodVersion:"2", rig:"Coupler A", channel:"mean",
        calibration:"Flat", software:"Trace 4", fit:"Sealed", baseline:"None", uncertainty:0.5, points:pairs.map(([hz,value]) => ({ hz, value })) } } }];
    // The highest and the lowest value are inside the curve, not at its ends.
    const talk = Object.assign(conversation(),{ measurements:reading([20,-1],[100,-3.5],[1000,5.25],[20000,0.5]) }), values = ["5.25 dB","-3.5 dB","20 Hz","20000 Hz"];
    const name = tr => "frequency-response · Coupler A · "+(tr ? "20 Hz ile 20000 Hz arası, en düşük -3.5 dB, en yüksek 5.25 dB" : "20 Hz to 20000 Hz, lowest -3.5 dB, highest 5.25 dB");
    const near = (a,b) => Math.abs(a-b) <= 4, right = box => box.x+box.width, bottom = box => box.y+box.height;
    /** One picture of a curve with its four labels, wherever the page draws it. */
    async function stands(picture,fail,tr) {
      const section = picture.locator("xpath=.."), row = picture.locator("xpath=following-sibling::div[2]");
      const labels = [picture.locator("xpath=preceding-sibling::div[1]"),picture.locator("xpath=following-sibling::div[1]"),row.locator("span").nth(0),row.locator("span").nth(1)];
      assert.deepEqual(await Promise.all(labels.map(label => label.innerText())),values,fail("labels"));
      // The values are said once: by the name of the picture. No label reaches a screen reader and no line under the picture repeats the range.
      const heard = await section.ariaSnapshot(), rest = heard.replace(name(tr),"");
      assert.deepEqual([rest.length < heard.length,values.filter(value => rest.includes(value)),(await section.innerText()).includes("20 - 20000 Hz")],[true,[],false],fail("said once "+heard));
      const [image,axes,line,frame,high,low,first,last] = await Promise.all([picture,picture.locator("path"),picture.locator("polyline"),section,...labels].map(place => place.boundingBox()));
      const fills = box => near(box.x,image.x) && near(box.y,image.y) && near(right(box),right(image)) && near(bottom(box),bottom(image));
      // Both axes end in the corners of the picture, and the curve reaches all four edges: its lowest point is on the lower axis.
      assert.ok(fills(axes),fail("axes "+JSON.stringify([image,axes])));
      assert.ok(fills(line),fail("curve box "+JSON.stringify([image,line])));
      // Frequency runs on a logarithmic axis and the value rises upward: 100 Hz and 0.5 dB stand where their share of the range puts them.
      const dots = (await picture.locator("polyline").getAttribute("points")).split(" ").map(pair => pair.split(",").map(Number));
      const across = (dots[1][0]-dots[0][0])/(dots[3][0]-dots[0][0]), down = (dots[3][1]-dots[2][1])/(dots[1][1]-dots[2][1]);
      assert.ok(Math.abs(across-Math.log(100/20)/Math.log(20000/20)) < 0.005 && Math.abs(down-(5.25-0.5)/(5.25+3.5)) < 0.005 && dots[2][1] < dots[1][1],fail("curve line "+JSON.stringify(dots)));
      // The picture and its labels stay inside their own column, and no label covers another.
      assert.ok([image,high,low,first,last].every(box => frame.x <= box.x && right(box) <= right(frame)+1) && right(first) <= last.x,fail("inside the section "+JSON.stringify([frame,image,first,last])));
      // The highest value stands above the upper end of the upright axis and the lowest under its lower end, both close to the picture.
      assert.ok(near(high.x,image.x) && bottom(high) <= image.y && image.y-bottom(high) <= 16 && near(low.x,image.x) && low.y >= bottom(image) && low.y-bottom(image) <= 16,
        fail("value axis "+JSON.stringify([image,high,low])));
      // The first and the last frequency stand under the two lower corners, on one line below the lowest value.
      assert.ok(near(first.x,image.x) && near(right(last),right(image)) && near(first.y,last.y) && first.y >= bottom(low) && first.y-bottom(low) <= 16,
        fail("frequency axis "+JSON.stringify([image,low,first,last])));
      assert.ok((await Promise.all(labels.map(legible))).every(ratio => ratio >= 4.5),fail("legible"));
    }
    await screens("/products/one",talk,async (page,fail,tr) => {
      await page.getByRole("heading",{ name:"frequency-response · mean" }).waitFor();
      // The name of the picture says the four ends to a screen reader.
      const picture = page.getByRole("img",{ name:name(tr), exact:true });
      assert.equal(await picture.count(),1,fail("name"));
      await stands(picture,fail,tr);
    });
    // Two curves side by side: each keeps its labels in its own column, also in the narrow columns of a phone.
    await screens("/compare",talk,async (page,fail,tr) => {
      const pair = page.getByRole("img",{ name:name(tr), exact:true });
      await pair.nth(1).waitFor();
      for (const i of [0,1]) await stands(pair.nth(i),part => fail("curve "+i+" | "+part),tr);
    });
    // Equal values: one value stands above the picture and the line runs along its top.
    const flat = await visit("/en/products/one",{ talk:Object.assign(conversation(),{ measurements:reading([20,3],[1000,3],[20000,3]) }) });
    await settled(flat.page);
    const level = flat.page.getByRole("img",{ name:/lowest 3 dB, highest 3 dB$/ });
    await level.waitFor();
    assert.deepEqual([await level.locator("xpath=../div[@aria-hidden]").allTextContents(),
      await level.locator("polyline").evaluate(node => { const line = node.getBoundingClientRect(), box = node.ownerSVGElement.getBoundingClientRect(); return line.top-box.top <= 4 && line.height <= 2; })],
      [["3 dB","20 Hz 20000 Hz"],true],"flat | one value");
    await flat.page.context().close();
  },
  async "a video review names its maker, its day and its kind and keeps the other fields of its record off the screen"() {
    const kinds = { listening:["Dinleme izlenimi","Listening impressions"], measurement:["Ölçüme dayalı","Based on measurements"], comparison:["Karşılaştırma","Comparison"] };
    for (const [method,words] of Object.entries(kinds)) for (const tr of [true,false]) for (const place of ["product","card"]) {
      const fail = part => [method,tr ? "tr" : "en",place,part].join(" | ");
      // The product page and the card host the same player. The video speaks the other language and its maker stands apart from the product.
      const { page } = await visit((tr ? "/tr" : "/en")+(place === "product" ? "/products/one" : "/catalog"),
        { talk:Object.assign(conversation(),{ clip:{ method, disclosure:"independent", lang:tr ? "en" : "tr" } }), viewport:{width:390,height:844} });
      if (place === "card") await more(page,(tr ? "Devamı" : "More")+" Studio Reference 01").click().catch(() => {});
      const video = page.getByRole("region",{ name:tr ? "Video incelemesi" : "Video review", exact:true });
      await video.waitFor().catch(() => {});
      assert.equal(await video.count(),1,fail("video block"));
      await settle(page);
      // One reading, so a clock that turns local in between cannot split the line from its day.
      const read = await video.evaluate(node => ({ lines:node.innerText.split("\n").map(line => line.trim()).filter(Boolean),
        days:[...node.querySelectorAll("time")].map(day => [day.dateTime,day.innerText]) }));
      assert.deepEqual(read.days.map(day => day[0]),["2026-12-01T12:00:00Z"],fail("one date, the day it came out"));
      const day = read.days[0][1], maker = "Review desk · "+day+" · "+words[+!tr], source = (tr ? "Kaynak" : "Source")+" Review desk · YouTube";
      assert.ok(/2026/.test(day) && !/\d:\d\d/.test(day),fail("day without the hour "+day));
      assert.equal(read.lines[0],maker,fail("maker, day and kind"));
      // Every line of the block is one that a reader needs. A field of the record that came back would be a line more.
      assert.deepEqual(read.lines,[maker,...(tr ? ["Oynatıcıyı açınca tarayıcın YouTube’a bağlanır.","Videoyu aç"] : ["Opening the player connects your browser to YouTube.","Open video review"]),source],fail("the whole block"));
      assert.deepEqual(await video.getByRole("link",{ name:"Review desk · YouTube", exact:true }).evaluateAll(nodes => nodes.map(node => [node.href,node.rel])),
        [["https://www.youtube.com/watch?v=abcdefghijk","noreferrer"]],fail("source"));
      await page.context().close();
    }
  },
  async "a video review says how its maker stands to the product and adds no line for an independent one"() {
    const ties = { sponsored:["Sponsorlu","Sponsored"], affiliate:["Satış ortaklığı var","Affiliate links"],
      sample:["Ürünü üretici ya da satıcı verdi","Product supplied by the maker or a seller"], unknown:["Kanalın üreticiyle ilişkisi bilinmiyor","The channel's ties to the maker are unknown"], independent:[] };
    // A card shows the same block, and says every relationship too.
    for (const [disclosure,words] of Object.entries(ties)) for (const tr of [true,false]) for (const place of ["product","card"]) {
      const fail = part => [tr ? "tr" : "en",part].join(" | ");
      const { page } = await visit((tr ? "/tr" : "/en")+(place === "product" ? "/products/one" : "/catalog"),{ talk:Object.assign(conversation(),{ clip:{ disclosure } }), viewport:{width:320,height:800} });
      if (place === "card") await more(page,(tr ? "Devamı" : "More")+" Studio Reference 01").click().catch(() => {});
      const video = page.getByRole("region",{ name:tr ? "Video incelemesi" : "Video review", exact:true });
      await video.waitFor().catch(() => {});
      await settle(page);
      const lines = await video.evaluateAll(nodes => nodes.flatMap(node => node.innerText.split("\n").map(line => line.trim()).filter(Boolean)));
      // The words stand right under the maker, the day and the kind. An independent review has the player there, and one line fewer.
      const player = tr ? "Oynatıcıyı açınca tarayıcın YouTube’a bağlanır." : "Opening the player connects your browser to YouTube.";
      assert.deepEqual([lines.length,lines[1]],words.length ? [5,words[+!tr]] : [4,player],fail(place+(words.length ? " says "+disclosure : " is silent when independent")));
      await page.context().close();
    }
  },
  async "a card without an outside source for its model keeps silent about it"() {
    // The card has a delivered price. Its first small line is the store, and the source of the model would be the second.
    const list = known => context => [item("one","Reference 01",{ ...priced(context), identitySources:known })];
    for (const [known,more] of [[undefined,[]],[sources,["Manufacturer Reference 20 Dec 2026"]]]) {
      const { page } = await visit("/en/catalog",{ talk:Object.assign(conversation(),{ shelf:list(known) }) });
      await settled(page);
      const notes = first(page).locator("small");
      assert.deepEqual((await notes.allInnerTexts()).slice(1),more,"the source of the model");
      assert.deepEqual(await notes.getByRole("link",{ name:"Reference", exact:true }).evaluateAll(nodes => nodes.map(node => [node.href,node.rel])),known ? [["https://identity.example/0","noreferrer"]] : [],"its link");
      await page.context().close();
    }
  },
  // The clock of the visitor stands hours behind the day that the page was seen on. The day stays as it was written.
  async "the price a manufacturer lists stands on its card with its country and its day, a card without one says why, and all cards keep one height"() {
    const made = [{ variantId:"one", source:"headphones.long-maker-name.example", manufacturer:true, url:"https://identity.example/0", checkedAt:seen, expiresAt:later }];
    const rows = [["one","Reference 01"],["two","Monitor 02"],["three","İz 03"],["four","Model 04"],["five","Studio 05"]];
    for (const tr of [true,false]) for (const width of [1440,1024,390,360,320]) {
      const fail = part => [tr ? "tr" : "en",width,part].join(" | "), state = { prices:[] };
      const list = context => rows.map(([id,model],i) => item(id,model,{ identitySources:made.map(row => ({ ...row, variantId:id })), listPrice:state.prices[i] ?? null, ...(state.offer && i === 1 && priced(context)) }));
      const { page } = await visit((tr ? "/tr" : "/en")+"/catalog",{ talk:Object.assign(conversation(),{ shelf:list, price:() => ({ identitySources:made }) }), viewport:{width,height:800}, timezoneId:"America/Los_Angeles" });
      const read = async () => { await settled(page); return page.locator("li[id^=card-]").evaluateAll(cards => cards.map(card => [...card.querySelectorAll("article > div:first-child > div small")].map(node => node.innerText))); };
      assert.deepEqual(await read(),rows.map(() => [unknown(tr)]),fail("no price is known"));
      const height = async () => (await sizes(page)).cards[0][3], before = await height();
      state.prices = lists;
      await page.reload();
      const cards = await read();
      assert.deepEqual(cards.slice(0,4),listWords(tr).map(words => [words.map((part,i) => i && width <= 360 ? part.split(",")[0] : part).join("\n")]),fail("two prices and two reasons"));
      assert.deepEqual(cards[4],[unknown(tr)],fail("no record"));
      assert.equal(await height(),before,fail("one height with a price and without one"));
      // The page still says that no model has a delivered price.
      assert.equal(await page.getByText(tr ? "Bu sayfadaki modellerde teslimat dahil fiyat yok." : "No model on this page has a delivered price yet.",{ exact:true }).count(),1,fail("no delivered price"));
      // The source of the model stands in the story of the card.
      if (width === 1440) {
        await page.locator("li[id=card-one] button[aria-expanded]").click();
        await page.locator("#story-one[data-open]").getByRole("link",{ name:"headphones.long-maker-name.example", exact:true }).waitFor().catch(() => {});
        assert.equal(await page.locator("#story-one").getByRole("link",{ name:"headphones.long-maker-name.example", exact:true }).count(),1,fail("the source in the story"));
      }
      // A row of the list has no story, so it names the source as well, and it has room for the day on every screen.
      const view = name => page.getByRole("button",{ name, exact:true });
      if (width === 1440 || width === 320) {
        await view(tr ? "Liste" : "List").click();
        const [line,source] = (await read())[0];
        assert.deepEqual([line,source.includes("headphones.long-maker-name.example")],[listWords(tr)[0].join("\n"),true],fail("a row of the list"));
        const gaps = await page.locator("li[id=card-one] article > div:first-child > div small").evaluateAll(lines => lines.slice(1).map((line,i) => line.getBoundingClientRect().top-lines[i].getBoundingClientRect().bottom));
        assert.ok(gaps.length && gaps.every(gap => gap > -1),fail("no line stands on another "+gaps));
        await view(tr ? "Izgara" : "Grid").click();
      }
      // A delivered price stands alone on its card. The card beside it keeps the maker's price and is as tall.
      state.offer = true;
      await page.reload();
      const [one,two] = (await read()).map(card => card.join("\n"));
      assert.deepEqual([one.includes(listWords(tr)[0][0]),two.includes(listWords(tr)[1][0]),two.includes("Proof shop")],[true,false,true],fail("a delivered price alone"));
      const beside = await height();
      if (width === 1440) {
        await view(tr ? "Liste" : "List").click();
        assert.equal((await read())[1].join().includes(listWords(tr)[1][0]),false,fail("a delivered price alone in its row"));
        await view(tr ? "Izgara" : "Grid").click();
      }
      state.prices = [];
      await page.reload();
      await settled(page);
      assert.equal(beside,await height(),fail("a maker's price beside a delivered one makes no card taller"));
      await page.context().close();
    }
  },
  async "a product page and a comparison name the seller, the page, the country, the day and the tax of a list price"() {
    const told = tr => tr ? [" · Vergi dahil"," · Vergi hariç"] : [" · Tax included"," · Tax not included"], end = tr => tr ? "Üretimden kalktı · " : "Discontinued · ";
    const expected = (tr,i) => { const [line,place] = listWords(tr)[i];
      return [(i === 1 ? end(tr) : "")+line,"Studio · "+(place ? place+told(tr)[i] : tr ? "Son kontrol: 20 Ara 2026" : "Last checked: 20 Dec 2026")]; };
    const block = page => page.locator("article a[href^='https://maker.example/']").evaluateAll(links => links.map(link => [...link.closest("div").parentElement.innerText.split("\n"),link.href,link.rel]));
    for (const i of lists.keys()) await screens("/products/one",Object.assign(conversation(),{ price:() => ({ listPrice:lists[i] }) }),async (page,fail,tr) => {
      assert.deepEqual(await block(page),[[...expected(tr,i),lists[i].url,"noreferrer"]],fail("list "+i));
      const link = page.locator("article a[href^='https://maker.example/']");
      for (const part of [link,link.locator("xpath=..")]) assert.ok(await legible(part) >= 4.5,fail("legible "+i));
      // It takes the place of no delivered price: the sentence stays, and nothing offers to watch it.
      assert.deepEqual([await page.getByText(priceWords(tr)[1],{ exact:true }).count(),await page.getByText(priceWords(tr)[0]).count(),
        await page.getByRole("link",{ name:/^(Fiyatı takip et|Watch price)/ }).count()],[1,0,0],fail("no offer "+i));
    });
    // An unknown tax is not told. A model that is out of stock at its maker, or whose page names no state, keeps its price. One price may stand for the euro area.
    for (const tr of [true,false]) {
      const { page } = await visit((tr ? "/tr" : "/en")+"/products/one",{ talk:Object.assign(conversation(),{ price:() => ({ listPrice:{ ...lists[0], country:"EU", taxIncluded:null, status:tr ? "out-of-stock" : null } }) }) });
      await settled(page);
      assert.deepEqual((await block(page)).map(words => words.slice(0,2)),[[listWords(tr)[0][0],"Studio · "+(tr ? "Avro bölgesi, 20 Ara 2026" : "Euro area, 20 Dec 2026")]],"unknown tax, out of stock or no state, euro area");
      await page.context().close();
    }
    await screens("/products/one",conversation(),async (page,fail,tr) => assert.equal(await page.getByText(unknown(tr),{ exact:true }).count(),1,fail("no record")));
    const rows = () => [item("one","Reference 01",{ listPrice:lists[0] }),item("two","Monitor 02",{ listPrice:null })];
    await screens("/compare",Object.assign(conversation(),{ rows }),async (page,fail,tr) => {
      assert.deepEqual(await block(page),[[...expected(tr,0),lists[0].url,"noreferrer"]],fail("one line in the comparison"));
      assert.equal(await page.getByText(priceWords(tr)[1],{ exact:true }).count(),2,fail("both without a delivered price"));
      assert.deepEqual(await page.locator("article").evaluateAll((nodes,words) => nodes.map(node => node.innerText.split(words).length-1),unknown(tr)),[0,1],fail("the other one says why it has none"));
    });
  },
  async "the quick view repeats the list price of the card"() {
    // The Turkish pages are dark and their model has a delivered price as well, which stands beside the maker's price here.
    for (const tr of [true,false]) for (const i of [...lists.keys(),lists.length]) {
      const listPrice = lists[i] ?? null, words = tr => listWords(tr)[i] ?? [unknown(tr)];
      const { page } = await visit((tr ? "/tr" : "/en")+"/catalog",{ theme:tr ? "dark" : "light",
        talk:Object.assign(conversation(),{ shelf:() => [item("one","Reference 01",{ listPrice })], price:context => ({ listPrice, ...(tr && priced(context)) }) }) });
      await settled(page);
      assert.ok(await legible(first(page).locator("small").first()) >= 4.5,(tr ? "tr " : "en ")+i+" legible on the card");
      await page.getByRole("button",{ name:(tr ? "Hızlı incele " : "Quick view ")+"Reference 01", exact:true }).click();
      const line = page.getByRole("dialog").locator("small").filter({ hasText:words(tr)[0] });
      await line.waitFor().catch(() => {});
      assert.deepEqual(await line.allInnerTexts(),[words(tr).join("\n")],(tr ? "tr " : "en ")+i);
      assert.equal(await page.getByRole("dialog").getByText("Proof shop").count(),+tr,(tr ? "tr " : "en ")+i+" beside a delivered price");
      assert.ok(await legible(line) >= 4.5,(tr ? "tr " : "en ")+i+" legible");
      await page.context().close();
    }
  },
  async "a compared model without a price says so where the price of the others stands"() {
    const rows = context => [{ ...item("one","Reference 01"), ...priced(context), listPrice:lists[0] },item("two","Monitor 02")];
    const none = tr => priceWords(tr)[1];
    await screens("/compare",Object.assign(conversation(),{ rows }),async (page,fail,tr) => {
      const total = priceWords(tr)[0], price = page.getByText(total);
      await price.waitFor().catch(() => {});
      const columns = page.getByRole("region",{ name:tr ? "Ürün karşılaştırması" : "Product comparison" }).locator(":scope > article");
      assert.deepEqual(await columns.evaluateAll((nodes,[none,total]) => nodes.map(node => [node.innerText.split(none).length-1,node.innerText.includes(total)]),[none(tr),total]),
        [[0,true],[1,false]],fail("only the model without a price"));
      assert.deepEqual(await columns.evaluateAll((nodes,words) => nodes.map(node => node.innerText.split(words).length-1),listWords(tr)[0][0]),[1,0],fail("the maker's price beside a delivered one, once"));
      // The sentence takes the slot of the price: the same child of the same block in the column of its own model.
      const line = columns.nth(1).getByText(none(tr),{ exact:true });
      const slot = place => place.evaluate(node => [[...node.parentElement.children].indexOf(node),node.parentElement.className,node.className,node.getBoundingClientRect().height > 0]);
      assert.deepEqual(await slot(line),[...(await slot(price)).slice(0,3),true],fail("in the place of the price"));
      // A compared column keeps its measures on top of its price, so the columns read against each other.
      const tops = await measureTops(columns,tr);
      assert.deepEqual([tops.length,tops[0] < (await price.boundingBox()).y,tops[1] < (await line.boundingBox()).y],[2,true,true],fail("measures above the price"));
      assert.ok(await legible(line) >= 4.5,fail("legible"));
    });
    // A product keeps the sentence once, and no link stands beside it: nothing is there to watch. No link leads to an empty list of offers. A catalog page
    // where no model has a price says it once for the whole page, and no card repeats it.
    for (const tr of [true,false]) {
      const { page } = await visit((tr ? "/tr" : "/en")+"/products/one");
      await settled(page);
      const line = page.getByText(none(tr),{ exact:true });
      assert.deepEqual([await line.count(),await line.locator("xpath=..").getByRole("link").count()],[1,0],(tr ? "tr" : "en")+" | product | once, without a watch link");
      await page.goto(address((tr ? "/tr" : "/en")+"/catalog"));
      await settled(page);
      assert.deepEqual([await page.getByText(none(tr),{ exact:true }).count(),await page.getByText(tr ? "Bu sayfadaki modellerde teslimat dahil fiyat yok." :
        "No model on this page has a delivered price yet.",{ exact:true }).count()],[0,1],(tr ? "tr" : "en")+" | catalog | once for the page");
      await page.context().close();
    }
  },
  // The first screen is promised to a model without a photo: a photo stands above the price and moves the link below it.
  async "a product page opens with its price and its actions, and without a photo the smallest phone shows its main button in the first screen"() {
    for (const tr of [true,false]) for (const [arm,more] of [["no price",{}],["list price",{ price:() => ({ listPrice:lists[0] }) }],["priced",{ price:priced }],["priced, list price",{ price:context => ({ ...priced(context), listPrice:lists[0] }) }],["photo",{ picture:photo }],["photo, priced",{ picture:photo, price:priced }]]) {
      const fail = part => [tr ? "tr" : "en",arm,part].join(" | ");
      const { page } = await visit((tr ? "/tr" : "/en")+"/products/one",{ talk:Object.assign(conversation(),more), viewport:{width:320,height:568} });
      await settled(page);
      // Each visit is the page it stands for: one of the two price lines and never both.
      const total = page.getByText(priceWords(tr)[0]), none = page.getByText(priceWords(tr)[1],{ exact:true }), sold = arm.includes("priced");
      assert.deepEqual([await none.count(),await total.count()],sold ? [0,1] : [1,0],fail("its own price line"));
      // The link is found by the start of its name. Its whole wording is the business of another scenario.
      const link = page.getByRole("link",{ name:new RegExp("^"+(tr ? "Fiyatı takip et" : "Watch price")) });
      assert.equal(await link.count(),+sold,fail("a watch link for an offer alone"));
      // One button acts. A price can be watched, so its link is the main button. Without a price the comparison leads until the model is chosen.
      const compare = page.locator("article button[aria-pressed]:not([aria-label])"), acts = place => place.evaluate(node => getComputedStyle(node).boxShadow !== "none");
      assert.deepEqual([sold && await acts(link),await acts(compare)],[sold,!sold],fail("one main button"));
      // The model has no offer and no measurement here. Each section says so in its own words, and no link leads to the empty list.
      const said = text => page.getByText(text,{ exact:true }).count();
      assert.deepEqual(await Promise.all([sold ? tr ? "TRY ile satış teklifi yok." : "No offers in TRY." : tr ? "Mağaza fiyatı yok: henüz bağlı bir mağaza yok." : "No store price: no store is connected yet.",tr ? "Ölçüm yok." : "No measurements.",
        tr ? "Sonuç bulunamadı." : "No results."].map(said)),[1,1,0],fail("empty sections in their own words"));
      assert.equal(await page.getByRole("link",{ name:tr ? "Tekliflere git" : "Go to offers" }).count(),0,fail("no link to an empty list"));
      // Nothing has scrolled. The whole link stands above the bottom edge, and a press on its first and its last pixel row reaches it.
      const stands = place => place.evaluate(node => {
        const box = node.getBoundingClientRect(), hit = y => node.contains(document.elementFromPoint(box.left+box.width/2,y));
        return [scrollY,Math.round(box.top),Math.round(box.bottom),innerHeight,hit(box.top+1),hit(box.bottom-1)];
      });
      const stand = await stands(sold ? link : compare);
      if (!more.picture) assert.ok(stand[0] === 0 && stand[1] >= 0 && stand[2] <= stand[3] && stand[4] && stand[5],
        fail("first screen "+(sold ? "with a price " : "without a price ")+JSON.stringify(stand)));
      // The price line leads, be it a price or the sentence that there is none: the main button stands under it.
      assert.ok((await (sold ? total : none).boundingBox()).y < stand[1],fail("its price line above the main button"));
      // The price to pay leads with its actions, and the maker's price follows them. Without one the maker's price stands above the actions.
      const maker = page.getByText(arm.includes("list price") ? listWords(tr)[0][0] : unknown(tr)), under = await compare.boundingBox();
      assert.deepEqual([await maker.count(),(await maker.boundingBox()).y > under.y+under.height],[1,sold],fail("the maker's price under a delivered one"));
      // The measures of the model follow the row of the bookmark and the comparison choice, once, with a photo too.
      const tops = await measureTops(page.locator("article"),tr);
      const row = await page.getByRole("button",{ name:/^Reference 01 · / }).first().locator("xpath=..").boundingBox().catch(() => null);
      assert.deepEqual([tops.length,!!row && tops[0] >= row.y+row.height],[1,true],fail("measures under the actions"));
      assert.equal(await sideways(page),0,fail("sideways scroll"));
      // A chosen model is no longer the next step.
      if (!sold) { await compare.click(); assert.deepEqual([await compare.getAttribute("aria-pressed"),await acts(compare)],["true",false],fail("chosen")); }
      await page.context().close();
    }
  },
  async "an empty list of offers is one sentence without a form, and the form stays once another currency was asked for"() {
    await screens("/products/one",conversation(),async (page,fail,tr) => {
      const field = page.getByLabel(tr ? "Teklif para birimi" : "Offer currency"), line = code => page.getByText(tr ? code+" ile satış teklifi yok." : "No offers in "+code+".",{ exact:true });
      const [title,words] = await Promise.all([page.locator("#offers"),page.getByText(tr ? "Mağaza fiyatı yok: henüz bağlı bir mağaza yok." : "No store price: no store is connected yet.",{ exact:true })].map(place => place.boundingBox()));
      assert.equal(await field.count(),0,fail("no form over an empty list"));
      if (page.viewportSize().width > 600) assert.ok(title.y < words.y+words.height && words.y < title.y+title.height,fail("one line "+JSON.stringify([title,words])));
      const asked = new URL(page.url());
      asked.searchParams.set("sourceCurrency","USD");
      await page.goto(asked.href);
      await settled(page);
      assert.deepEqual([await field.inputValue().catch(() => null),await line("USD").count()],["USD",1],fail("the way back from another currency"));
    });
  },
  async "offers that come and go leave the currency form in the hand"() {
    const watched = page => page.getByRole("link",{ name:/^Watch price/ }).count();
    const talk = conversation(), field = page => page.getByLabel("Offer currency"), said = (page,words) => page.getByText(words,{ exact:true }).count();
    // An unread list names itself and brings no form.
    talk.offers = () => null;
    const { page } = await visit("/en/products/one",{ talk, clock:true });
    await page.getByText("Offers unavailable.",{ exact:true }).waitFor();
    assert.deepEqual([await field(page).count(),await watched(page)],[0,0],"unread");
    talk.offers = ({ market, shipTo, currency }) => [{ source:"Store", section:"import", grantVersion:1, expiresAt:later, total:120.5, alertEligible:false,
      quote:{ variantId:"one", destination:{ market, shipTo, currency }, price:100, shipping:15, tax:5.5, stock:2, deliveryConfirmed:true, observedAt:seen, condition:"new", url:"https://store.example/one" } }];
    await refresh(page);
    await field(page).fill("USD");
    // An offer can be watched as soon as it stands in the list, with or without a delivered total of the model.
    assert.equal(await watched(page),1,"an offer to watch");
    talk.offers = () => [];
    await refresh(page);
    assert.deepEqual([await said(page,"No offers in TRY."),await field(page).inputValue().catch(() => null),await field(page).evaluate(node => node === document.activeElement).catch(() => null)],[1,"USD",true],"the last offer left");
    assert.equal(await watched(page),0,"nothing left to watch");
    await page.context().close();
  },
  async "the watch link of a product says before the press that watching the price is a Premium feature"() {
    await screens("/products/one",Object.assign(conversation(),{ price:priced }),async (page,fail,tr) => {
      const link = page.getByRole("link",{ name:(tr ? "Fiyatı takip et" : "Watch price")+" · Premium", exact:true });
      assert.equal(await link.count(),1,fail("says Premium"));
      // The words stand in one piece: no gap of the link's row and no line break splits them.
      assert.equal(await link.evaluate(node => node.innerText),(tr ? "Fiyatı takip et" : "Watch price")+" · Premium",fail("one piece"));
      // The word is English on both pages. A Turkish page tells a screen reader so.
      assert.deepEqual(await link.locator("span span").evaluateAll(nodes => nodes.map(node => [node.innerText,node.lang])),[["Premium",tr ? "en" : ""]],fail("spoken in English"));
      const target = new URL(await link.getAttribute("href"),page.url());
      assert.deepEqual([target.pathname,target.hash.slice(1)],[(tr ? "/tr" : "/en")+"/watches",new URL(page.url()).search.slice(1)+"&id=one"],fail("target"));
      const [box,ground] = await Promise.all([link,link.locator("xpath=..")].map(place => place.boundingBox()));
      assert.ok(box.height >= 44 && box.x >= ground.x && box.x+box.width <= ground.x+ground.width+0.5,fail("press area inside its box "+JSON.stringify([box,ground])));
      assert.ok(await legible(link) >= 4.5,fail("legible"));
    });
  },
  async "a product page saves and compares its model with the pieces of a catalog card"() {
    const keys = ["save","drop","guest","none","compare","picked","open","five","failed","unread","retry","account","signIn","quick"];
    const words = tr => Object.fromEntries(keys.map((key,i) => [key,(tr ?
      ["Koleksiyona ekle","Koleksiyondan çıkar","Kaydetmek için giriş yap","Koleksiyon alınamadı","Karşılaştır","Seçildi","Karşılaştırmayı aç","Beş model seçili · Karşılaştırmayı aç",
        "Koleksiyon güncellenemedi.","Koleksiyon alınamadı.","Yeniden dene","Hesabım","Giriş yap","Hızlı incele"] :
      ["Save to collection","Remove from collection","Sign in to save","Collection unavailable","Compare","Selected","Open comparison","Five selected · Open comparison",
        "Unable to update collection.","Collection unavailable.","Retry","Account","Sign in","Quick view"])[i]]));
    const chosen = page => page.evaluate(() => JSON.parse(sessionStorage.getItem("catalog.compare") ?? "[]"));
    const choose = (page,ids) => page.evaluate(ids => sessionStorage.setItem("catalog.compare",JSON.stringify(ids)),ids);
    // A wait that ends either way. The comparison after it names what is missing.
    const shown = place => place.first().waitFor().catch(() => {});
    const sorted = text => text.split("&").filter(Boolean).sort().join("&");
    for (const tr of [true,false]) {
      const say = words(tr), lang = tr ? "/tr" : "/en", fail = part => lang+" | "+part;
      const talk = Object.assign(conversation(),{ kept:[] });
      const { page } = await visit(lang+"/products/one",{ talk, viewport:{width:320,height:568} });
      await settled(page);
      const market = sorted(new URL(page.url()).search.slice(1));
      const mark = (state,where = page) => where.getByRole("button",{ name:"Reference 01 · "+state, exact:true });
      // The choice of a model is one button. It shows its action, and once pressed it shows that the model is chosen.
      // A screen reader hears the shown word first, then the action and the model, as it does for the tick box of a card.
      const said = place => place.evaluateAll(nodes => nodes.map(node => node.innerText.trim()));
      // What the browser itself hands to a screen reader: the names, in its accessibility tree, of the buttons that offer the comparison of a model.
      const heard = async () => {
        const session = await page.context().newCDPSession(page), { nodes } = await session.send("Accessibility.getFullAXTree");
        await session.detach();
        return nodes.filter(node => !node.ignored && node.role?.value === "button").map(node => node.name?.value ?? "").filter(name => new RegExp(say.compare+" (Reference 01|Monitor 02)$").test(name));
      };
      const row = page.getByRole("button",{ name:/^Reference 01 · / }).locator("xpath=.."), compare = row.locator("button[aria-labelledby]");
      // Each link that follows a choice: its words, its page, its market and its models.
      const links = () => row.getByRole("link").evaluateAll(nodes => nodes.map(node => {
        const to = new URL(node.href), ids = to.searchParams.getAll("id");
        to.searchParams.delete("id");
        return [node.innerText,to.pathname,to.search.slice(1).split("&").filter(Boolean).sort().join("&"),ids];
      }));
      const reach = async state => {
        const boxes = await Promise.all([page.getByRole("button",{ name:/^Reference 01 · / }),compare,row.getByRole("link")].map(place => place.boundingBox()));
        assert.ok(boxes.every(box => box?.height >= 44 && box.width >= 44),fail("press area "+state+" "+JSON.stringify(boxes)));
      };
      await shown(mark(say.save));
      assert.deepEqual([await mark(say.save).count(),await compare.count(),await page.locator("header a[aria-label='"+say.account+"']").count()],[1,1,1],fail("both pieces"));
      assert.equal(await row.evaluate((node,name) => [...node.children].findIndex(child => child.getAttribute("aria-label")?.endsWith(name)),say.save),0,fail("one row"));
      // The row stands under the price line, so the page opens with what is known of the price.
      assert.deepEqual(await page.getByText(priceWords(tr)[1],{ exact:true }).evaluateAll((nodes,under) => nodes.map(node => under.getBoundingClientRect().top >= node.getBoundingClientRect().bottom),
        await row.elementHandle()),[true],fail("under the price line"));
      // A member saves the model and takes it back.
      await mark(say.save).click();
      await shown(mark(say.drop));
      assert.deepEqual([talk.kept,await mark(say.drop).evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-pressed")))],[["one"],["true"]],fail("saved"));
      await mark(say.drop).click();
      await shown(mark(say.save));
      assert.deepEqual([talk.kept,await mark(say.save).count()],[[],1],fail("taken back"));
      // A refused write says so right under the pressed button and scrolls into view. Asking again saves the model after all and clears the words.
      talk.refuseSave = true;
      await endUnder(page,row);
      await mark(say.save).click();
      const alert = page.getByRole("alert").filter({ hasText:say.failed });
      await shown(alert);
      assert.deepEqual(await alert.evaluateAll((nodes,under) => nodes.map(node => {
        const box = node.getBoundingClientRect(), gap = box.top-under.getBoundingClientRect().bottom;
        return [box.height > 0 && box.top >= 0 && box.bottom <= innerHeight,gap >= 0 && gap <= 24];
      }),await row.elementHandle()),[[true,true]],fail("failure by the button"));
      await page.setViewportSize({ width:320, height:568 });
      talk.refuseSave = false;
      const { reads, writes } = talk;
      await alert.getByRole("button",{ name:say.retry, exact:true }).click();
      await alert.waitFor({ state:"detached" }).catch(() => {});
      await shown(mark(say.drop));
      assert.deepEqual([await alert.count(),talk.reads-reads,talk.writes-writes,talk.kept,await mark(say.drop).count()],[0,0,1,["one"],1],fail("retry"));
      await mark(say.drop).click();
      await shown(mark(say.save));
      // The choice is pressed, kept for the tab and leads on to a second model.
      assert.deepEqual([await compare.getAttribute("aria-pressed"),await said(compare),await heard(),await links()],["false",[say.compare],[say.compare+" Reference 01"],[]],fail("not chosen yet"));
      await compare.click();
      assert.deepEqual([await compare.getAttribute("aria-pressed"),await said(compare),await heard(),await chosen(page),await links()],["true",[say.picked],[say.picked+" "+say.compare+" Reference 01"],["one"],[[tr ? "Bir model daha seç" : "Choose one more",lang+"/catalog",market,[]]]],fail("chosen"));
      await reach("one more");
      assert.equal(await sideways(page),0,fail("sideways scroll"));
      // The catalog reads the same choice: the card of the model is ticked.
      await page.goto(address(lang+"/catalog"));
      await settled(page);
      const ticks = () => Promise.all(["one","two"].map(id => page.locator("li[id=card-"+id+"]").getByRole("checkbox").isChecked()));
      assert.deepEqual(await ticks(),[true,false],fail("the catalog knows the choice"));
      // A card says a choice in the words of the button.
      assert.deepEqual(await Promise.all(["one","two"].map(id => page.locator("li[id=card-"+id+"] label:has(input[type=checkbox]) span").evaluateAll(nodes => nodes.map(node => node.textContent.trim())))),
        [[say.picked],[say.compare]],fail("the card says the same"));
      // The tick box of each card names the model of that card.
      assert.deepEqual(await Promise.all([["one","Reference 01"],["two","Monitor 02"]].map(([id,model]) =>
        page.locator("li[id=card-"+id+"]").getByRole("checkbox",{ name:say.compare+" "+model, exact:true }).count())),[1,1],fail("each card names its model"));
      // A catalog that the browser brings back whole reads the choice again.
      const restore = async ids => {
        await choose(page,ids);
        await page.evaluate(() => dispatchEvent(new PageTransitionEvent("pageshow",{ persisted:true })));
        await page.waitForFunction(() => document.querySelector("li[id=card-two] input[type=checkbox]")?.checked).catch(() => {});
      };
      await restore(["two"]);
      assert.deepEqual(await ticks(),[false,true],fail("restored page"));
      // The quick view presses the same piece.
      const look = async () => {
        await page.getByRole("button",{ name:say.quick+" Reference 01", exact:true }).click().catch(() => {});
        const press = page.getByRole("dialog").locator("button[aria-labelledby]");
        await shown(press);
        await press.click().catch(() => {});
        return press;
      };
      const inView = await look();
      assert.deepEqual([await inView.evaluateAll(nodes => nodes.map(node => [node.getAttribute("aria-pressed"),node.innerText.trim()])),await heard(),await chosen(page)],[[["true",say.picked]],[say.picked+" "+say.compare+" Reference 01"],["two","one"]],fail("quick view"));
      // The quick view of another model names that model: the choice belongs to the model on view.
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state:"detached" }).catch(() => {});
      await page.getByRole("button",{ name:say.quick+" Monitor 02", exact:true }).click().catch(() => {});
      await shown(page.getByRole("dialog").locator("button[aria-labelledby]"));
      assert.deepEqual(await heard(),[say.picked+" "+say.compare+" Monitor 02"],fail("second model in the quick view"));
      // A press there takes that model out, and no other.
      await page.getByRole("dialog").locator("button[aria-labelledby]").click().catch(() => {});
      await page.waitForFunction(() => JSON.parse(sessionStorage.getItem("catalog.compare") ?? "[]").length === 1).catch(() => {});
      assert.deepEqual([await heard(),await chosen(page)],[[say.compare+" Monitor 02"],["one"]],fail("second model taken out"));
      await page.keyboard.press("Escape");
      // A sixth model finds no room: the quick view says so and leads to the comparison, and a press on the card makes the tray ask which model it replaces.
      const five = ["two","three","four","five","six"], asks = page.getByRole("button",{ name:tr ? "Beş model seçili · Vazgeç" : "Five selected · Cancel", exact:true });
      await restore(five);
      await page.getByRole("button",{ name:say.quick+" Reference 01", exact:true }).click().catch(() => {});
      const way = page.getByRole("dialog").getByRole("link",{ name:tr ? "Beş model seçili · Karşılaştırmayı aç" : "Five selected · Open comparison", exact:true });
      await shown(way);
      assert.deepEqual([await way.count(),await page.getByRole("dialog").locator("button[aria-labelledby]").isDisabled().catch(() => null)],[1,true],fail("the quick view at five"));
      await page.keyboard.press("Escape");
      await page.locator("li[id=card-one]").getByRole("checkbox").click({ force:true }).catch(() => {});
      await shown(asks);
      assert.deepEqual([await asks.count(),await chosen(page)],[1,five],fail("replacement at five"));
      // Brought back with another choice, the catalog forgets the replacement that it asked for.
      await restore(["two"]);
      await asks.waitFor({ state:"detached" }).catch(() => {});
      assert.deepEqual([await asks.count(),await ticks()],[0,[false,true]],fail("restored tray"));
      // A refused bookmark of a card says so on the catalog too.
      talk.refuseSave = true;
      await first(page).getByRole("button",{ name:"Reference 01 · "+say.save, exact:true }).click().catch(() => {});
      await shown(page.getByRole("alert").filter({ hasText:say.failed }));
      assert.equal(await page.getByRole("alert").filter({ hasText:say.failed }).getByRole("button",{ name:say.retry, exact:true }).count(),1,fail("catalog failure"));
      talk.refuseSave = false;
      // With a second model the choice opens the comparison of both. Pressed again, the model leaves it.
      await choose(page,["two"]);
      await page.goto(address(lang+"/products/one"));
      await settled(page);
      await shown(compare);
      await compare.click();
      assert.deepEqual([await chosen(page),await links()],[["two","one"],[[say.open+" (2)",lang+"/compare",market,["two","one"]]]],fail("open comparison"));
      await reach("open comparison");
      await compare.click();
      assert.deepEqual([await compare.getAttribute("aria-pressed"),await said(compare),await heard(),await chosen(page),await links()],["false",[say.compare],[say.compare+" Reference 01"],["two"],[]],fail("taken out"));
      // Four others leave room. As the fifth, the model can still leave.
      const four = ["two","three","four","five"], again = async ids => { await choose(page,ids); await page.reload(); await settled(page); await shown(compare); };
      await again(four);
      assert.deepEqual([await compare.isDisabled(),await links()],[false,[]],fail("room at four"));
      await compare.click();
      assert.deepEqual([await compare.getAttribute("aria-pressed"),await compare.isDisabled(),await chosen(page),await links()],
        ["true",false,[...four,"one"],[[say.open+" (5)",lang+"/compare",market,[...four,"one"]]]],fail("as the fifth"));
      await compare.click();
      assert.deepEqual(await chosen(page),four,fail("the fifth leaves"));
      // Five others leave no room: the button rests and the link shows the five.
      await again(five);
      assert.deepEqual([await compare.isDisabled(),await links()],[true,[[say.five,lang+"/compare",market,five]]],fail("five"));
      // A shut button is no main action. The link beside it leads on.
      assert.equal(await compare.evaluate(node => getComputedStyle(node).boxShadow),"none",fail("no main button at five"));
      await reach("five");
      await page.context().close();
      // While the account is read, the top bar and the bookmark ask nobody to sign in, and the bookmark rests.
      let answer;
      const held = (await visit(lang+"/products/one",{ talk:Object.assign(conversation(),{ kept:[], me:new Promise(done => { answer = done; }) }) })).page;
      // The comments wait for the account too, so the page is not settled yet. Its heading is there.
      await held.locator("main h1:visible").first().waitFor().catch(() => {});
      await shown(mark(say.save,held));
      assert.deepEqual([await mark(say.save,held).evaluateAll(nodes => nodes.map(node => [node.disabled,node.ariaBusy])),await held.locator("header a[aria-label='"+say.signIn+"']").count()],[[[false,null]],0],fail("while the account is read"));
      answer();
      await shown(mark(say.save,held));
      assert.equal(await mark(say.save,held).count(),1,fail("after the account answered"));
      await held.context().close();
      // A collection that cannot be read says so, in its own words, and the bookmark rests. The account answers once the page stands, so the words arrive on a page in view.
      let open;
      const gone = Object.assign(conversation(),{ kept:[], unread:true, me:new Promise(done => { open = done; }) });
      const lost = (await visit(lang+"/products/one",{ talk:gone, viewport:{width:320,height:568} })).page;
      await lost.locator("main h1:visible").first().waitFor().catch(() => {});
      await endUnder(lost,mark(say.save,lost).locator("xpath=.."));
      open();
      await shown(lost.getByRole("alert"));
      assert.deepEqual([await lost.getByRole("alert").evaluateAll(nodes => nodes.map(node => node.firstChild.textContent.trim())),
        await mark(say.none,lost).evaluateAll(nodes => nodes.map(node => node.disabled))],[[say.unread],[true]],fail("collection unavailable"));
      // Nobody pressed anything, so the page stays at its top and the words wait below the window.
      assert.deepEqual(await lost.getByRole("alert").evaluateAll(nodes => nodes.map(node => [scrollY,node.getBoundingClientRect().top >= innerHeight])),[[0,true]],fail("no jump on load"));
      gone.unread = false;
      await lost.getByRole("alert").getByRole("button",{ name:say.retry, exact:true }).click();
      await shown(mark(say.save,lost));
      assert.deepEqual([await mark(say.save,lost).count(),await lost.getByRole("alert").count()],[1,0],fail("read again"));
      await lost.context().close();
      // A guest is led to the sign-in, by the top bar and by the bookmark, with the market of the page.
      // The page stands outside the home market and reads prices in another currency, so a place that lost either shows.
      const guest = (await visit(lang+"/products/one",{ role:"guest" })).page;
      await guest.goto(address(lang+"/products/one").replace("currency=TRY","currency=EUR")+"&sourceCurrency=USD");
      await settled(guest);
      const away = sorted(new URL(guest.url()).search.slice(1)), own = sorted(away.split("&").filter(part => !part.startsWith("sourceCurrency=")).join("&"));
      await shown(mark(say.guest,guest));
      assert.deepEqual([await guest.locator("header a[aria-label='"+say.signIn+"']").count(),await mark(say.guest,guest).count()],[1,1],fail("guest pieces"));
      await mark(say.guest,guest).click();
      await guest.waitForURL(url => url.pathname === lang+"/login").catch(() => {});
      // The door carries the place to return to: this product page with its market, and no card.
      const door = new URL(guest.url()), asked = new URLSearchParams(door.hash.slice(1)), back = new URL(asked.get("back") ?? "/nowhere",door);
      asked.delete("back");
      assert.deepEqual([door.pathname,sorted(asked.toString()),back.pathname,sorted(back.search.slice(1)),back.hash,away.includes("currency=EUR") && away.includes("sourceCurrency=USD")],
        [lang+"/login",sorted("section=account&"+own),lang+"/products/one",away,"",true],fail("guest sign-in"));
      // On the catalog the place is the card of the pressed model, here the second one.
      await guest.goto(address(lang+"/catalog"));
      await settled(guest);
      await guest.locator("li[id=card-two]").getByRole("button",{ name:"Monitor 02 · "+say.guest, exact:true }).click().catch(() => {});
      await guest.waitForURL(url => url.pathname === lang+"/login").catch(() => {});
      const place = new URL(new URLSearchParams(new URL(guest.url()).hash.slice(1)).get("back") ?? "/nowhere",door);
      assert.deepEqual([place.pathname,sorted(place.search.slice(1)),place.hash],[lang+"/catalog",market,"#card-two"],fail("guest card"));
      await guest.context().close();
    }
    // A comparison has neither piece, asks nothing about the collection and says nothing of it.
    const apart = Object.assign(conversation(),{ kept:[], unread:true }), { page } = await visit("/en/compare",{ talk:apart });
    await settled(page);
    const out = page.getByRole("button",{ name:"Remove Studio Monitor 02", exact:true });
    await shown(out);
    // The account has answered by then. Only then can a piece or an alert be missing for good.
    await page.waitForTimeout(800);
    assert.deepEqual([!apart.reads,await out.count(),await page.getByRole("button",{ name:/^(Reference 01|Monitor 02) · / }).count(),await page.getByRole("button",{ name:/Compare (Reference 01|Monitor 02)$/ }).count(),
      await page.getByRole("alert").count()],[true,1,0,0,0],"en | compare | no pieces");
    // Taking a chosen model out keeps the rest chosen for the product page that follows.
    await choose(page,["one","two"]); await page.reload(); await settled(page);
    await out.click();
    await page.waitForURL(url => url.pathname === "/en/products/one").catch(() => {});
    await settled(page);
    await shown(page.getByRole("button",{ name:"Selected Compare Reference 01", exact:true }));
    assert.deepEqual([await chosen(page),await page.getByRole("button",{ name:"Selected Compare Reference 01", exact:true }).evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-pressed")))],
      [["one"],["true"]],"en | compare | the rest stays chosen");
    await page.context().close();
  },
  async "a page with nothing but specifications lists them, names each source page once and has no empty part"() {
    const rows = [["battery","h",30,null,"30 saat","30 h"],["codecs","category",null,"aac+aptx-hd+sbc","AAC / aptX HD / SBC","AAC / aptX HD / SBC"],["bluetooth","version",null,"5.3","5.3","5.3"],
      ["wireless","category",null,"bluetooth","Bluetooth","Bluetooth"],["cable","m",1.2,null,"1,2 m","1.2 m"],["device-plug","category",null,"3.5mm+6.35mm","3,5 mm / 6,35 mm","3.5 mm / 6.35 mm"],
      ["weight","g",250.5,null,"250,5 g","250.5 g"],["frequency-range","Hz",null,"5-40000","5-40.000 Hz","5-40,000 Hz"],["sensitivity","dB",96,null,"96 dB","96 dB"],["impedance","ohm",32,null,"32 Ω","32 Ω"],
      ["driver-size","mm",40,null,"40 mm","40 mm"],["driver","category",null,"dynamic","Dinamik","Dynamic"]];
    // Nobody described this model. Every value has one source, and the site of it has no other name than its host.
    const bare = pages => () => ({ editorial:undefined, reviews:[], opinions:undefined, reviewVideo:undefined, fields:rows.map(([kind,unit,number,label],i) => ({ incompatibleWith:[],
      value:{ kind, unit, number, label, revision:"r1", curve:null }, proofs:[{ ...proof("spec/"+(pages === 2 && kind === "battery" ? 1 : 0)), observedAt:i % 5 ? seen : "2026-12-18T11:00:00Z", source:"example.org", license:"example.org", digest:"b".repeat(64), sourceVersion:1, fieldVersion:1 }] })) });
    for (const pages of [1,2]) await screens("/products/one",Object.assign(conversation(),{ price:bare(pages) }),async (page,fail,tr) => {
      const values = page.locator("dl > div", { has:page.getByText(tr ? "Empedans" : "Impedance",{ exact:true }) }).locator("xpath=..").locator("dd");
      assert.deepEqual((await values.allTextContents()).slice(1),rows.toReversed().map(row => row[tr ? 4 : 5]),fail("values"));
      const links = page.locator('a[href^="https://example.org/spec/"]');
      assert.deepEqual([await links.allTextContents(),await page.locator("dd a").count()],[Array(pages).fill("example.org"),0],fail("source"));
      // A page of values stands with its earliest day. A second page names the values that it states.
      const lines = await links.evaluateAll(nodes => nodes.map(node => node.parentElement.innerText)), day = tr ? "18 Ara 2026" : "18 Dec 2026", other = tr ? "Pil süresi (en çok)" : "Battery life (up to)";
      assert.deepEqual(lines,[(tr ? "Kaynak" : "Source")+" example.org "+day,...(pages === 2 ? [(tr ? "Kaynak" : "Source")+" example.org "+day+" · "+other] : [])],fail("the days"));
      // The name, the values and the comments are the whole page.
      assert.deepEqual([await page.locator("main :is(h1,h2,h3)").allInnerTexts(),await page.getByText(unknown(tr)).count()],[["Studio\nReference 01",tr ? "Yorumlar" : "Comments"],0],fail("no empty part"));
      if (capture) await page.screenshot({ path:join(capture,["bare",pages,tr ? "tr" : "en",page.viewportSize().width,await page.evaluate(() => document.documentElement.dataset.theme)].join("-")+".png"), fullPage:true });
    });
  },
  async "a card without a price tells what the model is, in the room of the price"() {
    const value = ([kind,unit,number,label]) => ({ incompatibleWith:[], value:{ kind, unit, number, label, revision:"r1", curve:null },
      proofs:[{ ...proof("spec/"+kind), license:"example.org", digest:"b".repeat(64), sourceVersion:1, fieldVersion:1 },
        // A second source for one end of the cable alone opens no row, which would tell half of the connections.
        ...(kind === "headphone-plug" ? [{ ...proof("spec/other"), source:"Other", url:"https://other.example/spec", license:"other.example", digest:"c".repeat(64), sourceVersion:1, fieldVersion:1 }] : [])] });
    const all = [["driver","category",null,"planar"],["enclosure","category",null,"open"],["weight","g",250.5,null],["device-plug","category",null,"6.35mm+xlr-4"],["headphone-plug","category",null,"dual-a2dc"],["impedance","ohm",32,null]];
    const shelf = [["one","Reference 01",all],["two","Monitor 02",[...all,["wireless","category",null,"bluetooth"]]],["three","İz 03",[["wireless","category",null,"bluetooth"],["weight","g",5.5,null]]],["four","Model 04",[["impedance","ohm",32,null]]],["five","Studio 05",all]];
    for (const tr of [true,false]) for (const width of [1440,1024,390,360,320]) {
      const fail = part => [tr ? "tr" : "en",width,part].join(" | "), state = {};
      const { page } = await visit((tr ? "/tr" : "/en")+"/catalog",{ viewport:{width,height:800}, talk:Object.assign(conversation(),{ price:() => ({ editorial:undefined, listPrice:null, fields:all.map(value) }),
        shelf:() => shelf.map(([id,model,rows],i) => item(id,model,{ listPrice:i === 4 ? lists[0] : null, ...(state.told && { fields:rows.map(value) }), ...(i === 2 && { variant:{ id, brand:"Studio", model, form:"wireless-in-ear" } }) })) }) });
      const read = async () => { await settled(page); return page.locator("li[id^=card-]").evaluateAll(cards => cards.map(card => [...card.querySelectorAll("article > div:first-child > div small")].map(node => node.innerText))); };
      assert.deepEqual((await read()).slice(0,4),Array(4).fill([unknown(tr)]),fail("nothing is known"));
      const height = async () => (await sizes(page)).cards.map(card => card[3]), before = await height();
      state.told = true;
      await page.reload();
      const kind = tr ? "Düzlemsel manyetik · Açık arka" : "Planar magnetic · Open back", weight = tr ? "250,5 g" : "250.5 g", plug = tr ? "Kablolu" : "Wired";
      const cards = await read();
      assert.deepEqual(cards.slice(0,4),[[kind+"\n"+plug+" · "+weight],[kind+"\nBluetooth · "+weight],[tr ? "Bluetooth · 2\u00a0×\u00a05,5\u00a0g" : "Bluetooth · 2\u00a0×\u00a05.5\u00a0g"],[unknown(tr)]],fail("the two lines"));
      // A price stands alone, and the word of the maker alone opens no list of sources on the front.
      assert.deepEqual([cards[4].length,cards[4][0].includes("499"),await page.locator("li[id^=card-] summary").count()],[1,true,0],fail("a price"));
      assert.deepEqual(await height(),before,fail("one height"));
      if (width === 1440 || width === 320) {
        await page.getByRole("button",{ name:(tr ? "Hızlı incele " : "Quick view ")+"Reference 01", exact:true }).click();
        const view = page.getByRole("dialog");
        await view.locator("dl").first().waitFor();
        assert.deepEqual([await view.getByText(unknown(tr)).count(),await view.getByText(tr ? "Empedans" : "Impedance",{ exact:true }).count()],[0,1],fail("the quick view"));
      }
      await page.context().close();
    }
  },
  async "compared models keep one row for each value, and a missing one says so"() {
    const field = stated;
    // Wireless earbuds on a neckband may bring a cable. Then a missing end of it is unknown, and not absent.
    let neckband = false;
    const rows = () => [item("one","Reference 01",{ fields:[field("weight","g",300,null),field("driver","category",null,"dynamic"),neckband ? field("headphone-plug","category",null,"mmcx") : field("device-plug","category",null,"3.5mm")] }),
      { ...item("two","Monitor 02",{ fields:[field("battery","h",30,null),field("weight","g",neckband ? 25 : 5.5,null),field("wireless","category",null,"bluetooth"),...(neckband ? [field("cable","m",1,null)] : [])] }), variant:{ id:"two", brand:"Studio", model:"Monitor 02", form:"wireless-in-ear" } }];
    const look = async (page,fail,tr) => {
      const columns = page.getByRole("region",{ name:tr ? "Ürün karşılaştırması" : "Product comparison" }).locator(":scope > article"), none = tr ? "Belirtilmedi" : "Not stated";
      if (neckband) {
        await columns.nth(1).waitFor();
        assert.deepEqual(await columns.locator("dl > div").filter({ hasText:tr ? /^(Kulaklık ucu|Kablo uzunluğu|Kablosuz)/ : /^(Headphone end|Cable length|Wireless)/ }).locator("dd").allInnerTexts(),
          ["MMCX",none,tr ? "Yok" : "None",none,"1 m","Bluetooth"],fail("a neckband with a cable"));
        return;
      }
      await columns.nth(1).waitFor();
      const read = await columns.evaluateAll(nodes => nodes.map(node => [...node.querySelectorAll("dl > div")].map(row => [...row.children].map(part => part.innerText))));
      const names = tr ? ["Yerleşim","Sürücü teknolojisi","Ağırlık","Cihaz fişi","Kablosuz","Pil süresi (en çok)"] : ["Fit","Driver technology","Weight","Device plug","Wireless","Battery life (up to)"], no = tr ? "Yok" : "None";
      assert.deepEqual(read.map(rows => rows.map(([name]) => name)),[names,names],fail("the same rows"));
      assert.deepEqual(read.map(rows => rows.map(([,value]) => value)),[[tr ? "Kulak çevreleyen" : "Over-ear",tr ? "Dinamik" : "Dynamic","300 g",tr ? "3,5 mm" : "3.5 mm",no,no],
        [tr ? "Kablosuz kulak içi" : "Wireless in-ear",none,tr ? "2\u00a0×\u00a05,5\u00a0g" : "2\u00a0×\u00a05.5\u00a0g",no,"Bluetooth",tr ? "30 saat" : "30 h"]],fail("the values"));
      const tops = await columns.evaluateAll(nodes => nodes.map(node => [...node.querySelectorAll("dl > div")].map(row => Math.round(row.getBoundingClientRect().top))));
      assert.deepEqual(tops[0],tops[1],fail("level rows"));
      // Nobody described either model, so no heading stands over an empty part.
      assert.deepEqual([await columns.locator("h3").count(),await columns.getByText(unknown(tr)).count(),await columns.locator('a[href="https://example.org/spec"]').count()],[0,0,2],fail("no empty part"));
    };
    await screens("/compare",Object.assign(conversation(),{ rows }),look);
    neckband = true;
    await screens("/compare",Object.assign(conversation(),{ rows }),look);
  },
  async "the number beside the comparison heading stands free in the middle of its parentheses"() {
    const all = ["one","two","three","four","five"].map((id,i) => item(id,"Reference 0"+(i+1)));
    for (const theme of ["light","dark"]) for (const width of [1440,390]) for (const count of [2,3,4,5]) {
      const { page } = await visit("/tr/compare",{ theme, viewport:{width,height:800}, deviceScaleFactor:4, talk:Object.assign(conversation(),{ rows:() => all.slice(0,count) }) });
      await page.goto(address("/tr/compare")+["&id=three","&id=four","&id=five"].slice(0,count-2).join(""));
      await settled(page);
      await page.evaluate(() => document.fonts.ready);
      const mark = page.locator("h1 > span"), box = await mark.boundingBox(), fail = part => [theme,width,"("+count+")",part].join(" | ");
      assert.equal(await mark.innerText(),"("+count+")",fail("text"));
      // Each sign is a run of columns with ink: its left, right, upper and lower edge in pixels of the page.
      const seen = await pixels(page,box.x-6,box.y-6,box.width+12,box.height+12), signs = [];
      for (let x = 0, run; x < seen[0].length; x++) {
        const rows = [...seen.keys()].filter(y => seen[y][x].reduce((sum,value,i) => sum+Math.abs(value-seen[0][0][i]),0) > 120).map(y => y/4);
        if (!rows.length) { run = undefined; continue; }
        if (!run) signs.push(run = { left:x/4, top:rows[0], bottom:0 });
        Object.assign(run,{ right:(x+1)/4, top:Math.min(run.top,rows[0]), bottom:Math.max(run.bottom,rows.at(-1)+1/4) });
      }
      assert.equal(signs.length,3,fail("three signs that do not touch "+JSON.stringify(signs)));
      const [open,number,close] = signs, before = number.left-open.right, after = close.left-number.right, middle = sign => (sign.top+sign.bottom)/2;
      assert.ok(before >= 1 && after >= 1 && Math.abs(before-after) <= 1,fail("the same room on both sides "+[before,after]));
      assert.ok(Math.abs(middle(number)-middle(open)) <= 0.5 && number.top >= open.top && number.bottom <= open.bottom,fail("in the middle "+JSON.stringify([open,number])));
      await page.context().close();
    }
  },
  async "a wired model has no radio, and no battery unless its maker names one"() {
    const plug = stated("device-plug","category",null,"3.5mm"), air = stated("wireless","category",null,"bluetooth"), battery = stated("battery","h",40,null);
    const kinds = { one:[plug], two:[plug,battery], three:[air,stated("bluetooth","version",null,"5.3"),stated("codecs","category",null,"aac+sbc"),battery], four:[plug,air] };
    const list = () => Object.entries(kinds).map(([id,fields]) => item(id,"Reference "+id,{ fields:fields.map(field => ({ ...field, proofs:field.proofs.map(source => ({ ...source, variantId:id })) })) }));
    for (const tr of [true,false]) {
      const talk = Object.assign(conversation(),{ rows:list, shelf:list }), no = tr ? "Yok" : "None", none = tr ? "Belirtilmedi" : "Not stated", jack = tr ? "3,5 mm" : "3.5 mm", hours = tr ? "40 saat" : "40 h";
      const { page } = await visit((tr ? "/tr" : "/en")+"/compare",{ viewport:{width:1440,height:800}, talk });
      await page.goto(address((tr ? "/tr" : "/en")+"/compare")+"&id=three&id=four");
      await page.locator("[role=region] > article").nth(3).waitFor();
      const columns = await page.locator("[role=region] > article").evaluateAll(nodes => nodes.map(node => [...node.querySelectorAll("dl > div")].slice(1).map(row => row.lastElementChild.innerText)));
      // The plug, the radio with its version and its codecs, and the battery.
      assert.deepEqual(columns,[[jack,no,no,no,no],[jack,no,no,no,hours],[none,"Bluetooth","5.3","AAC / SBC",hours],[jack,"Bluetooth",none,none,none]],String(tr));
      await page.goto(address((tr ? "/tr" : "/en")+"/catalog"));
      await settled(page);
      const cards = await page.locator("li[id^=card-]").evaluateAll(nodes => nodes.map(node => node.querySelector("article > div:first-child > div small").innerText));
      assert.deepEqual(cards,tr ? ["Kablolu","Kablolu","Bluetooth","Bluetooth"] : ["Wired","Wired","Bluetooth","Bluetooth"],String(tr));
      await page.context().close();
    }
  },
  async "the line under the picture of the quick view stands on the ground of its window"() {
    for (const theme of ["light","dark"]) for (const width of [1440,390]) {
      const { page } = await visit("/tr/catalog",{ theme, viewport:{width,height:844}, talk:Object.assign(conversation(),{ shelf:() => [drawnModel] }) });
      await settled(page);
      await page.getByRole("button",{ name:"Liste", exact:true }).click();
      await page.getByRole("button",{ name:/^Hızlı bak/ }).click();
      const stage = page.locator("dialog [class*=_stage_]"), line = stage.locator("[class*=_caption_]"), fail = part => [theme,width,part].join(" | ");
      await line.waitFor();
      await settle(page);
      assert.equal(await stage.locator("[data-artwork=drawing]").count(),1,fail("a drawing"));
      const [window,words] = await Promise.all([stage,line].map(place => place.boundingBox()));
      const [[above]] = await pixels(page,Math.round(window.x+window.width/2),Math.round(window.y+6),1,1), [[under]] = await pixels(page,Math.round(words.x+6),Math.round(words.y+words.height-4),1,1);
      assert.deepEqual(under,above,fail("one ground"));
      assert.ok(await legible(line) >= 4.5,fail("legible"));
      await page.context().close();
    }
  },
  async "a chosen row of the list keeps its columns"() {
    const shelf = () => ["one","two","three"].map((id,i) => item(id,"Reference 0"+(i+1)));
    for (const tr of [true,false]) for (const width of [1440,1100,900]) {
      const { page } = await visit((tr ? "/tr" : "/en")+"/catalog",{ viewport:{width,height:800}, talk:Object.assign(conversation(),{ shelf }) });
      await settled(page);
      await page.getByRole("button",{ name:tr ? "Liste" : "List", exact:true }).click();
      await page.locator("article input[type=checkbox]").nth(1).check();
      await settle(page);
      const rows = await page.locator("li[id^=card-] article").evaluateAll(nodes => nodes.map(node => [...node.querySelectorAll("[class*=_facts_],[class*=_meta_]>*,[class*=_save_]")].map(part => Math.round(part.getBoundingClientRect().left*10)/10)));
      const words = await page.locator("li[id^=card-] [class*=_pick_] span").evaluateAll(nodes => nodes.map(node => node.innerText));
      assert.deepEqual(words,tr ? ["Karşılaştır","Seçildi","Karşılaştır"] : ["Compare","Selected","Compare"],[tr,width].join());
      assert.ok(rows[0].length === 4,String(rows[0]));
      assert.deepEqual(rows,Array(3).fill(rows[0]),[tr,width].join());
      await page.context().close();
    }
    // A phone has no room for the word, so the button keeps its picture and stays round.
    for (const width of [600,390,320]) {
      const { page } = await visit("/tr/catalog",{ viewport:{width,height:800}, talk:Object.assign(conversation(),{ shelf }) });
      await settled(page);
      await page.getByRole("button",{ name:"Liste", exact:true }).click();
      await page.locator("article input[type=checkbox]").nth(1).check();
      await settle(page);
      const buttons = await page.locator("li[id^=card-] [class*=_pick_]").evaluateAll(nodes => nodes.map(node => [node.offsetWidth,node.offsetHeight,node.querySelector("span").getClientRects().length,node.querySelector("svg").getClientRects().length]));
      assert.deepEqual(buttons,Array(3).fill([36,36,0,1]),String(width));
      await page.context().close();
    }
  },
  async "the name of a value takes one line, and a long value stays in its row"() {
    const fields = [stated("driver","category",null,"dynamic"),stated("frequency-range","Hz",null,"4-40000"),stated("headphone-plug","category",null,"dual-3.5mm-trs"),
      stated("bluetooth","version",null,"5.2"),stated("codecs","category",null,"aac+aptx+aptx-adaptive+aptx-hd+ldac+sbc"),stated("battery","h",38,null)];
    const measure = (page,scale = 1) => page.locator("[class*=_specs_] > div").evaluateAll((rows,scale) => rows.map(row => { for (const part of row.children) part.style.fontSize = parseFloat(getComputedStyle(part).fontSize)*scale+"px"; const [name,value] = [...row.children].map(part => { const words = document.createRange(); words.selectNodeContents(part); return words; }), box = row.getBoundingClientRect();
      const lines = words => new Set([...words.getClientRects()].map(line => Math.round(line.top))).size;
      return { lines:lines(name), whole:lines(value) <= String(value).split(/\s+/).length, inside:[name,value].every(words => [...words.getClientRects()].every(line => line.left >= box.left-1 && line.right <= box.right+1)),
        apart:value.getBoundingClientRect().left >= name.getBoundingClientRect().right || value.getBoundingClientRect().top >= name.getBoundingClientRect().bottom }; }),scale);
    for (const tr of [true,false]) for (const width of [280,320,390,1440]) {
      const { page } = await visit((tr ? "/tr" : "/en")+"/products/one",{ viewport:{width,height:800}, talk:Object.assign(conversation(),{ price:() => ({ fields }) }) });
      await settled(page);
      assert.deepEqual(await measure(page),Array(fields.length+1).fill({ lines:1, whole:true, inside:true, apart:true }),[tr,width].join());
      // A reader who doubles the text keeps every word in one piece.
      const large = await measure(page,2);
      assert.ok(large.every(row => row.whole && row.inside && row.apart),[tr,width].join()+JSON.stringify(large));
      await page.context().close();
    }
    // Five models leave each column little room. A name may break there, in every column alike.
    const ids = ["one","two","three","four","five"], rows = () => ids.map(id => item(id,"Reference "+id,{ fields:fields.map(field => field.value.kind === "driver" && id === "five" ? stated("driver","category",null,"planar") : field).map(field => ({ ...field, proofs:field.proofs.map(source => ({ ...source, variantId:id })) })) }));
    for (const width of [390,768,1440]) {
      const { page } = await visit("/tr/compare",{ viewport:{width,height:800}, talk:Object.assign(conversation(),{ rows }) });
      await page.goto(address("/tr/compare")+ids.slice(2).map(id => "&id="+id).join(""));
      await settled(page);
      const seen = await measure(page);
      assert.ok(seen.length === ids.length*(fields.length+1) && seen.every(row => row.whole && row.inside && row.apart),width+" "+JSON.stringify(seen));
      // One long value moves no row of its column away from the same row of the others. A phone stacks each name over its value.
      const tops = await page.locator("[role=region] > article").evaluateAll(nodes => nodes.map(node => [...node.querySelectorAll("dl > div")].map(row => Math.round(row.getBoundingClientRect().top))));
      assert.ok(tops.length === ids.length && tops.every(column => String(column) === String(tops[0])),width+" "+JSON.stringify(tops));
      await page.context().close();
    }
  },
  async "the bookmark of a narrow card covers no part of its drawing"() {
    const { models } = JSON.parse(await readFile(new URL("../../ingestion/approved-models.json",import.meta.url),"utf8")), shelf = () => models.map(({ id, model }) => item(id,model));
    for (const width of [320,390,404,410]) {
      const { page } = await visit("/tr/catalog",{ viewport:{width,height:800}, talk:Object.assign(conversation(),{ shelf }) });
      await settled(page);
      const cards = await page.locator("li[id^=card-] article").evaluateAll(async nodes => Promise.all(nodes.map(async node => {
        const picture = node.querySelector("[data-artwork=drawing] img"), mark = node.querySelector("[class*=_save_]").getBoundingClientRect(), frame = picture.getBoundingClientRect(), style = getComputedStyle(picture);
        picture.loading = "eager"; await picture.decode();
        const [top,right,bottom,left] = ["Top","Right","Bottom","Left"].map(side => parseFloat(style["padding"+side])), [across,down] = style.objectPosition.split(" ").map(part => parseFloat(part)/100);
        const size = Math.min(frame.width-left-right,frame.height-top-bottom), x = frame.left+left+(frame.width-left-right-size)*across, y = frame.top+top+(frame.height-top-bottom-size)*down;
        const dot = new OffscreenCanvas(picture.naturalWidth,picture.naturalHeight).getContext("2d"); dot.drawImage(picture,0,0);
        const { data, width, height } = dot.getImageData(0,0,picture.naturalWidth,picture.naturalHeight), radius = mark.width/2; let covered = 0, ink = 0;
        for (let row = 0; row < height; row++) for (let column = 0; column < width; column++) if (data[(row*width+column)*4+3] > 60) {
          ink++; if (Math.hypot(x+(column+.5)*size/width-mark.left-radius,y+(row+.5)*size/height-mark.top-radius) < radius) covered++; }
        return { id:node.parentElement.id, fault:covered > 0 ? "covered" : ink < 1000 ? "empty" : size < frame.height*.8 ? "small" : "" };
      })));
      assert.deepEqual([cards.length,cards.filter(card => card.fault)],[models.length,[]],String(width));
      await page.context().close();
    }
  },
  async "a reader of a long conversation comes back to the same comment"() {
    for (const width of [1280,390]) {
      const { page } = await talkPage(Array.from({ length:25 },(_,i) => ["Reader "+i]),{ viewport:{width,height:800}, clock:true });
      const top = () => note(page,5).evaluate(node => Math.round(node.getBoundingClientRect().top));
      await note(page,5).evaluate(node => node.scrollIntoView({ block:"center", behavior:"instant" }));
      const before = await top();
      await conceal(page,true); await page.clock.runFor(61_000);
      await note(page,5).waitFor({ state:"detached" });
      await conceal(page,false);
      await note(page,5).waitFor();
      await settle(page);
      assert.ok(Math.abs(await top()-before) <= 2,width+" "+await top()+" instead of "+before);
      await page.context().close();
    }
  }
};

const names = Object.keys(scenarios).filter(key => !only || only.test(key));
assert.ok(names.length);
const outcomes = [];
try {
  if (capture) await mkdir(capture,{recursive:true});
  await parallel(names,5,async key => {
    const started = Date.now();
    try { await scenarios[key](); outcomes.push({key,ok:true,ms:Date.now()-started}); }
    catch (error) { outcomes.push({key,ok:false,ms:Date.now()-started,error:String(error.message).slice(0,700),line:error.stack?.match(/card-browser\.mjs:(\d+)/)?.[1]}); }
  });
  assert.deepEqual(site.rejected,[]);
  assert.deepEqual(site.errors,[]);
} finally {
  await site.close();
  for (const row of outcomes) console.log((row.ok ? "ok   " : "FAIL ")+row.key+" ("+row.ms+" ms)"+(row.ok ? "" : "\n     line "+row.line+" "+row.error));
  if (capture) await writeFile(join(capture,"card.json"),JSON.stringify(outcomes,null,2));
}
assert.ok(outcomes.length === names.length && outcomes.every(row => row.ok),"Card scenarios failed");
