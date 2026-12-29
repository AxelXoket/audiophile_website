import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { address, catalogReply, clocked, conceal, drawnModel, observe, openSite, runScenarios, settled, taken, until, wait } from "./local-site.mjs";
import { selection } from "../app/selection.ts";

// An open page asks every fifteen seconds whether it still holds. What the reader sees, opened, typed or plays stays through that, through a look
// at another tab and through a short outage. Content that was taken back or ran out of its time leaves.
const capture = process.env.WEB_CAPTURE, only = process.env.QUIET_ONLY && new RegExp(process.env.QUIET_ONLY);
const models = { one:"Reference 01", two:"Monitor 02", three:"İz 03", four:"Model 04", five:"Studio 05" };
const minute = 60_000, life = 5*minute, turn = 15_000;
const site = await openSite();
const seen = "2026-12-20T11:00:00Z", later = "2026-12-22T12:00:00Z";
const picture = (letter,more) => ({ url:"/media/products/one/"+letter.repeat(64)+".jpg", width:1280, height:960, source:"https://example.org/"+letter, credit:"Studio", license:"https://example.org/license",
  kind:"original", original:{ width:1280, height:960, sha256:letter.repeat(64) }, ...more });
/** What the page of a model adds to its card. */
const story = market => ({ photo:picture("a"), gallery:[picture("b")],
  reviewVideo:{ variantId:"one", revision:"r1", market, videoId:"abcdefghijk", channel:"Review desk", lang:"en", publishedAt:"2026-12-01T12:00:00Z", checkedAt:seen, expiresAt:later,
    method:"listening", disclosure:"independent" } });

/** The server of one reader. It answers the catalog with a tag, and a question with that tag in a few bytes. `change` holds what differs from the
 * five models of the fixture, `told` what the page of the first one tells otherwise, `gone` the models that left, and `refuse` a status by the start of a request, "GET products". */
function server(more) {
  const state = { version:1, change:{}, gone:new Set(), refuse:{}, asked:[], signed:true, saved:["one"], tag:"F", ...more,
    async answer(request,url) {
      const key = url.pathname.slice("/api/v1/".length), method = request.method(), name = method+" "+key;
      if (url.pathname.startsWith("/media/")) return { contentType:"image/svg+xml", body:'<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="960"><rect width="1280" height="960" fill="#456"/></svg>' };
      if (!/^\/api\/v1\/(products|filters|search|comparisons|me$|collection|comments|member-comments)/.test(url.pathname)) return;
      const inside = !!request.headers()["user-agent"], tell = (status,size) => { if (inside) state.asked.push({ name, status, size }); };
      const headers = { "Cache-Control":"private, no-store", "X-Session-Scope":state.tag.repeat(64) };
      const refused = Object.entries(state.refuse).find(([start]) => name.startsWith(start))?.[1];
      if (state.late?.[name]) await state.late[name];
      if (refused) { tell(refused,0); return { status:refused, headers, body:"" }; }
      const send = json => { tell(200,JSON.stringify(json).length); return { headers, json }; };
      if (key === "me") return state.signed ? send({ plan:"free", csrfToken:"synthetic" }) : (tell(401,0), { status:401, headers, body:"" });
      if (key === "collection") return send(state.saved.map(variantId => ({ variantId, available:true })));
      if (key.includes("comments/")) return send(key.startsWith("member") ? { items:[], next:null, myName:null, remainingMs:55000 } : { items:[], next:null });
      const ids = request.postDataJSON()?.ids, reply = catalogReply(url,ids), alone = key.split("/")[1];
      if (alone && state.gone.has(alone) || ids?.some(id => state.gone.has(id))) { tell(404,0); return { status:404, headers, body:"" }; }
      const now = row => !row.variant ? row : { ...row, ...(alone === "one" ? { ...story(url.searchParams.get("market")), ...state.told } : {}), ...state.change[row.variant.id] };
      reply.data = Array.isArray(reply.data) ? reply.data.filter(row => !state.gone.has(row.variant?.id) && (alone || ids || !state.only || state.only.includes(row.variant.id))).map(now) : now(reply.data);
      Object.assign(reply,{ publicationVersion:state.version, displayUntil:"2026-12-20T12:05:00Z" });
      const tag = 'W/"'+createHash("sha256").update(JSON.stringify(reply)).digest("hex")+'"';
      headers.ETag = tag;
      if (request.headers()["if-none-match"] === tag) { const status = method === "GET" ? 304 : 412; tell(status,0); return { status, headers, body:"" }; }
      return send(reply);
    },
    /** What was asked since the last look, as "GET products 304". */
    heard:() => state.asked.splice(0).map(({ name, status }) => name+" "+status).toSorted() };
  return state;
}

async function open(path,state,{ role = "free", real, ...options } = {}) {
  const ctx = await site.context(role,{ language:"tr", reducedMotion:"reduce", viewport:{ width:1280, height:900 }, ...options },state.answer), page = await ctx.newPage();
  await page.route("https://www.youtube-nocookie.com/**",route => route.fulfill({ contentType:"text/html", body:"<p>player</p>" }));
  if (!real) await clocked(page);
  await page.addInitScript(observe);
  const ways = page.ways = [];
  page.on("request",request => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) ways.push(request.url()); });
  await page.goto(address(path)); await settled(page);
  await rest(page,state);
  return { ctx, page };
}
/** Lets the page finish what it is at, and forgets it. */
async function rest(page,state) {
  for (let quiet = 0, last = -1; quiet < 4; await wait(60)) { quiet = state.asked.length === last ? quiet+1 : 0; last = state.asked.length; }
  await taken(page); state.asked.length = 0;
}
/** Moves the clock of the page. The answers need a moment of their own after each check. */
async function pass(page,ms) {
  for (let left = ms; left > 0; left -= turn) { await page.clock.runFor(Math.min(left,turn)); await wait(120); }
}
const names = page => page.locator("li[id^=card-]:visible h2[class*=_model_]").allTextContents();
const nothing = async (page,said) => assert.deepEqual((await taken(page)).map(row => row.name+" "+row.place),[],said);
const place = page => page.evaluate(() => [Math.round(scrollY),document.documentElement.scrollHeight]);
const text = page => page.evaluate(() => document.querySelector("main").innerText);
const more = (page,id) => page.getByRole("button",{ name:"Devamı Studio "+models[id], exact:true });
const field = (page,within = "main") => page.locator(within).getByLabel("Yorum",{ exact:true });

/** Puts models into the choice of this tab, and reads it. The page finds them when it opens. */
async function choose(page,state,ids) {
  let row; selection({ getItem:() => null, setItem:(...args) => { row = args; } }).save(ids);
  await page.evaluate(row => sessionStorage.setItem(...row),row);
  await page.reload(); await settled(page); await rest(page,state);
}
async function chosen(page) {
  const store = await page.evaluate(() => ({ ...sessionStorage }));
  return selection({ getItem:key => store[key] ?? null, setItem() {} }).read();
}

const scenarios = {
  async "an answer that says the same again draws nothing and takes a few bytes"() {
    for (const [role,path,asks] of [
      ["free","/tr/catalog",["GET filters 304","GET products 304"]], ["guest","/tr/catalog",["GET filters 304","GET products 304"]],
      ["guest","/tr/products/one",["GET products/one 304","GET products/one/measurements 304","GET products/one/offers 304"]], ["guest","/tr/compare",["GET products/one/measurements 304","GET products/two/measurements 304","POST comparisons 412"]]
    ]) {
      const state = server({ signed:role === "free" }), { ctx, page } = await open(path,state,{ role, folded:true });
      const before = await text(page);
      for (let i = 0; i < 4; i++) {
        await pass(page,turn);
        assert.deepEqual([state.asked.reduce((sum,{ size }) => sum+size,0),state.heard()],[0,asks],path+" "+role+" "+i);
      }
      await nothing(page,path+" "+role);
      // The time of the content does not grow by such an answer. Before it ends everything is read again, and that is not seen either.
      await pass(page,life);
      assert.ok(state.asked.some(({ status }) => status === 200),path+" is read again in time");
      await nothing(page,path+" "+role+" later");
      assert.equal(await text(page),before,path);
      await ctx.close();
    }
  },
  async "a model that changed is drawn alone"() {
    // Every card says a price, so the prices that the page writes tell how many cards it draws.
    const listPrice = amount => ({ amount, currency:"EUR", country:"DE", status:null, seller:"Studio", url:"https://example.org/price", seen:"2026-12-19", taxIncluded:true });
    const state = server({ change:Object.fromEntries(Object.keys(models).map((id,i) => [id,{ listPrice:listPrice(100+i) }])) }), { ctx, page } = await open("/tr/catalog",state);
    await page.evaluate(() => {
      const write = Number.prototype.toLocaleString; window.prices = [];
      Number.prototype.toLocaleString = function(...rest) { if (rest[1]?.style === "currency") window.prices.push(+this); return write.apply(this,rest); };
      for (const node of document.querySelectorAll("li[id^=card-] *")) node.kept = true;
    });
    state.change.two = { listPrice:listPrice(101), variant:{ id:"two", brand:"Studio", model:"Monitor 02 B", form:"over-ear" } }; state.version = 2;
    await pass(page,turn);
    await until(async () => (await names(page)).includes("Monitor 02 B"),"the new name");
    const rows = await taken(page);
    assert.ok(rows.length && rows.every(row => row.mark?.includes("Monitor 02") || row.place.includes("Monitor 02")),JSON.stringify(rows));
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll("li[id^=card-]")].map(card => [...card.querySelectorAll("*")].every(node => node.kept))),[true,true,true,true,true]);
    assert.deepEqual(await page.evaluate(() => [...new Set(window.prices.splice(0))]),[101],"one card is drawn");
    // The cards after a model that left move up, and none of them is drawn again.
    state.gone.add("one"); state.version = 3; await pass(page,turn);
    await until(async () => (await names(page)).length === 4,"the card leaves");
    assert.deepEqual(await page.evaluate(() => window.prices),[]);
    await ctx.close();
  },
  async "a look at another tab changes nothing on the page"() {
    const state = server(), { ctx, page } = await open("/tr/catalog",state,{ viewport:{ width:1280, height:500 } });
    await more(page,"one").click();
    await field(page,"#story-one").fill("Yarım kalan söz");
    await page.getByLabel("Model veya marka ara").fill("yazılan");
    await page.getByRole("checkbox",{ name:"Karşılaştır "+models.three }).check({ force:true });
    await page.evaluate(() => scrollTo(0,300)); await wait(300); await rest(page,state);
    const before = [await text(page),await place(page)];
    assert.ok(before[1][0] > 0);
    // The names of a conversation have a shorter time of their own.
    await conceal(page,true); await pass(page,2*turn);
    assert.deepEqual(state.heard(),[],"a hidden page asks nothing");
    await nothing(page,"hidden");
    await conceal(page,false); await wait(500);
    await nothing(page,"back");
    assert.deepEqual(state.heard(),["GET collection 200","GET filters 304","GET me 200","GET member-comments/one 200","GET products 304","GET products/one 304"],"every part asks once");
    assert.deepEqual([await text(page),await place(page)],before);
    assert.deepEqual([await field(page,"#story-one").inputValue(),await page.getByLabel("Model veya marka ara").inputValue()],["Yarım kalan söz","yazılan"]);
    if (capture) await page.screenshot({ path:join(capture,"sekmeye-donus.png") });
    await ctx.close();
  },
  async "the filter window, a playing video and a chosen photograph stay through a look at another tab"() {
    const state = server(), { ctx, page } = await open("/tr/catalog",state);
    await page.getByRole("button",{ name:"Filtreler", exact:true }).click();
    const box = page.getByRole("dialog").getByRole("checkbox",{ name:"Studio" });
    await box.check(); await rest(page,state);
    await conceal(page,true); await pass(page,minute); await conceal(page,false); await wait(400);
    assert.ok(await box.isChecked()); await nothing(page,"filters");
    await ctx.close();
    const own = server(), { ctx:second, page:product } = await open("/tr/products/one",own);
    await product.getByRole("button",{ name:/^Videoyu/ }).click();
    const player = product.locator("iframe"); await player.waitFor();
    await product.getByRole("group",{ name:"Ürün fotoğrafları" }).getByRole("button").last().click();
    const chosen = () => product.getByRole("group",{ name:"Ürün fotoğrafları" }).locator("figure img").first().getAttribute("src");
    assert.match(await chosen(),/bbb/);
    await player.evaluate(node => { node.kept = true; }); await wait(300); await rest(product,own);
    await conceal(product,true); await pass(product,2*turn); await conceal(product,false); await wait(400);
    assert.ok(await player.evaluate(node => node.kept)); assert.match(await chosen(),/bbb/); await nothing(product,"video");
    await second.close();
  },
  async "a page opened in a tab behind this one has its content ready"() {
    for (const path of ["/tr/catalog","/tr/products/one"]) {
      const state = server(), ctx = await site.context("free",{ language:"tr", reducedMotion:"reduce", viewport:{ width:1280, height:900 }, folded:true },state.answer), page = await ctx.newPage();
      await page.addInitScript(() => Object.defineProperty(document,"hidden",{ configurable:true, value:true })); await clocked(page); await page.addInitScript(observe);
      await page.goto(address(path)); await settled(page); await rest(page,state);
      await page.getByText(models.one).first().waitFor(); await pass(page,minute);
      assert.deepEqual(state.heard(),[],path+" asks nothing yet"); await taken(page);
      await conceal(page,false); await wait(400);
      assert.deepEqual((await taken(page)).filter(row => !row.mark && row.place.includes(models.one)),[],path);
      assert.ok(state.heard().some(row => /^GET products\S* 304$/.test(row)),path+" is checked on return");
      await ctx.close();
    }
  },
  async "content leaves when its time runs out behind another tab, and the page keeps its place and what was typed"() {
    const state = server(), { ctx, page } = await open("/tr/catalog",state,{ viewport:{ width:1280, height:500 } });
    await more(page,"one").click();
    await field(page,"#story-one").fill("Yarım kalan söz");
    const box = page.locator("#story-one");
    const depth = await box.evaluate(node => { node.scrollTop = node.clientHeight+120; return node.scrollTop; });
    await page.getByLabel("Model veya marka ara").fill("yazılan");
    await page.evaluate(() => scrollTo(0,260)); await wait(300);
    const before = await place(page), all = await names(page);
    await conceal(page,true); await pass(page,life+1000);
    assert.doesNotMatch(await page.evaluate(() => document.body.innerText),/Monitor 02|Reference 01/,"nothing outlives its time");
    assert.deepEqual(await place(page),before,"the place and the height stay");
    state.heard();
    await conceal(page,false);
    await until(async () => (await names(page)).length === 5,"the list is back"); await until(async () => await field(page,"#story-one").count(),"the story is back"); await wait(300);
    assert.deepEqual([await names(page),await place(page)],[all,before]);
    assert.deepEqual([await page.getByLabel("Model veya marka ara").inputValue(),await field(page,"#story-one").inputValue(),await box.evaluate(node => node.scrollTop)],["yazılan","Yarım kalan söz",depth]);
    // The filter window with its marks comes back as well.
    await page.getByRole("button",{ name:"Filtreler", exact:true }).click();
    const mark = page.getByRole("dialog").getByRole("checkbox",{ name:"Studio" });
    await mark.check(); await conceal(page,true); await pass(page,life+1000); assert.equal(await mark.count(),0);
    await conceal(page,false); await mark.waitFor(); assert.ok(await mark.isChecked());
    await ctx.close();
  },
  async "a failed check keeps the page, and an outage is told when the time of the content ends"() {
    for (const [path,words,name] of [["/tr/catalog","Katalog alınamadı.",models.two],["/tr/products/one","Ürün bilgisi alınamadı.",models.one],["/tr/compare","Karşılaştırma alınamadı. Yeniden dene.",models.two]]) {
      const state = server({ signed:false }), { ctx, page } = await open(path,state,{ folded:true, role:"guest" });
      state.refuse = { "GET products":503, "GET filters":503, "POST comparisons":503 };
      await pass(page,4*turn);
      assert.ok(state.asked.length >= 4,"it goes on asking"); await nothing(page,path+" keeps its content");
      await pass(page,life-4*turn-2*turn); await nothing(page,path+" until its time ends");
      await pass(page,3*turn); await page.getByText(words,{ exact:true }).waitFor();
      assert.ok(!(await text(page)).includes(name),path);
      state.refuse = {}; await pass(page,turn);
      await page.getByText(words,{ exact:true }).waitFor({ state:"detached" });
      assert.ok((await text(page)).includes(name),path+" is back");
      await ctx.close();
    }
    // A part beside the content fails alone. It stays while there is time for another try, and an open window over it as well.
    const state = server(), { ctx, page } = await open("/tr/catalog",state);
    await page.getByRole("button",{ name:"Filtreler", exact:true }).click(); await page.getByRole("dialog").waitFor(); await rest(page,state);
    state.refuse["GET filters"] = 503; await pass(page,life-3*turn);
    assert.ok(state.asked.some(({ name, status }) => name === "GET products" && status === 200),"the list itself is read again");
    await nothing(page,"the filters stay"); assert.ok(await page.getByRole("dialog").isVisible());
    await pass(page,4*turn); await page.getByText("Filtreler alınamadı.").waitFor({ state:"attached" });
    assert.equal((await names(page)).length,5);
    await ctx.close();
  },
  async "a model that was taken back leaves with the next check"() {
    const state = server(), { ctx, page } = await open("/tr/catalog",state);
    state.gone.add("two"); state.version = 2;
    await pass(page,turn); await until(async () => (await names(page)).length === 4,"the card leaves");
    assert.doesNotMatch(await text(page),/Monitor 02/);
    await ctx.close();
    for (const path of ["/tr/products/one","/tr/compare"]) {
      const own = server(), { ctx:second, page:other } = await open(path,own);
      own.gone.add("one"); own.version = 2;
      await pass(other,turn); await other.getByRole("alert").waitFor();
      assert.ok(!(await text(other)).includes(models.one) || path.endsWith("compare"),path);
      assert.equal(await other.locator("article").count(),0,path);
      await second.close();
    }
    // An open card leaves its old words as soon as the list has seen another state of the catalog, and not only with its own answer. Its place stays.
    const own = server(), { ctx:third, page:list } = await open("/tr/catalog",own), story = list.locator("#story-one"), told = story.getByText("Review desk").first();
    await pass(list,8000); await more(list,"one").click(); await told.waitFor(); await wait(600);
    const depth = () => story.evaluate(node => [node.scrollTop,node.scrollHeight]), before = await story.evaluate(node => { node.scrollTop = node.scrollHeight; return [node.scrollTop,node.scrollHeight]; });
    await rest(list,own);
    const slow = Promise.withResolvers(); own.version = 2; own.late = { "GET products/one":slow.promise };
    await pass(list,7000); await until(async () => !await told.count(),"the old words leave before the answer");
    assert.equal((await depth())[0],before[0]); slow.resolve(); await told.waitFor(); await wait(200); assert.deepEqual(await depth(),before);
    // A card that knows the new state before the list has nothing to leave.
    await pass(list,8000); await list.getByRole("button",{ name:"Kapat Studio "+models.one, exact:true }).first().click(); await told.waitFor({ state:"detached" });
    await more(list,"one").click(); await told.waitFor(); await rest(list,own); await pass(list,8000); own.heard(); own.version = 3; await pass(list,8000);
    assert.ok(own.heard().includes("GET products/one 200"),"the card asks first"); await taken(list);
    await pass(list,7000); assert.ok(own.heard().includes("GET products 200"),"and then the list"); await nothing(list,"an open card that is up to date");
    // The window over the list does the same.
    await list.getByRole("button",{ name:"Hızlı incele "+models.one, exact:true }).click();
    const over = list.getByRole("dialog"), copy = over.getByRole("region",{ name:"Ürün bilgileri" }), said = copy.getByText("Review desk").first(); await said.waitFor(); await wait(400);
    // A refused save stands in the window all the while. Its words come back with the product and do not call the reader to them again.
    own.refuse = { "DELETE collection":503 }; await over.getByRole("button",{ name:models.one+" · Koleksiyondan çıkar" }).click(); await over.getByText("Koleksiyon güncellenemedi.").waitFor(); await wait(300);
    for (const width of [1280,390]) {
      await list.setViewportSize({ width, height:700 }); await wait(300);
      // On a phone the whole window scrolls.
      const box = width > 760 ? copy : over, late = Promise.withResolvers(), deep = await box.evaluate(node => { node.scrollTop = node.scrollHeight; return node.scrollTop; }); assert.ok(deep > 0,width+"");
      await rest(list,own); own.version++; own.late = { "GET products/one":late.promise };
      await pass(list,2*turn); await until(async () => !await said.count(),"the old words leave the window"); assert.equal(await box.evaluate(node => node.scrollTop),deep,width+" while it is read");
      late.resolve(); await said.waitFor(); await wait(200); assert.deepEqual([await box.evaluate(node => node.scrollTop),await over.getByText("Koleksiyon güncellenemedi.").count()],[deep,1],width+" after it");
    }
    await third.close();
  },
  async "a video plays on in its place through news of the catalog, until its own product takes it back"() {
    for (const [where,width] of [["card",1280],["window",1280],["window",390]]) {
      const state = server(), { ctx, page } = await open("/tr/catalog",state,{ viewport:{ width, height:800 }, folded:true }), said = where+" "+width+" ";
      const place = where === "card" ? page.locator("#story-one").getByRole("region").first() : page.getByRole("dialog"), player = place.locator("iframe"), views = place.locator("[data-artwork]"), press = place.getByRole("button",{ name:"Videoyu aç" });
      await (where === "card" ? more(page,"one") : page.getByRole("button",{ name:"Hızlı incele "+models.one, exact:true })).click();
      await place.locator("summary").filter({ hasText:"Video incelemesi" }).click(); await press.click(); await player.waitFor(); await wait(700); await rest(page,state);
      const top = () => player.evaluate(node => node.getBoundingClientRect().top), before = await top(), stands = async part => { const now = await top(); assert.ok(Math.abs(now-before) <= 1,said+part+" "+[before,now]); };
      await player.evaluate(node => { node.kept = true; });
      const slow = Promise.withResolvers(); state.version = 2; state.late = { "GET products/one":slow.promise };
      // The read of the product gives up after two times eight seconds, so the clock goes in small steps and stops at what it brings.
      const news = async (done,part) => { for (let i = 0; i < 40 && !await done(); i++) await pass(page,1000); assert.ok(await done(),said+part+" | "+(await place.innerText().catch(() => "closed")).slice(-300)); };
      await news(async () => !await views.count(),"the pictures leave"); await stands("while its product is read");
      slow.resolve(); await views.first().waitFor(); await wait(200); await stands("after the answer"); assert.ok(await player.evaluate(node => node.kept),said+"the same player");
      // Another clip and a clip that was taken back end the player, and what comes after them waits for a press.
      const waits = async () => await press.isVisible() && !await player.count();
      state.told = { reviewVideo:{ ...story("TR").reviewVideo, videoId:"zyxwvutsrqp" } }; state.version = 3; await news(waits,"another clip waits for a press");
      await press.click(); await player.waitFor(); await rest(page,state);
      state.told = { reviewVideo:undefined }; state.version = 4; await news(async () => !await press.count() && !await player.count() && await views.count(),"a clip that was taken back leaves");
      state.told = {}; state.version = 5; await news(waits,"a clip that comes back waits for a press"); await wait(300); assert.ok(await waits(),said+"and goes on waiting");
      await ctx.close();
    }
  },
  async "a model leaves a comparison in its place, and the reader's own choice keeps the others"() {
    const state = server(), market = "market=TR&shipTo=TR&currency=TRY", { ctx, page } = await open("/tr/compare?"+market+"&id=one&id=two&id=three",state,{ viewport:{ width:1280, height:500 } });
    await choose(page,state,["four","two","five"]); page.ways.length = 0;
    const titles = () => page.locator("article > h2").allTextContents();
    const drop = page.getByRole("button",{ name:"Kaldır Studio "+models.two, exact:true });
    await drop.scrollIntoViewIfNeeded(); await page.evaluate(() => scrollBy(0,20)); await wait(200); await rest(page,state);
    const [before] = await place(page); assert.ok(before > 0,"the button stands below the first screen");
    await drop.click(); await wait(300);
    assert.deepEqual([page.ways.length,(await titles()).map(name => name.replace("Studio ",""))],[0,[models.one,models.three]],"no document is asked for");
    assert.deepEqual(new URL(page.url()).searchParams.getAll("id"),["one","three"]);
    assert.equal((await place(page))[0],before);
    assert.match(await page.evaluate(() => document.activeElement.innerText),/İz 03/);
    assert.deepEqual(await chosen(page),["four","five"]);
    assert.ok(state.heard().some(row => row.startsWith("POST comparisons 200")),"the catalog tells the rest");
    await page.goBack(); await until(async () => (await titles()).length === 3,"Back brings it back");
    await page.goForward(); await until(async () => (await titles()).length === 2,"and Forward takes it away");
    assert.equal(page.ways.length,0);
    // The last but one leads to the page of the model that is left.
    await page.getByRole("button",{ name:"Kaldır Studio "+models.one, exact:true }).click();
    await page.waitForURL(url => url.pathname === "/tr/products/three");
    assert.deepEqual(await chosen(page),["four","five"]);
    await ctx.close();
  },
  async "an open card stands open where it was read after a visit to a product"() {
    const state = server(), { ctx, page } = await open("/tr/catalog?form=over-ear",state,{ viewport:{ width:1280, height:500 }, real:true });
    await more(page,"one").click(); const box = page.locator("#story-one"); await box.getByText("Review desk").first().waitFor(); await wait(600);
    const depth = await box.evaluate(node => { node.scrollTop = node.clientHeight+90; return node.scrollTop; });
    await page.evaluate(() => scrollTo(0,200)); await wait(200);
    const [top] = await place(page);
    await page.goto(address("/tr/products/two")); await settled(page);
    await page.goBack(); await settled(page); await box.getByText("Review desk").first().waitFor(); await wait(500);
    assert.deepEqual([await box.getAttribute("data-open"),await box.evaluate(node => node.scrollTop),(await place(page))[0],await page.evaluate(() => document.activeElement.tagName)],["true",depth,top,"BODY"]);
    await ctx.close();
  },
  async "the page asks once who reads it, and the top bar of a guest never changes its word on return"() {
    for (const [role,path] of [["free","/tr/products/one"],["guest","/tr/products/one"],["guest","/tr/catalog"],["guest","/tr/compare"],["guest","/tr"]]) {
      const state = server({ signed:role === "free" }), ctx = await site.context(role,{ language:"tr", reducedMotion:"reduce", viewport:{ width:1280, height:900 } },state.answer), page = await ctx.newPage();
      await clocked(page); await page.addInitScript(observe); await page.goto(address(path)); await settled(page); await wait(600);
      const me = () => state.heard().filter(row => row.startsWith("GET me ")).length;
      const first = state.asked.map(row => row.name); assert.equal(me(),1,path+" "+role+" "+first); await taken(page);
      for (let i = 0; i < 2; i++) { await conceal(page,true); await conceal(page,false); await wait(400); }
      assert.equal(me(),2,path+" "+role+" once for each return");
      const words = async () => (await taken(page)).filter(row => /Giriş yap|Hesabım/.test(row.place));
      assert.deepEqual(await words(),[],path+" "+role);
      // Another page says that the account changed. A guest who is still one sees nothing of it.
      if (role === "guest") {
        await page.evaluate(() => { const channel = new BroadcastChannel("account-change"); channel.postMessage("refresh"); channel.close(); });
        await until(() => me(),"the page asks again"); await wait(400);
        assert.deepEqual(await words(),[],path+" after the news");
      }
      await ctx.close();
    }
  },
  async "a closed panel of comments asks once for its number, and an open one goes on"() {
    const state = server(), { ctx, page } = await open("/tr/products/one",state,{ folded:true });
    await page.reload(); await settled(page); await wait(400);
    const comments = () => state.heard().filter(row => row.includes("comments")).length;
    assert.equal(comments(),1,"the number in the heading");
    await pass(page,4*turn); assert.equal(comments(),0,"closed");
    await page.locator("summary").filter({ hasText:"Yorumlar" }).click(); await wait(300);
    assert.equal(comments(),1,"opened"); await pass(page,2*turn); assert.equal(comments(),2,"open");
    await field(page).fill("Yarım kalan söz");
    // Another account takes the words of the last one away.
    await page.evaluate(() => new BroadcastChannel("account-change").postMessage("refresh"));
    await until(async () => await field(page).count() && !await field(page).inputValue(),"the draft is gone");
    await ctx.close();
  },
  async "the quick view stays open when five models are chosen, and leads to them"() {
    const state = server(), { ctx, page } = await open("/tr/catalog",state);
    const five = ["one","two","three","four",drawnModel.variant.id];
    await choose(page,state,five);
    await page.getByRole("button",{ name:"Hızlı incele "+models.five, exact:true }).click();
    const dialog = page.getByRole("dialog"), way = dialog.getByRole("link",{ name:"Beş model seçili · Karşılaştırmayı aç" }); await way.waitFor();
    assert.ok(await dialog.getByRole("button",{ name:/^Karşılaştır / }).isDisabled());
    assert.deepEqual(new URL(await way.getAttribute("href"),page.url()).searchParams.getAll("id"),five);
    // On the list the sixth model still asks which one it replaces.
    await page.keyboard.press("Escape"); await page.getByRole("checkbox",{ name:"Karşılaştır "+models.five }).click({ force:true });
    await page.getByRole("button",{ name:/^Değiştir / }).first().waitFor();
    await ctx.close();
  },
  async "the names of models that are not on the page share one question and outlive an outage"() {
    const state = server({ only:["one","two"] }), { ctx, page } = await open("/tr/catalog",state);
    await choose(page,state,["one","three","four","five"]);
    const tray = page.locator("form[action$=compare] [data-model]"), read = () => tray.allTextContents();
    assert.deepEqual(await read(),["Studio İz 03","Studio Model 04","Studio Studio 05"]);
    await pass(page,turn);
    assert.equal(state.heard().filter(row => /products\/\w/.test(row)).length,1,"one question for three names");
    state.refuse["GET products/"] = 503; await pass(page,2*turn);
    assert.deepEqual(await read(),["Studio İz 03","Studio Model 04","Studio Studio 05"],"an outage takes no name");
    // The catalog changed, and the answer about one of the models is lost. Its name has not ended.
    state.refuse = { "GET products/four":503 }; state.version = 2; await pass(page,turn); await wait(200);
    assert.ok(state.heard().includes("GET products/five 200"),"the names are read again");
    assert.deepEqual(await read(),["Studio İz 03","Studio Model 04","Studio Studio 05"],"a lost answer takes no name");
    // A model that left the catalog says so alone.
    state.refuse = {}; state.gone.add("four"); state.version = 3; await pass(page,turn); await wait(200);
    const after = await read(); assert.deepEqual([after[0],after[2]],["Studio İz 03","Studio Studio 05"]); assert.match(after[1],/^four/);
    state.heard(); await pass(page,2*turn);
    assert.deepEqual(state.heard().filter(row => /products\/\w/.test(row)),["GET products/three 304","GET products/three 304"],"it does not make the page read the others again");
    // A chosen model that goes to another page of the list needs its name at once, although nothing changed for the names that are known.
    state.only = ["two"]; await pass(page,turn); await wait(200);
    assert.deepEqual((await read()).map(name => name.replace(/^four.*/,"four")),["Studio Reference 01","Studio İz 03","four","Studio Studio 05"]);
    await ctx.close();
  },
  async "a photograph is drawn once, whatever else is said of it"() {
    const mask = { originalSha256:"a".repeat(64), contours:[[140,180,1140,180,1140,780,140,780]] };
    const photo = more => ({ photo:picture("a",{ mask, ...more }), gallery:undefined });
    const state = server({ change:{ one:photo() } }), { ctx, page } = await open("/tr/products/one",state,{ folded:true });
    await page.locator('[data-artwork="ready"] canvas').first().waitFor();
    await page.evaluate(() => { window.drawn = 0; const { drawImage } = CanvasRenderingContext2D.prototype; CanvasRenderingContext2D.prototype.drawImage = function(...rest) { window.drawn++; return drawImage.apply(this,rest); }; });
    state.change.one = photo({ license:"https://example.org/other" }); state.version = 2; await pass(page,turn);
    await until(() => page.locator('figure a[href="https://example.org/other"]').count(),"the new license");
    assert.equal(await page.evaluate(() => window.drawn),0);
    state.change.one = photo({ mask:{ ...mask, contours:[[130,170,1150,170,1150,790,130,790]] } }); state.version = 3; await pass(page,turn);
    await until(async () => await page.evaluate(() => window.drawn),"another mask is drawn");
    await ctx.close();
  },
  async "the shortlist on the home page changes its number and nothing else"() {
    const state = server(), { ctx, page } = await open("/tr",state);
    const says = () => page.getByText(/model kayıtlı\./).textContent();
    assert.equal(await says(),"1 model kayıtlı.");
    const steady = async () => (await taken(page)).filter(row => /kayıtlı|Seçkin|Koleksiyon|Hesabım|Giriş yap/.test(row.place));
    await conceal(page,true); await wait(200); await conceal(page,false); await wait(400);
    assert.deepEqual([await says(),await steady()],["1 model kayıtlı.",[]]);
    // A model was saved on another page meanwhile, and then the account does not answer.
    state.saved = ["one","two"]; const [,height] = await place(page);
    await conceal(page,true); await conceal(page,false); await until(async () => await says() === "2 model kayıtlı.","the new number");
    assert.deepEqual([(await steady()).length,(await place(page))[1]],[1,height]);
    state.refuse["GET me"] = 503; await conceal(page,true); await conceal(page,false); await wait(400);
    assert.deepEqual([await says(),await steady()],["2 model kayıtlı.",[]]);
    await ctx.close();
  }
};

await runScenarios(site,"quiet-browser",scenarios,only);
