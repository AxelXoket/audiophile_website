import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { chromium } from "playwright";
import { catalog } from "../app/catalog.ts";
import { watchJob } from "../app/research.ts";

const origin = process.env.BFF_ORIGIN;
const input = createInterface({ input: process.stdin });
const { a, b, discussionSession, c, d, job, pass, factor } = JSON.parse((await once(input, "line"))[0]);
const renderer = spawn(process.execPath, ["start.mjs"], {
  stdio: ["ignore", "pipe", "pipe", "ipc"], windowsHide: true
});
const stopped = once(renderer, "exit");
let stage = "renderer startup";
let browser;
function passed(name) { console.log("PASS " + name); }
try {
  const ready = createInterface({ input: renderer.stdout });
  const line = await Promise.race([once(ready, "line"), stopped]);
  assert.equal(line[0], "Renderer listening on 127.0.0.1:" + process.env.PORT);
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
  assert.match(html, /ananda/i);
  assert.match(html, /<li>/);
  assert.match(document.headers.get("cache-control"), /no-store/);
  const csp = document.headers.get("content-security-policy");
  assert.ok(csp.split("; ").includes("style-src 'self'"));
  assert.ok(!csp.includes("unsafe-inline"));
  const nonce = csp.match(/nonce-([a-zA-Z0-9+/]{32})/)[1];
  assert.ok(html.includes('nonce="' + nonce + '"'));
  const second = await fetch(origin + "/account", { headers: { Cookie: a } });
  assert.equal(second.status, 200);
  assert.ok(!second.headers.get("content-security-policy").includes(nonce));
  const shell = await second.text();
  assert.ok(!shell.includes(a.split("=")[1]) && !/csrfToken|s12-pro|__Host-session/i.test(shell));
  assert.equal((await fetch(origin + "/en/catalog?market=DE&currency=EUR")).status, 400);
  for (const suffix of ["x", "x&id=x", "a&id=b&id=c&id=d&id=e&id=f"]) {
    const invalid = await fetch(origin + "/en/compare?market=DE&shipTo=FR&currency=EUR&id=" + suffix);
    assert.equal(invalid.status, 400);
    assert.equal(invalid.headers.get("content-type").split(";")[0], "text/html");
  }
  passed("server documents, nonce rotation and no private hydration");
  stage = "browser launch";
  browser = await chromium.launch({ executablePath: process.env.WEB_TEST_BROWSER, headless: true,
    args: ["--headless=new","--disable-gpu","--no-first-run","--disable-background-networking",
      "--disable-component-update","--disable-sync","--proxy-server=http://127.0.0.1:1",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
      "--ignore-certificate-errors-spki-list=" + process.env.BFF_PIN] });
  const profile = await browser.newContext({ serviceWorkers: "block" });
  const rejected = [];
  const failures = [];
  let challengeScripts = 0;
  const frames = [];
  await profile.route("**/*", route => {
    if (route.request().url() === "https://www.youtube-nocookie.com/embed/abcdefghijk") {
      frames.push(route.request().headers());
      return route.fulfill({ contentType:"text/html", body:"<p>Fixture player</p>" });
    }
    if (route.request().url() === "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit") {
      challengeScripts++;
      return route.fulfill({ contentType: "application/javascript", body:
        `window.turnstile={render(el,options){
          if(options.sitekey==='test'&&options.action==='google')
            options.callback('${stage === "Google factor" ? "google-factor" : "google"}');
          if(options.sitekey==='test'&&['login','register'].includes(options.action))
            options.callback(options.action==='login'?'${stage === "second factor" ? "action-factor" : "action"}':'registration');
          return 'test'},remove(){}}` });
    }
    if (route.request().url() === origin + "/auth/google" ||
        (route.request().url() === origin + "/auth/login" && ["challenge","second factor"].includes(stage)) ||
        (route.request().url() === origin + "/auth/register" && stage === "registration"))
      return route.continue({ headers: { ...route.request().headers(), "X-Network-Risk": "verify" } });
    if (new URL(route.request().url()).origin === origin) return route.continue();
    rejected.push(true);
    return route.abort();
  });
  const page = await profile.newPage();
  page.setDefaultTimeout(10000);
  page.on("pageerror", () => failures.push("script"));
  page.on("response", response => {
    if (response.request().resourceType() === "script" && !response.ok()) failures.push("asset");
  });
  stage = "anonymous";
  await page.goto(origin + "/account");
  const text = value => page.getByText(value, { exact: true }).waitFor();
  await text("signed-out");
  const button = name => page.getByRole("button", { name, exact: true });
  const fill = (name, value) => page.getByLabel(name, { exact: true }).fill(value);
  const proceed = () => button("Continue").click();
  const exchange = async request => {
    const reply = once(input, "line");
    process.stdout.write(request + "\n");
    return (await reply)[0];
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
  await button("Create account").click();
  await fill("Username", "newlistener");
  await fill("Email", email);
  await fill("Password", pass);
  await fill("Confirm password", pass);
  await proceed();
  await text("Complete verification and submit again.");
  await proceed();
  await page.getByLabel("Email code").waitFor();
  const receipt = once(input, "line");
  console.log("MAIL");
  const [code] = await receipt;
  await fill("Email code", code);
  await proceed();
  assert.equal(challengeScripts, 1);
  stage = "challenge";
  await fill("Email or username", email);
  await fill("Password", pass);
  await proceed();
  await text("Complete verification and submit again.");
  assert.equal(await cookie(), undefined);
  await proceed();
  await text("member");
  assert.equal(await page.evaluate(() => "turnstile" in window), false);
  assert.equal(challengeScripts, 1);
  assert.equal((await cookie()).expires, -1);
  passed("Google form, local callback and server-requested verification");
  stage = "authenticator setup";
  await button("List sessions").click();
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
  await button("Sign out").click();
  await text("signed-out");
  stage = "second factor";
  await fill("Email or username", "listener");
  await fill("Password", pass);
  await page.getByLabel("Remember me for 30 days").check();
  await proceed();
  await text("Complete verification and submit again.");
  await proceed();
  await page.getByLabel("Authenticator or recovery code").waitFor();
  assert.equal(await cookie(), undefined);
  await fill("Authenticator or recovery code", factor);
  await proceed();
  await text("member");
  assert.equal(challengeScripts, 2);
  assert.equal(await page.evaluate(() => "turnstile" in window), false);
  const persistent = await cookie();
  const lifetime = persistent.expires - Date.now() / 1000;
  assert.ok(persistent.httpOnly && persistent.secure && Math.abs(lifetime - 30 * 86400) < 90);
  await button("Sign out").click();
  await text("signed-out");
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
  await text("member");
  await text("Free");
  await text("Sales closed");
  assert.equal(await page.evaluate(() => document.cookie.includes("__Host-session")), false);
  const denied = await page.evaluate(async () => {
    const res = await fetch("/api/v1/collection/he1000se", { method: "PUT" });
    return [res.status, res.headers.get("cache-control").includes("no-store")];
  });
  assert.deepEqual(denied, [403, true]);
  await page.getByLabel("Variant ID").fill("he1000se");
  await button("Save to collection").click();
  await page.locator("li").filter({ hasText: "he1000se" }).waitFor();
  passed("real cookie, no-store, CSRF rejection and authorized save");
  stage = "history";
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
    await page.locator("li").filter({ hasText: expected }).waitFor();
    assert.equal(await page.getByText(absent, { exact: false }).count(), 0);
  }
  await changed(b, "s12-pro", "he1000se");
  await changed(a, "he1000se", "s12-pro");
  await button("Remove").click();
  await page.locator("li").waitFor({ state: "detached" });
  await text("member");
  page.on("response", res => {
    if (/^\/api\/v1\/(member-)?comments\//.test(new URL(res.url()).pathname))
      passed("thread transport " + res.request().method() + " " + res.status());
  });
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
  await fill("Display name", "Scope One");
  await fill("Comment", "Sound <b>stage</b>");
  await button("Post comment").click();
  stage = "first public note";
  await text("Scope One");
  await text("Sound <b>stage</b>");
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
  await button("Reply (0)").click();
  assert.equal((await repliesLoaded).status(), 200);
  await page.getByRole("heading", {name:"Replies", exact:true}).waitFor();
  await fill("Display name", "Scope Two");
  await fill("Comment", "A reply");
  assert.equal(await page.getByLabel("Display name").inputValue(), "Scope Two");
  assert.equal(await page.getByLabel("Comment", {exact:true}).inputValue(), "A reply");
  stage = "sending second reply";
  const posted = page.waitForResponse(res => res.request().method() === "POST" &&
    new URL(res.url()).pathname.includes("/comments/"));
  await button("Post reply").click();
  assert.equal((await posted).status(), 201);
  stage = "second reply";
  await text("Scope Two");
  await fill("Comment", "unfinished reply");
  await button("Like").click();
  await button("Unlike").waitFor();
  assert.equal(await page.getByLabel("Comment", {exact:true}).inputValue(), "unfinished reply");
  await button("Unlike").click();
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
  await other.goto(origin + "/account");
  await other.getByRole("button", {name:"Sign out",exact:true}).click();
  await other.getByText("signed-out", {exact:true}).waitFor();
  await page.bringToFront();
  await text("Anonymous");
  await text("Sound <b>stage</b>");
  await button("Replies (1)").click();
  stage = "guest reply";
  await text("A reply");
  await text("Anonymous");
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
  const removeCard = card.getByRole("button",{name:/Remove bookmark/});
  await removeCard.waitFor();
  assert.equal(await removeCard.getAttribute("aria-pressed"),"true");
  await removeCard.click();
  await saveCard.waitFor();
  passed("late collection PUT after sign-out in another tab cannot affect the next account");
  await saveTab.close();
  stage = "resume member";
  await session(a);
  await page.goto(origin + "/account");
  await text("member");
  stage = "session end";
  const status = await page.evaluate(async () => {
    const { csrfToken } = await (await fetch("/api/v1/me")).json();
    return (await fetch("/api/v1/logout", { method: "POST", headers: { "X-CSRF-Token": csrfToken } })).status;
  });
  assert.equal(status, 204);
  await button("Refresh").click();
  await text("signed-out");
  assert.equal(await page.locator("li").count(), 0);
  await page.goto(url);
  await page.locator("li").filter({ hasText: /ananda/i }).waitFor();
  stage = "visible catalog";
  async function restorePage(selector, count) {
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
    assert.equal(await page.locator(selector).count(), 0);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    await page.locator(selector).nth(count - 1).waitFor();
    assert.equal(await page.locator(selector).count(), count);
  }
  await restorePage("li", await page.locator("li").count());
  stage = "catalog quick view";
  assert.deepEqual(await page.locator("header nav a").allTextContents(), ["Katalog"]);
  assert.equal(await page.evaluate(async () => {
    await document.fonts.ready;
    return ["Space Grotesk", "IBM Plex Sans"].every(name =>
      Array.from(document.fonts).some(face => face.family.replaceAll('"',"") === name && face.status === "loaded"));
  }), true);
  const open = page.getByRole("button", { name: /Hızlı incele .*ananda/i });
  await open.click();
  const view = page.getByRole("dialog");
  await view.locator("canvas").first().waitFor();
  await view.getByRole("heading", { name: /ananda/i }).waitFor();
  assert.match(await view.innerText(), /515 EUR/);
  await page.keyboard.press("Escape");
  assert.equal(await view.count(), 0);
  assert.equal(await open.evaluate(button => button === document.activeElement), true);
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
    const refresh = tab.waitForResponse(origin + "/api/v1/search?*");
    await tab.clock.fastForward(15_100);
    await refresh;
    await tab.waitForFunction(() => typeof window.allowPaint === "function");
    assert.equal(await article.locator("figcaption").count(),0);
    sameSize(before,await measureFrame(article,"pending"));
    await tab.evaluate(() => window.allowPaint());
    sameSize(before,await measureFrame(article,"ready"));
    assert.equal(await article.locator("canvas").evaluate(c =>
      c.getContext("2d").getImageData(c.width/2,c.height/2,1,1).data[3]),255);
    assert.equal(await article.getByRole("link",{name:original.credit}).getAttribute("href"),original.source);
    passed("masked image credit follows the current canvas after a repeated snapshot");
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
    const filtersAfter = structuredClone(filtersBefore);
    for (const envelope of [updated,listAfter,filtersAfter]) envelope[field]++;
    const previous = structuredClone(album);
    previous.data.fields = [{value:{ kind:"impedance", number:59, unit:"ohm" },
      proofs:[{source:"Prior lab", url:"https://camera.example/lab", license:"Fixture",
        digest:"a".repeat(64), expiresAt:album.displayUntil}]}];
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
      assert.match(await dialog.innerText(),/515 EUR/);
      await tab.evaluate(() => {
        const card = document.querySelector("article");
        window.transitionProof = new Promise(resolve => {
          const observer = new MutationObserver(() => {
            if (card.querySelector("figure img")) return;
            observer.disconnect();
            const modal = document.querySelector("dialog[open]");
            resolve({ listed: card.isConnected, waiting: !!modal?.querySelector("[role=status]"),
              stale: !!modal?.querySelector("figure,dl,a") || /Frame 1|Prior lab|515 EUR/.test(modal?.textContent ?? "") });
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
      assert.match(await dialog.innerText(),/515 EUR/);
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
  await page.getByText(/Teslimat dahil 515 EUR/).first().waitFor();
  const outages = origin + "/api/v1/products/*/measurements?*";
  await page.route(outages, route => route.fulfill({ status: 503, json: {} }));
  await restorePage("article:has(> h1)", 1);
  await text("Ölçümler alınamadı.");
  await page.getByText(/Teslimat dahil 515 EUR/).first().waitFor();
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
  await page.locator("article:has(> h1)").nth(1).waitFor();
  assert.equal(await page.locator("article:has(> h1)").count(), 2);
  await restorePage("article:has(> h1)", 2);
  passed("list, product and comparison restored after pagehide, partial service interruption");
  passed("server product documents, delivered costs and two-product comparison");
  stage = "research library";
  // Lose only the first response, after the server committed the reservation.
  await page.addInitScript(() => {
    const send = window.fetch;
    window.requestProof = { count: 0, same: false, statuses: [] };
    let key;
    window.fetch = async (path, init) => {
      if (path !== "/api/v1/research" || init?.method !== "POST") return send(path, init);
      const res = await send(path, init);
      const proof = window.requestProof;
      proof.statuses.push(res.status);
      const next = new Headers(init.headers).get("Idempotency-Key");
      if (++proof.count === 1) {
        key = next;
        await res.arrayBuffer();
        throw new TypeError("Lost local receipt");
      }
      proof.same = !!key && key === next;
      window.fetch = send;
      return res;
    };
  });
  await session(c);
  await page.goto(origin + "/account");
  await text("Premium");
  await button("Research library").click();
  await button("Read research").click();
  await text("Request status Completed");
  await text("Cost status Settled");
  assert.equal(await exchange("ALLOW"), "ready");
  stage = "notifications";
  await fill("Watched variant", "ananda-stealth");
  await fill("Market", "DE");
  await fill("Delivery country", "FR");
  await fill("Currency", "EUR");
  await fill("Maximum delivered price", "515");
  await button("Save watch").click();
  await button("Remove watch").waitFor();
  assert.equal(await exchange("ALERT"), "notified");
  await button("List watches and notifications").click();
  await button("Mark read").click();
  await button("Mark read").waitFor({ state: "detached" });
  await button("Remove watch").click();
  await button("Remove watch").waitFor({ state: "detached" });
  passed("watch creation, real alert, read acknowledgement and removal");
  stage = "refresh and cancel";
  await button("Refresh research").click();
  await button("Cancel request").click();
  await text("Request status Cancelled");
  stage = "assistant";
  await button("Research library").click();
  await fill("Question", "Compare bass and comfort.");
  await fill("Variant IDs", "s12-pro");
  await button("Submit request").click();
  await button("Cancel request").click();
  await text("Request status Cancelled");
  passed("explicit research renewal and assistant cancellation");
  stage = "manual replay after lost receipt";
  await button("Research library").click();
  await page.getByLabel("Request type").selectOption("research");
  await fill("Question", "Compare comfort for listening at home.");
  await fill("Variant IDs", "s12-pro he1000se");
  await text("Delivery and listening preferences");
  await page.getByText("Delivery and listening preferences").click();
  await fill("Research market", "DE");
  await fill("Research delivery country", "FR");
  await fill("Research currency", "EUR");
  await fill("Delivered budget","900");
  await page.getByLabel("weight priority").selectOption("prefer");
  await fill("Maximum grams", "400");
  await button("Submit request").click();
  await button("Retry the same request").waitFor();
  stage = "uncertain request during visibility reset";
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable:true, value:"hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await text("loading");
  assert.equal(await button("Retry the same request").count(), 0);
  await page.evaluate(() => {
    delete document.visibilityState;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await text("member");
  await button("Retry the same request").waitFor();
  assert.equal(await page.evaluate(() => window.requestProof.count), 1);
  await button("Research library").click();
  await button("Submit request").waitFor();
  assert.equal(await button("Submit request").isEnabled(), false);
  assert.equal(await button("Refresh").isEnabled(), false);
  assert.equal(await button("Save to collection").isEnabled(), false);
  await button("Retry the same request").click();
  await button("Cancel request").click();
  await text("Request status Cancelled");
  assert.deepEqual(await page.evaluate(() => window.requestProof), { count:2, same:true, statuses:[202,200] });
  passed("lost receipt, simulated visibility reset and manual replay with one key");
  stage = "named research provider";
  assert.equal(await exchange("PRESELECT"), "ready");
  await button("Research library").click();
  await page.getByLabel("Request type").selectOption("assistant");
  assert.equal(await page.getByLabel("Research provider").count(), 0);
  await page.getByLabel("Request type").selectOption("research");
  const route = page.getByLabel("Research provider");
  assert.deepEqual(await route.locator("option").allTextContents(),
    ["Default", "Claude", "DeepSeek", "Gemini", "OpenAI", "OpenRouter"]);
  await route.selectOption("gemini");
  await fill("Question", "Compare comfort");
  await fill("Variant IDs", "s12-pro");
  await button("Submit request").click();
  await text("Request status Queued");
  assert.equal(await exchange("SELECTED"), "selected");
  await button("Cancel request").click();
  await text("Request status Cancelled");
  assert.deepEqual(reservations.slice(-3), [
    "Reserve 20 USD millionths for local processing?",
    "Reserve 100 USD millionths for local processing?",
    "Reserve 100 USD millionths for Gemini?"
  ]);
  passed("confirmed the assistant and research ceilings with their effective providers");
  passed("five research providers, selected Gemini reservation, no dispatch, cancelled");
  stage = "privacy deletion";
  await button("Request history").click();
  await page.getByText(/assistant /).filter({ has: button("Delete request") }).getByRole("button").click();
  await page.locator("p").filter({hasText: "assistant "}).filter({has:button("Delete request")}).waitFor({state:"detached"});
  await button("Sign out everywhere").click();
  await text("signed-out");
  assert.equal(await cookie(), undefined);
  passed("request removal and global logout");
  stage = "erase a separate synthetic account";
  await session(d);
  await page.reload();
  await text("member");
  await button("Delete account").click();
  await text("signed-out");
  assert.equal(await cookie(), undefined);
  assert.equal(await page.evaluate(async () => (await fetch("/api/v1/me")).status),401);
  passed("account erasure invalidates the synthetic session");
  stage = "Google redirect";
  const callbacks = [];
  page.on("response", response => {
    const url = new URL(response.url());
    if (url.origin === origin && url.pathname === "/auth/google/callback")
      callbacks.push([response.request().method(), response.status()]);
  });
  await other.goto(origin + "/account");
  await other.getByText("signed-out", {exact:true}).waitFor();
  assert.equal(await other.evaluate(() => document.visibilityState), "visible");
  await other.evaluate(() => {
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
    if (location.hash !== "#signed-in" || performance.getEntriesByType("navigation")[0]?.type === "reload") return;
    const send = window.fetch;
    window.fetch = (path, init) => {
      if (path !== "/api/v1/me") return send(path, init);
      window.checkPending = true;
      return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
    };
  });
  async function googleForm() {
    await button("Continue with Google").click();
    await page.locator('form[action="/auth/google"] input[name="captcha"]').waitFor({state:"attached"});
    await page.getByLabel("Remember me for 30 days").check();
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
  assert.equal(await page.evaluate(() => performance.getEntriesByType("navigation")[0]?.type),"reload");
  await text("member");
  stage = "Google session in the second visible page";
  await other.getByText("member", {exact:true}).waitFor({timeout:5000});
  assert.equal(new URL(page.url()).hash, "");
  assert.equal(await other.evaluate(() => window.accountSignals), 1);
  assert.equal(await other.evaluate(() => window.signalVisibility), "visible");
  assert.equal(await page.evaluate(() => window.stayedVisible), true);
  passed("Google sign-in survives an interrupted check and refreshes another visible page once");
  assert.equal(await page.evaluate(() => "turnstile" in window), false);
  assert.ok((await cookie()).expires > 0);
  await button("Set up authenticator").click();
  const googleKey = await page.locator("[data-enrollment]").textContent();
  await fill("Setup code", await exchange("OTP " + googleKey));
  await button("Confirm authenticator").click();
  await button("Hide recovery codes").waitFor();
  await button("Sign out").click();
  await text("signed-out");
  stage = "Google factor";
  await googleForm();
  await page.getByLabel("Authenticator or recovery code").waitFor();
  assert.equal(await cookie(), undefined);
  await fill("Authenticator or recovery code", await exchange("NEW " + googleKey));
  await proceed();
  await text("member");
  assert.ok((await cookie()).expires > 0);
  assert.equal(await page.evaluate(() => "turnstile" in window), false);
  await button("Sign out").click();
  await text("signed-out");
  passed("browser Google form, local identity redirect, second factor and remembered cookie");
  assert.deepEqual(callbacks, [["GET",302], ["GET",302]]);
  passed("route GET /auth/google/callback 302");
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
  const clearFit = byFit("Filtreyi kaldır Kulak üzerine oturan");
  stage = "Turkish on-ear filter and removal";
  await clearFit.waitFor({state:"visible"});
  assert.equal(await clearFit.count(),1);
  assert.equal(await compareTab.locator("article").count(),1);
  for (const width of [320,390,768,1440]) {
    await compareTab.setViewportSize({width,height:840});
    assert.ok(await compareTab.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.equal(await byFit("Kulak üzerine oturan").getAttribute("aria-current"),"true");
    assert.equal(await byFit("Kulak çevreleyen").getAttribute("aria-current"),null);
  }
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
  await compareTab.getByRole("button",{name:"Replace " + picked[0],exact:true}).click();
  const replaced = await selectedIds();
  assert.equal(replaced.length,5);
  assert.deepEqual(replaced.slice(1),picked.slice(1));
  assert.equal(picked.includes(replaced[0]),false);
  assert.equal(await checkBoxes.nth(5).isChecked(),true);
  await compareTab.getByRole("button",{name:"Compare products"}).click();
  const columns = compareTab.locator("article:has(>h1)");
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
  const hash = await exchange("PHOTO");
  const photoPath = "/media/products/airpods-pro-3/" + hash + ".jpg";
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
    assert.equal(await article.locator("figcaption, img, canvas").count(),0);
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
    sameSize(pending, await missing(blankCard,"empty"));
    hold.resolve();
    sameSize(pending,await measureFrame(firstCard,"ready"));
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
      } else {
        await plates.getByRole("button",{name:layout,exact:true}).click();
      }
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
              const facts = rect(card.querySelector(":scope > div > small").parentElement);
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
  const busy = page.waitForResponse(origin + photoPath);
  await page.clock.install();
  const detail = await page.goto(origin + "/en/products/airpods-pro-3?market=DE&shipTo=FR&currency=EUR");
  assert.equal(detail.status(), 200);
  assert.equal((await busy).status(), 503);
  await page.locator("article:has(> h1)").waitFor();
  await page.locator("figure").waitFor({ state: "detached" });
  const single = page.locator("article:has(>h1)");
  const offlineSize = await missing(single,"unavailable");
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
  sameSize(offlineSize,await measureFrame(single,"ready"));
  assert.equal(await single.locator("figcaption a").count(),2);
  passed("licensed JPEG, dimensions, attribution and original digest");
  stage = "photo withdrawal";
  assert.equal(await exchange("WITHDRAW_PHOTO"), "withdrawn");
  await page.clock.fastForward(15_100);
  await page.locator("figure").waitFor({ state: "detached" });
  await page.locator("article:has(> h1)").waitFor();
  sameSize(offlineSize,await missing(single,"empty"));
  passed("open product rechecked the withdrawn photo without navigation");
  await restorePage("article:has(> h1)", 1);
  assert.equal(await page.locator("figure").count(), 0);
  assert.equal((await fetch(origin + photoPath)).status, 404);
  await page.goto(origin + "/en");
  await page.goBack();
  await page.locator("article:has(> h1)").waitFor();
  assert.equal(await page.locator("figure").count(), 0);
  passed("withdrawn image absent on restore and history navigation");
  stage = "stale first document";
  const oldCursor = origin + "/tr/catalog?market=DE&shipTo=FR&currency=EUR&limit=1";
  const stale = await page.goto(oldCursor + "&after=" + encodeURIComponent(page1.nextCursor));
  assert.equal(stale.status(), 409);
  await page.waitForURL(oldCursor);
  await page.locator("li a").first().waitFor();
  assert.equal(await page.locator("li").count(), 1);
  passed("restart a stale cursor with its language, market, destination and limit");
  assert.equal(failures.length, 0);
  assert.equal(rejected.length, 0);
  passed("isolated sessions");
} catch (error) {
  // Keep credential-bearing requests, assertions and provider data out of logs.
  const frame = error.stack?.match(/production\.mjs:(\d+):/);
  console.error("stage=" + stage + " type=" + error.name + " line=" + frame?.[1] +
    " cause=" + (error.cause?.code ?? "none") + (Number.isInteger(error.actual) ? " actual=" + error.actual : ""));
  process.exitCode = 1;
} finally {
  input.close();
  await browser?.close();
  if (renderer.connected) renderer.disconnect();
  await stopped;
}
