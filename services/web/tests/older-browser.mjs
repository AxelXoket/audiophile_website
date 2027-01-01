import assert from "node:assert/strict";
import { address, catalogReply, drawnModel, modelName, openSite, productReply, runScenarios, settled, until } from "./local-site.mjs";

// The pages in a browser without the functions that came after the oldest one the site is for. They all run in the newest Edge, so the
// syntax and the styles of an older browser are not proven here.
const site = await openSite();
const quiet = { "Cache-Control":"private, no-store" };

/** Takes away what Safari 16.4 does not have. A function that stays behind would make the whole suite say nothing. */
const older = () => {
  const gone = [[AbortSignal,"any"],[URL,"canParse"],[URL,"parse"],[Response,"json"],[Promise,"withResolvers"],[Promise,"try"],[Object,"groupBy"],
    [Map,"groupBy"],[Array,"fromAsync"],[Set.prototype,"union"],[Document.prototype,"startViewTransition"],[HTMLElement.prototype,"showPopover"],
    [URLSearchParams.prototype,"size"],[window,"requestIdleCallback"],[window,"navigation"],[window,"Iterator"]];
  window.left = gone.filter(([owner,name]) => !(delete owner[name]) || name in owner).map(([,name]) => name);
};
async function visit(path,role = "guest",answer) {
  const ctx = await site.context(role,{ locale:"en" },answer);
  await ctx.addInitScript(older);
  const page = await ctx.newPage();
  await page.goto(address(path));
  await settled(page);
  assert.deepEqual(await page.evaluate(() => [window.left,typeof AbortSignal.any,typeof URL.canParse]),[[],"undefined","undefined"]);
  return { ctx, page };
}
const source = { source:"Bench", digest:"0".repeat(64), license:"Fixture", url:"https://example.org/weight", observedAt:"2026-12-20T11:00:00Z", expiresAt:"2026-12-20T12:01:00Z" };
const weighed = (url,variant) => { const reply = productReply(url,variant); reply.json.data.fields = [{ value:{ kind:"weight", number:250, unit:"g" }, proofs:[source] }]; return reply; };
const scenarios = {
  async "a product page reads its comments and shows the link of a source"() {
    const { ctx, page } = await visit("/en/products/"+drawnModel.variant.id,"guest",(request,url) => {
      if (url.pathname === "/api/v1/products/"+drawnModel.variant.id) return weighed(url,drawnModel.variant);
      if (url.pathname === "/api/v1/comments/"+drawnModel.variant.id) return { headers:quiet, json:{ items:[], next:null } };
    });
    await page.getByText("No comments yet.",{ exact:true }).waitFor();
    assert.match(await page.locator("main h1").innerText(),/Drawn 06/);
    await page.locator('main a[href="https://example.org/weight"]').first().waitFor();
    await ctx.close();
  },
  async "a long list of comments goes on to the older ones and to replies"() {
    const row = (n,more) => ({ id:"019f2868-2100-7001-9000-"+(1000-n).toString(16).padStart(12,"0"), parent:null, text:"Words "+n, createdAt:"2026-12-20T01:01:01Z", likes:0, replies:0, ...more });
    const rows = Array.from({ length:30 },(_,n) => row(n+1,n ? {} : { replies:1 })), asked = [];
    const { ctx, page } = await visit("/en/products/"+drawnModel.variant.id,"guest",(request,url) => {
      if (url.pathname !== "/api/v1/comments/"+drawnModel.variant.id) return;
      asked.push(url.search);
      if (url.searchParams.has("parent")) return { headers:quiet, json:{ items:[row(99,{ parent:rows[0].id })], next:null } };
      const from = rows.findIndex(one => one.id === url.searchParams.get("after"))+1;
      return { headers:quiet, json:{ items:rows.slice(from,from+25), next:from ? null : rows[24].id } };
    });
    const words = n => page.getByText("Words "+n,{ exact:true });
    await words(1).waitFor();
    await page.getByRole("button",{ name:"Show replies (1)", exact:true }).click();
    await words(99).waitFor();
    await page.getByRole("button",{ name:"Older comments", exact:true }).click();
    await words(30).waitFor();
    for (const n of [1,25,26,30]) assert.equal(await words(n).count(),1,"comment "+n);
    assert.deepEqual(asked.filter(search => search),["?parent="+rows[0].id,"?after="+rows[24].id]);
    await ctx.close();
  },
  async "a catalog counts a choice and opens a product in place"() {
    const counted = [];
    const { ctx, page } = await visit("/en/catalog","guest",(request,url) => {
      if (url.pathname !== "/api/v1/products" || url.searchParams.get("limit") !== "1" || !url.searchParams.get("form")) return;
      counted.push(url.searchParams.get("form"));
      const reply = catalogReply(url);
      return { headers:quiet, json:{ ...reply, data:reply.data.slice(0,1), total:3 } };
    });
    await page.getByRole("button",{ name:"Filters", exact:true }).click();
    await page.getByRole("dialog").getByRole("checkbox",{ name:"Over-ear" }).check();
    await page.getByRole("button",{ name:"Show 3 models", exact:true }).waitFor();
    assert.deepEqual(counted,["over-ear"]);
    await page.keyboard.press("Escape");
    await page.getByRole("link",{ name:modelName("one") }).first().click();
    await page.waitForURL(url => url.pathname === "/en/products/one");
    await page.getByText("No comments yet.",{ exact:true }).waitFor();
    await ctx.close();
  },
  async "a quick view reads a product in the browser and shows the link of a source"() {
    const { ctx, page } = await visit("/en/catalog","guest",(request,url) => url.pathname === "/api/v1/products/one" ? weighed(url,catalogReply(url).data.variant) : undefined);
    await page.getByRole("button",{ name:"Quick view Reference 01", exact:true }).click();
    await page.getByRole("region",{ name:"Quick view", exact:true }).locator('a[href="https://example.org/weight"]').first().waitFor();
    await ctx.close();
  },
  async "a sign-in form asks the server and tells its answer"() {
    const { ctx, page } = await visit("/en/login","guest",(request,url) => url.pathname === "/auth/login" ? { status:401, headers:quiet, body:"" } : undefined);
    await page.locator("input[type=password]").fill("synthetic words");
    await page.locator("input[autocomplete~=username]").fill("reader@example.org");
    await page.keyboard.press("Enter");
    await page.getByText("Check your sign-in details.",{ exact:true }).waitFor();
    await ctx.close();
  },
  async "a member reads the collection and the account"() {
    const read = new Set();
    for (const path of ["/en/collection","/en/account"]) {
      const { ctx, page } = await visit(path,"free",(request,url) => {
        if (url.pathname.startsWith("/api/v1/")) read.add(url.pathname.slice(8));
        if (url.pathname === "/api/v1/collection") return { headers:quiet, json:[{ variantId:"one", available:true }] };
      });
      if (path === "/en/collection") await page.locator("main").getByText(modelName("one")).first().waitFor();
      await until(() => ["me","collection","membership"].every(key => read.has(key)),"the account parts on "+path);
      assert.equal(await page.getByText(/could not be (read|loaded)|Try again/i).count(),0,path);
      await ctx.close(); read.clear();
    }
  }
};
await runScenarios(site,"older-browser",scenarios,process.env.OLDER_ONLY && new RegExp(process.env.OLDER_ONLY));
