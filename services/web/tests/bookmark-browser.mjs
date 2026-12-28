import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { address, openSite, parallel, settled } from "./local-site.mjs";

// One press belongs to one bookmark. Every change of the page and every request after it is counted.
const capture = process.env.WEB_CAPTURE, only = process.env.BOOKMARK_ONLY && new RegExp(process.env.BOOKMARK_ONLY);
const words = { save:"Koleksiyona ekle", drop:"Koleksiyondan çıkar", guest:"Kaydetmek için giriş yap", none:"Koleksiyon alınamadı", failed:"Koleksiyon güncellenemedi.", retry:"Yeniden dene" };
const models = { one:"Reference 01", two:"Monitor 02", three:"İz 03", four:"Model 04", five:"Studio 05" };
const site = await openSite(), wait = ms => new Promise(done => setTimeout(done,ms));

/** An account with its saved models. `gate` keeps an answer back until it is freed, `refuse` gives a status in its place. Both go by the request, "PUT two" or "GET me". */
function account(...saved) {
  const state = { saved, tag:"F", asked:[], gate:{}, refuse:{},
    hold(name) { let free; state.gate[name] = new Promise(done => { free = done; }); return () => { delete state.gate[name]; free(); }; },
    async answer(request,url) {
      const [, key, id] = /^\/api\/v1\/(me|collection)(?:\/(\w+))?$/.exec(url.pathname) ?? [];
      const name = request.method()+" "+(id ?? key), headers = { "Cache-Control":"private, no-store", "X-Session-Scope":state.tag.repeat(64) };
      if (url.pathname === "/api/v1/member-comments/two") return { headers, json:{ items:[], next:null, myName:null, remainingMs:55000 } };
      if (!key) return;
      state.asked.push(name);
      const list = state.saved;
      await state.gate[name];
      const refused = state.refuse[name];
      if (refused) return { status:refused, headers, body:"" };
      if (key === "me") return { headers, json:{ plan:"free", csrfToken:"synthetic" } };
      if (!id) return { headers, json:list.map(variantId => ({ variantId, available:true })) };
      state.saved = state.saved.filter(one => one !== id).concat(name.startsWith("PUT") ? id : []);
      return { status:204, headers, body:"" };
    },
    /** What was asked since the last look. */
    heard:() => state.asked.splice(0) };
  return state;
}

/** Writes down every change of the document and when it came, in the page itself. */
const observe = () => {
  const seen = window.changes = [], told = node => (node.nodeType === 1 ? node : node.parentElement);
  addEventListener("click",() => { window.pressed = performance.now(); },true);
  new MutationObserver(records => { const first = new Map(); for (const { target, attributeName:name, oldValue } of records) {
    // The pointer itself leaves this mark on the list. An attribute that is written again with its old value has not changed.
    if (name) {
      const names = first.get(target) ?? first.set(target,new Set()).get(target), again = names.has(name); names.add(name);
      if (name === "data-pointer" || again || target.getAttribute(name) === oldValue) continue;
    }
    const place = told(target), mark = place?.closest("button[class*=_save_]");
    seen.push({ at:performance.now(), mark:mark?.getAttribute("aria-label").split(" · ")[0], name, value:name && place.getAttribute(name), place:mark ? "" : place?.outerHTML.slice(0,160) });
  } }).observe(document,{ subtree:true, childList:true, attributes:true, attributeOldValue:true, characterData:true });
};
async function open(role,path,state,options) {
  const ctx = await site.context(role,{ language:"tr", reducedMotion:"reduce", viewport:{ width:1280, height:900 }, ...options },state.answer), page = await ctx.newPage();
  await page.addInitScript(observe);
  await page.goto(address(path));
  return { ctx, page };
}
const mark = (page,id) => page.getByRole("button",{ name:new RegExp("^"+models[id]+" · ") }).first();
/** What each bookmark shows: its words, and whether it is pressed, waits or is shut. */
const look = page => page.locator("button[class*=_save_]").evaluateAll(nodes => nodes.map(node =>
  [node.getAttribute("aria-label").split(" · ")[1],node.getAttribute("aria-pressed") === "true" && "pressed",node.getAttribute("aria-busy") && "waits",node.disabled && "shut"].filter(Boolean).join(" ")));
const list = saved => Object.keys(models).map(id => saved.includes(id) ? words.drop+" pressed" : words.save);
const taken = page => page.evaluate(() => window.changes.splice(0));
/** The bookmarks that changed since the last look, and everything else that did. */
async function changed(page) {
  const rows = await taken(page);
  return { marks:[...new Set(rows.filter(row => row.mark).map(row => row.mark))], rest:rows.filter(row => !row.mark).map(row => row.name+" "+row.place), rows };
}
async function until(what,said) { for (let i = 0; i < 160; i++) { if (await what()) return; await wait(50); } assert.fail("still waiting: "+said); }
async function ready(page,state) {
  await settled(page);
  await until(() => state.asked.includes("GET collection"),"the collection is read");
  await until(async () => String(await look(page)) === String(list(state.saved)),"the bookmarks show it");
  await wait(150); await taken(page); state.heard();
}
const conceal = (page,value) => page.evaluate(value => { Object.defineProperty(document,"hidden",{ value, configurable:true }); document.dispatchEvent(new Event("visibilitychange")); },value);
const alert = page => page.getByRole("alert").filter({ hasText:words.failed });

const scenarios = {
  async "a press changes its own bookmark, sends one request and leaves the rest of the page alone"() {
    for (const [width,by] of [[1280,"mouse"],[1280,"keyboard"],[320,"finger"]]) {
      const state = account("one"), text = width+" "+by, { ctx, page } = await open("free","/tr/catalog",state,{ viewport:{ width, height:900 } });
      await ready(page,state);
      // A card stands open with words in its comment field, and a model is chosen for a comparison.
      await page.getByRole("button",{ name:"Devamı Studio "+models.one, exact:true }).click();
      const field = page.locator("#story-one").getByLabel("Yorum",{ exact:true });
      await field.fill("Yarım kalan söz");
      await page.getByRole("checkbox",{ name:"Karşılaştır "+models.three }).check({ force:true });
      await wait(500); await taken(page); state.heard();
      // On a phone the open card covers its neighbour.
      const id = width < 600 ? "four" : "two", place = Object.keys(models).indexOf(id), free = state.hold("PUT "+id), own = mark(page,id);
      if (by === "keyboard") { await own.focus(); await page.keyboard.press("Enter"); } else if (by === "finger") await own.tap(); else await own.click();
      assert.deepEqual(await look(page),list(["one",id]),text+" at once");
      await wait(700);
      assert.deepEqual(await look(page),list(["one",id]).with(place,words.drop+" pressed waits"),text+" while the answer is late");
      if (capture) await page.screenshot({ path:join(capture,"bekleyen-"+width+"-"+by+".png"), caret:"initial" });
      free();
      await until(async () => String(await look(page)) === String(list(["one",id])),"the answer");
      await wait(300);
      const { marks, rest, rows } = await changed(page), pressed = await page.evaluate(() => window.pressed);
      assert.deepEqual([marks,rest],[[models[id]],[]],text+" changed");
      assert.deepEqual(state.heard(),["PUT "+id],text+" asked");
      const after = name => Math.round(rows.find(row => row.name === name).at-pressed);
      assert.ok(after("aria-pressed") < 100 && after("aria-busy") >= 395 && after("aria-busy") < 650,text+" "+[after("aria-pressed"),after("aria-busy")]);
      assert.deepEqual([await field.inputValue(),await page.getByRole("checkbox",{ name:"Karşılaştır "+models.three }).isChecked()],["Yarım kalan söz",true],text);
      if (by === "keyboard") assert.ok(await own.evaluate(node => node === document.activeElement),"the keyboard stays on the bookmark");
      // An answer that comes at once shows no wait at all.
      await own.click();
      await until(() => !state.saved.includes(id),"the removal");
      await wait(500);
      const quick = await changed(page);
      assert.deepEqual([quick.marks,quick.rest,quick.rows.filter(row => row.name === "aria-busy"),state.heard()],[[models[id]],[],[],["DELETE "+id]],text+" quick");
      await ctx.close();
    }
  },
  async "presses on several bookmarks run side by side and none is lost"() {
    const state = account("five"), { ctx, page } = await open("free","/tr/catalog",state);
    await ready(page,state);
    const free = state.hold("PUT two");
    for (const id of ["two","three","four","five"]) await mark(page,id).click();
    assert.deepEqual(await look(page),list(["two","three","four"]));
    await until(() => state.asked.length === 4,"four requests");
    await wait(600);
    assert.deepEqual(await look(page),list(["two","three","four"]).with(1,words.drop+" pressed waits"),"only the late one waits");
    free();
    await until(() => state.saved.length === 3,"all saved");
    await wait(200);
    assert.deepEqual([await look(page),state.heard(),state.saved.toSorted()],[list(["two","three","four"]),["PUT two","PUT three","PUT four","DELETE five"],["four","three","two"]]);
    assert.deepEqual((await changed(page)).rest,[]);
    await ctx.close();
  },
  async "the last of two quick presses on a bookmark wins"() {
    const state = account(), { ctx, page } = await open("free","/tr/catalog",state);
    await ready(page,state);
    const free = state.hold("PUT two");
    await mark(page,"two").dblclick();
    assert.deepEqual(await look(page),list([]));
    await until(() => state.asked.length,"the first request"); await wait(200);
    assert.deepEqual(state.asked,["PUT two"],"the second one waits for the first");
    free();
    await until(() => state.asked.length === 2,"the second request"); await wait(300);
    assert.deepEqual([state.heard(),state.saved,await look(page)],[["PUT two","DELETE two"],[],list([])]);
    const { rows, marks, rest } = await changed(page);
    assert.deepEqual([marks,rest,rows.filter(row => row.name === "aria-pressed").map(row => row.value)],[[models.two],[],["true","false"]],"it does not come back in between");
    await ctx.close();
  },
  async "a refused press takes back its own bookmark and says so"() {
    for (const [path,why] of [["/tr/catalog",503],["/tr/catalog",404],["/tr/catalog",429],["/tr/catalog",403],["/tr/catalog","lost"],["/tr/products/two",503]]) {
      const card = path.endsWith("catalog"), text = path+" "+why, show = saved => card ? list(saved) : [saved.includes("two") ? words.drop+" pressed" : words.save];
      const state = account("one"), { ctx, page } = await open("free",path,state);
      if (card) await ready(page,state); else { await settled(page); await until(() => state.asked.includes("GET collection"),"the collection"); await wait(400); await taken(page); state.heard(); }
      if (why === "lost") await page.route("**/api/v1/collection/two",route => { state.asked.push("PUT two"); return route.abort(); }); else state.refuse["PUT two"] = why;
      const free = state.hold("PUT three");
      if (card) await mark(page,"three").click();
      await mark(page,"two").click();
      await alert(page).waitFor();
      await wait(600);
      assert.deepEqual(await look(page),card ? list(["one","three"]).with(2,words.drop+" pressed waits") : show([]),text);
      // A refusal of access asks once more who is here, and that changes nothing on the page.
      assert.deepEqual(state.heard().toSorted(),[...why === 403 ? ["GET collection","GET me"] : [],...card ? ["PUT three"] : [],"PUT two"],text+" asked");
      const { marks, rest } = await changed(page);
      assert.deepEqual(marks.toSorted(),(card ? [models.two,models.three] : [models.two]).toSorted(),text);
      assert.ok(rest.length && rest.length < 3,text+" "+rest);
      free();
      if (capture) await page.screenshot({ path:join(capture,"ret-"+why+(card ? "" : "-urun")+".png"), caret:"initial" });
      // Asking again sends the refused press once more, and nothing else.
      delete state.refuse["PUT two"]; await page.unroute("**/api/v1/collection/two");
      await alert(page).getByRole("button",{ name:words.retry }).click();
      await alert(page).waitFor({ state:"detached" });
      await until(() => state.saved.includes("two"),"saved after all"); await wait(200);
      assert.deepEqual([state.heard(),await look(page)],[["PUT two"],show(["one","two","three"])],text+" again");
      await ctx.close();
    }
  },
  async "a second refusal is told as well"() {
    const state = account(), { ctx, page } = await open("free","/tr/catalog",state);
    await ready(page,state);
    Object.assign(state.refuse,{ "PUT two":503, "PUT four":503 });
    const said = alert(page).locator("span"), old = page.locator("[data-old]"), again = alert(page).getByRole("button",{ name:words.retry });
    await mark(page,"two").click(); await alert(page).waitFor();
    await said.evaluate(node => { node.dataset.old = ""; });
    let free = state.hold("PUT four");
    await mark(page,"four").click(); await again.focus();
    free();
    await until(async () => !await old.count(),"new words are heard");
    assert.deepEqual([await alert(page).count(),await again.evaluate(node => node === document.activeElement)],[1,true],"the keyboard stays on the button");
    // A press on one of the two brings no news before its answer.
    await said.evaluate(node => { node.dataset.old = ""; });
    free = state.hold("PUT two");
    await mark(page,"two").click(); await wait(200);
    assert.equal(await old.count(),1,"nothing new is heard");
    free(); await until(async () => !await old.count(),"the third refusal is heard");
    state.refuse = {}; state.heard();
    await again.click();
    await until(() => state.saved.length === 2,"both are saved after all"); await wait(200);
    assert.deepEqual([state.heard(),await alert(page).count(),await look(page)],[["PUT two","PUT four"],0,list(["two","four"])]);
    await ctx.close();
  },
  async "a waiting press is sent when the page leaves"() {
    const state = account(), { ctx, page } = await open("free","/tr/catalog",state);
    await ready(page,state);
    const free = state.hold("PUT two");
    await mark(page,"three").click(); await mark(page,"two").dblclick();
    await until(() => state.asked.includes("PUT two"),"the first press");
    // The stand-in for the server does not see what a page sends in its last moment, so the page is told that it leaves before it does.
    await page.evaluate(() => { dispatchEvent(new PageTransitionEvent("pagehide")); });
    await until(() => state.asked.length === 3,"the waiting press");
    assert.deepEqual(state.heard(),["PUT three","PUT two","DELETE two"]);
    free();
    await ctx.close();
  },
  async "a press that meets an ended session takes every bookmark of the account away"() {
    const state = account("one"), { ctx, page } = await open("free","/tr/catalog",state);
    await ready(page,state);
    state.refuse["PUT two"] = 401;
    await mark(page,"two").click();
    await alert(page).waitFor();
    assert.deepEqual(await look(page),Object.keys(models).map(() => words.guest));
    assert.equal(await page.locator("header").getByRole("link",{ name:"Giriş yap", exact:true }).count(),1);
    await alert(page).getByRole("button",{ name:words.retry }).click();
    await page.waitForURL(url => url.pathname === "/tr/login");
    assert.ok(decodeURIComponent(new URL(page.url()).hash).includes("#card-two"),page.url());
    await ctx.close();
  },
  async "bookmarks rest while the page opens, and an early press waits for the account by itself"() {
    for (const role of ["free","guest","down"]) {
      const state = account("one"), free = state.hold("GET me");
      if (role !== "free") state.refuse["GET me"] = role === "guest" ? 401 : 503;
      const { ctx, page } = await open("free","/tr/catalog",state);
      await settled(page); await until(() => state.asked.length,"the account is asked"); await wait(600);
      assert.deepEqual(await look(page),list([]),role+" at rest");
      assert.deepEqual((await taken(page)).filter(row => row.mark && ["aria-busy","disabled","aria-label"].includes(row.name)),[],role+" nothing turned");
      await mark(page,"two").click();
      // A second press takes the first one back.
      await mark(page,"three").dblclick();
      // It is not saved yet, and it does not look so.
      const early = list([]).with(1,words.save+" waits");
      assert.deepEqual(await look(page),early,role+" pressed early");
      await wait(600);
      assert.deepEqual([await look(page),state.heard()],[early,["GET me"]],role+" waits");
      if (capture) await page.screenshot({ path:join(capture,"erken-"+role+".png"), caret:"initial" });
      free();
      if (role === "guest") {
        await page.waitForURL(url => url.pathname === "/tr/login");
        assert.ok(decodeURIComponent(new URL(page.url()).hash).includes("#card-two"),page.url());
      } else if (role === "down") {
        await page.getByRole("alert").filter({ hasText:words.none+"." }).waitFor();
        assert.deepEqual([await look(page),state.heard()],[Object.keys(models).map(() => words.none+" shut"),[]]);
      } else {
        await until(() => state.saved.includes("two"),"the early press is saved"); await wait(200);
        assert.deepEqual([state.heard(),await look(page)],[["GET collection","PUT two"],list(["one","two"])]);
      }
      await ctx.close();
    }
  },
  async "a return to the tab keeps every bookmark until the new answer"() {
    const state = account("one","two"), { ctx, page } = await open("free","/tr/catalog",state);
    await ready(page,state);
    const stay = async (saved,text) => {
      for (let i = 0; i < 8; i++) { const now = await look(page); if (now.length) assert.deepEqual(now,list(saved),text); await wait(40); }
    };
    // Hidden, and back while the account takes its time.
    let free = state.hold("GET me");
    await conceal(page,true); await stay(["one","two"],"hidden");
    assert.deepEqual(state.heard(),[],"a hidden page asks nothing");
    await conceal(page,false); await until(() => state.asked.includes("GET me"),"asked on return"); await stay(["one","two"],"back");
    free(); await until(() => state.asked.includes("GET collection"),"the list"); await stay(["one","two"],"answered");
    state.heard();
    // Another device saved a model meanwhile. Its bookmark alone changes.
    state.saved = ["one","two","four"]; await conceal(page,true); await wait(100); await taken(page); await conceal(page,false);
    await until(async () => String(await look(page)) === String(list(state.saved)),"the new list");
    assert.deepEqual((await changed(page)).rows.filter(row => row.mark && row.name === "aria-label").map(row => row.mark),[models.four]);
    // An outage is no news about the collection.
    state.heard(); state.refuse["GET me"] = 503; await conceal(page,true); await conceal(page,false); await until(() => state.asked.includes("GET me"),"asked"); await stay(["one","two","four"],"outage");
    delete state.refuse["GET me"]; state.refuse["GET collection"] = 503; state.heard(); await conceal(page,true); await conceal(page,false); await until(() => state.asked.includes("GET collection"),"asked"); await stay(["one","two","four"],"list outage");
    assert.equal(await page.getByRole("alert").count(),0);
    // Another account answers. The marks of the old one are gone before its own list is here.
    delete state.refuse["GET collection"]; state.tag = "E"; state.saved = ["five"]; free = state.hold("GET collection"); state.heard();
    await conceal(page,true); await conceal(page,false); await until(() => state.asked.includes("GET collection"),"the other account");
    await until(async () => String(await look(page)) === String(list([])),"the old marks are gone");
    free(); await until(async () => String(await look(page)) === String(list(["five"])),"its own marks");
    // The session ended elsewhere.
    state.refuse["GET me"] = 401; await conceal(page,true); await conceal(page,false);
    await until(async () => String(await look(page)) === String(Object.keys(models).map(() => words.guest)),"signed out");
    await wait(200); await taken(page);
    await conceal(page,true); await conceal(page,false); await wait(400);
    assert.deepEqual((await changed(page)).marks,[],"a guest who comes back sees no step in between");
    await ctx.close();
  },
  async "a save in another tab changes that bookmark alone, and an exit there takes them all at once"() {
    const state = account("one"), { ctx, page } = await open("free","/tr/catalog",state);
    await ready(page,state);
    const other = await ctx.newPage(); await other.addInitScript(observe); await other.goto(address("/tr/catalog")); await ready(other,state);
    await mark(other,"two").click();
    await until(async () => String(await look(page)) === String(list(["one","two"])),"the first tab hears of it"); await wait(200);
    assert.deepEqual(state.heard(),["PUT two","GET me","GET collection"],"the tab that saved asks nothing again");
    for (const [tab,text] of [[page,"the tab that heard"],[other,"the tab that saved"]]) { const { marks, rest } = await changed(tab); assert.deepEqual([marks,rest],[[models.two],[]],text); }
    // A save of this tab is on its way when the news of the other one comes. Both stay.
    const free = state.hold("PUT three");
    await mark(page,"three").click(); await mark(other,"four").click();
    await until(async () => String((await look(page)).map(row => row.replace(" waits",""))) === String(list(["one","two","three","four"])),"both presses");
    free(); await until(() => state.saved.includes("three"),"saved"); await wait(300);
    assert.deepEqual([await look(page),await look(other)],[list(["one","two","three","four"]),list(["one","two","three","four"])]);
    // The other tab signs out. This one does not wait for an answer to drop what it shows, and a press on its way brings nothing back.
    const late = state.hold("PUT five"), silent = state.hold("GET me");
    await mark(page,"five").click();
    await other.evaluate(() => new BroadcastChannel("account-change").postMessage("refresh"));
    await until(async () => String(await look(page)) === String(list([])),"gone at once");
    late(); await wait(200);
    assert.deepEqual([await look(page),await page.getByRole("alert").count()],[list([]),0]);
    state.saved = []; silent();
    await wait(300);
    assert.deepEqual(await look(page),list([]));
    await ctx.close();
  },
  async "the quick view and the card under it show one state"() {
    const state = account(), { ctx, page } = await open("free","/tr/catalog",state);
    await ready(page,state);
    await page.getByRole("button",{ name:"Hızlı incele "+models.one, exact:true }).click();
    const inside = page.getByRole("dialog").getByRole("button",{ name:new RegExp("^"+models.one+" · ") });
    await inside.waitFor(); await wait(600); await taken(page); state.heard();
    await inside.click();
    await until(() => state.saved.includes("one"),"saved"); await wait(200);
    const { marks, rest } = await changed(page);
    assert.deepEqual([await inside.getAttribute("aria-pressed"),(await look(page)).filter(row => row.endsWith("pressed")).length,state.heard(),marks,rest],["true",2,["PUT one"],[models.one],[]]);
    await ctx.close();
  }
};

const names = Object.keys(scenarios).filter(key => !only || only.test(key));
assert.ok(names.length);
const outcomes = [];
try {
  if (capture) await mkdir(capture,{ recursive:true });
  await parallel(names,3,async key => {
    const started = Date.now();
    try { await scenarios[key](); outcomes.push({ key, ok:true, ms:Date.now()-started }); }
    catch (error) { outcomes.push({ key, ok:false, ms:Date.now()-started, error:String(error.message).slice(0,900), line:error.stack?.match(/bookmark-browser\.mjs:(\d+)/)?.[1] }); }
  });
  assert.deepEqual([site.rejected,site.errors],[[],[]]);
} finally {
  await site.close();
  for (const row of outcomes) console.log((row.ok ? "ok   " : "FAIL ")+row.key+" ("+row.ms+" ms)"+(row.ok ? "" : "\n     line "+row.line+" "+row.error));
}
assert.ok(outcomes.length === names.length && outcomes.every(row => row.ok),"Bookmark scenarios failed");
