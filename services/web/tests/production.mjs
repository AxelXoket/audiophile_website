import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir, writeFile, appendFile } from "node:fs/promises";
import { join } from "node:path";
import { catalog } from "../app/catalog.ts";
import { watchJob } from "../app/research.ts";
import { exchange, failureLine, hostLine, input, launch, origin, passed, sameOrigin, startRenderer } from "./production-site.mjs";
import { memberReady, openPanels } from "./screen-matrix.mjs";

const { a, b, discussionSession, c, d, screens, job, pass, factor } = JSON.parse(await hostLine());
const site = startRenderer();
let stage = "renderer startup";
let browser;
// What broke in a page, in fixed words and with the path alone, or the name, status and type of a built file. None of it carries page content or a request.
const failures = [];
/** Returns a wait for the reads of one address: until none is on its way and the page has acted on the last answer. */
function pendingReads(tab, read) {
  let open = 0;
  const idle = [];
  const end = item => { if (read(item) && open && !--open) for (const done of idle.splice(0)) done(); };
  tab.on("request", item => { if (read(item)) open++; });
  tab.on("requestfinished", end);
  tab.on("requestfailed", end);
  return async () => {
    if (open) await new Promise(done => idle.push(done));
    // An answer reaches the page before the page has acted on it. A task of the lowest rank runs after that work.
    await tab.evaluate(() => scheduler.postTask(() => {}, { priority: "background" }));
  };
}
/** Moves the clock until the page reads again, three steps at most.
 * A page sets the timer of its next read only after the last answer, and the time it allows a read runs on this clock.
 * A step that meets a read on its way sets off no read and ends that one: the page drops what it shows. */
async function nextRead(tab, read, settled) {
  for (let step = 0; step < 3; step++) {
    await settled();
    const asked = tab.waitForRequest(read, { timeout: 1000 }).then(() => true, () => false);
    await tab.clock.fastForward(15_100);
    if (await asked) return;
  }
  assert.fail("The page did not read again.");
}
try {
  await site.ready();
  stage = "catalog";
  const api = catalog(origin);
  const signal = AbortSignal.timeout(20000);
  const context = { market: "DE", shipTo: "FR", currency: "EUR", lang: "tr" };
  const id = "ananda-stealth";
  const page1 = await api.browse({ ...context, limit: 1 }, signal);
  assert.ok(page1.nextCursor);
  const page2 = await api.browse({ ...context, limit: 1, after: page1.nextCursor }, signal);
  assert.notEqual(page1.data[0].variant.id, page2.data[0].variant.id);
  assert.equal(page1.publicationVersion, page2.publicationVersion);
  assert.equal(page1.rightsVersion, page2.rightsVersion);
  assert.equal((await api.filters(context, signal)).data.brands.length, 3);
  assert.equal((await api.product(context, id, signal)).data.lowestTotal, 515);
  assert.equal((await api.browse({ ...context, q: "ananda" }, signal)).data[0].variant.id, id);
  assert.equal((await api.measurements(context, id, signal)).data.length, 0);
  assert.equal((await api.compare(context, ["s12-pro","he1000se"], signal)).data.length, 2);
  assert.equal((await api.prices(context, id, signal)).data.length, 1);
  for (const shipTo of ["FR", "TR", "FR"]) {
    const [offer] = (await api.prices({ ...context, shipTo }, id, signal)).data;
    assert.equal(offer.total, shipTo === "FR" ? 515 : null);
  }
  passed("catalog routes, pagination and destinations");
  stage = "events";
  const events = [];
  const listen = (path, options) => {
    assert.equal(options.method, "GET");
    assert.ok(path.startsWith("/api/v1/research/" + job));
    options.headers.set("Cookie", c);
    return fetch(origin + path, options);
  };
  await watchJob(job, signal, item => events.push(item.sequence), listen, 3);
  assert.deepEqual(events, [4, 5]);
  const recovered = [];
  await watchJob(job, signal, item => recovered.push(item.state), listen, 6);
  assert.deepEqual(recovered, ["Completed"]);
  passed("SSE resume and fresh snapshot after 410");
  stage = "SSR";
  const url = origin + "/tr/catalog?market=DE&shipTo=FR&currency=EUR&q=ananda";
  const document = await fetch(url, { redirect: "error" });
  assert.equal(document.status, 200);
  const html = await document.text();
  assert.ok(/ananda/i.test(html));
  assert.ok(html.includes(`<li id="card-${id}"`),"catalog card");
  assert.ok(/3,5 mm \/ 4,4 mm/.test(html.split("<body").at(-1).split("<script")[0]));
  assert.match(document.headers.get("cache-control"), /no-store/);
  const csp = document.headers.get("content-security-policy");
  assert.ok(csp.split("; ").includes("style-src 'self'"));
  assert.ok(!csp.includes("unsafe-inline"));
  function pageNonce(policy) {
    const tokens=policy.split("; ").find(d=>d.startsWith("script-src ")).split(" ");
    const nonces=tokens.filter(t=>/^'nonce-[a-zA-Z0-9+/]{32}'$/.test(t));
    assert.equal(nonces.length,1);
    return nonces[0].slice(7,-1);
  }
  function signedTheme(markup,nonce) {
    const head=markup.split("</head>")[0];
    const tags=[...head.matchAll(/<script\b([^>]*)>([^<]*)<\/script>/g)];
    return tags.length===1 && tags[0][2].includes("catalog.theme") &&
      tags[0][1].trim()==='nonce="'+nonce+'"';
  }
  const nonce=pageNonce(csp);
  assert.ok(signedTheme(html,nonce));
  const second = await fetch(origin + "/account", { headers: { Cookie: a } });
  assert.equal(second.status, 200);
  assert.ok(!second.headers.get("content-security-policy").includes(nonce));
  const shell = await second.text();
  const nextNonce=pageNonce(second.headers.get("content-security-policy"));
  assert.ok(nonce!==nextNonce && signedTheme(shell,nextNonce));
  assert.equal(signedTheme(shell,nonce),false);
  assert.equal(signedTheme(html,nextNonce),false);
  assert.equal(signedTheme(html.replace(/<script\b[^>]*>/,"<script>"),nonce),false);
  assert.ok(!shell.includes(a.split("=")[1]) && !/csrfToken|s12-pro|__Host-session/i.test(shell));
  assert.equal((await fetch(origin + "/en/catalog?market=DE&currency=EUR")).status, 400);
  for (const suffix of ["x", "x&id=x", "a&id=b&id=c&id=d&id=e&id=f"]) {
    const invalid = await fetch(origin + "/en/compare?market=DE&shipTo=FR&currency=EUR&id=" + suffix);
    assert.equal(invalid.status, 400);
    assert.equal(invalid.headers.get("content-type").split(";")[0], "text/html");
  }
  passed("server documents, nonce rotation and no private hydration");
  stage = "browser launch";
  browser = await launch();
  // A page opened by a link stands on the screen before its script runs. Every step here needs the script, so an address counts as open once it does.
  const started = page => page.waitForFunction(() => { const { fresh, opened } = document.documentElement.dataset; return fresh === undefined || opened !== undefined; });
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async options => {
    const made = await newContext(options), newPage = made.newPage.bind(made);
    made.newPage = async () => {
      const page = await newPage(), visit = page.goto.bind(page);
      page.goto = async (...way) => {
        const answer = await visit(...way);
        await started(page);
        return answer;
      };
      return page;
    };
    return made;
  };
  const profile = await browser.newContext({ serviceWorkers: "block" });
  await profile.addInitScript(openPanels);
  const rejected = [];
  let challengeScripts = 0;
  const remembered = [];
  const frames = [];
  await profile.route("**/*", route => {
    const req=route.request();
    if (req.method()==="POST" && /^\/api\/v1\/(research|assistant)(\/|$)/.test(new URL(req.url()).pathname)) {
      rejected.push("research");
      return route.abort();
    }
    if (route.request().url() === "https://www.youtube-nocookie.com/embed/abcdefghijk") {
      frames.push(route.request().headers());
      return route.fulfill({ contentType:"text/html", body:"<p>Fixture player</p>" });
    }
    if (route.request().url() === "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit") {
      challengeScripts++;
      return route.fulfill({ contentType: "application/javascript", body:
        `window.turnstile={render(el,options){
          if(options.sitekey==='test'&&options.action==='google')
            options.callback('${stage === "Google factor" ? "google-factor" : stage === "Google registration" ? "google-register" : "google"}');
          if(options.sitekey==='test'&&['login','register'].includes(options.action))
            options.callback(options.action==='login'?'${stage === "second factor" ? "action-factor" : "action"}':'registration');
          return 'test'},remove(){}}` });
    }
    if (req.url()===origin+"/auth/google" && req.method()==="POST")
      remembered.push(new URLSearchParams(req.postData()).getAll("remember"));
    if (route.request().url() === origin + "/auth/google" ||
        (route.request().url() === origin + "/auth/login" && ["challenge","second factor"].includes(stage)) ||
        (route.request().url() === origin + "/auth/register" && stage === "registration"))
      return route.continue({ headers: { ...route.request().headers(), "X-Network-Risk": "verify" } });
    return sameOrigin(route, rejected);
  });
  const page = await profile.newPage();
  profile.on("page", tab => tab.on("popup",()=>rejected.push("popup")));
  page.on("popup",()=>rejected.push("popup"));
  page.setDefaultTimeout(10000);
  page.on("pageerror", () => failures.push("script " + new URL(page.url()).pathname));
  page.on("response", response => {
    if (response.request().resourceType() === "script" && !response.ok()) failures.push("asset");
  });
  stage = "address without a market";
  // The page sends a catalog address that names no market on to the home market, and the gateway lets that one redirect through.
  const typed = await page.goto(origin + "/en/catalog?q=he1000se"), sentOn = await typed.request().redirectedFrom()?.response();
  assert.deepEqual([sentOn?.status(), sentOn?.url(), page.url(), typed.status()],
    [302, origin + "/en/catalog?q=he1000se", origin + "/en/catalog?q=he1000se&market=TR&shipTo=TR&currency=TRY", 200]);
  assert.equal((await page.goto(origin + "/en/catalog?market=TR")).status(), 400);
  stage = "anonymous";
  await page.goto(origin + "/account");
  stage = "site files";
  // The gateway serves a file only under a name and a type it knows, so a new kind of file in the build shows here first.
  const kinds = { js:/^(text|application)\/javascript\b/, css:/^text\/css\b/, webp:/^image\/webp$/, ttf:/^font\/ttf$/, svg:/^image\/svg\+xml$/ };
  const files = await readdir(new URL("../build/client/assets/", import.meta.url));
  assert.ok(files.length > 0);
  const served = await page.evaluate(async files => {
    const seen = [];
    for (const file of files) {
      const answer = await fetch("/assets/" + file, { cache: "no-store" });
      seen.push([file, answer.status, answer.headers.get("Content-Type") ?? ""]);
    }
    return seen;
  }, files);
  // The line that reports a failure carries the names, so it says which file is missing.
  failures.push(...served.filter(([file, status, type]) => status !== 200 || !kinds[file.split(".").at(-1)]?.test(type)).map(row => row.join(" ")));
  assert.equal(failures.length, 0);
  stage = "browser cache";
  // A tab without a route, because a route turns the cache of the browser off.
  const fresh = await browser.newContext({ serviceWorkers: "block" });
  try {
    const tab = await fresh.newPage();
    const load = async path => {
      await tab.goto(origin + path);
      return tab.evaluate(async () => {
        await document.fonts.ready;
        const mark = getComputedStyle(document.querySelector("header [class*=crest]")).backgroundImage.slice(5, -2);
        const files = performance.getEntriesByType("resource").filter(row => row.name.startsWith(location.origin + "/assets/"));
        return { mark, files: files.map(row => [row.name, row.transferSize]) };
      });
    };
    const first = await load("/en/catalog?market=DE&shipTo=FR&currency=EUR"), second = await load("/en/compare?market=DE&shipTo=FR&currency=EUR&id=" + id + "&id=airpods-pro-3");
    const known = new Set(first.files.map(([name]) => name)), again = second.files.filter(([name]) => known.has(name));
    assert.ok(first.files.every(([, size]) => size > 0), "a first visit loads every file");
    assert.ok(again.length > 5 && again.some(([name]) => name === second.mark), "the pages share their files and the logo");
    assert.deepEqual(again.filter(([, size]) => size > 0), []);
    passed("a second page loads none of its " + again.length + " known files again, " + Math.round(first.files.reduce((sum, [, size]) => sum + size, 0) / 1024) + " KiB on the first");
  } finally { await fresh.close(); }
  stage = "anonymous";
  const text = value => page.getByText(value, { exact: true }).waitFor();
  await text("Signed out");
  const button = name => page.getByRole("button", { name, exact: true });
  const fill = (name, value) => page.getByLabel(name, { exact: true }).fill(value);
  const proceed = () => button("Continue").click();
  // Signing in opens the home page. From the fixed address a member reaches the account page.
  const arrived = async path => {
    await page.waitForURL(origin + path);
    assert.equal(await page.evaluate(async () => (await fetch("/api/v1/me")).status),200);
    await page.goto(origin + "/account");
    await page.waitForURL(origin + "/en/account");
    await text("Signed in");
  };
  const openArea = area => page.goto(origin + "/en/" + area);
  const signInForm = tab => tab.locator("input[name=password]").waitFor();
  // The account page holds the sign-out button. A guest reads the session line on the fixed address.
  const signOut = async () => {
    await openArea("account");
    await button("Sign out").click();
    await signInForm(page);
    await page.goto(origin + "/account");
    await text("Signed out");
  };
  const reservations = [];
  page.on("dialog", dialog => {
    if (dialog.message().startsWith("Reserve ")) reservations.push(dialog.message());
    return dialog.accept();
  });
  const cookie = async () => (await profile.cookies()).find(row => row.name === "__Host-session");
  await button("Continue with Google").waitFor();
  const form = page.locator("form[action='/auth/google']");
  assert.equal(await form.getAttribute("method"), "post");
  assert.equal(await form.locator("input[name=web]").inputValue(), "true");
  assert.ok(await form.locator("input[name=__RequestVerificationToken]").inputValue());
  stage = "registration";
  const email = "synthetic@example.invalid";
  await page.getByRole("link",{name:"Create account",exact:true}).click();
  await page.waitForURL("**/en/register#*");
  await button("Sign up with Google").waitFor();
  assert.equal(await form.locator("[name=registerLanguage]").inputValue(),"en");
  let registrationPosts = 0;
  page.on("request",req => {
    if (req.method()==="POST" && new URL(req.url()).pathname==="/auth/register") registrationPosts++;
  });
  await page.getByLabel("I am 18 or older.", { exact: true }).check();
  await fill("Username", "newlistener");
  await fill("Email", email);
  await fill("Password", pass);
  await fill("Confirm password", pass+" ");
  await proceed();
  await page.getByRole("alert").filter({hasText:"Passwords do not match."}).waitFor();
  assert.equal(registrationPosts,0);
  assert.equal(await page.evaluate(()=>document.activeElement.name),"confirmation");
  await fill("Confirm password", pass);
  await proceed();
  await text("Complete verification and submit again.");
  await proceed();
  await page.getByLabel("Email code").waitFor();
  const code = await exchange("MAIL");
  await page.reload();
  await fill("Email code", code);
  await proceed();
  assert.equal(challengeScripts, 1);
  await page.waitForURL("**/en/login#*");
  assert.equal(await cookie(),undefined);
  stage = "challenge";
  await fill("Email or username", email);
  await fill("Password", pass);
  await proceed();
  await text("Complete verification and submit again.");
  assert.equal(await cookie(), undefined);
  await proceed();
  await arrived("/en");
  assert.equal(challengeScripts, 2);
  assert.equal((await cookie()).expires, -1);
  passed("Google form, local callback and server-requested verification");
  stage = "authenticator setup";
  await openArea("security");
  await page.getByText(/Current session/).waitFor();
  await button("Set up authenticator").click();
  const key = await page.locator("[data-enrollment]").textContent();
  await fill("Setup code", await exchange("OTP " + key));
  await button("Confirm authenticator").click();
  await button("Hide recovery codes").waitFor();
  assert.equal(await page.locator("[data-recovery]").count(), 8);
  await button("Hide recovery codes").click();
  assert.equal(await page.locator("[data-recovery]").count(), 0);
  passed("current session and authenticator enrollment with one-time recovery codes");
  await signOut();
  stage = "second factor";
  await fill("Email or username", "listener");
  await fill("Password", pass);
  await page.getByLabel("Remember me for 30 days").check();
  await proceed();
  await text("Complete verification and submit again.");
  await proceed();
  await page.getByLabel("Authenticator or recovery code").waitFor();
  assert.equal(await cookie(), undefined);
  await page.reload();
  await fill("Authenticator or recovery code", factor);
  await proceed();
  await arrived("/");
  assert.equal(challengeScripts, 3);
  const persistent = await cookie();
  const lifetime = persistent.expires - Date.now() / 1000;
  assert.ok(persistent.httpOnly && persistent.secure && Math.abs(lifetime - 30 * 86400) < 90);
  await signOut();
  passed("synthetic email, local login, second factor and 30-day session");
  const session = async cookie => {
    const [name, value] = cookie.split("=");
    await profile.addCookies([{ name, value, url: origin + "/", httpOnly: true, secure: true, sameSite: "Lax" }]);
  };
  stage = "scope mismatch";
  await session(a);
  const binding = await page.evaluate(async () => (await fetch("/api/v1/me")).headers.get("X-Session-Scope"));
  assert.equal(binding?.length, 64);
  await session(b);
  assert.equal(await page.evaluate(async tag => (await fetch("/api/v1/collection",
    { headers: { "X-Session-Scope": tag } })).status, binding), 401);
  await session(a);
  await page.reload();
  stage = "private data";
  await text("Signed in");
  await text("Free");
  await text("New membership sales are closed.");
  assert.equal(await page.evaluate(() => document.cookie.includes("__Host-session")), false);
  const denied = await page.evaluate(async () => {
    const res = await fetch("/api/v1/collection/he1000se", { method: "PUT" });
    return [res.status, res.headers.get("cache-control").includes("no-store")];
  });
  assert.deepEqual(denied, [403, true]);
  // A model enters the collection from its catalog card.
  await page.goto(origin + "/en/catalog?market=DE&shipTo=FR&currency=EUR&q=he1000se");
  const bookmark = page.locator("article").filter({ has: page.locator("a[href*='/products/he1000se']") });
  await bookmark.getByRole("button", { name: /Save to collection/ }).click();
  await bookmark.getByRole("button", { name: /Remove from collection/ }).waitFor();
  await openArea("collection");
  await page.locator("li").filter({ hasText: "he1000se" }).waitFor();
  passed("real cookie, no-store, CSRF rejection and authorized save");
  stage = "history";
  await openArea("privacy");
  await button("Save new chats").click();
  await button("Stop saving new chats").waitFor();
  await button("Stop saving new chats").click();
  await button("Save new chats").waitFor();
  for (const section of ["collection", "profile", "requests", "watches", "comments", "likes"]) {
    stage = "export " + section;
    const pending = page.waitForEvent("download");
    await button("Export " + section).click();
    const attachment = await pending;
    const parsed = JSON.parse(await readFile(await attachment.path(), "utf8"));
    assert.equal(parsed.section, section);
    assert.equal(parsed.version, 1);
    if (section === "collection") assert.equal(parsed.items.length, 1);
  }
  passed("history preference and six private attachments");
  stage = "same-plan account change";
  await openArea("collection");
  // A saved model is the row that links to its product page. The row shows its name, never its catalog code.
  const saved = code => page.locator('li a[href*="/products/' + code + '"]');
  await saved("he1000se").waitFor();
  const other = await profile.newPage();
  await other.goto(origin + "/en");
  // Target the tab that receives pointer input while both pages stay open.
  await page.bringToFront();
  async function changed(cookie, expected, absent) {
    await session(cookie);
    await other.evaluate(() => {
      const channel = new BroadcastChannel("account-change");
      channel.postMessage("refresh");
      channel.close();
    });
    await saved(expected).waitFor();
    assert.equal(await saved(absent).count(), 0);
  }
  await changed(b, "s12-pro", "he1000se");
  await changed(a, "he1000se", "s12-pro");
  await button("Remove").click();
  await page.locator("li").waitFor({ state: "detached" });
  await text("No saved models yet.");
  page.on("response", res => {
    if (/^\/api\/v1\/(member-)?comments\//.test(new URL(res.url()).pathname))
      passed("thread transport " + res.request().method() + " " + res.status());
  });
  async function productScreen(tab,name,animations="disabled") {
    if(process.env.WEB_TEST_PREVIEW!=="1") return;
    await tab.evaluate(()=>document.fonts.ready);
    const shot=await tab.screenshot({path:"product-"+name+".png",fullPage:true,animations});
    const sha256=createHash("sha256").update(shot).digest("hex");
    if(process.env.WEB_CAPTURE) await appendFile(join(process.env.WEB_CAPTURE,"detail-shots.jsonl"),
      JSON.stringify({name:"product-"+name+".png",sha256})+"\n");
    passed("product capture "+name+" "+sha256);
    return shot;
  }
  async function productFits(tab,root,controls) {
    const previous=tab.viewportSize();
    try {
      for(const width of [320,390,768,1440]) {
        await tab.setViewportSize({width,height:width<500?844:900});
        await tab.evaluate(()=>document.fonts.ready);
        const view=await root.evaluate((section,selector)=>{
          const d=document.documentElement;
          const box=section.getBoundingClientRect();
          const items=[...section.querySelectorAll(selector)].map(node=>{
            const {left,right,width,height}=node.getBoundingClientRect();
            return left>=box.left && right<=box.right && width>0 && height>0;
          });
          return {items,overflow:d.scrollWidth-d.clientWidth,inside:box.left>=0 && box.right<=innerWidth};
        },controls);
        assert.ok(view.inside && view.overflow<=0 && view.items.length>0 && view.items.every(Boolean));
      }
    } finally {await tab.setViewportSize(previous);}
  }
  stage = "member discussion";
  const discussion = origin + "/en/products/ananda-stealth?market=DE&shipTo=FR&currency=EUR";
  const announceChange = () => other.evaluate(() => {
    const channel = new BroadcastChannel("account-change");
    channel.postMessage("refresh");
    channel.close();
  });
  await page.goto(discussion);
  await button("Open video review").waitFor();
  assert.equal(frames.length, 0);
  await button("Open video review").click();
  const player = page.frameLocator('iframe[title="Review by Review desk"]');
  await player.getByText("Fixture player").waitFor();
  assert.equal(frames.length, 1);
  assert.equal(frames[0].referer, origin + "/");
  assert.equal(frames[0].cookie, undefined);
  await button("Close player").click();
  assert.equal(await page.locator('iframe[title="Review by Review desk"]').count(), 0);
  // The same player opens inside the card, under the policy that the gateway gives the catalog.
  await page.goto(origin + "/en/catalog?market=DE&shipTo=FR&currency=EUR");
  await button("More HIFIMAN Ananda Stealth").click();
  await button("Open video review").click();
  await player.getByText("Fixture player").waitFor();
  assert.equal(frames.length, 2);
  await page.goto(discussion);
  await fill("Display name", "Scope One");
  await fill("Comment", "Sound <b>stage</b>");
  await button("Post comment").click();
  stage = "first public note";
  await text("Scope One");
  await text("Sound <b>stage</b>");
  const activeComments=page.locator('section[aria-label="Product comments"]');
  await activeComments.locator("article").waitFor();
  await productFits(page,activeComments,"article,textarea,article button");
  await productScreen(page,"en-comments");
  passed("populated discussion and member form remain usable at four widths");
  await fill("Comment", "private draft");
  await session(discussionSession);
  await announceChange();
  await page.getByLabel("Display name").waitFor();
  assert.equal(await page.getByLabel("Comment", {exact:true}).inputValue(), "");
  assert.equal(await button("Delete comment").count(), 0);
  await button("Like").click();
  stage = "like on first";
  await text("Likes 1");
  const repliesLoaded = page.waitForResponse(res => {
    const target = new URL(res.url());
    return target.pathname.includes("/member-comments/") && target.searchParams.has("parent");
  });
  const original = page.locator("article[id^=comment-]").first(), answer = original.locator("article");
  await original.getByRole("button", {name:"Reply", exact:true}).click();
  const penName = original.getByLabel("Display name"), words = original.getByLabel("Reply", {exact:true});
  await penName.fill("Scope Two");
  await words.fill("A reply");
  assert.equal(await penName.inputValue(), "Scope Two");
  assert.equal(await words.inputValue(), "A reply");
  stage = "sending second reply";
  const posted = page.waitForResponse(res => res.request().method() === "POST" &&
    new URL(res.url()).pathname.includes("/comments/"));
  await button("Post reply").click();
  assert.equal((await posted).status(), 201);
  assert.equal((await repliesLoaded).status(), 200);
  stage = "second reply";
  await answer.getByText("Scope Two", {exact:true}).waitFor();
  assert.ok(await original.getByText("Sound <b>stage</b>", {exact:true}).isVisible());
  await fill("Comment", "unfinished reply");
  await answer.getByRole("button", {name:"Like", exact:true}).click();
  await answer.getByRole("button", {name:"Unlike", exact:true}).waitFor();
  assert.equal(await page.getByLabel("Comment", {exact:true}).inputValue(), "unfinished reply");
  await answer.getByRole("button", {name:"Unlike", exact:true}).click();
  stage = "reply unlike";
  await text("Likes 0");
  assert.equal(await page.getByLabel("Comment", {exact:true}).inputValue(), "unfinished reply");
  stage = "bookmark during account changes";
  const saveTab = await profile.newPage();
  saveTab.setDefaultTimeout(7500);
  await saveTab.addInitScript(() => {
    if (location.pathname !== "/en/catalog") return;
    const send = window.fetch;
    const pending = Promise.withResolvers();
    window.releaseBookmark = pending.resolve;
    window.fetch = async (path,options) => {
      const response = await send(path,options);
      if (path === "/api/v1/collection/ananda-stealth" && options?.method === "PUT") {
        window.bookmarkStatus = response.status;
        await pending.promise;
      }
      return response;
    };
  });
  await saveTab.goto(origin + "/en/catalog?market=DE&shipTo=FR&currency=EUR");
  const card = saveTab.locator("article").filter({hasText:"Ananda Stealth"});
  const saveCard = card.getByRole("button",{name:/Save to collection/});
  await saveCard.waitFor();
  await saveTab.getByRole("button",{name:"List",exact:true}).click();
  await saveCard.click();
  await saveTab.waitForFunction(() => window.bookmarkStatus !== undefined);
  assert.equal(await saveTab.evaluate(() => window.bookmarkStatus),204);
  stage = "discussion guest view";
  await other.bringToFront();
  await other.goto(origin + "/en/account");
  await other.getByRole("button", {name:"Sign out",exact:true}).click();
  await signInForm(other);
  await page.bringToFront();
  await text("Anonymous");
  await text("Sound <b>stage</b>");
  stage = "active guest discussion entry";
  const guestTest=await profile.newPage();
  guestTest.setDefaultTimeout(7000);
  guestTest.on("pageerror",()=>failures.push("guest discussion"));
  const guestLayout=[];
  try {
    for(const lang of ["tr","en"]) for(const width of [768,320]) {
      await guestTest.setViewportSize({width,height:width<500?844:940});
      await guestTest.goto(discussion.replace("/en/","/"+lang+"/"));
      const group=guestTest.locator("section[aria-label]:has(>article[id^=comment-])");
      await group.locator("article").waitFor();
      const commentBar=group.locator(":scope > a[href='/"+lang+"/login']");
      await commentBar.waitFor();
      await guestTest.evaluate(()=>document.fonts.ready);
      await commentBar.focus();
      await guestTest.keyboard.press("Tab");
      const next=await group.evaluate(node=>node.querySelector("article button")===document.activeElement);
      await guestTest.keyboard.press("Shift+Tab");
      const entry=await commentBar.evaluate(link=>{
        const article=document.querySelector("article:has(>h1)");
        const video=article.lastElementChild.querySelector("section[aria-label] button");
        const first=article.lastElementChild.firstElementChild;
        const left=node=>node.getBoundingClientRect().left;
        const summary=article.querySelector('a[href="#offers"]').parentElement;
        const box=link.getBoundingClientRect();
        const overlaps=[link.previousElementSibling ?? link.closest("details").querySelector("summary"),link.nextElementSibling].some(node=>{
          const area=node.getBoundingClientRect();
          return area.top<box.bottom && area.bottom>box.top && area.left<box.right && area.right>box.left;
        });
        return {linkHeight:box.height,linkWidth:box.width,overlaps,
          active:document.activeElement===link && link.matches(":focus-visible"),
          hit:document.elementFromPoint(box.left+box.width/2,box.top+box.height/2)===link,
          comments:link.parentNode.querySelectorAll("article").length,summary:left(summary),
          first:left(first),video:left(video.closest("details")),inside:video.getBoundingClientRect().right<=summary.getBoundingClientRect().right};
      });
      await productScreen(guestTest,lang+"-guest-comments-"+width);
      await commentBar.click();
      await guestTest.waitForURL(origin+"/"+lang+"/login");
      await guestTest.locator("input[type=password]").waitFor();
      guestLayout.push({...entry,lang,width,next,clicked:true});
      if(process.env.WEB_CAPTURE) await writeFile(join(process.env.WEB_CAPTURE,"guest-comments.json"),JSON.stringify(guestLayout));
      passed("filled guest entry "+JSON.stringify(guestLayout.at(-1)));
    }
  } finally {
    await guestTest.close();
    await page.bringToFront();
  }
  await button("Show replies (1)").click();
  stage = "guest reply";
  await text("A reply");
  assert.deepEqual(await page.locator("article[id^=comment-] > strong").allInnerTexts(), ["Anonymous", "Anonymous"]);
  assert.equal(await button("Like").count(), 0);
  assert.equal(await page.locator("textarea").count(), 0);
  assert.doesNotMatch(await page.content(), /Scope One|Scope Two|private draft|unfinished reply/);
  const [documentText, guestJson] = await page.evaluate(async () =>
    Promise.all([location.href, "/api/v1/comments/ananda-stealth"].map(async url => {
      const response = await fetch(url);
      if (!response.ok || !response.headers.get("cache-control")?.includes("no-store")) throw new Error();
      return response.text();
    })));
  assert.doesNotMatch(documentText + guestJson, /Scope One|Scope Two|private draft|unfinished reply/);
  assert.equal(JSON.parse(guestJson).items[0].text, "Sound <b>stage</b>");
  passed("member discussion, nested reply, likes and anonymous HTML and JSON");
  await card.getByRole("button",{name:/Sign in to save/}).waitFor();
  await session(a);
  await announceChange();
  await saveCard.waitFor();
  await saveTab.evaluate(() => window.releaseBookmark());
  await saveTab.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await saveCard.getAttribute("aria-pressed"),"false");
  assert.equal(await saveTab.getByRole("alert").count(),0);
  await saveCard.click();
  const removeCard = card.getByRole("button",{name:/Remove from collection/});
  await removeCard.waitFor();
  assert.equal(await removeCard.getAttribute("aria-pressed"),"true");
  await removeCard.click();
  await saveCard.waitFor();
  passed("late collection PUT after sign-out in another tab cannot affect the next account");
  await saveTab.close();
  stage = "resume member";
  await session(a);
  await page.goto(origin + "/account");
  await text("Signed in");
  stage = "session end";
  const status = await page.evaluate(async () => {
    const { csrfToken } = await (await fetch("/api/v1/me")).json();
    return (await fetch("/api/v1/logout", { method: "POST", headers: { "X-CSRF-Token": csrfToken } })).status;
  });
  assert.equal(status, 204);
  // A page that comes back into view reads the account again.
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await signInForm(page);
  assert.equal(await page.getByText("Signed in", { exact: true }).count(), 0);
  assert.equal(await page.locator("li").count(), 0);
  await page.goto(url);
  await page.locator("li").filter({ hasText: /ananda/i }).waitFor();
  stage = "visible catalog";
  async function restorePage(selector, count) {
    await started(page);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
    assert.equal(await page.locator(selector).count(), 0);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    await page.locator(selector).nth(count - 1).waitFor();
    assert.equal(await page.locator(selector).count(), count);
  }
  await restorePage("li", await page.locator("li").count());
  stage = "catalog quick view";
  assert.deepEqual(await page.locator("header nav a").allTextContents(), ["Ana sayfa","Katalog","Koleksiyon","Derin araştırma"]);
  assert.equal(await page.evaluate(async () => {
    await document.fonts.ready;
    return ["Space Grotesk", "IBM Plex Sans"].every(name =>
      Array.from(document.fonts).some(face => face.family.replaceAll('"',"") === name && face.status === "loaded"));
  }), true);
  const open = page.getByRole("button", { name: /Hızlı incele .*ananda/i });
  const plugSources = async (container, tr, card = false) => {
    await container.waitFor({state:"visible"});
    const summary = container.locator("summary").filter({hasText:tr ? "Kablolu · Bluetooth" : "Wired · Bluetooth"});
    if (card) {
      await summary.focus();
      await summary.press("Enter");
    }
    const text = await container.innerText();
    assert.ok(text.includes(tr ? "3,5 mm / 4,4 mm" : "3.5 mm / 4.4 mm"));
    assert.ok(text.includes("2 × A2DC") && text.includes("Bluetooth"));
    const reference = container.locator('a[href="https://copy.invalid/product"]');
    assert.equal(await reference.count(),1);
    assert.ok(await reference.isVisible());
    for (const site of ["desk", "cable"])
      assert.equal(await container.locator('a[href="https://' + site + '.invalid/product"]').count(), 3);
    if (card) {
      await summary.press("Space");
      assert.equal(await reference.isVisible(),false);
      assert.ok(await summary.evaluate(el => el === document.activeElement));
    }
  };
  await plugSources(page.locator("article").filter({has:open}),true,true);
  const cardLight = () => open.evaluate(button =>
    [...button.closest("li").querySelectorAll(":scope > i")].map(layer => Number(getComputedStyle(layer).visibility === "visible")));
  await open.hover();
  assert.ok((await cardLight()).join() === "1,1");
  await open.click();
  const view = page.getByRole("dialog");
  await view.locator("canvas").first().waitFor();
  await view.getByRole("heading", { name: /ananda/i }).waitFor();
  assert.deepEqual(await cardLight(), [0,0]);
  await plugSources(view,true);
  assert.match(await view.innerText(), /€515/);
  await page.keyboard.press("Escape");
  assert.equal(await view.count(), 0);
  assert.equal(await open.evaluate(button => button === document.activeElement), true);
  await open.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.ok((await cardLight()).join() === "1,1");
  await page.mouse.move(1,1);
  assert.deepEqual(await cardLight(), [0,0]);
  await open.hover();
  assert.ok((await cardLight()).join() === "1,1");
  await page.mouse.move(1,1);
  passed("card glow follows hover only outside an open quick view");
  passed("catalog navigation, typefaces, quick view, delivered total and keyboard return");
  stage = "three local gallery frames";
  const itemPath = origin + "/api/v1/products/" + id + "?*";
  const pictureSources = await page.evaluate(() => ["#781d29","#2c3f59","#396451"].map(color => {
    const layer = document.createElement("canvas");
    layer.width = 1920;
    layer.height = 1080;
    const brush = layer.getContext("2d");
    brush.fillStyle = color;
    brush.fillRect(0,0,1920,1080);
    return layer.toDataURL("image/jpeg").split(",")[1];
  }));
  const slides = pictureSources.map((value,i) => {
    const sha256 = createHash("sha256").update(Buffer.from(value,"base64")).digest("hex");
    return { kind:"original", width:1920, height:1080, original:{ width:1920, height:1080, sha256 },
      url:"/media/products/" + id + "/" + sha256 + ".jpg",
      source:"https://camera.example/frame/" + i, credit:"Frame " + (i+1), license:"https://camera.example/rights" };
  });
  assert.equal(new Set(slides.map(entry=>entry.url)).size,3);
  const album = await api.product(context, id, AbortSignal.timeout(8000));
  album.data.photo = slides[0];
  album.data.gallery = slides.slice(1);
  const payload = { headers: { "Cache-Control":"no-store" }, json:album };
  await page.route(itemPath, route => route.fulfill(payload));
  for (const [i,slide] of slides.entries())
    await page.route(origin + slide.url, route => route.fulfill({ contentType:"image/jpeg",body:Buffer.from(pictureSources[i],"base64") }));
  await open.click();
  const nextPhoto = view.getByRole("button",{ name:"Sonraki fotoğraf" });
  async function checkPhoto(i) {
    const photo = view.locator("figure img");
    await photo.waitFor();
    await photo.evaluate(image=>image.decode());
    assert.equal(await photo.getAttribute("src"),slides[i].url);
    assert.equal(await photo.evaluate(image=>image.naturalWidth),1920);
    assert.equal(await view.getByRole("link",{name:slides[i].credit}).getAttribute("href"),slides[i].source);
  }
  await checkPhoto(0);
  stage = "preserve focused photo links";
  // Observe native input after React's delegated handlers. Stop browser history
  // only after recording the uncancelled Alt shortcut.
  await page.evaluate(() => {
    window.arrowResults = [];
    window.addEventListener("keydown",function observe(event) {
      if (!["ArrowLeft","ArrowRight"].includes(event.key)) return;
      window.arrowResults.push([event.key,event.altKey,event.defaultPrevented]);
      if (event.altKey) event.preventDefault();
      if (window.arrowResults.length === 8) window.removeEventListener("keydown",observe);
    });
  });
  for (const link of [view.getByRole("link",{ name:slides[0].credit }),view.getByRole("link",{ name:"Lisans", exact:true })]) {
    await link.focus();
    await page.keyboard.press("ArrowRight");
    assert.equal(await link.evaluateAll(nodes => nodes.length === 1 && nodes[0] === document.activeElement),true);
    await page.keyboard.press("Alt+ArrowLeft");
    assert.equal(await link.evaluateAll(nodes => nodes.length === 1 && nodes[0] === document.activeElement),true);
    await checkPhoto(0);
  }
  assert.deepEqual(await page.evaluate(()=>window.arrowResults.slice(0,4)),[
    ["ArrowRight",false,false],["ArrowLeft",true,false],
    ["ArrowRight",false,false],["ArrowLeft",true,false]
  ]);
  stage = "leave modified arrows to the browser";
  await nextPhoto.focus();
  for (const modifier of ["Shift","Control","Meta","Alt"]) {
    await page.keyboard.press(modifier+"+ArrowRight");
    assert.equal(await nextPhoto.evaluate(node=>node===document.activeElement),true);
    await checkPhoto(0);
  }
  assert.deepEqual(await page.evaluate(()=>window.arrowResults.slice(4)),[
    ["ArrowRight",false,false],["ArrowRight",false,false],
    ["ArrowRight",false,false],["ArrowRight",true,false]
  ]);
  await nextPhoto.click();
  await checkPhoto(1);
  await page.keyboard.press("ArrowRight");
  await checkPhoto(2);
  assert.equal(await nextPhoto.evaluate(el=>el === document.activeElement),true);
  const previousPhoto = view.getByRole("button",{name:"Önceki fotoğraf"});
  await previousPhoto.focus();
  await page.keyboard.press("ArrowLeft");
  await checkPhoto(1);
  assert.equal(await previousPhoto.evaluate(el=>el === document.activeElement),true);
  await page.keyboard.press("ArrowRight");
  await checkPhoto(2);
  await nextPhoto.click();
  await checkPhoto(0);
  const gallery = view.getByRole("group",{name:"Ürün fotoğrafları"});
  async function swipe(dx, dy, cancelled=false) {
    await gallery.evaluate((el,[x,y,cancel]) => {
      const point = (clientX,clientY) => new Touch({identifier:1,target:el,clientX,clientY});
      el.dispatchEvent(new TouchEvent("touchstart",{bubbles:true,touches:[point(160,200)]}));
      if (cancel) el.dispatchEvent(new TouchEvent("touchcancel",{bubbles:true}));
      el.dispatchEvent(new TouchEvent("touchend",{bubbles:true,changedTouches:[point(160+x,200+y)]}));
    },[dx,dy,cancelled]);
  }
  stage = "vertical and cancelled gestures";
  await swipe(-72,148);
  await checkPhoto(0);
  await swipe(-85,8,true);
  await checkPhoto(0);
  await swipe(-85,8);
  await checkPhoto(1);
  await swipe(85,8);
  await checkPhoto(0);
  await page.keyboard.press("Escape");
  await page.unroute(itemPath);
  for (const slide of slides) await page.unroute(origin + slide.url);
  passed("three distinct fixture JPEGs, per-image source links and wraparound");
  stage = "quick view snapshot change";
  const listBefore = await api.browse({ ...context, q:"ananda" }, AbortSignal.timeout(8000));
  const filtersBefore = await api.filters(context, AbortSignal.timeout(8000));
  assert.equal(listBefore.data.length,1);
  assert.equal(listBefore.data[0].variant.id, id);
  listBefore.data[0].photo = slides[0];
  stage = "masked frame refresh";
  const preview = await browser.newContext({serviceWorkers:"block"});
  try {
    await preview.route("**/*",r => {
      if (new URL(r.request().url()).origin === origin) return r.continue();
      rejected.push(true);
      return r.abort();
    });
    const tab = await preview.newPage();
    tab.setDefaultTimeout(7500);
    await tab.clock.install();
    const sample = structuredClone(listBefore);
    const original = sample.data[0].photo;
    original.mask = {originalSha256:original.original.sha256,contours:[[110,60,1810,60,1810,1020,110,1020]]};
    const frameUrl = origin + original.url + "?purpose=frame";
    // Gate the second paint, including when Chromium reuses a decoded JPEG.
    await tab.addInitScript(url => {
      let count = 0;
      const NativeImage = window.Image;
      window.Image = class extends NativeImage {
        get src() { return super.src; }
        set src(value) {
          if (new URL(value, location.href).href === url && ++count === 2) {
            window.allowPaint = () => { super.src = value; };
          } else super.src = value;
        }
      };
    },frameUrl);
    await tab.route(origin + "/api/v1/search?*",r => r.fulfill({json:sample}));
    await tab.route(origin + "/api/v1/filters?*",r => r.fulfill({json:filtersBefore}));
    await tab.route(frameUrl,async r => {
      await r.fulfill({headers:{"Cache-Control":"no-store"},contentType:"image/jpeg",body:Buffer.from(pictureSources[0],"base64")});
    });
    await tab.goto(url);
    const article = tab.locator("article");
    const before = await measureFrame(article,"ready");
    await article.getByRole("link",{name:original.credit}).waitFor();
    const refresh = async () => {
      const answer = tab.waitForResponse(origin + "/api/v1/search?*");
      await tab.clock.fastForward(15_100);
      await answer;
    };
    // The same picture again is no news. It is not painted a second time, and its credit stays.
    await refresh();
    await tab.waitForTimeout(300);
    assert.equal(await tab.evaluate(() => typeof window.allowPaint),"undefined");
    await article.getByRole("link",{name:original.credit}).waitFor();
    original.mask.contours = [[120,70,1800,70,1800,1010,120,1010]];
    await refresh();
    await tab.waitForFunction(() => typeof window.allowPaint === "function");
    assert.equal(await article.locator("figcaption").count(),0);
    sameSize(before,await measureFrame(article,"pending"));
    await tab.evaluate(() => window.allowPaint());
    sameSize(before,await measureFrame(article,"ready"));
    assert.equal(await article.locator("canvas").evaluate(c =>
      c.getContext("2d").getImageData(c.width/2,c.height/2,1,1).data[3]),255);
    assert.equal(await article.getByRole("link",{name:original.credit}).getAttribute("href"),original.source);
    passed("a masked image is painted again only when its mask changed, and its credit follows the canvas");
  } finally {
    await preview.close();
  }
  const transitions = [];
  for (const field of ["rightsVersion","publicationVersion"]) {
    stage = "quick view " + field;
    // Clock installation applies to the whole context, including navigation timing.
    const isolated = await browser.newContext({serviceWorkers:"block"});
    await isolated.route("**/*",route => {
      if (new URL(route.request().url()).origin === origin) return route.continue();
      rejected.push(true);
      return route.abort();
    });
    const tab = await isolated.newPage();
    tab.setDefaultTimeout(7500);
    const barrier = Promise.withResolvers();
    let changed = false;
    let pending = 0;
    const updated = structuredClone(album);
    delete updated.data.photo;
    delete updated.data.gallery;
    const listAfter = structuredClone(listBefore);
    delete listAfter.data[0].photo;
    delete listAfter.data[0].fields;
    delete updated.data.fields;
    const filtersAfter = structuredClone(filtersBefore);
    for (const envelope of [updated,listAfter,filtersAfter]) envelope[field]++;
    const previous = structuredClone(album);
    previous.data.fields = [...previous.data.fields,{value:{ kind:"impedance", number:59, unit:"ohm", revision:"v1", curve:null, label:null },
      proofs:[{source:"Prior lab", url:"https://camera.example/lab", license:"Fixture",
        digest:"a".repeat(64), observedAt:album.asOf, expiresAt:album.displayUntil}]}];
    try {
      await tab.clock.install();
      await tab.route(origin + "/api/v1/search?*", r => r.fulfill({ json:changed ? listAfter : listBefore }));
      await tab.route(origin + "/api/v1/filters?*", r => r.fulfill({ json:changed ? filtersAfter : filtersBefore }));
      await tab.route(origin + slides[0].url, r => r.fulfill({ contentType:"image/jpeg",body:Buffer.from(pictureSources[0],"base64") }));
      await tab.route(itemPath, async r => {
        if (changed) { pending++; await barrier.promise; }
        await r.fulfill({ json:changed ? updated : previous });
      });
      await tab.goto(url);
      await tab.locator("article figure img").waitFor();
      await tab.getByRole("button",{name:/Hızlı incele .*ananda/i}).click();
      const dialog = tab.getByRole("dialog");
      await dialog.locator("figure img").waitFor();
      assert.match(await dialog.innerText(),/Prior lab/);
      await plugSources(dialog,true);
      assert.match(await dialog.innerText(),/€515/);
      await tab.evaluate(() => {
        const card = document.querySelector("article");
        window.transitionProof = new Promise(resolve => {
          const observer = new MutationObserver(() => {
            if (card.querySelector("figure img")) return;
            observer.disconnect();
            const modal = document.querySelector("dialog[open]");
            resolve({ listed: card.isConnected, waiting: !!modal?.querySelector("[role=status]"),
              stale: !!document.querySelector('a[href="https://desk.invalid/product"]') ||
                !!modal?.querySelector("figure,dl,a:not([href$='/login'])") || /Frame 1|Prior lab|€515/.test(modal?.textContent ?? "") });
          });
          observer.observe(card,{subtree:true,childList:true});
        });
      });
      changed = true;
      const request = tab.waitForRequest(itemPath);
      await tab.clock.fastForward(15100);
      await request;
      await tab.locator("article figure img").waitFor({state:"detached"});
      const evidence = await tab.evaluate(() => window.transitionProof);
      passed("captured " + field + " first render " + JSON.stringify(evidence));
      assert.ok(pending > 0);
      transitions.push(evidence);
      barrier.resolve();
      await dialog.getByRole("heading",{name:/ananda/i}).waitFor();
      await dialog.getByText(/Prior lab/).waitFor({state:"detached"});
      assert.equal(await dialog.locator("figure").count(),0);
      assert.match(await dialog.innerText(),/€515/);
    } finally {
      barrier.resolve();
      await isolated.close();
    }
  }
  stage = "snapshot rights/publication " + JSON.stringify(transitions);
  assert.deepEqual(transitions,["rightsVersion","publicationVersion"].map(() =>
    ({listed:true,waiting:true,stale:false})));
  passed("quick view discards earlier data on each snapshot change");
  await page.bringToFront();
  stage = "catalog viewport and optional filters";
  const viewport = page.viewportSize();
  for (const width of [320,390,768,1440]) {
    await page.setViewportSize({ width, height:800 });
    const nav = page.getByRole("navigation").getByRole("link", { name:"Katalog",exact:true });
    assert.equal(await nav.isVisible(), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    const href = new URL(await nav.getAttribute("href"), origin);
    assert.deepEqual(["market","shipTo","currency"].map(key=>href.searchParams.get(key)), ["DE","FR","EUR"]);
  }
  await page.setViewportSize(viewport);
  const facetsPath = origin + "/api/v1/filters?*";
  await page.route(facetsPath, route => route.fulfill({ status:503, json:{} }));
  await restorePage("li",1);
  await page.getByText("Filtreler alınamadı.").waitFor();
  assert.equal(await page.getByRole("button", { name:"Filtreler",exact:true }).isDisabled(), true);
  assert.equal(await open.isVisible(),true);
  await page.unroute(facetsPath);
  await restorePage("li",1);
  assert.equal(await page.getByRole("button", { name:"Filtreler",exact:true }).isEnabled(), true);
  passed("mobile catalog navigation and recovery from missing facets");
  stage = "invalid filter document";
  await page.route(facetsPath, r => r.fulfill({ json:{...filtersBefore,context:{...context,market:"TR"}} }));
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide",{persisted:true})));
  assert.equal(await open.count(),0);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true})));
  await page.locator("article, [role=alert]").first().waitFor();
  assert.equal(await open.count(),0);
  await page.getByRole("alert").waitFor();
  await page.unroute(facetsPath);
  await page.reload();
  await open.waitFor();
  assert.equal(await page.getByLabel("Sırala").locator("option:checked").innerText(),"Model A-Z");
  passed("wrong-context filters hide the catalog, transient outage leaves validated rows");
  stage = "catalog documents";
  await page.locator("li a").first().click();
  await page.getByRole("heading", { name: "Satış teklifleri" }).waitFor();
  await page.getByText(/Teslimat dahil €515/).first().waitFor();
  const outages = origin + "/api/v1/products/*/measurements?*";
  await page.route(outages, route => route.fulfill({ status: 503, json: {} }));
  await restorePage("article:has(> h1)", 1);
  await text("Ölçümler alınamadı.");
  await page.getByText(/Teslimat dahil €515/).first().waitFor();
  await page.unroute(outages);
  await page.getByRole("link", {name:"Katalog",exact:true}).click();
  const boxes = page.locator("li input[type=checkbox]");
  await boxes.nth(0).check();
  await page.reload();
  await page.locator('input[type="hidden"][name="id"]').waitFor({state:"attached"});
  assert.equal(await boxes.nth(0).isChecked(),true);
  await boxes.nth(1).check();
  await page.getByRole("link", {name:"English"}).click();
  await page.locator('input[type="hidden"][name="id"]').nth(1).waitFor({state:"attached"});
  assert.equal(await page.locator('input[type="hidden"][name="id"]').count(), 2);
  await button("Compare products").click();
  await page.locator("article:has(> h2)").nth(1).waitFor();
  assert.equal(await page.locator("article:has(> h2)").count(), 2);
  await restorePage("article:has(> h2)", 2);
  passed("list, product and comparison restored after pagehide, partial service interruption");
  passed("server product documents, delivered costs and two-product comparison");
  {
    const comparisonAddress = page.url();
    const selectedIds = new URL(comparisonAddress).searchParams.getAll("id");
    const capture = async name => {
      if (process.env.WEB_TEST_PREVIEW === "1")
        await page.screenshot({path: name + ".png", fullPage:true, animations:"disabled"});
    };
    const paid = [];
    const observe = r => {
      if (r.method() === "POST" && /^\/api\/v1\/(research|assistant)(\/|$)/.test(new URL(r.url()).pathname))
        paid.push(new URL(r.url()).pathname);
    };
    profile.on("request",observe);
    const fits = async () => {
      for (const width of [320,390,768,1440]) {
        await page.setViewportSize({width,height:940});
        await page.evaluate(() => document.fonts.ready);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), stage+" "+width);
      }
    };
    stage = "home and public search";
    if (process.env.WEB_LANDING_ENTRY==="1") {
      assert.notEqual(process.env.WEB_GATEWAY_MATRIX,"1");
      stage="landing entry";
      const {landingEntry}=await import("./landing-entry.mjs");
      await landingEntry(browser,origin);
      await page.bringToFront();
      passed("landing routes, original artwork GETs, keyboard sources, failures, search and accounts");
      stage="home and public search";
    }
    await page.goto(origin + "/tr");
    await page.waitForFunction(()=>document.querySelectorAll('[data-cylinder] [data-state="ready"]').length===24);
    const images=page.locator("[data-cylinder] figure img");
    assert.equal(await images.count(),24);
    await images.evaluateAll(items=>Promise.all(items.map(image=>image.decode())));
    assert.equal(await page.locator("#guide figure[data-art]").count(),4);
    await page.locator("section[data-running]").getByText("Temsili görsel · Yapay zekâ",{exact:true}).waitFor();
    await fits();
    await capture("home");
    const lookup = page.getByLabel("Model ara",{exact:true});
    await lookup.fill("ananda");
    await lookup.press("Enter");
    await page.waitForURL("**/tr/catalog?*");
    assert.equal(new URL(page.url()).searchParams.get("q"),"ananda");
    assert.equal(new URL(page.url()).searchParams.get("market"),"TR");
    await page.locator("li").filter({hasText:/ananda/i}).first().waitFor();
    passed("home search, decorative illustration, TR market and phone widths");
    stage = "free membership guard";
    await session(d);
    await page.goto(origin + "/tr/research");
    await page.getByRole("link",{name:"Üyeliği incele"}).waitFor();
    async function checkPreview() {
      const chat = page.locator("[data-preview]");
      await chat.waitFor();
      assert.equal(await chat.evaluate(node => node.inert), true);
      assert.equal(await chat.locator("a,form,[tabindex]").count(),0);
      assert.equal(await chat.locator("textarea,select,button").evaluateAll(items =>
        items.length >= 4 && items.every(item => item.disabled)),true);
      await chat.locator("textarea").click({force:true});
      await page.keyboard.press("Enter");
      await page.keyboard.press("Tab");
      assert.equal(await chat.evaluate(node => node.contains(document.activeElement)),false);
      assert.equal(await chat.locator("textarea").inputValue(),"");
      assert.deepEqual(paid,[]);
    }
    await checkPreview();
    await page.getByRole("link",{name:"Üyeliği incele"}).click();
    await text("Katalog, kıyas ve koleksiyon ücretsiz.");
    await text("Üyeliğim");
    await fits();
    await capture("premium");
    stage = "comparison to research";
    await session(c);
    await page.goto(comparisonAddress);
    await page.getByRole("link",{name:"Deep research preview",exact:true}).click();
    const selection = page.locator("[data-preview] [data-model]");
    const codes=async ids=>{
      await selection.nth(ids.length-1).waitFor();
      assert.deepEqual(await selection.evaluateAll(rows=>rows.map(el=>el.dataset.model)),ids);
      assert.ok((await selection.allTextContents()).every(name=>name.length && !ids.includes(name)));
    };
    await checkPreview();
    await codes(selectedIds);
    await page.locator("[data-preview]").getByText("Germany, delivered to France · EUR",{exact:true}).waitFor();
    assert.equal(new URL(page.url()).search,"");
    await fits();
    passed("free limits and exact comparison selection with delivery context");
    stage = "research selection changed in place";
    await page.evaluate(() => location.hash = "market=TR&shipTo=TR&currency=TRY&id=s12-pro");
    await page.locator('[data-model="s12-pro"]').waitFor();
    await codes(["s12-pro"]);
    await page.locator("[data-preview]").getByText(/TRY/).waitFor();
    await page.evaluate(() => location.hash += "&id=..");
    await text("Invalid selection. Select again in the catalog.");
    assert.equal(await button("Submit request").count(),0);
    stage = "member routes";
    for (const [path,label] of Object.entries({account:"Hesabım",collection:"Koleksiyon",privacy:"Verilerim",
        security:"Güvenlik",history:"Geçmiş",notifications:"Bildirimler",watches:"Fiyat takibi",assistant:"Asistan",research:"Derin araştırma"})) {
      const response = await page.goto(origin+"/tr/"+path+"#market=DE&shipTo=FR&currency=EUR"+
        (["watches","assistant","research"].includes(path) ? "&id=ananda-stealth" : ""));
      assert.equal(response.status(),200);
      assert.match(response.headers()["cache-control"],/no-store/);
      await page.getByRole("heading",{name:label,level:1,exact:true}).waitFor();
      await memberReady(page,true);
      if (path==="watches") assert.equal(await page.locator("[name=variant]").inputValue(),"ananda-stealth");
      if (["assistant","research"].includes(path)) {
        await checkPreview();
        await codes(["ananda-stealth"]);
        assert.equal(await page.locator("[data-preview] select").inputValue(),path);
        if(path==="research") {
          await fits();
          await capture("research");
        }
      }
    }
    await page.setViewportSize(viewport);
    profile.off("request",observe);
    assert.deepEqual(paid,[]);
    passed("ten member destinations and no paid POST before approval");
  }
  stage = "research library";
  await session(c);
  await openArea("history");
  await text("Research reports");
  await button("Read research").click();
  await text("Request status · Completed");
  await text("Cost status · Settled");
  stage = "completed research lifetime";
  const gaps = [];
  const evidenceProfile = await browser.newContext({serviceWorkers:"block"});
  await evidenceProfile.addInitScript(openPanels);
  await evidenceProfile.addCookies(await profile.cookies());
  try {
    let reads = 0, paid = 0;
    const tab = await evidenceProfile.newPage();
    tab.setDefaultTimeout(6000);
    const now = Date.now();
    await tab.clock.install({time:now});
    await tab.clock.pauseAt(now + 2000);
    const iso = ms => new Date(now+ms).toISOString();
    let hold;
    const pause = new Promise(resolve => hold = resolve);
    await tab.route("**/*", async route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin !== origin) { rejected.push(true); return route.abort(); }
      if (req.method() !== "GET") paid++;
      if (!/^\/api\/v1\/research\/[0-9a-f-]{36}$/.test(url.pathname)) return route.continue();
      const n = ++reads;
      assert.equal(req.method(),"GET");
      const headers = {"Cache-Control":"private, no-store",Date:new Date(now).toUTCString()};
      if (n === 2) await pause;
      if (n === 4 || n === 7) return route.fulfill({status:n===4?503:404,headers,body:""});
      const offer = {source:"Short offer", total:128, destination:{market:"DE",shipTo:"FR",currency:"EUR"},
        observedAt:iso(-6000),validUntil:iso(n === 1 ? 7000 : 160000)};
      const row = {id:url.pathname.split("/").at(-1),operation:"research",state:"Completed",sequence:5,
        events:null,cost:{state:"Settled",spentMicros:10,ceilingMicros:20},report:null};
      if (n === 1) row.report={lang:"en",gaps:[],choices:[{variantId:"s12-pro",reason:"wireless",offer}]};
      if (n === 2 || n >= 5) row.reassessment = {basis:"current-evidence",items:[{
        variantId:"s12-pro", offer:null, facts:[{kind:"weight",label:null,number:204,unit:"g",
          proofs:[{source:n === 2?"Limited lab":"Current lab",url:"https://example.org/lab",
            observedAt:iso(-70000),expiresAt:iso(n === 2?13500:160000)}]}],
        opinions:{truncated:false,groups:[]},measurements:{truncated:false,series:[]},issueGroups:[]}]};
      return route.fulfill({headers,json:row});
    });
    await tab.goto(origin+"/en/history");
    await tab.getByRole("button",{name:"Read research",exact:true}).first().click();
    const offerRow = tab.getByText(/Short offer/);
    await offerRow.waitFor();
    await tab.clock.fastForward(4900);
    assert.equal(await offerRow.count(),1);
    await tab.clock.fastForward(200);
    await offerRow.waitFor({state:"detached",timeout:900}).catch(()=>{});
    if (await offerRow.isVisible()) {
      gaps.push("expired offer");
      console.log("OBSERVED expired offer remained");
      hold();
    } else {
      await expectReads(2);
      hold();
      const limited = tab.getByText(/Limited lab/);
      await limited.waitFor();
      assert.equal(await tab.getByText("Saved report",{exact:true}).count(),0);
      assert.equal(await offerRow.count(),0);
      await tab.clock.fastForward(6600);
      await limited.waitFor({state:"detached"});
      await expectReads(3);
      await tab.getByText("No current evidence.",{exact:true}).waitFor();
      await tab.clock.fastForward(15100);
      await expectReads(4);
      await tab.getByText("Current evidence unavailable.",{exact:true}).waitFor();
      assert.equal(await tab.getByText("Cost status · Settled",{exact:true}).count(),1);
      await tab.clock.fastForward(15100);
      const restored=tab.getByText(/Current lab/);
      await restored.waitFor();
      await tab.evaluate(()=>{
        Object.defineProperty(document,"visibilityState",{configurable:true,value:"hidden"});
        Object.defineProperty(document,"hidden",{configurable:true,value:true});
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await restored.waitFor({state:"detached"});
      await tab.evaluate(()=>{
        delete document.visibilityState; delete document.hidden;
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await restored.waitFor();
      assert.equal(reads,6);
      await tab.clock.fastForward(15100);
      await expectReads(7);
      await restored.waitFor({state:"detached"});
      assert.equal(await tab.getByText("Cost status · Settled",{exact:true}).count(),0);
      assert.equal(paid,0);
      passed("completed offer, proof expiry, withdrawal, 503, visibility, regained evidence and 404 use GET only");
    }
    async function expectReads(n) {
      for (let i=0; i<100 && reads<n; i++) await new Promise(resolve => setTimeout(resolve,10));
      assert.equal(reads,n);
    }
  } finally { await evidenceProfile.close(); }
  assert.equal(await exchange("ALLOW"), "ready");
  stage = "notifications";
  const watched = "watches#market=DE&shipTo=FR&currency=EUR&id=ananda-stealth";
  await openArea(watched);
  await page.locator("input[name=maximum]").fill("515");
  await button("Save watch").click();
  await button("Remove watch").waitFor();
  assert.equal(await exchange("ALERT"), "notified");
  stage = "notification ordering";
  const inboxTab = await profile.newPage();
  inboxTab.setDefaultTimeout(8000);
  await inboxTab.addInitScript(() => {
    const original = window.fetch;
    let first = true;
    window.fetch = async (path, options) => {
      if (path !== "/api/v1/notifications" || !first) return original(path,options);
      first = false;
      const res = await original(path,options);
      const old = await res.clone().json();
      if (old.length !== 1 || old[0].read) throw new Error("Missing unread fixture");
      await new Promise(resolve => window.releaseNotifications = resolve);
      return res;
    };
  });
  await inboxTab.goto(origin+"/en/notifications");
  await inboxTab.waitForFunction(() => typeof window.releaseNotifications === "function");
  // Leaving the tab and coming back reads the list again. The held answer belongs to the first visit.
  const reopen = () => inboxTab.evaluate(() => {
    for (const state of ["hidden","visible"]) {
      Object.defineProperty(document,"visibilityState",{configurable:true,value:state});
      document.dispatchEvent(new Event("visibilitychange"));
    }
    delete document.visibilityState;
  });
  await reopen();
  const unread = inboxTab.getByRole("button",{name:"Mark read"});
  await unread.waitFor();
  const product = inboxTab.locator("a[href*='/products/ananda-stealth']");
  const destination = new URL(await product.getAttribute("href"),origin);
  assert.deepEqual(Object.fromEntries(destination.searchParams),{market:"DE",shipTo:"FR",currency:"EUR"});
  await page.bringToFront();
  await openArea("notifications");
  await button("Mark read").click();
  await button("Mark read").waitFor({ state: "detached" });
  await reopen();
  await unread.waitFor({state:"detached"});
  const badge = inboxTab.locator("nav [aria-current=page] span");
  await badge.filter({hasText:/^0$/}).waitFor();
  await inboxTab.evaluate(async () => {
    window.releaseNotifications();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  assert.equal(await badge.textContent(),"0");
  assert.equal(await unread.count(),0);
  await inboxTab.close();
  passed("an answer from before the tab was hidden cannot restore a read notification");
  await openArea(watched);
  await button("Remove watch").click();
  await button("Remove watch").waitFor({ state: "detached" });
  passed("watch creation, real alert, read acknowledgement and removal");
  stage = "research is read only";
  await openArea("history");
  await button("Read research").click();
  await text("Request status · Completed");
  assert.equal(await page.locator("[name=question],[name=operation],[name=provider]").count(),0);
  for (const name of ["Refresh research","Submit request","Retry the same request"])
    assert.equal(await button(name).count(),0);
  assert.deepEqual(reservations,[]);
  passed("no paid operation available from the history page or saved report");
  stage = "privacy deletion";
  await button("Past requests").click();
  const requestRow = page.locator("li").filter({hasText:"Research ·"}).filter({has:button("Delete request")});
  // The rows arrive after the press. One click target also proves there is one such row.
  await requestRow.getByRole("button").click();
  await requestRow.waitFor({state:"detached"});
  await openArea("security");
  await button("Sign out everywhere").click();
  // A guest finds one invitation where the member tools were.
  const invitation = page.locator("main a[href*='/login']");
  await invitation.waitFor();
  assert.equal(await cookie(), undefined);
  passed("request removal and global logout");
  stage = "erase a separate synthetic account";
  await session(d);
  await page.reload();
  await button("Delete account").click();
  await button("Delete for good").click();
  await invitation.waitFor();
  assert.equal(await cookie(), undefined);
  assert.equal(await page.evaluate(async () => (await fetch("/api/v1/me")).status),401);
  passed("account erasure invalidates the synthetic session");
  stage = "Google registration";
  await page.goto(origin+"/tr/register");
  const signup = button("Google ile hesap oluştur"), adult = page.getByLabel("18 yaşında ya da daha büyüğüm.", { exact: true });
  await adult.check();
  await signup.click();
  await page.locator('form[action="/auth/google"] input[name="captcha"]').waitFor({state:"attached"});
  // The human check came with a new page, and a new page asks for the age again.
  assert.equal(await adult.isChecked(), false);
  await adult.check();
  assert.equal(await form.locator("[name=registerLanguage]").inputValue(),"tr");
  await signup.click();
  await page.getByText("Kayıt tamamlandı. Google ile giriş yap.").waitFor();
  assert.equal(new URL(page.url()).pathname,"/tr/login");
  assert.equal(await cookie(),undefined);
  await page.goto(origin+"/account");
  assert.deepEqual(remembered,[["false"],["false"]]);
  stage = "Google redirect";
  const callbacks = [];
  page.on("response", response => {
    const url = new URL(response.url());
    if (url.origin === origin && url.pathname === "/auth/google/callback")
      callbacks.push([response.request().method(), response.status()]);
  });
  // This page stays where it is when the session arrives, so its counters survive.
  await other.goto(origin + "/en/account");
  await signInForm(other);
  assert.equal(await other.evaluate(() => document.visibilityState), "visible");
  await other.evaluate(() => {
    sessionStorage.setItem("catalog.google.remember",String(Date.now()));
    window.accountSignals = 0;
    window.changes = new BroadcastChannel("account-change");
    window.changes.onmessage = e => {
      if (e.data === "refresh") {
        window.signalVisibility = document.visibilityState;
        window.accountSignals++;
      }
    };
  });
  // Pause the first account read so a reload interrupts the redirect before confirmation.
  await page.addInitScript(() => {
    window.stayedVisible = document.visibilityState === "visible";
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") window.stayedVisible = false;
    });
    const type = performance.getEntriesByType("navigation")[0]?.type;
    // The window name outlives the return to the home page.
    if (location.hash === "#signed-in") window.name = type;
    if (location.hash !== "#signed-in" || type === "reload" ||
        sessionStorage.getItem("catalog.google.selection")) return;
    const send = window.fetch;
    window.fetch = (path, init) => {
      if (path !== "/api/v1/me") return send(path, init);
      window.checkPending = true;
      return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
    };
  });
  async function googleForm() {
    const preference=page.getByLabel("Remember me for 30 days");
    assert.equal(await preference.isChecked(),false);
    await button("Continue with Google").click();
    await page.locator('form[action="/auth/google"] input[name="captcha"]').waitFor({state:"attached"});
    assert.deepEqual(remembered.at(-1),["false"]);
    assert.equal(await preference.isChecked(),false);
    await preference.check();
    await button("Continue with Google").click();
  }
  await googleForm();
  stage = "Google confirmation interrupted";
  await page.waitForFunction(() => window.checkPending === true);
  assert.equal(new URL(page.url()).hash, "#signed-in");
  assert.equal(await other.evaluate(() => window.accountSignals), 0);
  const recheck = page.waitForResponse(r => r.url() === origin + "/api/v1/me");
  await page.reload();
  stage = "Google session reconfirmation";
  assert.equal((await recheck).status(),200);
  await page.waitForURL(origin + "/");
  assert.equal(await page.evaluate(() => window.name),"reload");
  stage = "Google session in the second visible page";
  await other.getByText("Signed in", {exact:true}).waitFor({timeout:5000});
  assert.equal(await other.evaluate(() => window.accountSignals), 1);
  for (const tab of [page,other])
    assert.equal(await tab.evaluate(()=>sessionStorage.getItem("catalog.google.remember")),null);
  assert.equal(await other.evaluate(() => window.signalVisibility), "visible");
  assert.equal(await page.evaluate(() => window.stayedVisible), true);
  passed("Google sign-in survives an interrupted check and refreshes another visible page once");
  assert.deepEqual(remembered.at(-1),["true"]);
  assert.ok(Math.abs((await cookie()).expires - Date.now()/1000 - 30*86400) < 90);
  await arrived("/");
  await openArea("security");
  await button("Set up authenticator").click();
  const googleKey = await page.locator("[data-enrollment]").textContent();
  await fill("Setup code", await exchange("OTP " + googleKey));
  await button("Confirm authenticator").click();
  await button("Hide recovery codes").waitFor();
  await signOut();
  assert.equal(await page.evaluate(()=>sessionStorage.getItem("catalog.google.remember")),null);
  stage = "Google factor";
  const resumePath = "/en/research#currency=EUR&market=DE&shipTo=FR&id=s12-pro&id=he1000se";
  let googlePaid = 0;
  page.on("request", req => {
    if(req.method()==="POST" && /^\/api\/v1\/(research|assistant)/.test(new URL(req.url()).pathname)) googlePaid++;
  });
  await page.goto(origin+resumePath);
  // The page invites with a plain link. The item of the top bar carries a label and leads to the account without the selection.
  await page.locator("a[href*='/login']:not([aria-label])").click();
  const returnStage = async step => {
    const [stored,area,selection] = await page.evaluate(() => {
      const stored = sessionStorage.getItem("catalog.google.selection");
      return [!!stored,location.pathname === "/en/research",!!stored && JSON.parse(stored).ids?.length === 2];
    });
    stage = "Google " + step + " stored=" + stored + " area=" + area + " hasPair=" + selection;
    return selection;
  };
  const keep=page.getByLabel("Remember me for 30 days");
  await keep.check();
  await button("Continue with Google").click();
  await page.locator('form[action="/auth/google"] input[name="captcha"]').waitFor({state:"attached"});
  assert.deepEqual(remembered.at(-1),["true"]);
  assert.equal(await keep.isChecked(),true);
  assert.equal(await returnStage("verification"),true);
  stage = "Google factor";
  await button("Continue with Google").click();
  await page.getByLabel("Authenticator or recovery code").waitFor();
  assert.equal(await cookie(), undefined);
  assert.equal(await returnStage("challenge"),true);
  await fill("Authenticator or recovery code", await exchange("NEW " + googleKey));
  await proceed();
  await page.waitForURL(origin+resumePath,{timeout:4000});
  await memberReady(page,false);
  await returnStage("finish");
  assert.equal(new URL(page.url()).pathname,"/en/research");
  assert.equal(new URL(page.url()).hash,new URL(origin+resumePath).hash);
  assert.equal(googlePaid,0);
  assert.deepEqual(remembered.at(-1),["true"]);
  assert.ok(Math.abs((await cookie()).expires - Date.now()/1000 - 30*86400) < 90);
  if (!gaps.length) {
    assert.equal(await page.evaluate(()=>sessionStorage.getItem("catalog.google.selection")),null);
    for (const invalid of ["https://example.org/", JSON.stringify({time:Date.now(),area:"research",lang:"en",
      market:"DE",shipTo:"FR",currency:"EUR",ids:["s12-pro"],next:"https://example.org/"}),"{"]) {
      await page.evaluate(value => sessionStorage.setItem("catalog.google.selection",value),invalid);
      await page.goto(origin+"/account#signed-in",{waitUntil:"commit"});
      await page.waitForURL(origin+"/");
      assert.equal(await page.evaluate(()=>sessionStorage.getItem("catalog.google.selection")),null);
      await page.goto(origin+resumePath);
      await memberReady(page,false);
    }
    assert.equal(googlePaid,0);
    passed("anonymous selection survives Google and factor, malformed and external returns rejected");
  }
  await signOut();
  passed("browser Google form, local identity redirect, second factor and remembered cookie");
  assert.deepEqual(callbacks, [["GET",302], ["GET",302]]);
  passed("route GET /auth/google/callback 302");
  stage = "completed expiry and Google selection";
  assert.equal(gaps.length,0);
  stage = "six eligible comparison products";
  const compareTab = await profile.newPage();
  compareTab.setDefaultTimeout(7500);
  await compareTab.setViewportSize({width:390,height:840});
  await compareTab.goto(origin + "/en/catalog?market=DE&shipTo=FR&currency=EUR");
  const byFit = name => compareTab.getByRole("link",{name,exact:true});
  await byFit("On-ear").click();
  await compareTab.waitForURL(u => u.searchParams.get("form") === "on-ear");
  assert.deepEqual(new URL(compareTab.url()).searchParams.getAll("form"),["on-ear"]);
  assert.equal(await compareTab.locator("article").count(),1);
  assert.match(await compareTab.locator("article").innerText(),/Sample Six/i);
  await byFit("Over-ear").click();
  await compareTab.waitForURL(u => u.searchParams.get("form") === "over-ear");
  assert.ok(await compareTab.locator("article").count() > 0);
  assert.equal(await compareTab.locator("article").filter({hasText:"Sample Six"}).count(),0);
  await compareTab.goto(origin + "/tr/catalog?market=DE&shipTo=FR&currency=EUR");
  await byFit("Kulak üzerine oturan").click();
  await compareTab.waitForURL(u => u.searchParams.get("form") === "on-ear");
  await compareTab.waitForLoadState("domcontentloaded");
  // The fit row marks the chosen fit and removes it with its first item, so no chip repeats it.
  const chosenFit = compareTab.locator("[aria-current=true]").filter({hasText:/^Kulak üzerine oturan$/});
  stage = "Turkish on-ear filter and removal";
  await chosenFit.waitFor({state:"visible"});
  // A card names its own fit too, so only the text outside the cards counts.
  assert.equal(await compareTab.getByText("Kulak üzerine oturan",{exact:true}).evaluateAll(nodes =>
    nodes.filter(node => !node.closest("article")).length),1);
  assert.equal(await compareTab.locator("article").count(),1);
  for (const width of [320,390,768,1440]) {
    await compareTab.setViewportSize({width,height:840});
    assert.ok(await compareTab.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.equal(await chosenFit.count(),1);
    assert.equal(await byFit("Kulak çevreleyen").getAttribute("aria-current"),null);
  }
  await byFit("Tümü").click();
  await compareTab.waitForURL(u => !u.searchParams.has("form"));
  assert.ok(await compareTab.locator("article").count() > 1);
  passed("on-ear and over-ear remain separate in the live catalog and mobile controls");
  await compareTab.setViewportSize({width:390,height:840});
  await compareTab.goto(origin + "/en/catalog?market=DE&shipTo=FR&currency=EUR");
  const checkBoxes = compareTab.locator("article input[type=checkbox]");
  await checkBoxes.nth(5).waitFor({state:"attached"});
  await compareTab.locator('article button[aria-label*="Sign in to save"]:enabled').first().waitFor();
  const selectedIds = () => compareTab.locator('form input[name="id"]').evaluateAll(list => list.map(el => el.value));
  for (let i=0; i<5; i++) {
    stage = "compare selection " + (i + 1);
    await checkBoxes.nth(i).focus();
    await compareTab.keyboard.press("Space");
    assert.equal(await checkBoxes.nth(i).isChecked(),true);
  }
  const picked = await selectedIds();
  assert.equal(new Set(picked).size,5);
  stage = "sixth replacement";
  await checkBoxes.nth(5).focus();
  await compareTab.keyboard.press("Space");
  await compareTab.getByRole("button",{name:"Five selected · Cancel"}).waitFor();
  assert.deepEqual(await selectedIds(),picked);
  assert.equal(await checkBoxes.nth(5).isChecked(),false);
  // The tray names the first chosen model, never its catalog code.
  const firstModel = (await checkBoxes.nth(0).getAttribute("aria-label")).replace("Compare ","");
  const swap = compareTab.getByRole("button",{name:/^Replace /}).first(), swapName = (await swap.innerText()).trim();
  assert.ok(firstModel && swapName.endsWith(" " + firstModel) && swapName !== "Replace " + picked[0],swapName);
  await swap.click();
  const replaced = await selectedIds();
  assert.equal(replaced.length,5);
  assert.deepEqual(replaced.slice(1),picked.slice(1));
  assert.equal(picked.includes(replaced[0]),false);
  assert.equal(await checkBoxes.nth(5).isChecked(),true);
  await compareTab.getByRole("button",{name:"Compare products"}).click();
  const columns = compareTab.locator("article:has(>h2)");
  await columns.nth(4).waitFor();
  assert.deepEqual(new URL(compareTab.url()).searchParams.getAll("id"),replaced);
  assert.equal(await columns.count(),5);
  const grid = compareTab.getByRole("region",{name:"Product comparison"});
  await grid.focus();
  assert.equal(await grid.evaluate(el => document.activeElement === el),true);
  await compareTab.keyboard.press("ArrowRight");
  await compareTab.waitForFunction(() => document.activeElement.scrollLeft > 0);
  for (const width of [320,390,768,1440]) {
    stage = "compare width " + width;
    await compareTab.setViewportSize({width,height:840});
    await columns.last().scrollIntoViewIfNeeded();
    assert.equal(await grid.evaluate(el => document.documentElement.scrollWidth <= innerWidth &&
      el.children.length === 5 && el.getBoundingClientRect().right <= innerWidth &&
      el.scrollWidth > el.clientWidth),true);
  }
  await compareTab.close();
  passed("five selections by keyboard, sixth withheld and replaced, five server columns at four widths");
  stage = "licensed catalog image";
  stage = "unused photo slot on a direct visit";
  const rights=await browser.newContext({serviceWorkers:"block",viewport:{width:1440,height:940}});
  await rights.addInitScript(openPanels);
  const upcoming=await rights.newPage();
  upcoming.setDefaultTimeout(7000);
  upcoming.on("pageerror",()=>failures.push("photo"));
  rights.on("page",tab=>{rejected.push("popup");void tab.close();});
  await rights.route("**/*",route=>{
    const req=route.request();
    if(req.method()==="GET" && new URL(req.url()).origin===origin) return route.continue();
    rejected.push("photo access");
    return route.abort();
  });
  const firstDetail=origin+"/tr/products/airpods-pro-3?market=DE&shipTo=FR&currency=EUR";
  const openDetail=upcoming.locator("article:has(>h1)");
  await upcoming.clock.install();
  const visit=await upcoming.goto(firstDetail);
  assert.equal(visit.status(),200);
  const blankSize=await measureFrame(openDetail,"empty");
  assert.ok(blankSize[0]<=160 && blankSize[2]<=96);
  await upcoming.evaluate(()=>{window.openVisit=true;});
  await productScreen(upcoming,"tr-empty");
  const hash = await exchange("PHOTO");
  const photoPath = "/media/products/airpods-pro-3/" + hash + ".jpg";
  const gate = Promise.withResolvers();
  try {
    stage="photo rights granted on open product";
    const started=upcoming.waitForRequest(origin+photoPath);
    const granted=upcoming.waitForResponse(origin+photoPath);
    await upcoming.route(origin+photoPath,async route=>{
      await gate.promise;
      await route.continue();
    },{times:1});
    await upcoming.clock.fastForward(15_100);
    await started;
    const loading=await measureFrame(openDetail,"pending");
    assert.ok(loading[0]>blankSize[0] && loading[2]>blankSize[2]);
    assert.equal(await openDetail.locator("[aria-busy=true] [data-signal]:visible").count(),1);
    assert.equal(await openDetail.locator("figcaption").count(),0);
    await productScreen(upcoming,"tr-pending");
    gate.resolve();
    const source=await granted;
    assert.equal(source.status(),200);
    const licensed=await source.body();
    assert.equal(createHash("sha256").update(licensed).digest("hex"),hash);
    const readySize=await measureFrame(openDetail,"ready");
    sameSize(loading,readySize);
    assert.equal(await openDetail.locator("[data-signal]").count(),0);
    assert.equal(await openDetail.locator("figcaption a").count(),2);
    assert.equal(await upcoming.evaluate(()=>window.openVisit),true);
    await upcoming.getByRole("link",{name:"Yorum yapmak için giriş yap"}).waitFor();
    await productScreen(upcoming,"tr-ready");
    await productFits(upcoming,openDetail,"h1,figure,figcaption,a[href='#offers']");
    stage="empty second product and fresh licensed detail";
    await upcoming.goto(discussion.replace("/en/","/tr/"));
    sameSize(blankSize,await measureFrame(openDetail,"empty"));
    assert.equal(await upcoming.evaluate(()=>window.openVisit),undefined);
    await upcoming.route(origin+photoPath,r=>r.fulfill({status:404}),{times:1});
    const noFile=upcoming.waitForResponse(origin+photoPath);
    await upcoming.goto(firstDetail);
    assert.equal((await noFile).status(),404);
    const notFound=await measureFrame(openDetail,"unavailable");
    sameSize(loading,notFound);
    if(process.env.WEB_CAPTURE) await writeFile(join(process.env.WEB_CAPTURE,"detail-states.json"),
      JSON.stringify({blankSize,loading,readySize,notFound,guestLayout}));
    // The discussion below shows a wave of its own until it has arrived.
    await upcoming.getByRole("link",{name:"Yorum yapmak için giriş yap"}).waitFor();
    assert.equal(await openDetail.locator("figure,figcaption,img,canvas").count(),0);
    await productScreen(upcoming,"tr-404");
    stage="late authorized image during an interrupted visit";
    const release=Promise.withResolvers(),finished=Promise.withResolvers();
    const startedAgain=upcoming.waitForRequest(origin+photoPath);
    try {
      await upcoming.route(origin+photoPath,async route=>{
        try {
          await release.promise;
          await route.fulfill({status:200,contentType:"image/jpeg",body:licensed});
          finished.resolve();
        } catch(error) {finished.reject(error);}
      },{times:1});
      await upcoming.clock.fastForward(15_100);
      await startedAgain;
      sameSize(loading,await measureFrame(openDetail,"pending"));
      assert.equal(await openDetail.locator("[data-signal]:visible").count(),1);
      await upcoming.evaluate(()=>window.dispatchEvent(new PageTransitionEvent("pagehide",{persisted:true})));
      assert.equal(await openDetail.count(),0);
      await upcoming.goto(discussion,{waitUntil:"domcontentloaded"});
      sameSize(blankSize,await measureFrame(openDetail,"empty"));
      release.resolve();
      await finished.promise;
      await upcoming.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
      assert.equal(await openDetail.locator("[data-signal],figure,img,figcaption,canvas").count(),0);
      assert.equal(await openDetail.locator("h1").evaluate(el=>el.innerText.toLowerCase().includes("ananda")),true);
      passed("pagehide clears pending image and a late reply cannot paint the next document");
    } finally {release.resolve();}
    passed("direct compact product, in-document grant, pending, ready, other product and refused image");
  } finally {
    gate.resolve();
    await rights.close();
    await page.bringToFront();
  }
  if (process.env.WEB_TEST_PREVIEW==="1" && process.env.WEB_GATEWAY_MATRIX!=="1") {
    stage="licensed photo paint";
    const {paintTransitions}=await import("./product-paint.mjs");
    await paintTransitions({browser,origin,photoPath,firstDetail,productScreen,measureFrame,sameSize});
    await page.bringToFront();
    passed("visible photo, three stable frames and three rejected controls");
  }
  if (process.env.WEB_GATEWAY_MATRIX==="1") {
    stage="HTTPS screen matrix";
    assert.ok(screens);
    const {gatewayScreens}=await import("./gateway-screens.mjs");
    await gatewayScreens(browser,origin,{premium:screens,free:b});
    await page.bringToFront();
    passed("HTTPS screen matrix, themes, zoom and access levels");
  }
  stage = "licensed catalog image";
  // The source server grants one real file. Keep it pending while comparing
  // its reserved space with a model that has no photograph.
  stage = "album geometry and credits";
  const plates = await profile.newPage();
  plates.setDefaultTimeout(7000);
  const hold = Promise.withResolvers();
  const waiting = plates.waitForRequest(origin + photoPath);
  await plates.route(origin + photoPath, async route => {
    await hold.promise;
    await route.continue();
  }, { times: 1 });
  const region = "market=DE&shipTo=FR&currency=EUR";
  const firstCard = plates.locator("article").filter({hasText:/AirPods Pro 3/i});
  const blankCard = plates.locator("article").filter({hasText:/Ananda/i});
  async function measureFrame(article, state) {
    const slot = article.locator("[data-artwork=" + state + "]");
    await slot.waitFor();
    return slot.evaluate(el => {
      const box = el.getBoundingClientRect();
      const mount = el.parentElement.getBoundingClientRect();
      return [box.width, box.height, mount.height];
    });
  }
  function sameSize(a,b) {
    assert.ok(a.every((value,i) => value > 0 && Math.abs(value-b[i]) <= 1),
      "Different image dimensions " + JSON.stringify([a,b]));
  }
  async function missing(article, state) {
    const size = await measureFrame(article,state);
    assert.equal(await article.locator("figcaption, img, canvas:not([aria-hidden]), [data-artwork] canvas").count(),0);
    const marker = article.getByRole("img",{ name:"No image",exact:true });
    assert.equal(await marker.locator("svg").isVisible(), true);
    return size;
  }
  try {
    await plates.goto(origin + "/en/catalog?" + region, {waitUntil:"domcontentloaded"});
    await firstCard.scrollIntoViewIfNeeded();
    await waiting;
    await firstCard.locator("img").waitFor({state:"attached"});
    assert.equal(await firstCard.locator("figcaption").count(),0);
    const pending = await measureFrame(firstCard,"pending");
    const signal=firstCard.locator("[data-artwork=pending] canvas[aria-hidden=true]");
    await signal.waitFor();
    assert.equal(await signal.count(),1);
    const loading=firstCard.locator("[data-artwork=pending]");
    assert.equal(await loading.getAttribute("aria-busy"),"true");
    assert.equal(await loading.evaluate(el=>getComputedStyle(el,"::before").content),"none");
    await firstCard.getByRole("status").filter({hasText:"Loading"}).waitFor();
    const theme=plates.getByRole("button",{name:"Dark theme"});
    for (const dark of [true,false]) {
      if (await theme.getAttribute("aria-pressed")!==String(dark)) await theme.click();
      for (const motion of ["reduce","no-preference"]) {
        await plates.emulateMedia({reducedMotion:motion});
        const steady=await signal.evaluate(async el=>{
          const tick=()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
          await tick();
          const first=el.toDataURL();
          await tick();
          return first===el.toDataURL();
        });
        assert.equal(steady,motion==="reduce");
        sameSize(pending,await measureFrame(firstCard,"pending"));
      }
    }
    sameSize(pending, await missing(blankCard,"empty"));
    hold.resolve();
    sameSize(pending,await measureFrame(firstCard,"ready"));
    assert.equal(await firstCard.locator("canvas[aria-hidden=true]").count(),0);
    passed("single pending artwork signal follows motion, theme and completion");
    const license = firstCard.getByRole("link",{name:"License",exact:true});
    await license.click({trial:true});
    assert.match(await license.getAttribute("href"), /^https:\/\/creativecommons.org\//);
    assert.match(await firstCard.locator("figcaption").innerText(),/5100 x 2778/);
    stage = "keyboard model pager";
    await firstCard.getByRole("button",{name:/^Quick view /}).click();
    const modal = plates.getByRole("dialog");
    await modal.locator("figcaption").waitFor();
    const attribution = modal.getByRole("link",{name:"License",exact:true});
    await attribution.focus();
    await plates.keyboard.press("ArrowRight");
    assert.equal(await attribution.evaluateAll(nodes=>nodes.length===1 && nodes[0]===document.activeElement),true);
    const moveModel = modal.getByRole("button",{name:"Next model"});
    await moveModel.focus();
    await plates.keyboard.press("ArrowRight");
    await modal.locator("[data-artwork=empty]").waitFor();
    assert.equal(await moveModel.evaluate(node=>node===document.activeElement),true);
    await plates.keyboard.press("ArrowLeft");
    await modal.locator("[data-artwork=ready]").waitFor();
    assert.equal(await moveModel.evaluate(node=>node===document.activeElement),true);
    await plates.keyboard.press("Escape");
    const paths = ["Grid","List","Comparison"];
    for (const layout of paths) {
      stage = "photo frame " + layout;
      if (layout === "Comparison") {
        await plates.goto(origin + "/en/compare?" + region + "&id=airpods-pro-3&id=" + id);
        const refresh = url => url.origin === origin && url.pathname === "/api/v1/comparisons";
        const release = Promise.withResolvers();
        await plates.route(refresh, async route => {
          await release.promise;
          await route.continue();
        }, {times:1});
        const pending = plates.waitForRequest(req => refresh(new URL(req.url())));
        try {
          await plates.reload();
          const request = await pending;
          assert.equal(request.method(),"POST");
          assert.deepEqual(request.postDataJSON().ids,["airpods-pro-3",id]);
          assert.deepEqual(Object.fromEntries(new URL(request.url()).searchParams),
            {market:"DE",shipTo:"FR",currency:"EUR",lang:"en"});
          const link = blankCard.locator('a[href="https://copy.invalid/product"]');
          assert.equal(await link.count(),1);
          assert.ok(await link.evaluate(el => !!el.closest("[hidden]")));
          assert.equal(await link.isVisible(),false);
        } finally {
          release.resolve();
        }
      } else {
        await plates.getByRole("button",{name:layout,exact:true}).click();
      }
      await plugSources(blankCard,false,layout !== "Comparison");
      if (layout === "Comparison") passed("comparison sources hidden until the live permission check completes");
      assert.equal(await firstCard.locator('a[href="https://desk.invalid/product"]').count(),0);
      const theme = plates.getByRole("button",{name:"Dark theme"});
      for (const night of [true,false]) {
        await theme.click();
        assert.equal(await theme.getAttribute("aria-pressed"),String(night));
        for (const width of [320,390,768,1440]) {
          await plates.setViewportSize({width,height:840});
          sameSize(await measureFrame(firstCard,"ready"),await missing(blankCard,"empty"));
          if (layout === "List") {
            stage = "list actions " + width;
            const row = await firstCard.evaluate(card => {
              const rect = element => element.getBoundingClientRect();
              const save = rect(card.querySelector(":scope > button[aria-pressed]"));
              const actions = rect(card.querySelector("input[type=checkbox]").closest("div"));
              const facts = rect(card.querySelector("[class*=_facts_]"));
              return {
                margin: Math.round(rect(card).right - save.right),
                actions: Math.round(actions.width),
                facts: Math.round(facts.width),
                overflows: card.scrollWidth > card.clientWidth + 1
              };
            });
            console.log("List controls",width,JSON.stringify(row));
            assert.ok(row.margin >= 0 && row.margin <= 24);
            assert.ok(row.actions >= 100 && row.facts >= 100 && !row.overflows);
            if (!night) {
              const compareItem = firstCard.getByRole("checkbox");
              const bookmark = firstCard.locator(":scope > button[aria-pressed]");
              await compareItem.focus();
              await plates.keyboard.press("Tab");
              assert.ok(await bookmark.evaluate(node=>node===document.activeElement));
              await plates.keyboard.press("Shift+Tab");
              assert.ok(await compareItem.evaluate(node=>node===document.activeElement));
              await plates.keyboard.press("Space");
              assert.ok(await compareItem.isChecked());
              await plates.keyboard.press("Space");
              assert.equal(await compareItem.isChecked(),false);
            }
            stage = "photo frame " + layout;
          }
          assert.equal(await firstCard.locator("img").evaluate(img =>
            getComputedStyle(img).objectFit === "contain" && img.naturalWidth === 5100),true);
          assert.ok(await plates.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        }
      }
    }
    await plates.route(origin + photoPath, r => r.fulfill({status:404}),{times:1});
    await plates.goto(origin + "/en/catalog?" + region);
    await firstCard.scrollIntoViewIfNeeded();
    sameSize(await missing(firstCard,"unavailable"),await missing(blankCard,"empty"));
    passed("unchanged image slots across loading, 404, two themes, three layouts and four widths");
  } finally {
    hold.resolve();
    await plates.close();
  }
  await page.route(origin + photoPath, route => route.fulfill({ status: 503 }), { times: 1 });
  await page.setViewportSize({width:1440,height:940});
  const busy = page.waitForResponse(origin + photoPath);
  await page.clock.install();
  const detail = await page.goto(origin + "/en/products/airpods-pro-3?market=DE&shipTo=FR&currency=EUR");
  assert.equal(detail.status(), 200);
  assert.equal((await busy).status(), 503);
  await page.locator("article:has(> h1)").waitFor();
  await page.locator("figure").waitFor({ state: "detached" });
  const single = page.locator("article:has(>h1)");
  const offlineSize = await missing(single,"unavailable");
  assert.ok(offlineSize[0]>blankSize[0] && offlineSize[2]>blankSize[2]);
  await productScreen(page,"en-503");
  const image = page.waitForResponse(origin + photoPath);
  await page.clock.fastForward(15_100);
  const jpeg = await image;
  assert.equal(jpeg.status(), 200);
  assert.equal(jpeg.headers()["content-type"], "image/jpeg");
  assert.ok(jpeg.headers().link);
  assert.equal(createHash("sha256").update(await jpeg.body()).digest("hex"), hash);
  const picture = page.locator("article img");
  assert.equal(await picture.getAttribute("src"), photoPath);
  assert.equal(await picture.evaluate(async img => {
    await img.decode();
    return img.naturalWidth === Number(img.getAttribute("width")) &&
      img.naturalHeight === Number(img.getAttribute("height")) &&
      img.width <= img.parentElement.clientWidth && img.width > 0;
  }), true);
  const displayed=await measureFrame(single,"ready");
  sameSize(offlineSize,displayed);
  assert.equal(await single.locator("figcaption a").count(),2);
  await productScreen(page,"en-ready");
  passed("licensed JPEG, dimensions, attribution and original digest");
  stage = "independent connection withdrawal";
  const proofPage = await profile.newPage();
  const productRead = item => new URL(item.url()).pathname === "/api/v1/products/airpods-pro-3";
  const productReads = pendingReads(page, productRead);
  try {
    await proofPage.goto(discussion);
    const info = proofPage.locator("article:has(> h1)");
    await plugSources(info,false);
    const live = await api.product({...context,lang:"en"},id,AbortSignal.timeout(5000));
    const field = live.data.fields.find(f => f.value.kind==="device-plug");
    const sample = {proofs:field.proofs,incompatibleWith:[],value:{kind:"isolation",
      unit:"dB",revision:field.value.revision,number:null,label:null,curve:{
        method:"sweep",methodVersion:"1",rig:"probe",calibration:"cal",software:"v1",
        fit:"flat",baseline:"reference",channel:"mean",uncertainty:null,
        points:[{hz:100,value:0},{hz:200,value:2}]}}};
    await proofPage.route(outages,route=>route.fulfill({json:{...live,data:[sample]}}));
    const chart=proofPage.getByRole("img",{name:"isolation · probe"});
    await proofPage.clock.fastForward(15_100);
    await chart.waitFor();
    // The labels at the ends of the two axes are measured with the line they belong to.
    await productFits(proofPage,chart.locator(".."),"polyline,h3,p,div[aria-hidden],span");
    await productScreen(proofPage,"en-measurements");
    passed("populated measurement chart and evidence at four widths");
    sample.value.revision = "other-hardware";
    await proofPage.clock.fastForward(15_100);
    await proofPage.getByText("Product data unavailable.",{exact:true}).waitFor();
    assert.equal(await info.count(),0);
    assert.equal(await chart.count(),0);
    await proofPage.unroute(outages);
    await proofPage.clock.fastForward(15_100);
    await plugSources(info,false);
    passed("same version measurement mismatch suppresses chart and stale product");
    const proof = info.locator('a[href="https://copy.invalid/product"]');
    await proof.focus();
    assert.ok(await proof.evaluate(el => document.activeElement === el));
    assert.equal(await exchange("WITHDRAW_CABLE"), "withdrawn");
    await proofPage.clock.fastForward(15_100);
    await info.getByText("3.5 mm / 4.4 mm", {exact:false}).waitFor({state:"detached"});
    await info.getByText("Bluetooth", {exact:false}).first().waitFor();
    assert.equal(await info.locator('a[href="https://desk.invalid/product"]').count(),2);
    assert.equal(await info.locator('a[href="https://copy.invalid/product"]').count(),0);
    assert.ok(!(await info.innerText()).includes("4.4 mm"));
    assert.ok(await info.locator("h1").evaluate(el => document.activeElement === el), "missing detail focus");
    passed("sourced connectors and independent withdrawal");
  } finally {
    await proofPage.close();
    await page.bringToFront();
  }
  stage = "photo withdrawal";
  // One clock serves every page of the profile. The steps above also moved this page, and one that met a read on its
  // way made the page drop its product. The page finishes reading here, and it reads again if it shows nothing.
  await productReads();
  if (!await single.waitFor({ timeout: 1000 }).then(() => true, () => false)) await nextRead(page, productRead, productReads);
  // The credit stands under the photo only once the photo has loaded. Its links are counted after that,
  // and a page without them says what it shows in place of the photo.
  const credit = single.locator("figcaption a");
  await credit.first().waitFor({ timeout: 5000 }).catch(() => {});
  assert.equal(await credit.count(), 2, "before the withdrawal the photo is " +
    await single.evaluate(article => article.querySelector("[data-artwork]")?.getAttribute("data-artwork") ?? "absent"));
  await single.evaluate(article=>{
    const credits=Array.from(article.querySelectorAll("figcaption a"),a=>a.href);
    const observer=new MutationObserver(()=>{
      if(!article.querySelector("[data-artwork=empty]")) return;
      window.withdrawal={
        previousLinks:credits.length,
        presentLinks:Array.from(article.querySelectorAll("a"),a=>a.href).filter(href=>credits.includes(href)).length,
        content:article.querySelectorAll("figcaption,figure,img,canvas").length
      };
      observer.disconnect();
    });
    observer.observe(article,{childList:true,subtree:true});
  });
  // Every product page has the comparison choice. The watch link and the link to the offers stand only while there are some.
  const focused=single.locator('button[aria-labelledby]');
  await focused.focus();
  assert.ok(await focused.evaluate(node=>node===document.activeElement));
  assert.equal(await exchange("WITHDRAW_PHOTO"), "withdrawn");
  await nextRead(page, productRead, productReads);
  await page.locator("figure").waitFor({ state: "detached" });
  await page.locator("article:has(> h1)").waitFor();
  const withdrawnSize=await missing(single,"empty");
  const active=await focused.evaluate(node=>node===document.activeElement);
  const mediaGone=await single.locator("figcaption,figure,img,canvas").count()===0;
  const removed=await page.evaluate(()=>window.withdrawal);
  const sample={unavailable:offlineSize,before:displayed,after:withdrawnSize,active,mediaGone,removed};
  passed("withdrawal sizes "+JSON.stringify(sample));
  if(process.env.WEB_CAPTURE) await writeFile(join(process.env.WEB_CAPTURE,"withdrawal.json"),JSON.stringify({sample,guestLayout}));
  await productScreen(page,"en-withdrawn");
  sameSize(offlineSize,withdrawnSize);
  sameSize(displayed,withdrawnSize);
  assert.ok(active && mediaGone);
  assert.deepEqual(removed,{previousLinks:2,presentLinks:0,content:0});
  passed("open product rechecked the withdrawn photo without navigation");
  await page.evaluate(()=>{window.beforeRestore=true;});
  await restorePage("article:has(> h1)", 1);
  assert.equal(await page.evaluate(()=>window.beforeRestore),true);
  sameSize(offlineSize,await missing(single,"empty"));
  assert.equal(await page.locator("figure").count(), 0);
  assert.equal((await fetch(origin + photoPath)).status, 404);
  await page.goto(origin + "/en");
  await page.goBack();
  await page.locator("article:has(> h1)").waitFor();
  assert.equal(await page.locator("figure").count(), 0);
  const preserved=await page.evaluate(()=>!!window.beforeRestore);
  const historySize=await missing(single,"empty");
  if(process.env.WEB_CAPTURE) await writeFile(join(process.env.WEB_CAPTURE,"detail-history.json"),
    JSON.stringify({preserved,historySize,blankSize,displayed}));
  if(preserved) sameSize(offlineSize,historySize);
  else sameSize(blankSize,historySize);
  passed("history restored "+(preserved?"the same document":"a new document"));
  await page.goto(firstDetail.replace("/tr/","/en/"));
  assert.equal(await page.evaluate(()=>window.beforeRestore),undefined);
  sameSize(blankSize,await missing(single,"empty"));
  await productScreen(page,"en-empty");
  const layoutFaults=guestLayout.filter(r=>r.linkHeight<44 || r.linkWidth<44 || !r.active || !r.hit ||
    !r.next || !r.clicked || r.overlaps || !r.comments || r.first!==r.summary || r.video!==r.summary || !r.inside);
  passed("filled entry fault count "+layoutFaults.length);
  assert.equal(layoutFaults.length,0);
  passed("withdrawn image absent on restore and history navigation");
  stage = "stale first document";
  const oldCursor = origin + "/tr/catalog?market=DE&shipTo=FR&currency=EUR&limit=1";
  const stale = await page.goto(oldCursor + "&after=" + encodeURIComponent(page1.nextCursor));
  assert.equal(stale.status(), 409);
  await page.waitForURL(oldCursor);
  await page.locator("li a").first().waitFor();
  assert.equal(await page.locator("li").count(), 1);
  passed("restart a stale cursor with its language, market, destination and limit");
  // A number passes the gateway in the document and in the page's own reads, and the real service answers it.
  stage = "numbered page";
  const model = () => page.locator("ul li h2").first().innerText(), opening = await model();
  await page.getByRole("link",{ name:"Sonraki", exact:true }).click();
  await page.waitForURL(url => url.searchParams.get("page") === "2" && url.searchParams.get("limit") === "1");
  await page.waitForFunction(before => { const name = document.querySelector("ul li h2")?.innerText; return name && name !== before; },opening);
  const asked = page.waitForResponse(answer => { const url = new URL(answer.url()); return url.pathname === "/api/v1/products" && url.searchParams.get("page") === "2"; });
  await page.reload();
  assert.equal((await asked).status(),200);
  await page.getByRole("link",{ name:"Önceki", exact:true }).click();
  await page.waitForFunction(before => document.querySelector("ul li h2")?.innerText === before,opening);
  assert.ok(!page.url().includes("page="));
  passed("a numbered page opens through the gateway, and the one before it leads back");
  assert.equal(reservations.length,0);
  assert.equal(failures.length, 0);
  assert.equal(rejected.length, 0);
  passed("isolated sessions");
} catch (error) {
  // Keep credential-bearing requests, assertions and provider data out of logs.
  console.error(failureLine("production.mjs", stage, error, failures));
  process.exitCode = 1;
} finally {
  input.close();
  await browser?.close();
  await site.stop();
}
