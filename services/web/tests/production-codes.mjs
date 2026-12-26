// The two mailed codes against the account service over HTTPS: a password reset, and a new registration code.
import assert from "node:assert/strict";
import { exchange, failureLine, hostLine, input, launch, origin, passed, sameOrigin, startRenderer } from "./production-site.mjs";

const site = startRenderer();
let stage = "first line";
let browser;
const failures = [];
const rejected = [];
try {
  // Parsed in here: a line that does not parse is printed with what it holds when nothing catches it.
  const { listener, pass, next, second } = JSON.parse(await hostLine());
  stage = "renderer startup";
  await site.ready();
  stage = "browser launch";
  browser = await launch();
  /** A guest's page in a browser profile of its own. It reaches the origin alone. */
  const guest = async () => {
    const profile = await browser.newContext({ serviceWorkers: "block" });
    await profile.route("**/*", route => sameOrigin(route, rejected));
    // The page's own policy stops a request to another site before the route above sees it. That counts too.
    await profile.exposeFunction("refusedByPolicy", () => { rejected.push("policy"); });
    await profile.addInitScript(() => document.addEventListener("securitypolicyviolation", event => {
      // Only an address on another site counts. An inline rule names no address.
      if (URL.canParse(event.blockedURI) && new URL(event.blockedURI).origin !== location.origin) window.refusedByPolicy();
    }));
    const page = await profile.newPage();
    page.setDefaultTimeout(10000);
    page.on("popup", () => rejected.push("popup"));
    page.on("pageerror", () => failures.push("script " + new URL(page.url()).pathname));
    return page;
  };
  const fill = (page, name, value) => page.getByLabel(name, { exact: true }).fill(value);
  const text = (page, value) => page.getByText(value, { exact: true }).waitFor();
  /** Presses the named button and returns the status that `path` answers with. */
  const send = async (page, path, name) => {
    const [answer] = await Promise.all([
      page.waitForResponse(res => res.request().method() === "POST" && new URL(res.url()).pathname === path),
      page.getByRole("button", { name, exact: true }).click()
    ]);
    return answer.status();
  };
  const arrived = (page, path) => page.waitForURL(url => url.pathname === path);
  const account = page => page.evaluate(async () => (await fetch("/api/v1/me")).status);
  const session = async page => (await page.context().cookies()).some(row => row.name === "__Host-session");
  /** Signs in from the form on the page and returns the status of the answer. */
  const enter = async (page, labels, name, password) => {
    await fill(page, labels[0], name);
    await fill(page, labels[1], password);
    return send(page, "/auth/login", labels[2]);
  };

  stage = "reset address";
  let page = await guest();
  await page.goto(origin + "/tr/login");
  await page.getByRole("link", { name: "Parolamı unuttum", exact: true }).click();
  await page.getByRole("heading", { name: "Parolanı sıfırla", exact: true }).waitFor();
  await fill(page, "E-posta", listener);
  assert.equal(await send(page, "/auth/password/forgot", "Devam et"), 202);
  await page.getByRole("heading", { name: "Yeni parola belirle", exact: true }).waitFor();
  stage = "reset code";
  await fill(page, "E-posta kodu", await exchange("MAIL"));
  await fill(page, "Yeni parola", next);
  await fill(page, "Yeni parolayı doğrula", next);
  assert.equal(await send(page, "/auth/password/reset", "Devam et"), 204);
  await text(page, "Parolan değişti. Giriş yap.");
  // A reset signs nobody in.
  assert.equal(await session(page), false);
  assert.equal(await account(page), 401);
  const turkish = ["E-posta veya kullanıcı adı", "Parola", "Devam et"];
  stage = "old password";
  assert.equal(await enter(page, turkish, listener, pass), 401);
  await text(page, "Parola yanlış.");
  assert.equal(await session(page), false);
  stage = "new password";
  assert.equal(await enter(page, turkish, listener, next), 204);
  await arrived(page, "/tr");
  assert.equal(await session(page), true);
  assert.equal(await account(page), 200);
  await page.context().close();
  passed("a reset password signs in over HTTPS and the old one does not");

  stage = "registration";
  page = await guest();
  // The page counts the minute to a new code on this clock.
  await page.clock.install();
  await page.goto(origin + "/en/register");
  await page.getByLabel("I am 18 or older.", { exact: true }).check();
  await fill(page, "Username", "second");
  await fill(page, "Email", second);
  await fill(page, "Password", pass);
  await fill(page, "Confirm password", pass);
  assert.equal(await send(page, "/auth/register", "Continue"), 202);
  await page.getByLabel("Email code", { exact: true }).waitFor();
  const first = await exchange("MAIL");
  assert.equal(await page.getByRole("button", { name: "Send a new code", exact: true }).isDisabled(), true);
  stage = "new code";
  // A minute passes for both: the service spaces its messages by it, and the page opens the button after it.
  assert.equal(await exchange("MINUTE"), "later");
  await page.clock.fastForward(61_000);
  assert.equal(await send(page, "/auth/register/resend", "Send a new code"), 202);
  await text(page, "A new code was sent.");
  const fresh = await exchange("MAIL");
  assert.notEqual(fresh, first);
  stage = "first code";
  await fill(page, "Email code", first);
  assert.equal(await send(page, "/auth/verify-email", "Continue"), 401);
  await text(page, "The code is wrong or expired. Ask for a new code.");
  stage = "fresh code";
  await fill(page, "Email code", fresh);
  assert.equal(await send(page, "/auth/verify-email", "Continue"), 204);
  await arrived(page, "/en/login");
  await text(page, "Email confirmed. Sign in.");
  assert.equal(await session(page), false);
  stage = "registered sign-in";
  assert.equal(await enter(page, ["Email or username", "Password", "Continue"], second, pass), 204);
  await arrived(page, "/en");
  assert.equal(await session(page), true);
  assert.equal(await account(page), 200);
  await page.context().close();
  passed("a new registration code replaces the first over HTTPS");

  stage = "origin";
  assert.equal(failures.length, 0);
  assert.equal(rejected.length, 0);
  passed("both code flows stayed on the origin");
} catch (error) {
  console.error(failureLine("production-codes.mjs", stage, error, failures));
  process.exitCode = 1;
} finally {
  input.close();
  await browser?.close();
  await site.stop();
}
