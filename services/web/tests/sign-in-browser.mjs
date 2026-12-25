import assert from "node:assert/strict";
import { address, openSite, parallel, settled } from "./local-site.mjs";

// Exercise the sign-in and registration pages in a real browser: what they say when a step expires, fails or ends.
const started = performance.now(), site = await openSite();
const quiet = {"Cache-Control":"private, no-store"};
const checks = [];
const check = (name,run) => checks.push({name,run});
const words = {
  tr:{ask:"Doğrulamayı tamamlayıp yeniden dene.",expired:"Doğrulamanın süresi doldu. Yeniden doğrula.",failed:"Doğrulama açılamadı.",again:"Tekrar dene"},
  en:{ask:"Complete verification and submit again.",expired:"Verification expired. Verify again.",failed:"Verification unavailable.",again:"Try again"}
};
// The stand-in keeps every widget it draws, so a check can let one expire or fail.
const widget = "window.widgets=[];window.turnstile={render(node,options){widgets.push({options,removed:false});" +
  "options.callback('answer '+widgets.length);return String(widgets.length-1)},remove(id){widgets[id].removed=true}}";
const forms = {
  login:{identifier:"listener",password:"synthetic password"},
  register:{username:"listener",email:"listener@example.invalid",password:"synthetic password 1",confirmation:"synthetic password 1"}
};
// The first submit meets the human check. Every later one is accepted.
const open = async (lang,mode,script) => {
  const seen = {bodies:[],documents:0,scripts:0};
  const ctx = await site.context("guest",{viewport:{width:1280,height:800},hasTouch:false},(request,url) => {
    if (request.isNavigationRequest() && url.pathname === "/"+lang+"/"+mode) seen.documents++;
    if (url.pathname !== "/auth/"+mode) return;
    seen.bodies.push(request.postDataJSON());
    return seen.bodies.length === 1 ? {status:403,headers:quiet,contentType:"application/problem+json",
      body:JSON.stringify({code:"captcha_required",action:mode,siteKey:"test"})} : {status:mode === "login" ? 204 : 202,headers:quiet,body:""};
  });
  const page = await ctx.newPage();
  await page.route("https://challenges.cloudflare.com/**",route => script(++seen.scripts) ?
    route.fulfill({contentType:"text/javascript",body:widget}) : route.fulfill({status:503,body:""}));
  await page.goto(address("/"+lang+"/"+mode));
  await settled(page);
  for (const [name,value] of Object.entries(forms[mode])) await page.locator("input[name="+name+"]").fill(value);
  const send = page.locator("button[type=submit]");
  await send.click();
  await page.getByText(words[lang].ask,{exact:true}).waitFor();
  const kept = async () => { for (const [name,value] of Object.entries(forms[mode]))
    assert.equal(await page.locator("input[name="+name+"]").inputValue(),value,name); };
  const finished = () => mode === "login" ? page.waitForURL(address("/"+lang)) : page.locator("input[name=code]").waitFor();
  return {ctx,page,seen,send,kept,finished,alert:text => page.getByRole("alert").filter({hasText:text})};
};

for (const lang of ["tr","en"]) for (const mode of ["login","register"])
  check("an expired verification says why and keeps the form, "+lang+" "+mode,async () => {
    const w = words[lang], {ctx,page,seen,send,kept,finished,alert} = await open(lang,mode,() => true);
    await page.waitForFunction(() => window.widgets?.length === 1);
    await page.locator("button[type=submit]:enabled").waitFor();
    assert.equal(await alert(w.expired).count(),0);
    // The answer runs out: the button closes, the page says why and every field keeps its text.
    await page.evaluate(() => window.widgets[0].options["expired-callback"]());
    await alert(w.expired).waitFor();
    assert.ok(await send.isDisabled());
    await kept();
    // The same widget answers again: the reason leaves and the form goes out with the new answer.
    await page.evaluate(() => window.widgets[0].options.callback("fresh answer"));
    await alert(w.expired).waitFor({state:"detached"});
    await page.locator("button[type=submit]:enabled").click();
    await finished();
    assert.deepEqual([seen.bodies.length,seen.bodies[1].captcha,seen.documents,seen.scripts],[2,"fresh answer",1,1]);
    await ctx.close();
  });

for (const lang of ["tr","en"]) for (const mode of ["login","register"])
  check("a verification that cannot open offers another try without a reload, "+lang+" "+mode,async () => {
    // The first script request fails.
    const w = words[lang], {ctx,page,seen,send,kept,finished,alert} = await open(lang,mode,count => count > 1);
    const again = alert(w.failed).getByRole("button",{name:w.again,exact:true});
    await again.waitFor();
    assert.ok(await send.isDisabled());
    await kept();
    await again.click();
    await page.waitForFunction(() => window.widgets?.length === 1);
    await alert(w.failed).waitFor({state:"detached"});
    await page.locator("button[type=submit]:enabled").waitFor();
    // A widget that reports an error is taken away and a new one is drawn in its place.
    await page.evaluate(() => window.widgets[0].options["error-callback"]());
    await again.waitFor();
    assert.ok(await send.isDisabled());
    await again.click();
    await page.waitForFunction(() => window.widgets.length === 2 && window.widgets[0].removed && !window.widgets[1].removed);
    await kept();
    await page.locator("button[type=submit]:enabled").click();
    await finished();
    assert.deepEqual([seen.bodies.length,seen.bodies[1].captcha,seen.documents,seen.scripts],[2,"answer 2",1,2]);
    await ctx.close();
  });

// A page of its own for the states that need no human check.
const visit = async (path,answer) => {
  const ctx = await site.context("guest",{viewport:{width:1280,height:800},hasTouch:false},answer);
  const page = await ctx.newPage();
  await page.goto(address(path));
  await settled(page);
  return {ctx,page};
};
const fill = async (page,mode) => { for (const [name,value] of Object.entries(forms[mode])) await page.locator("input[name="+name+"]").fill(value); };
const told = {
  tr:{mail:"E-posta doğrulandı. Giriş yap.",step:"Doğrulama adımının süresi doldu. Yeniden giriş yap.",code:"Kodun süresi doldu. Formu yeniden gönder.",
one:"1 saniye sonra dene.",soon:"89 saniye sonra dene.",next:"2 dakika sonra dene.",later:"11 dakika sonra dene.",wait:"Biraz bekleyip tekrar dene."},
  en:{mail:"Email confirmed. Sign in.",step:"The verification step expired. Sign in again.",code:"The code expired. Submit the form again.",
one:"Retry in 1 second.",soon:"Retry in 89 seconds.",next:"Retry in 2 minutes.",later:"Retry in 11 minutes.",wait:"Wait before trying again."}
};
for (const lang of ["tr","en"]) {
  const t = told[lang];
  check("a confirmed e-mail address is told on the sign-in page it leads to, "+lang,async () => {
    const {ctx,page} = await visit("/"+lang+"/register",(request,url) => url.pathname === "/auth/register" ? {status:202,headers:quiet,body:""} :
      url.pathname === "/auth/verify-email" ? {status:204,headers:quiet,body:""} : undefined);
    await fill(page,"register");
    await page.locator("button[type=submit]:enabled").click();
    await page.locator("input[name=code]").fill("ABCD2345");
    await page.locator("button[type=submit]:enabled").click();
    await page.waitForURL(url => url.pathname === "/"+lang+"/login");
    await page.getByRole("status").filter({hasText:t.mail}).waitFor();
    // Like the note after a registration, it stays with this entry of the history.
    await page.reload(); await settled(page);
    await page.getByRole("status").filter({hasText:t.mail}).waitFor();
    // A sign-in page opened afterwards carries none.
    await page.goto(address("/"+lang+"/register")); await settled(page);
    await page.goto(address("/"+lang+"/login")); await settled(page);
    await page.locator("input[name=password]").waitFor();
    assert.equal(await page.getByText(t.mail,{exact:true}).count(),0);
    await ctx.close();
  });
  check("an empty or malformed field is refused in the page's language, "+lang,async () => {
    const said = lang === "tr" ? ["Bu alanı doldur.","Geçerli bir e-posta adresi gir."] : ["Fill in this field.","Enter a valid email address."];
    const message = name => page.locator("input[name="+name+"]").evaluate(node => node.validationMessage);
    let {ctx,page} = await visit("/"+lang+"/login");
    await page.locator("button[type=submit]:enabled").click();
    assert.equal(await message("identifier"),said[0]);
    await ctx.close();
    ({ctx,page} = await visit("/"+lang+"/register"));
    await page.locator("button[type=submit]:enabled").click();
    assert.equal(await message("username"),said[0]);
    await fill(page,"register");
    await page.locator("input[name=email]").fill("listener");
    await page.locator("button[type=submit]:enabled").click();
    assert.deepEqual([await message("username"),await message("email")],["",said[1]]);
    await ctx.close();
  });
  check("too many attempts show the wait, "+lang,async () => {
    // Seconds up to a minute and a half, then whole minutes that never promise too little.
    for (const [seconds,text] of [["1",t.one],["89",t.soon],["90",t.next],["601",t.later],[null,t.wait]]) {
      const {ctx,page} = await visit("/"+lang+"/login",(request,url) => url.pathname === "/auth/login" ?
        {status:429,headers:seconds ? {...quiet,"Retry-After":seconds} : quiet,body:""} : undefined);
      await fill(page,"login");
      await page.locator("button[type=submit]:enabled").click();
      await page.getByText(text,{exact:true}).waitFor();
      await ctx.close();
    }
  });
  check("a step that ran out of time says why once, "+lang,async () => {
    const mark = (page,step,minutes) => page.evaluate(([step,minutes]) =>
      history.replaceState({...history.state,check:{step,time:Date.now()-minutes*60_000}},""),[step,minutes]);
    for (const [mode,step,minutes,text] of [["login","factor",6,t.step],["register","email",11,t.code]]) {
      const {ctx,page} = await visit("/"+lang+"/"+mode);
      await mark(page,step,minutes);
      await page.reload(); await settled(page);
      await page.getByText(text,{exact:true}).waitFor();
      // The first form is back.
      await page.locator("input[name=password]").waitFor();
      assert.equal(await page.locator("input[name=code]").count(),0);
      // The mark is used up, so another load is an ordinary visit.
      await page.reload(); await settled(page);
      await page.locator("input[name=password]").waitFor();
      assert.equal(await page.getByText(text,{exact:true}).count(),0);
      await ctx.close();
    }
    // A step still inside its time opens as before.
    const {ctx,page} = await visit("/"+lang+"/login");
    await mark(page,"factor",1);
    await page.reload(); await settled(page);
    await page.locator("input[name=code]").waitFor();
    assert.equal(await page.getByText(t.step,{exact:true}).count(),0);
    await ctx.close();
  });
}

try {
  const only = process.env.SIGN_ONLY && new RegExp(process.env.SIGN_ONLY);
  const results = await parallel(checks.filter(item => !only || only.test(item.name)),8,async ({name,run}) => {
    const from = performance.now();
    try { await run(); console.log("ok",name,Math.round(performance.now()-from)+" ms"); return true; }
    catch (error) { console.log("not ok",name,"\n",error.stack?.slice(0,1500)); return false; }
  });
  console.log("sign-in",JSON.stringify({passed:results.filter(Boolean).length,total:results.length,seconds:+((performance.now()-started)/1000).toFixed(1)}));
  assert.ok(results.length && results.every(Boolean));
  assert.deepEqual(site.errors,[]);
  assert.deepEqual(site.rejected,[]);
} finally { await site.close(); }
