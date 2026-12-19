import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { chromium } from "playwright";
import { catalog } from "../app/catalog.ts";
import { watchJob } from "../app/research.ts";

const origin = process.env.BFF_ORIGIN;
const input = createInterface({ input: process.stdin });
const { a, b, c, job, pass, factor } = JSON.parse((await once(input, "line"))[0]);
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
  assert.equal((await api.prices(context, id, true, signal)).data.length, 2);
  for (const shipTo of ["FR", "TR", "FR"]) {
    const [offer] = (await api.prices({ ...context, shipTo }, id, false, signal)).data;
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
  const nonce = csp.match(/nonce-([a-zA-Z0-9+/]{32})/)[1];
  assert.ok(html.includes('nonce="' + nonce + '"'));
  const second = await fetch(origin + "/account", { headers: { Cookie: a } });
  assert.equal(second.status, 200);
  assert.ok(!second.headers.get("content-security-policy").includes(nonce));
  const shell = await second.text();
  assert.ok(!shell.includes(a.split("=")[1]) && !/csrfToken|s12-pro|__Host-session/i.test(shell));
  assert.equal((await fetch(origin + "/en/catalog?market=DE&currency=EUR")).status, 400);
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
  await profile.route("**/*", route => {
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
  const cookie = async () => (await profile.cookies()).find(row => row.name === "__Host-session");
  stage = "registration";
  const email = "synthetic@example.invalid";
  await button("Create account").click();
  await fill("Username", "newlistener");
  await fill("Email", email);
  await fill("Password", pass);
  await fill("Confirm password", pass);
  await proceed();
  await page.getByLabel("Email code").waitFor();
  const receipt = once(input, "line");
  console.log("MAIL");
  const [code] = await receipt;
  await fill("Email code", code);
  await proceed();
  await fill("Email or username", email);
  await fill("Password", pass);
  await proceed();
  await text("member");
  assert.equal((await cookie()).expires, -1);
  await button("Sign out").click();
  await text("signed-out");
  stage = "second factor";
  await fill("Email or username", "listener");
  await fill("Password", pass);
  await page.getByLabel("Remember me for 30 days").check();
  await proceed();
  await page.getByLabel("Authenticator or recovery code").waitFor();
  assert.equal(await cookie(), undefined);
  await fill("Authenticator or recovery code", factor);
  await proceed();
  await text("member");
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
  for (const section of ["collection", "profile", "requests", "watches"]) {
    stage = "export " + section;
    const pending = page.waitForEvent("download");
    await button("Export " + section).click();
    const attachment = await pending;
    const parsed = JSON.parse(await readFile(await attachment.path(), "utf8"));
    assert.equal(parsed.section, section);
    assert.equal(parsed.version, 1);
    if (section === "collection") assert.equal(parsed.items.length, 1);
  }
  passed("history preference and four private attachments");
  stage = "same-plan account change";
  const other = await profile.newPage();
  await other.goto(origin + "/en");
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
