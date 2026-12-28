import assert from "node:assert/strict";
import { address, openSite, parallel, settled } from "./local-site.mjs";

// Exercise the sign-in and registration pages in a real browser: what they say when a step expires, fails or ends.
const started = performance.now(), site = await openSite();
const quiet = {"Cache-Control":"private, no-store"};
const checks = [];
const check = (name,run) => checks.push({name,run});
const words = {
  tr:{ask:"Doğrulamayı tamamlayıp yeniden dene.",expired:"Doğrulamanın süresi doldu. Yeniden doğrula.",failed:"Doğrulama açılamadı.",again:"Yeniden dene"},
  en:{ask:"Complete verification and submit again.",expired:"Verification expired. Verify again.",failed:"Verification unavailable.",again:"Retry"}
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
  await fill(page,mode);
  const send = page.locator("button[type=submit]");
  await send.click();
  await page.getByText(words[lang].ask,{exact:true}).waitFor();
  const kept = async () => { for (const [name,value] of Object.entries(forms[mode]))
    assert.equal(await page.locator("input[name="+name+"]").inputValue(),value,name); };
  const finished = () => mode === "login" ? page.waitForURL(address("/"+lang)) : page.locator("input[name=code]").waitFor();
  return {ctx,page,seen,send,kept,finished,alert:text => page.getByRole("alert").filter({hasText:text})};
};

/** The reader looks at another tab, or reads a mail, and comes back. */
const away = page => page.evaluate(() => {
  for (const state of ["hidden","visible"]) {
    Object.defineProperty(document,"visibilityState",{configurable:true,value:state});
    document.dispatchEvent(new Event("visibilitychange"));
  }
  delete document.visibilityState;
});
for (const lang of ["tr","en"]) for (const mode of ["login","register"]) {
  check("a look at another tab keeps a form that has met the human check, "+lang+" "+mode,async () => {
    const {ctx,page,seen,kept,finished} = await open(lang,mode,() => true);
    await page.locator("button[type=submit]:enabled").waitFor();
    // Once with the answer of the check in hand, and once after it ran out.
    for (const gone of [false,true]) {
      if (gone) await page.evaluate(() => window.widgets[0].options["expired-callback"]());
      const read = page.waitForResponse(response => new URL(response.url()).pathname === "/api/v1/me");
      await away(page);
      await read;
      await settled(page);
      await kept();
      assert.deepEqual([seen.documents,await page.evaluate(() => window.widgets?.map(item => item.removed))],[1,[false]],"the page and its check stay");
      assert.equal(await page.locator("button[type=submit]").isEnabled(),!gone);
    }
    await page.evaluate(() => window.widgets[0].options.callback("fresh answer"));
    await page.locator("button[type=submit]:enabled").click();
    await finished();
    assert.equal(seen.bodies.length,2);
    await ctx.close();
  });
}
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
    // The answer of the human check goes out with everything the first form said.
    assert.deepEqual(seen.bodies.map(body => body.adult),mode === "register" ? [true,true] : [undefined,undefined]);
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

// A refused field holds the focus, and its message stands between it and the next field.
const under = async (page,name) => {
  const place = await page.evaluate(name => {
    const box = node => { const {top,bottom} = node.getBoundingClientRect(); return {top:Math.round(top),bottom:Math.round(bottom)}; };
    const fields = [...document.querySelectorAll("main form input:not([type=hidden],[type=checkbox])")], field = fields.find(item => item.name === name);
    const next = fields[fields.indexOf(field)+1] ?? document.querySelector("main form button[type=submit]");
    return {field:box(field),message:box(document.getElementById(field.getAttribute("aria-describedby"))),next:box(next),focused:document.activeElement === field};
  },name);
  assert.ok(place.focused,name);
  assert.ok(place.message.top >= place.field.bottom && place.message.bottom <= place.next.top,name+" "+JSON.stringify(place));
};
// A page of its own for the states that need no human check.
const visit = async (path,answer) => {
  const ctx = await site.context("guest",{viewport:{width:1280,height:800},hasTouch:false},answer);
  const page = await ctx.newPage();
  await page.goto(address(path));
  await settled(page);
  return {ctx,page};
};
const fill = async (page,mode) => {
  for (const [name,value] of Object.entries(forms[mode])) await page.locator("input[name="+name+"]").fill(value);
  if (mode === "register") await page.locator("input[name=adult][type=checkbox]").check();
};
const told = {
  tr:{mail:"E-posta doğrulandı. Giriş yap.",step:"Doğrulama adımının süresi doldu. Yeniden giriş yap.",code:"Kayıt süresi doldu. Formu yeniden gönder.",expired:"Kodun süresi doldu. Yeni kod gönder.",
one:"1 saniye sonra dene.",soon:"89 saniye sonra dene.",next:"2 dakika sonra dene.",later:"11 dakika sonra dene.",wait:"Biraz bekleyip yeniden dene."},
  en:{mail:"Email confirmed. Sign in.",step:"The verification step expired. Sign in again.",code:"Registration expired. Submit the form again.",expired:"The code expired. Send a new code.",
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
  check("a refused registration field shows its message under that field, "+lang,async () => {
    // Each value passes the browser's own check, so the page's message is the one that answers.
    for (const [name,value] of [["username","ab"],["email","listener@host"],["password","short"],["confirmation","another synthetic password"]]) {
      const {ctx,page} = await visit("/"+lang+"/register");
      await fill(page,"register");
      await page.locator("input[name="+name+"]").fill(value);
      await page.locator("button[type=submit]:enabled").click();
      await page.getByRole("alert").first().waitFor({timeout:3000});
      assert.equal(await page.getByRole("alert").count(),1,name);
      await under(page,name);
      await ctx.close();
    }
  });
  check("both ways to an account ask for the age first, "+lang,async () => {
    const tr = lang === "tr", sent = [];
    const {ctx,page} = await visit("/"+lang+"/register",(request,url) => {
      if (request.method() !== "POST") return;
      sent.push([url.pathname,url.pathname === "/auth/register" ? request.postDataJSON().adult : new URLSearchParams(request.postData()).get("adult")]);
      return url.pathname === "/auth/register" ? {status:202,headers:quiet,body:""} : {status:302,headers:{location:"/"+lang+"/login#registered"}};
    });
    const box = page.getByRole("checkbox",{name:tr ? "18 yaşında ya da daha büyüğüm." : "I am 18 or older.",exact:true});
    const mail = page.locator("button[type=submit]:enabled").last(), google = page.locator('form[action="/auth/google"] button:enabled');
    // A screen reader hears that the answer is needed before the first press.
    assert.equal(await box.evaluate(node => node.required),true);
    await fill(page,"register");
    await box.uncheck();
    // Without the tick neither button sends anything. The message stands at the box, once, and the box has the focus.
    for (const button of [mail,google]) {
      await button.click();
      await page.getByRole("alert").filter({hasText:tr ? "Devam etmek için yaşını onayla." : "Confirm your age to continue."}).waitFor();
      assert.deepEqual([await page.getByRole("alert").count(),await box.getAttribute("aria-invalid"),await box.getAttribute("aria-describedby"),
        await page.evaluate(() => document.activeElement.name+" "+document.activeElement.type),sent.length],[1,"true","access-error","adult checkbox",0]);
      const [said,tick,next] = await Promise.all([page.locator("#access-error"),box,google].map(place => place.boundingBox()));
      assert.ok(said.y >= tick.y+tick.height && said.y+said.height <= next.y,JSON.stringify([said,tick,next]));
      // The tick takes the message away, and taking it back alone says nothing yet.
      await box.check(); await box.uncheck();
      assert.equal(await page.getByRole("alert").count(),0);
    }
    // With the tick each way sends the word along.
    await box.check();
    await google.click();
    await page.waitForURL("**/"+lang+"/login*"); await settled(page);
    await page.goBack(); await settled(page);
    await box.waitFor();
    // The word stays in the form: a new page asks again and nothing is left in the browser.
    assert.deepEqual([await box.isChecked(),await traces(page,["adult"])],[false,[]]);
    await fill(page,"register");
    assert.deepEqual(await traces(page,["adult"]),[]);
    await mail.click();
    await page.locator("input[name=code]").waitFor();
    assert.deepEqual(sent,[["/auth/google","true"],["/auth/register",true]]);
    await ctx.close();
    // Signing in never asks, on its own page and on a page for members.
    for (const place of ["login","account"]) {
      const other = await visit("/"+lang+"/"+place);
      await other.page.locator("input[name=identifier]").waitFor();
      assert.equal(await other.page.locator("input[name=adult]").count(),0,place);
      await other.ctx.close();
    }
  });
  check("the question of the age keeps its place when the sign-in options arrive, "+lang,async () => {
    let answer;
    const held = new Promise(done => { answer = done; });
    const ctx = await site.context("guest",{viewport:{width:390,height:844}},async (request,url) => { if (url.pathname === "/auth/session") await held; });
    const page = await ctx.newPage();
    await page.goto(address("/"+lang+"/register"));
    const box = page.locator("input[name=adult][type=checkbox]"), top = async () => Math.round((await box.boundingBox()).y);
    await box.waitFor();
    const waiting = await top();
    assert.equal(await page.locator('form[action="/auth/google"]').count(),0);
    answer();
    await page.locator('form[action="/auth/google"]').waitFor(); await settled(page);
    assert.equal(await top(),waiting);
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
    for (const [mode,step,minutes,text] of [["login","factor",6,t.step],["register","email",31,t.code]]) {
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
    // A registration outlives its code. The step stays and offers a new one.
    const late = await visit("/"+lang+"/register");
    await mark(late.page,"email",11);
    await late.page.reload(); await settled(late.page);
    await late.page.locator("input[name=code]").waitFor();
    await late.page.getByText(t.expired,{exact:true}).waitFor();
    assert.equal(await late.page.locator("input[name=username]").count(),0);
    await late.ctx.close();
    // A reset counts from its last code: one that left five minutes ago keeps a step that began long before.
    // The same times do not stretch a registration.
    for (const [mode,step,field] of [["login","reset","code"],["register","email","username"]]) {
      const {ctx,page} = await visit("/"+lang+"/"+mode);
      await page.evaluate(step => history.replaceState({...history.state,check:{step,time:Date.now()-31*60_000,sent:Date.now()-5*60_000}},""),step);
      await page.reload(); await settled(page);
      await page.locator("input[name="+field+"]").waitFor();
      assert.equal(await page.locator("input[name=code]").count(),+(field === "code"),step);
      await ctx.close();
    }
    // A reset that ran out opens the sign-in form and says nothing.
    const over = await visit("/"+lang+"/login");
    await mark(over.page,"reset",31);
    await over.page.reload(); await settled(over.page);
    await over.page.locator("input[name=identifier]").waitFor();
    assert.equal(await over.page.locator("input[name=code]").count(),0);
    assert.equal(await over.page.getByRole("status").filter({hasText:/\S/}).count(),0);
    await over.ctx.close();
  });
}

// One page whose account answers come from a table: a status, a whole answer, or a function of how often the address was asked.
const flow = async (lang,mode,replies,clock,settings) => {
  const sent = [];
  const ctx = await site.context("guest",{viewport:{width:1280,height:800},hasTouch:false,...settings},(request,url) => {
    if (!Object.hasOwn(replies,url.pathname)) return;
    sent.push({path:url.pathname,body:request.postData(),type:request.headers()["content-type"] ?? null});
    const reply = replies[url.pathname], answer = typeof reply === "function" ? reply(sent.filter(item => item.path === url.pathname).length) : reply;
    return typeof answer === "number" ? {status:answer,headers:quiet,body:""} : answer;
  });
  const page = await ctx.newPage();
  if (clock) await page.clock.install({time:new Date("2026-12-26T09:00:00Z")});
  await page.goto(address("/"+lang+"/"+mode));
  await settled(page);
  return {ctx,page,sent};
};
const limit = seconds => ({status:429,headers:{...quiet,"Retry-After":String(seconds)},body:""});
const refusal = (status,code) => ({status,headers:quiet,contentType:"application/problem+json",body:JSON.stringify({code})});
const human = {status:403,headers:quiet,contentType:"application/problem+json",body:JSON.stringify({code:"captcha_required",action:"forgot",siteKey:"test"})};
const secret = {email:forms.register.email,password:forms.register.password,code:"abcd efgh"};
const said = {
  tr:{forgot:"Parolamı unuttum",address:"Parolanı sıfırla",fresh:"Yeni parola belirle",mailed:"E-postana gelen sekiz karakterli kodu gir.",
    changed:"Parolan değişti. Giriş yap.",again:"Yeni kod gönder",resent:"Yeni kod gönderildi.",google:"Google ile kaydolduysan Google ile giriş yap.",
    wrong:"Kod yanlış ya da süresi dolmuş. Yeni kod iste.",refused:"Bu parola olmaz. Adından ve e-postandan farklı, daha zor bir parola seç.",
    failed:"İşlem tamamlanamadı. Yeniden dene.",length:"Kod sekiz karakter olmalı.",short:"15-256 karakter ve en az iki farklı karakter kullan.",
    differ:"Parolalar eşleşmiyor.",spent:"Deneme hakkın doldu. Yeni kod iste.",change:"Adresi değiştir",back:"Girişe dön",verify:"E-postanı doğrula",enter:"Giriş yap",old:"Formu yeniden gönder.",
    mail:"Geçerli bir e-posta adresi gir.",ten:"10 dakika sonra dene.",soon:"45 saniye sonra dene.",
    show:"Göster: ",secret:"Parola",copy:"Parolayı doğrula",next:"Yeni parola",nextCopy:"Yeni parolayı doğrula",
    denied:"Giriş bilgilerini kontrol et.",unknown:"Bu e-posta ya da kullanıcı adıyla hesap bulunamadı.",mistyped:"Parola yanlış.",
    nobody:"Bu e-postayla hesap bulunamadı.",named:"Bu kullanıcı adı alınmış.",known:"Bu e-postayla bir hesap var. Giriş yap.",unsent:"Kodu gönderemedik. Yeniden dene.",
    stranger:"Bu Google hesabıyla kayıt yok.",invite:"Hesap oluştur.",create:"Hesap oluştur",fill:"Bu alanı doldur.",typed:"Yazdığın adres"},
  en:{forgot:"Forgot password",address:"Reset your password",fresh:"Set a new password",mailed:"Enter the eight-character code from your email.",
    changed:"Password changed. Sign in.",again:"Send a new code",resent:"A new code was sent.",google:"If you signed up with Google, sign in with Google.",
    wrong:"The code is wrong or expired. Ask for a new code.",refused:"Not this password. Choose a harder one, unlike your name and email.",
    failed:"Request failed. Try again.",length:"The code has eight characters.",short:"Use 15-256 characters with at least two different characters.",
    differ:"Passwords do not match.",spent:"No tries left. Ask for a new code.",change:"Change address",back:"Back to sign in",verify:"Verify your email",enter:"Sign in",old:"Submit the form again.",
    mail:"Enter a valid email address.",ten:"Retry in 10 minutes.",soon:"Retry in 45 seconds.",
    show:"Show: ",secret:"Password",copy:"Confirm password",next:"New password",nextCopy:"Confirm new password",
    denied:"Check your sign-in details.",unknown:"No account has this email or username.",mistyped:"Wrong password.",
    nobody:"No account has this email.",named:"This username is taken.",known:"This email has an account. Sign in.",unsent:"We could not send the code. Try again.",
    stranger:"This Google account is not registered here.",invite:"Create an account.",create:"Create account",fill:"Fill in this field.",typed:"Address you entered"}
};
const heading = (page,name) => page.getByRole("heading",{name,exact:true,level:1}).waitFor();
const focused = page => page.evaluate(() => { const node = document.activeElement;
  return node?.getAttribute("name") ?? node?.getAttribute("role") ?? node?.getAttribute("aria-label") ?? node?.textContent; });
const toReset = async (page,w,email = secret.email) => {
  await page.getByRole("link",{name:w.forgot,exact:true}).click();
  await heading(page,w.address);
  await page.locator("input[name=email]").fill(email);
  await page.locator("button[type=submit]:enabled").click();
  await heading(page,w.fresh);
};
// The seconds a shut button still shows.
const left = async button => { const [minutes,seconds] = (await button.locator("span").textContent()).split(":").map(Number); return minutes*60+seconds; };
const near = (found,expected) => assert.ok(Math.abs(found-expected) <= 2,found+" for "+expected);
// The page's own clock, and the seconds it still has to a moment. A check that reads them does not depend on how long a run takes.
const now = page => page.evaluate(() => Date.now());
const until = async (page,moment) => (moment-await now(page))/1000;
// Where a typed value was left behind. A page keeps none of them.
const traces = (page,values) => page.evaluate(values => [["address",location.href+" "+decodeURIComponent(location.href)],["history",JSON.stringify(history.state)],
  ["local",JSON.stringify(localStorage)],["session",JSON.stringify(sessionStorage)],["title",document.title]]
  .filter(([,text]) => values.some(value => text.includes(value))).map(([name]) => name),values);
// Counts what a screen reader is told from now on: every change inside a live region of the page.
const listen = page => page.evaluate(() => {
  window.told = 0;
  new MutationObserver(changes => { window.told += changes.filter(change =>
    (change.target.nodeType === 1 ? change.target : change.target.parentElement)?.closest("[role=status],[role=alert],[aria-live]")).length; })
    .observe(document.querySelector("main"),{subtree:true,childList:true,characterData:true});
});

for (const lang of ["tr","en"]) {
  const w = said[lang], other = lang === "tr" ? "en" : "tr";
  check("a refusal and a code step leave the show beside the form alone, "+lang,async () => {
    const {ctx,page} = await flow(lang,"login",{"/auth/login":count => count === 1 ? 401 : {status:202,headers:quiet,json:{next:"authenticator"}}},false,{reducedMotion:"no-preference"});
    const pause = page.getByRole("button",{name:lang === "tr" ? "Işığı ve kulaklık geçişlerini durdur" : "Pause light and headphones",exact:true});
    const runs = async () => assert.deepEqual([await pause.isEnabled(),await page.locator("main figure").getAttribute("data-sky")],[true,"moving"]);
    await page.waitForFunction(() => document.querySelector("main figure button:enabled"));
    for (const [name,value] of Object.entries(forms.login)) await page.locator("input[name="+name+"]").fill(value);
    await runs();
    await page.keyboard.press("Enter");
    await page.getByText(lang === "tr" ? "Giriş bilgilerini kontrol et." : "Check your sign-in details.",{exact:true}).waitFor();
    await runs();
    await page.locator("input[name=password]").fill(forms.login.password);
    await page.keyboard.press("Enter");
    await page.locator("input[name=code]").waitFor();
    await runs();
    await ctx.close();
  });
  check("a password is shown and hidden again without losing the field, "+lang,async () => {
    const {ctx,page,sent} = await flow(lang,"login",{"/auth/login":401});
    const field = page.locator("input[name=password]"), eye = page.getByRole("button",{name:w.show+w.secret,exact:true});
    const state = () => field.evaluate(node => ({type:node.type,name:node.name,hint:node.autocomplete,value:node.value,
      caret:[node.selectionStart,node.selectionEnd],focus:document.activeElement === node}));
    const pressed = () => eye.getAttribute("aria-pressed");
    // One button, not pressed, and the field still answers to its own name alone.
    assert.deepEqual([await eye.count(),await pressed()],[1,"false"]);
    assert.equal(await page.getByLabel(w.secret,{exact:true}).getAttribute("name"),"password");
    // An empty password is refused on the page. From here on every send would leave it, so a button that sent the form is counted.
    await page.locator("input[name=identifier]").fill("listener");
    await page.locator("button[type=submit]").click();
    assert.deepEqual([await field.evaluate(node => node.validity.valueMissing && node.validationMessage),await focused(page),sent.length],[w.fill,"password",0]);
    await field.fill("synthetic phrase");
    await field.evaluate(node => node.setSelectionRange(4,9));
    const before = await state();
    assert.deepEqual(before,{type:"password",name:"password",hint:"current-password",value:"synthetic phrase",caret:[4,9],focus:true});
    // A pointer: the text shows, and its caret and the focus stay in the field.
    await eye.click();
    assert.deepEqual([await state(),await pressed()],[{...before,type:"text"},"true"]);
    // A shown password stays out of the browser's spelling service and of a phone keyboard's corrections.
    assert.deepEqual(await field.evaluate(node => [node.spellcheck,node.getAttribute("autocapitalize"),node.getAttribute("autocorrect")]),[false,"none","off"]);
    await eye.click();
    assert.deepEqual([await state(),await pressed()],[before,"false"]);
    // The keyboard: the button follows the field. Space and Enter press it, the focus stays on it and no form goes.
    await page.keyboard.press("Tab");
    assert.equal(await focused(page),w.show+w.secret);
    await page.keyboard.press("Space");
    assert.deepEqual(await state(),{...before,type:"text",focus:false});
    await page.keyboard.press("Enter");
    assert.equal((await state()).type,"password");
    await page.keyboard.press("Enter");
    assert.deepEqual([(await state()).type,await focused(page),sent.length],["text",w.show+w.secret,0]);
    // A send hides the text again and keeps it and its caret.
    await page.locator("button[type=submit]").click();
    await page.getByText(w.denied,{exact:true}).waitFor();
    assert.deepEqual([await state(),await pressed(),sent.length],[{...before,focus:false},"false",1]);
    // So does the next send, by Enter in the field.
    await eye.click();
    assert.equal((await state()).type,"text");
    await Promise.all([page.waitForResponse(reply => new URL(reply.url()).pathname === "/auth/login"),field.press("Enter")]);
    assert.deepEqual([(await state()).type,await pressed(),sent.length],["password","false",2]);
    await ctx.close();
  });
  check("each password field of a registration and of a reset has its own button, "+lang,async () => {
    const {ctx,page,sent} = await flow(lang,"register",{"/auth/register":202,"/auth/password/forgot":202});
    const eyes = page.locator("form button[aria-pressed]");
    const names = () => eyes.evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label")));
    const fields = () => page.locator("input[name=password],input[name=confirmation]").evaluateAll(nodes =>
      nodes.map(node => [node.name,node.type,node.autocomplete,node.value].join(" ")));
    const pressed = () => eyes.evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-pressed")).join(" "));
    // Each button carries the name of its own field.
    assert.deepEqual(await names(),[w.show+w.secret,w.show+w.copy]);
    await fill(page,"register");
    const typed = forms.register.password;
    await eyes.nth(1).click();
    assert.deepEqual([await fields(),await pressed()],[["password password new-password "+typed,"confirmation text new-password "+typed],"false true"]);
    await eyes.nth(0).click();
    assert.deepEqual([await fields(),await pressed()],[["password text new-password "+typed,"confirmation text new-password "+typed],"true true"]);
    // A form that the page itself refuses was sent too: both fields hide, and nothing leaves.
    await page.locator("input[name=confirmation]").fill("another synthetic 2");
    await page.locator("button[type=submit]").click();
    await page.getByText(w.differ,{exact:true}).waitFor();
    assert.deepEqual([await fields(),await pressed(),sent.length],
      [["password password new-password "+typed,"confirmation password new-password another synthetic 2"],"false false",0]);
    // A step that opens in place starts with an empty field that hides its text.
    await page.getByRole("link",{name:w.back,exact:true}).click();
    await heading(page,w.enter);
    assert.deepEqual(await names(),[w.show+w.secret]);
    await page.locator("input[name=password]").fill(typed);
    await eyes.click();
    assert.deepEqual([await fields(),await pressed()],[["password text current-password "+typed],"true"]);
    await page.getByRole("link",{name:w.forgot,exact:true}).click();
    await heading(page,w.address);
    assert.equal(await eyes.count(),0);
    await page.getByRole("link",{name:w.back,exact:true}).click();
    await heading(page,w.enter);
    assert.deepEqual([await fields(),await pressed()],[["password password current-password "],"false"]);
    // The new password and its copy have the same two buttons.
    await toReset(page,w);
    assert.deepEqual([await names(),await fields(),await pressed()],
      [[w.show+w.next,w.show+w.nextCopy],["password password new-password ","confirmation password new-password "],"false false"]);
    await ctx.close();
  });
  check("a forgotten password is reset by keyboard and nobody is signed in, "+lang,async () => {
    const {ctx,page,sent} = await flow(lang,"login",{"/auth/password/forgot":202,"/auth/password/reset":204});
    // The button of the field, the thirty days and then the link follow the password field, in the order of the eye.
    await page.locator("input[name=password]").focus();
    const order = [];
    for (let step = 0; step < 3; step++) { await page.keyboard.press("Tab"); order.push(await focused(page)); }
    assert.deepEqual(order,[w.show+w.secret,"remember",w.forgot]);
    const [days,link] = await Promise.all([page.locator("label:has(input[name=remember])"),page.getByRole("link",{name:w.forgot,exact:true})].map(part => part.boundingBox()));
    assert.ok(days.x+days.width <= link.x && Math.abs(days.y+days.height/2-link.y-link.height/2) <= 1,JSON.stringify([days,link]));
    await page.keyboard.press("Enter");
    await heading(page,w.address);
    assert.equal(await focused(page),"email");
    assert.equal(await page.locator("input[name=email]").getAttribute("autocomplete"),"email");
    await page.keyboard.type(secret.email);
    await page.keyboard.press("Enter");
    await heading(page,w.fresh);
    await page.getByText(w.mailed,{exact:true}).waitFor();
    // The step shows the address that was typed.
    assert.equal(await page.getByText(w.typed+" · "+secret.email,{exact:true}).count(),1);
    assert.equal(await focused(page),"code");
    assert.deepEqual(JSON.parse(sent[0].body),{email:secret.email,language:lang});
    assert.deepEqual(await page.locator("main form input").evaluateAll(fields => fields.map(field => [field.name,field.autocomplete])),
      [["code","one-time-code"],["password","new-password"],["confirmation","new-password"]]);
    assert.deepEqual(await page.locator("input[name=code]").evaluate(field => [field.getAttribute("autocorrect"),field.spellcheck,field.maxLength >= 16]),
      ["off",false,true]);
    assert.deepEqual(await traces(page,[secret.email]),[]);
    // A pasted code keeps its spaces in the field and loses them on the way.
    await page.keyboard.type(secret.code);
    await page.keyboard.press("Tab");
    await page.keyboard.type(secret.password);
    // The button of the new password stands between it and its copy.
    await page.keyboard.press("Tab");
    assert.equal(await focused(page),w.show+w.next);
    await page.keyboard.press("Tab");
    await page.keyboard.type(secret.password);
    assert.equal(await page.locator("input[name=code]").inputValue(),secret.code);
    const typed = [secret.email,secret.password,"abcd","efgh"];
    assert.deepEqual(await traces(page,typed),[]);
    // The search for a trace finds one that is left on purpose.
    await page.evaluate(value => sessionStorage.setItem("probe",value),secret.password);
    assert.deepEqual(await traces(page,typed),["session"]);
    await page.evaluate(() => sessionStorage.removeItem("probe"));
    await page.keyboard.press("Enter");
    await page.getByRole("status").filter({hasText:w.changed}).waitFor();
    await heading(page,w.enter);
    assert.deepEqual(JSON.parse(sent[1].body),{code:"abcdefgh",password:secret.password,confirmation:secret.password});
    assert.equal(sent.length,2);
    assert.equal(new URL(page.url()).pathname,"/"+lang+"/login");
    assert.equal(await focused(page),"identifier");
    assert.equal(await page.locator("input[name=password]").inputValue(),"");
    assert.deepEqual(await traces(page,typed),[]);
    // A reload brings no note back.
    await page.reload(); await settled(page);
    await page.locator("input[name=password]").waitFor();
    assert.equal(await page.getByText(w.changed,{exact:true}).count(),0);
    await ctx.close();
  });
  check("the reset step says what to do after each refusal and keeps what was typed, "+lang,async () => {
    const replies = [401,422,limit(600),503];
    const {ctx,page,sent} = await flow(lang,"login",{"/auth/password/forgot":count => count === 1 ? 422 : 202,"/auth/password/reset":count => replies[count-1]});
    // An address the server refuses is told under its field.
    await page.getByRole("link",{name:w.forgot,exact:true}).click();
    await page.locator("input[name=email]").fill(secret.email);
    await page.locator("button[type=submit]:enabled").click();
    await page.getByRole("alert").filter({hasText:w.mail}).waitFor();
    await under(page,"email");
    await page.locator("button[type=submit]:enabled").click();
    await heading(page,w.fresh);
    const send = page.locator("button[type=submit]:enabled"), kept = {};
    // What the page itself refuses never reaches the server.
    for (const [values,name,text] of [[{code:"ABCD234",password:secret.password,confirmation:secret.password},"code",w.length],
      [{code:"ABCD 2345",password:"short",confirmation:"short"},"password",w.short],
      [{password:secret.password,confirmation:secret.password+"x"},"confirmation",w.differ]]) {
      Object.assign(kept,values);
      for (const [field,value] of Object.entries(values)) await page.locator("input[name="+field+"]").fill(value);
      await send.click();
      await page.getByRole("alert").filter({hasText:text}).waitFor();
      assert.equal(await page.getByRole("alert").count(),1,name);
      await under(page,name);
    }
    assert.equal(sent.filter(item => item.path === "/auth/password/reset").length,0);
    await page.locator("input[name=confirmation]").fill(kept.confirmation = secret.password);
    for (const text of [w.wrong,w.refused,w.spent,w.failed]) {
      await send.click();
      await page.getByRole("status").filter({hasText:text}).waitFor();
      // The message holds the focus, and both passwords stay.
      assert.equal(await focused(page),"status",text);
      for (const [field,value] of Object.entries(kept)) assert.equal(await page.locator("input[name="+field+"]").inputValue(),value,text+" "+field);
    }
    assert.equal(sent.filter(item => item.path === "/auth/password/reset").length,4);
    await heading(page,w.fresh);
    await ctx.close();
  });
  check("a new registration code waits a minute, goes once and tells each refusal, "+lang,async () => {
    const replies = [202,503,limit(45),401];
    const {ctx,page,sent} = await flow(lang,"register",{"/auth/register":202,"/auth/register/resend":count => replies[count-1]},true);
    await fill(page,"register");
    await page.locator("button[type=submit]:enabled").click();
    await heading(page,w.verify);
    assert.equal(JSON.parse(sent[0].body).language,lang);
    assert.deepEqual(await traces(page,[forms.register.email,forms.register.password]),[]);
    // The code step shows the typed address. It lives in the page only, so the traces above stay empty.
    assert.equal(await page.getByText(w.typed+" · "+forms.register.email,{exact:true}).count(),1);
    const opens = await now(page)+60_000;
    // Its name is the same shut and open, so a screen reader hears no count.
    const again = page.getByRole("button",{name:w.again,exact:true}), resent = () => sent.filter(item => item.path === "/auth/register/resend");
    assert.ok(await again.isDisabled());
    near(await left(again),await until(page,opens));
    await listen(page);
    await page.clock.fastForward(30_000);
    near(await left(again),await until(page,opens));
    // The count follows the clock, not the number of ticks: a tab whose timers slept is right on its next tick.
    await page.clock.setSystemTime(await now(page)+20_000);
    await page.clock.runFor(1000);
    near(await left(again),await until(page,opens));
    assert.ok(await until(page,opens) < 11);
    await page.clock.fastForward(11_000);
    await page.waitForFunction(name => [...document.querySelectorAll("main button:enabled")].some(node => node.textContent === name),w.again);
    assert.equal(await page.evaluate(() => window.told),0);
    // Two presses send one request, and it has no body.
    await page.locator("input[name=code]").fill("1234");
    await again.evaluate(node => { node.click(); node.click(); });
    await page.getByRole("status").filter({hasText:w.resent}).waitFor();
    assert.deepEqual(resent().map(item => [item.body,item.type]),[[null,null]]);
    assert.ok(await again.isDisabled());
    near(await left(again),await until(page,await now(page)+60_000));
    assert.equal(await page.locator("input[name=code]").inputValue(),"");
    assert.equal(await focused(page),"code");
    // The minute that follows tells nothing more.
    await listen(page);
    await page.clock.fastForward(30_000);
    await page.clock.fastForward(31_000);
    assert.equal(await page.evaluate(() => window.told),0);
    // A code that could not go leaves the step and the button as they were.
    await again.click();
    await page.getByRole("status").filter({hasText:w.failed}).waitFor();
    assert.ok(await page.evaluate(() => window.told) > 0);
    assert.equal(await focused(page),"status");
    await page.locator("input[name=code]").waitFor();
    assert.ok(await again.isEnabled());
    // A limit shuts the button for the wait it names.
    await again.click();
    await page.getByRole("status").filter({hasText:w.soon}).waitFor();
    assert.ok(await again.isDisabled());
    const shut = await now(page)+45_000;
    near(await left(again),await until(page,shut));
    // A reload keeps the wait the limit named.
    await page.clock.fastForward(10_000);
    await page.reload(); await settled(page);
    await heading(page,w.verify);
    // A reloaded page no longer knows the address and shows no line for it.
    assert.equal(await page.getByText(w.typed,{exact:false}).count(),0);
    assert.ok(await again.isDisabled());
    near(await left(again),await until(page,shut));
    await page.clock.fastForward(36_000);
    await page.waitForFunction(name => [...document.querySelectorAll("main button:enabled")].some(node => node.textContent === name),w.again);
    // Ten minutes after it left, the code is over. The step stays.
    await page.clock.fastForward(600_000);
    await page.getByRole("status").filter({hasText:told[lang].expired}).waitFor();
    await page.locator("input[name=code]").waitFor();
    assert.equal(await page.getByText(w.old).count(),0);
    // The registration itself is over. Its form comes back and says why.
    await again.click();
    await page.getByRole("status").filter({hasText:told[lang].code}).waitFor();
    await page.locator("input[name=username]").waitFor();
    assert.equal(await focused(page),"status");
    assert.equal(await page.locator("input[name=code]").count(),0);
    assert.equal(resent().length,4);
    assert.equal(await page.evaluate(() => history.state?.check),undefined);
    await ctx.close();
  });
  check("a step keeps its place over a reload, the history and the other language, "+lang,async () => {
    const {ctx,page} = await flow(lang,"register",{"/auth/register":202,"/auth/password/forgot":202},true);
    const again = name => page.getByRole("button",{name,exact:true});
    await fill(page,"register");
    await page.locator("button[type=submit]:enabled").click();
    await heading(page,w.verify);
    const opens = await now(page)+60_000;
    await page.clock.fastForward(20_000);
    // The count goes on from where it was.
    await page.reload(); await settled(page);
    await heading(page,w.verify);
    near(await left(again(w.again)),await until(page,opens));
    assert.ok(await until(page,opens) < 41);
    await page.goto(address("/"+lang)); await settled(page);
    await page.goBack(); await settled(page);
    await heading(page,w.verify);
    await page.goForward(); await settled(page);
    await page.goBack(); await settled(page);
    await heading(page,w.verify);
    await page.locator("header a[hreflang]").click();
    await page.waitForURL(url => url.pathname === "/"+other+"/register"); await settled(page);
    await heading(page,said[other].verify);
    near(await left(again(said[other].again)),await until(page,opens));
    assert.equal(await focused(page),"code");
    // The step moved with the reader: the entry left behind shows its form again.
    await page.goBack(); await settled(page);
    await page.locator("input[name=username]").waitFor();
    assert.equal(await page.locator("input[name=code]").count(),0);
    await page.goForward(); await settled(page);
    await heading(page,said[other].verify);
    // A click that opens another tab carries nothing and leaves the step where it is.
    const [tab] = await Promise.all([ctx.waitForEvent("page"),page.locator("header a[hreflang]").click({modifiers:["Control"]})]);
    await tab.waitForLoadState();
    await tab.close();
    assert.deepEqual(await page.evaluate(() => [sessionStorage.getItem("catalog.entry.step"),history.state?.check?.step]),[null,"email"]);
    // The two steps of a reset, the same way.
    await page.goto(address("/"+lang+"/login")); await settled(page);
    await page.getByRole("link",{name:w.forgot,exact:true}).click();
    await heading(page,w.address);
    await page.reload(); await settled(page);
    await heading(page,w.address);
    await page.locator("input[name=email]").fill(secret.email);
    await page.locator("button[type=submit]:enabled").click();
    await heading(page,w.fresh);
    await page.locator("input[name=password]").fill(secret.password);
    await page.reload(); await settled(page);
    await heading(page,w.fresh);
    await page.locator("header a[hreflang]").click();
    await page.waitForURL(url => url.pathname === "/"+other+"/login"); await settled(page);
    await heading(page,said[other].fresh);
    assert.deepEqual(await traces(page,[secret.email,secret.password]),[]);
    // The page no longer knows the address, so a new code starts at the address step.
    await page.clock.fastForward(61_000);
    await again(said[other].again).click();
    await heading(page,said[other].address);
    assert.deepEqual([await focused(page),await page.locator("input[name=email]").inputValue()],["email",""]);
    // The way back to the sign-in form leaves no half step behind.
    await page.getByRole("link",{name:said[other].back,exact:true}).click();
    await heading(page,said[other].enter);
    assert.equal(await focused(page),"identifier");
    assert.equal(await page.evaluate(() => history.state?.check),undefined);
    await page.goto(address("/"+other)); await settled(page);
    await page.goBack(); await settled(page);
    await heading(page,said[other].enter);
    assert.equal(await page.getByRole("status").filter({hasText:/\S/}).count(),0);
    await ctx.close();
  });
  check("a reset asks for its new code with the address it has and meets the human check, "+lang,async () => {
    const {ctx,page,sent} = await flow(lang,"login",{"/auth/password/forgot":count => count === 2 ? human : 202},true);
    await page.route("https://challenges.cloudflare.com/**",route => route.fulfill({contentType:"text/javascript",body:widget}));
    await toReset(page,w);
    const again = page.getByRole("button",{name:w.again,exact:true});
    for (const name of ["password","confirmation"]) await page.locator("input[name="+name+"]").fill(secret.password);
    await page.locator("input[name=code]").fill("ABCD");
    await page.clock.fastForward(61_000);
    // The reader leaves the tab for the mail and comes back. The page reads the account again and the form stays as it was.
    const read = page.waitForResponse(response => new URL(response.url()).pathname === "/api/v1/me");
    await away(page);
    await read;
    await settled(page);
    assert.deepEqual(await page.locator("main form input").evaluateAll(fields => fields.map(field => field.value)),["ABCD",secret.password,secret.password]);
    await again.click();
    await page.getByText(words[lang].ask,{exact:true}).waitFor();
    // The human check stands with the button it belongs to, and the button waits for its answer.
    await page.waitForFunction(() => window.widgets?.length === 1);
    assert.ok(await again.isEnabled());
    await page.evaluate(() => window.widgets[0].options["expired-callback"]());
    await page.getByRole("alert").filter({hasText:words[lang].expired}).waitFor();
    assert.ok(await again.isDisabled());
    assert.ok(await page.locator("button[type=submit]").isEnabled());
    await page.evaluate(() => window.widgets[0].options.callback("answer 1"));
    await again.click();
    await page.getByRole("status").filter({hasText:w.resent}).waitFor();
    assert.deepEqual(sent.map(item => JSON.parse(item.body)),[{email:secret.email,language:lang},{email:secret.email,language:lang},
      {email:secret.email,language:lang,captcha:"answer 1"}]);
    assert.deepEqual([await page.locator("input[name=code]").inputValue(),await focused(page)],["","code"]);
    for (const name of ["password","confirmation"]) assert.equal(await page.locator("input[name="+name+"]").inputValue(),secret.password,name);
    assert.ok(await again.isDisabled());
    // One press leads back to the address, which is still there.
    await page.getByRole("link",{name:w.change,exact:true}).click();
    await heading(page,w.address);
    assert.deepEqual([await focused(page),await page.locator("input[name=email]").inputValue()],["email",secret.email]);
    // Another address replaces the first one, in the request and on the code step.
    const second = "another.reader@example.invalid";
    await page.locator("input[name=email]").fill(second);
    await page.locator("button[type=submit]:enabled").click();
    await heading(page,w.fresh);
    assert.equal(JSON.parse(sent.at(-1).body).email,second);
    assert.deepEqual([await page.getByText(w.typed+" · "+second,{exact:true}).count(),await page.getByText(secret.email).count()],[1,0]);
    await ctx.close();
  });
  check("a new code that answers while the reader leaves writes no step back, "+lang,async () => {
    const {ctx,page} = await flow(lang,"register",{"/auth/register":202},true);
    const gates = {}, held = name => new Promise(open => { gates[name] = open; }), answer = held("answer"), leaving = held("leaving");
    await page.route(url => url.pathname === "/auth/register/resend",async route => {
      await answer;
      await route.fulfill({status:202,headers:quiet,body:""}).catch(() => {});
    });
    await page.route(url => url.pathname === "/"+lang+"/login",async route => { await leaving; await route.fallback(); });
    await fill(page,"register");
    await page.locator("button[type=submit]:enabled").click();
    await heading(page,w.verify);
    await page.clock.fastForward(61_000);
    const began = await now(page), ended = Promise.race(["requestfailed","requestfinished"].map(name =>
      page.waitForEvent(name,{predicate:request => new URL(request.url()).pathname === "/auth/register/resend",timeout:10_000})));
    await page.getByRole("button",{name:w.again,exact:true}).click();
    // The sign-in page is on its way when the code's answer arrives.
    await page.getByRole("link",{name:w.back,exact:true}).click({noWaitAfter:true});
    gates.answer();
    // A request the page gave up can do nothing more. One that was answered gets the time to act on its answer.
    if (!(await ended).failure())
      await page.waitForFunction(began => history.state?.check?.sent > began,began,{timeout:3000,polling:100}).catch(() => {});
    gates.leaving();
    await page.waitForURL(url => url.pathname === "/"+lang+"/login"); await settled(page);
    await page.goBack(); await settled(page);
    await page.locator("input[name=username]").waitFor();
    assert.equal(await page.locator("input[name=code]").count(),0);
    await ctx.close();
  });
  // Each refusal stands once, under the field it names. The field has the focus and every field keeps its text.
  const refuses = async (page,mode,rows) => {
    for (const [field,text] of rows) {
      // The same refusal twice is told twice: the message is a new one, not the one that still stood there.
      await page.evaluate(() => document.querySelector("#access-error")?.setAttribute("data-old",""));
      await page.locator("button[type=submit]:enabled").click();
      await page.locator("#access-error:not([data-old])").filter({hasText:text}).waitFor();
      assert.equal(await page.getByRole("alert").count(),1,text);
      await under(page,field);
      for (const [name,value] of Object.entries(forms[mode])) assert.equal(await page.locator("input[name="+name+"]").inputValue(),value,name);
    }
  };
  for (const registration of ["open","closed"]) check("signing in says whether the account or the password is wrong, "+lang+" "+registration,async () => {
    const nobody = refusal(401,"account_not_found"), wrong = refusal(401,"password_wrong"), replies = [nobody,nobody,wrong,wrong,refusal(401,"something_new"),401];
    const {ctx,page} = await flow(lang,"login",{"/auth/login":count => replies[count-1]},false,{registration});
    await fill(page,"login");
    // The way to a new account stands on the page only while there is one. No message offers it.
    const offers = () => page.locator("main").getByText(w.create,{exact:false}).count(), before = await offers();
    assert.equal(before,registration === "open" ? 1 : 0);
    await refuses(page,"login",[["identifier",w.unknown],["identifier",w.unknown],["password",w.mistyped],["password",w.mistyped]]);
    assert.equal(await offers(),before);
    // A reason that the page does not know, and none at all, get the general words and no field.
    for (let time = 0; time < 2; time++) {
      await Promise.all([page.waitForResponse(reply => new URL(reply.url()).pathname === "/auth/login"),page.locator("button[type=submit]:enabled").click()]);
      await page.getByRole("status").filter({hasText:w.denied}).waitFor();
      assert.equal(await page.getByRole("alert").count(),0);
    }
    await ctx.close();
  });
  check("a registration says what is taken and when no code went out, "+lang,async () => {
    const first = [refusal(409,"username_taken"),refusal(409,"email_taken"),refusal(503,"mail_failed"),202], later = [refusal(503,"mail_failed"),refusal(409,"email_taken")];
    const {ctx,page,sent} = await flow(lang,"register",{"/auth/verify-email":refusal(409,"username_taken"),"/auth/register":count => first[Math.min(count,first.length)-1],"/auth/register/resend":count => later[count-1]},true);
    await fill(page,"register");
    await refuses(page,"register",[["username",w.named],["email",w.known]]);
    // Nothing was sent, so the form stays as it is and its button is open at once.
    await page.locator("button[type=submit]:enabled").click();
    await page.getByRole("status").filter({hasText:w.unsent}).waitFor();
    assert.equal(await page.locator("input[name=email]").inputValue(),forms.register.email);
    await page.locator("button[type=submit]:enabled").click();
    await heading(page,w.verify);
    // A new code that did not go out may be asked for again without a wait.
    await page.clock.fastForward(61_000);
    const again = page.getByRole("button",{name:w.again});
    await again.click();
    await page.getByRole("status").filter({hasText:w.unsent}).waitFor();
    assert.equal(await again.isEnabled(),true);
    await again.click();
    // The address got an account in the meantime. The code step is over and the form is back.
    await heading(page,w.create);
    await page.getByRole("status").filter({hasText:w.known}).waitFor();
    assert.equal(sent.filter(item => item.path.endsWith("resend")).length,2);
    // The same when the right code comes too late: the name went to somebody who confirmed first.
    await fill(page,"register");
    await page.locator("button[type=submit]:enabled").click();
    await heading(page,w.verify);
    await page.locator("input[name=code]").fill(secret.code);
    await page.locator("button[type=submit]:enabled").click();
    await heading(page,w.create);
    await page.getByRole("status").filter({hasText:w.named}).waitFor();
    await ctx.close();
  });
  check("a reset is told at once that no account has the address, "+lang,async () => {
    const replies = [refusal(404,"account_not_found"),limit(600),refusal(503,"mail_failed"),202,refusal(404,"account_not_found")];
    const {ctx,page} = await flow(lang,"login",{"/auth/password/forgot":count => replies[count-1]},true);
    await page.getByRole("link",{name:w.forgot,exact:true}).click();
    await page.locator("input[name=email]").fill(secret.email);
    await page.locator("button[type=submit]:enabled").click();
    await page.getByRole("alert").filter({hasText:w.nobody}).waitFor();
    await under(page,"email");
    // An account that came through Google has no password here. The same message says where it signs in.
    assert.equal(await page.getByRole("alert").innerText(),w.nobody+" "+w.google);
    await page.locator("button[type=submit]:enabled").click();
    await page.getByRole("status").filter({hasText:w.ten}).waitFor();
    await page.locator("button[type=submit]:enabled").click();
    await page.getByRole("status").filter({hasText:w.unsent}).waitFor();
    assert.deepEqual([await page.locator("input[name=email]").inputValue(),await page.getByRole("alert").count()],[secret.email,0]);
    await page.locator("button[type=submit]:enabled").click();
    await heading(page,w.fresh);
    // The same words when the account went away before the new code. This step has no field for the address.
    await page.clock.fastForward(61_000);
    await page.getByRole("button",{name:w.again}).click();
    await page.getByRole("status").filter({hasText:w.nobody}).waitFor();
    await ctx.close();
  });
}
for (const lang of ["tr","en"]) for (const registration of [undefined,"closed"])
  check("a Google account that nobody registered is told so in the visitor's language, "+lang+" "+(registration ?? "open"),async () => {
    const w = said[lang], ctx = await site.context("guest",{registration}), page = await ctx.newPage();
    await page.goto(address("/"+lang+"/login")); await settled(page);
    // The form says in which language the answer has to come back.
    assert.equal(await page.locator("form[action='/auth/google'] input[name=language]").getAttribute("value"),lang);
    await page.goto(address("/tr")); await page.goto(address("/"+lang+"/login")+"#unregistered"); await settled(page);
    const line = page.getByRole("status").filter({hasText:w.stranger});
    await line.waitFor();
    // The way to an account is named only while there is one.
    assert.equal(await line.innerText(),registration ? w.stranger : w.stranger+" "+w.invite);
    assert.ok(!page.url().includes("unregistered"),page.url());
    await ctx.close();
  });
for (const [width,height] of [[1440,900],[390,844]])
  check("the sign-in button stays on the first screen under the forgot link, "+width+"x"+height,async () => {
    const ctx = await site.context("guest",{viewport:{width,height},hasTouch:width < 500});
    const page = await ctx.newPage();
    await page.goto(address("/tr/login")); await settled(page);
    const boxes = await page.evaluate(name => {
      const box = node => { const {top,bottom,height} = node.getBoundingClientRect(); return {top,bottom,height}; };
      return {link:box([...document.querySelectorAll("main form a")].find(node => node.textContent === name)),
        field:box(document.querySelector("input[name=password]")),send:box(document.querySelector("main form button[type=submit]")),height:innerHeight};
    },said.tr.forgot);
    assert.ok(boxes.link.top >= boxes.field.bottom && boxes.link.bottom <= boxes.send.top && boxes.link.height >= 44,JSON.stringify(boxes));
    assert.ok(boxes.send.bottom <= boxes.height,JSON.stringify(boxes));
    await ctx.close();
  });

// Where the picture and the form stand. Read in the page, so the numbers are what a reader sees.
const stand = () => {
  const box = node => { const {left,top,right,bottom} = node.getBoundingClientRect(); return {left,top,right,bottom}; };
  const words = node => { const range = document.createRange(); range.selectNodeContents(node); return box(range); };
  const heading = document.querySelector("main h1"), figure = document.querySelector("main figure"), art = figure.querySelector("[data-portrait]");
  // The picture drifts up and down. Its place at rest is what the page laid out.
  const rest = top => ({...box(art),top,bottom:top+art.offsetHeight});
  // The first thing to fill in: the question of the age where there is one, or the first field.
  const field = document.querySelector("main input[type=checkbox][name=adult]")?.closest("label") ??
    document.querySelector("main form input:not([type=checkbox],[type=hidden])");
  return {width:document.documentElement.clientWidth,height:innerHeight,wide:document.documentElement.scrollWidth,
    header:box(document.querySelector("header")),heading:box(heading),card:box(heading.closest("main figure ~ *")),field:box(field),
    send:box([...document.querySelectorAll("main form button")].at(-1)),
    figure:box(figure),art:rest(box(figure).top+art.offsetTop),sky:box(figure.querySelector("[data-nebula]")),
    caption:box(figure.querySelector("figcaption")),name:words(figure.querySelector("figcaption strong")),note:words(figure.querySelector("figcaption small"))};
};
const middle = box => (box.left+box.right)/2;
check("a tap shows a password and leaves the keyboard on its field",async () => {
  const w = said.tr, ctx = await site.context("guest",{viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  const page = await ctx.newPage();
  await page.goto(address("/tr/login"));
  await settled(page);
  const field = page.locator("input[name=password]"), eye = page.getByRole("button",{name:w.show+w.secret,exact:true});
  await field.tap();
  await page.keyboard.type("synthetic phrase");
  await eye.tap();
  assert.deepEqual([...await field.evaluate(node => [node.type,node.value,document.activeElement === node]),await eye.getAttribute("aria-pressed")],
    ["text","synthetic phrase",true,"true"]);
  await ctx.close();
});
const standing = async (lang,mode,width,height,run) => {
  const ctx = await site.context("guest",{viewport:{width,height},hasTouch:true});
  try {
    const page = await ctx.newPage();
    await page.goto(address("/"+lang+"/"+mode));
    await settled(page);
    const seen = await page.evaluate(stand);
    assert.ok(seen.wide <= seen.width,"sideways scroll "+JSON.stringify(seen));
    run(seen,JSON.stringify(seen));
  } finally { await ctx.close(); }
};
// A phone on its side is 320 to 430 px tall. The form must be usable without scrolling past a picture.
for (const [lang,mode] of [["tr","login"],["en","register"]])
  for (const [width,height] of [[568,320],[640,400],[667,375],[720,520],[800,360],[844,390]])
    check("a phone on its side shows the heading and the first field, "+lang+" "+mode+" "+width+"x"+height,() =>
      standing(lang,mode,width,height,({header,heading,card,field,figure,art,sky,caption,name},all) => {
        assert.ok(card.top >= header.bottom-1 && heading.top >= header.bottom && field.bottom <= height,"first screen "+all);
        if (width > 720) return;
        // The picture stands beside the form, clear of the header, with its name under it and its sky behind it.
        assert.ok(figure.right <= card.left-8 && card.right-figure.left >= .9*(width-15),"side by side "+all);
        // The drift is 5 px each way.
        assert.ok(art.top-5 >= header.bottom && caption.top >= art.bottom-1 && name.bottom <= height,"picture and name "+all);
        assert.ok(Math.abs(middle(name)-middle(art)) <= 2,"name under the picture "+all);
        assert.ok(Math.abs((sky.top+sky.bottom)-(art.top+art.bottom)) <= 4 && sky.left < art.left && sky.right > art.right,"sky "+all);
      }));
for (const [width,height] of [[320,800],[390,844],[720,1000]])
  check("the note of the picture ends above the sheet of the form, "+width+"x"+height,() =>
    standing("tr","login",width,height,({card,note},all) => assert.ok(note.bottom <= card.top-2,"note "+all)));
// The page draws its heading before it knows the reader. The answer must not move it.
for (const [width,height] of [[568,320],[800,360],[844,390]])
  check("the heading keeps its place when the account answer arrives, "+width+"x"+height,async () => {
    let answer;
    const held = new Promise(done => { answer = done; });
    const ctx = await site.context("guest",{viewport:{width,height},hasTouch:true},async (request,url) => { if (url.pathname === "/api/v1/me") await held; });
    try {
      const page = await ctx.newPage();
      await page.goto(address("/tr/login"));
      const heading = page.locator("main h1:visible");
      await heading.waitFor();
      const place = () => heading.evaluate(node => [Math.round(node.getBoundingClientRect().top),getComputedStyle(node).fontSize]);
      const waiting = await place();
      assert.equal(await page.locator("main form").count(),0);
      answer();
      await page.locator("main form input").first().waitFor();
      await settled(page);
      assert.deepEqual(await place(),waiting);
    } finally { await ctx.close(); }
  });
// The waiting sheet stands where the form will stand, whatever the height of that form: beside the picture and under it.
for (const [width,height] of [[1280,800],[1920,1080],[900,1000],[820,1180],[768,1024],[390,844]]) for (const mode of ["login","register"])
  check("the heading keeps its place and its width when the account answer arrives, "+mode+" "+width+"x"+height,async () => {
    let answer;
    const held = new Promise(done => { answer = done; });
    const ctx = await site.context("guest",{viewport:{width,height}},async (request,url) => { if (url.pathname === "/api/v1/me") await held; });
    try {
      const page = await ctx.newPage();
      await page.goto(address("/tr/"+mode));
      const heading = page.locator("main h1:visible");
      await heading.waitFor();
      const place = () => heading.evaluate(node => { const { left, top, width } = node.getBoundingClientRect(); return [left,top,width]; });
      // The corner and the shadow of the card that holds the heading.
      const look = () => heading.evaluate(node => { const { borderTopLeftRadius, boxShadow } = getComputedStyle(node.closest("[class*=sheet]")); return [borderTopLeftRadius,boxShadow]; });
      const waiting = await place(), before = await look();
      const ground = await heading.evaluate(node => getComputedStyle(node.closest("[class*=sheet]")).backgroundImage);
      assert.equal(await page.locator("main form").count(),0);
      answer();
      await page.locator("main form input").first().waitFor();
      await settled(page);
      const shown = await place();
      assert.ok(shown.every((value,i) => Math.abs(value-waiting[i]) <= 1),JSON.stringify({waiting,shown}));
      // The waiting sheet and the form are one card: the same corner and the same shadow.
      assert.deepEqual(before,await look());
      assert.ok(parseFloat(before[0]) >= 17 && !before[1].includes(" 0px 0px 0px 1px"),JSON.stringify(before));
      // Under the picture of a phone the waiting sheet overlaps nothing, so it is not see-through. Beside the picture it fades like the form.
      assert.equal(ground === "none",width < 721,ground);
      if (width < 721) return;
      // From 721 px the form starts at the top edge of the picture.
      const tops = await page.evaluate(() => [document.querySelector("main figure"),document.querySelector("main form").closest("[class*=sheet]")].map(node => node.getBoundingClientRect().top));
      assert.ok(Math.abs(tops[0]-tops[1]) <= 1,JSON.stringify({tops}));
    } finally { await ctx.close(); }
  });
// A tall tablet has spare room under the form. A share of it stands above the form, up to a limit.
// A screen without spare room gets none. A screen wide enough for the larger picture keeps its form in place, however tall it is.
for (const theme of ["light","dark"])
  check("the button for a new code stands still while it counts and stays readable while it is shut, "+theme,async () => {
    const {ctx,page} = await flow("tr","register",{"/auth/register":202},true), w = said.tr;
    if (theme === "dark") await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
    await fill(page,"register");
    await page.locator("button[type=submit]:enabled").click();
    await heading(page,w.verify);
    const again = page.getByRole("button",{name:w.again,exact:true}), rows = [];
    const look = () => again.evaluate(node => {
      const light = color => color.match(/[\d.]+/g).slice(0,3).map(v => v/255).map(v => v <= .04045 ? v/12.92 : ((v+.055)/1.055)**2.4)
        .reduce((sum,v,i) => sum+v*[.2126,.7152,.0722][i],0);
      let solid = 1, paper = "";
      for (let part = node; part; part = part.parentElement) {
        const css = getComputedStyle(part);
        solid *= css.opacity;
        if (!paper && part !== node && /^rgb\(/.test(css.backgroundColor)) paper = css.backgroundColor;
      }
      const [low,high] = [getComputedStyle(node.querySelector("span")).color,paper].map(light).sort((a,b) => a-b), box = node.getBoundingClientRect();
      const form = node.parentElement.querySelector("form").getBoundingClientRect();
      return {x:box.x,width:box.width,form:form.width,shut:node.disabled,time:node.querySelector("span").textContent,solid,contrast:(high+.05)/(low+.05)};
    });
    for (let step = 0; step < 7; step++) { rows.push(await look()); await page.clock.fastForward(9000); }
    const note = theme+" "+JSON.stringify(rows);
    // The digits changed and the button did not. A shut button says so with its time, in full ink.
    assert.ok(new Set(rows.map(row => row.time)).size === 7 && rows.every(row => row.shut),note);
    for (const key of ["x","width"]) assert.ok(Math.max(...rows.map(row => row[key]))-Math.min(...rows.map(row => row[key])) <= 1,"moves "+note);
    assert.ok(rows.every(row => Math.abs(row.width-row.form) <= 1),"narrow "+note);
    assert.ok(rows.every(row => row.solid === 1 && row.contrast >= 4.5),"faint "+note);
    await ctx.close();
  });
check("a tall tablet leaves room above the form and keeps the register button in sight",async () => {
  const seen = {};
  for (const [mode,width,height] of [["login",820,1180],["login",820,1024],["register",820,1180],["login",820,1400],["login",1024,1100],["login",1024,1366]])
    await standing("tr",mode,width,height,({header,card,send}) => { seen[mode+" "+width+"x"+height] = { above:Math.round(card.top-header.bottom), send:Math.round(send.bottom) }; });
  const tall = seen["login 820x1180"].above, square = seen["login 820x1024"].above;
  assert.ok(tall >= 100 && square <= 40 && tall-square >= 70 && tall-square <= 86,JSON.stringify(seen));
  assert.ok(seen["register 820x1180"].above === tall && seen["register 820x1180"].send <= 1180,JSON.stringify(seen));
  assert.ok(Math.abs(seen["login 820x1400"].above-154) <= 3 && Math.abs(seen["login 1024x1366"].above-seen["login 1024x1100"].above) <= 2,JSON.stringify(seen));
});
// An upright phone keeps the picture above the form, also the short one of 480 px.
for (const [width,height] of [[390,844],[320,480]])
  check("an upright phone keeps the picture above the form, "+width+"x"+height,() =>
    standing("tr","login",width,height,({heading,field,art},all) => {
      assert.ok(art.top < heading.top && art.left < heading.right && heading.left < art.right,"above "+all);
      assert.ok(field.bottom <= height,"first screen "+all);
    }));
// A pressed button tells its own wait. The wave stands in it, and nothing else on the page changes.
const working = {tr:"Yükleniyor",en:"Loading"};
/** An answer that waits until the check lets it go. */
const held = () => { let give; const reply = new Promise(done => { give = done; }); return {reply,give}; };
const plain = status => ({status,headers:quiet,body:""});
/** Answers of one address that all wait. `give` lets the last one go. */
const queue = () => { let last; return {reply:() => (last = held()).reply,give:answer => last.give(answer)}; };
/** The box of every part of the sheet that holds the form, and what the button shows. */
const look = node => {
  const sheet = node.closest("[class*=sheet]"), box = part => { const {x,y,width,height} = part.getBoundingClientRect(); return [x,y+scrollY,width,height].map(Math.round).join(" "); };
  const waves = [...sheet.querySelectorAll("[data-signal]")], wave = node.querySelector("[data-signal]"), style = getComputedStyle(node), line = node.nextElementSibling;
  const inside = (small,large) => small.left >= large.left && small.right <= large.right && small.top >= large.top && small.bottom <= large.bottom;
  // The colours of the wave against the middle tone of a filled button.
  const light = hex => [1,3,5].map(at => parseInt(hex.slice(at,at+2),16)/255).map(v => v <= .04045 ? v/12.92 : ((v+.055)/1.055)**2.4).reduce((sum,v,i) => sum+v*[.2126,.7152,.0722][i],0);
  const contrast = names => Math.min(...names.map(name => { const [low,high] = [name,"--film-halo"].map(key => light(getComputedStyle(wave).getPropertyValue(key).trim())).sort((a,b) => a-b); return (high+.05)/(low+.05); }));
  return {clear:!!wave && contrast(["--wave","--wave-hi"]) >= 3,boxes:[sheet,...sheet.querySelectorAll("h1,form,label,input:not([type=hidden]),button,a,p:not(:empty)")].map(box),tall:document.documentElement.scrollHeight,
    waves:waves.length,here:!!wave && wave.getBoundingClientRect().width >= 60 && inside(wave.getBoundingClientRect(),node.getBoundingClientRect()),
    words:style.webkitTextFillColor !== "rgba(0, 0, 0, 0)" || style.textShadow !== "none",icon:[...node.querySelectorAll(":scope > svg")].some(icon => getComputedStyle(icon).opacity !== "0"),name:node.textContent.trim(),
    others:[...sheet.querySelectorAll("button:not([aria-label])")].filter(other => other !== node).every(other => other.disabled),
    marked:sheet.querySelectorAll("[aria-invalid]").length,told:[...sheet.querySelectorAll("p[role]:not(:empty)")].filter(part => part.checkVisibility({opacityProperty:true}) && getComputedStyle(part.firstElementChild ?? part).visibility === "visible").length,
    busy:node.getAttribute("aria-busy"),shut:node.disabled,faint:style.opacity,focus:document.activeElement === node ? "button" : document.activeElement.getAttribute("name"),
    line:!!line?.matches("[aria-live=polite]") && getComputedStyle(line).display !== "none" && line.offsetWidth <= 1,said:line?.textContent};
};
const sight = button => button.evaluate(look);
/** A button waits: every part of the page stands where it stood, and what the last answer said is out of sight. */
const waiting = (before,wait,lang,label,focus = "button") => {
  const note = label+" "+JSON.stringify({before,wait});
  assert.deepEqual([before.waves,before.words,before.busy,before.line,before.said],[0,true,null,true,""],"before "+note);
  assert.deepEqual([wait.waves,wait.here,wait.clear,wait.words,wait.icon,wait.name,wait.told,wait.marked],[1,true,true,false,false,before.name,0,0],note);
  assert.deepEqual([wait.busy,wait.shut,wait.faint,wait.others,wait.said,wait.focus],["true",false,"1",true,working[lang],focus],note);
  assert.deepEqual([wait.boxes,wait.tall],[before.boxes,before.tall],note);
};
/** Presses a button whose answer is held and presses it again in every way. `count` tells how many requests left. */
const waits = async (page,button,lang,count,label,focus) => {
  const handle = await button.elementHandle(), from = count();
  // A press makes the button a little smaller for a moment, so its box is read once that is over.
  const still = async () => { await page.mouse.move(2,2); await handle.evaluate(node => Promise.all(node.getAnimations().map(motion => motion.finished.catch(() => {})))); return sight(handle); };
  const before = await still();
  await handle.click({delay:120});
  await page.waitForFunction(node => node.querySelector("[data-signal]"),handle);
  waiting(before,await still(),lang,label,focus);
  // It is out of hearing as well: hidden from a screen reader, not only clear.
  assert.deepEqual([await page.getByRole("alert").count(),await page.locator("p[role=status][tabindex]").innerText()],[0,""],"heard "+label);
  // A second press, held down: the button does not give way under it.
  const at = await handle.boundingBox();
  await page.mouse.move(at.x+at.width/2,at.y+at.height/2);
  await page.mouse.down(); await page.waitForTimeout(300);
  const down = await sight(handle);
  assert.deepEqual([down.boxes,down.words],[before.boxes,false],"held down "+label);
  await page.mouse.up();
  await handle.evaluate(node => node.focus());
  for (const key of ["Enter","Space"]) await page.keyboard.press(key);
  await page.waitForTimeout(150);
  assert.equal(count(),from+1,"one request "+label);
  return {handle,before};
};
/** The button after a refusal: its words are back, it can be pressed again and the focus is on a part of the page. */
const rests = async (page,{handle,before},label) => {
  await page.waitForFunction(node => !node.querySelector("[data-signal]"),handle);
  const after = await sight(handle), note = label+" "+JSON.stringify(after);
  assert.deepEqual([after.waves,after.words,after.icon,after.busy,after.shut,after.said,after.told],[0,true,before.icon,null,false,"",1],note);
  assert.ok(await page.evaluate(() => document.activeElement !== document.body && !!document.activeElement.closest("main")),"the focus "+note);
};
/** A page that is about to leave answers no question from outside, so it tells by itself what a button shows. */
const reports = async (page,button) => {
  const looks = [];
  await page.exposeFunction("report",found => looks.push(found));
  await page.evaluate("window.look = "+look);
  await button.evaluate(node => { setInterval(() => window.report(window.look(node)),50); });
  return async (count = 8) => {
    for (const from = looks.length, end = Date.now()+8000; looks.length < from+count;) { assert.ok(Date.now() < end,"the page tells nothing"); await new Promise(done => setTimeout(done,20)); }
    return looks.at(-1);
  };
};
const dark = (page,theme) => page.evaluate(theme => { document.documentElement.dataset.theme = theme; },theme);
const status = (page,text) => page.getByRole("status").filter({hasText:text}).waitFor();
for (const mode of ["login","register"]) for (const [lang,width,height,theme] of [["tr",1280,800,"light"],["en",1280,1080,"dark"],["en",320,800,"light"],["tr",320,800,"dark"]])
  check("the pressed button waits in itself and sends once, "+mode+" "+lang+" "+width+" "+theme,async () => {
    const label = [mode,lang,width,theme].join(" "), slow = queue(), {ctx,page,sent} = await flow(lang,mode,{["/auth/"+mode]:slow.reply},false,{viewport:{width,height}});
    await dark(page,theme);
    await fill(page,mode);
    const send = page.locator("button[type=submit]"), count = () => sent.length, w = said[lang];
    let state = await waits(page,send,lang,count,"first "+label);
    // Enter in a field is a press as well.
    await page.locator("input[name=password]").press("Enter");
    await page.waitForTimeout(100);
    assert.equal(count(),1,label);
    slow.give(plain(500));
    await status(page,w.failed);
    await rests(page,state,label);
    // The next presses find the words of the last answer on the page: below the button, and above it under a field.
    state = await waits(page,send,lang,count,"after a failure "+label);
    const [reason,text] = mode === "login" ? ["password_wrong",w.mistyped] : ["username_taken",w.named];
    slow.give(refusal(401,reason));
    await page.getByRole("alert").filter({hasText:text}).waitFor();
    await rests(page,state,label);
    await waits(page,send,lang,count,"after a refusal "+label);
    await ctx.close();
  });
for (const [lang,theme] of [["tr","light"],["en","dark"]]) {
  const w = said[lang];
  check("each step after the first form waits in its own button, "+lang+" "+theme,async () => {
    const steps = ["/auth/password/forgot","/auth/password/reset","/auth/verify-email","/auth/register/resend","/auth/factor"], slow = Object.fromEntries(steps.map(path => [path,queue()]));
    const {ctx,page,sent} = await flow(lang,"login",{...Object.fromEntries(steps.map(path => [path,slow[path].reply])),"/auth/register":202,
      "/auth/login":{status:202,headers:quiet,json:{next:"authenticator"}}},true);
    const send = page.locator("button[type=submit]"), wait = (path,label,button = send,focus) => waits(page,button,lang,() => sent.filter(item => item.path === path).length,label,focus);
    const twice = async (path,label,text) => {
      for (const time of ["first","second"]) {
        // The same words twice are told twice: they are a new element, not the one that still stood there.
        await page.evaluate(() => document.querySelector("p[role=status][tabindex] span")?.setAttribute("data-old",""));
        const state = await wait(path,label+" "+time);
        slow[path].give(plain(401));
        await page.locator("p[role=status] span:not([data-old])").filter({hasText:text}).waitFor();
        await rests(page,state,label);
      }
    };
    await dark(page,theme);
    await page.getByRole("link",{name:w.forgot,exact:true}).click();
    await page.locator("input[name=email]").fill(secret.email);
    await wait(steps[0],"forgot");
    slow[steps[0]].give(plain(202));
    await heading(page,w.fresh);
    for (const [name,value] of [["code",secret.code],["password",secret.password],["confirmation",secret.password]]) await page.locator("input[name="+name+"]").fill(value);
    await twice(steps[1],"reset",w.wrong);
    await page.goto(address("/"+lang+"/register")); await settled(page); await dark(page,theme);
    await fill(page,"register");
    await send.click();
    await heading(page,w.verify);
    await page.locator("input[name=code]").fill(secret.code);
    // After its minute the button for a new code is open, so the press of the form has to shut it.
    await page.clock.fastForward(61_000);
    const again = page.getByRole("button",{name:w.again});
    await page.waitForFunction(node => !node.disabled,await again.elementHandle());
    await twice(steps[2],"email",w.wrong);
    for (const time of ["first","second"]) {
      const state = await wait(steps[3],"new code "+time,again,"code");
      slow[steps[3]].give(refusal(503,"mail_failed"));
      await status(page,w.unsent);
      await rests(page,state,"new code");
    }
    await page.goto(address("/"+lang+"/login")); await settled(page); await dark(page,theme);
    await fill(page,"login");
    await send.click();
    await page.locator("input[name=code]").fill("123456");
    await wait(steps[4],"authenticator");
    await ctx.close();
  });
  check("the Google button waits in itself while the browser leaves, "+lang+" "+theme,async () => {
    // The second way in is the one that has to be verified first.
    for (const search of ["","?verify=google"]) {
      const slow = held(), {ctx,page,sent} = await flow(lang,"login",{"/auth/google":() => slow.reply});
      await page.route("https://challenges.cloudflare.com/**",route => route.fulfill({contentType:"text/javascript",body:widget}));
      if (search) { await page.goto(address("/"+lang+"/login"+search)); await settled(page); }
      await dark(page,theme);
      const button = page.locator("form[action='/auth/google'] button");
      await page.waitForFunction(node => !node.disabled,await button.elementHandle());
      const next = await reports(page,button), box = await button.boundingBox(), press = () => page.mouse.click(box.x+box.width/2,box.y+box.height/2);
      const before = await next();
      await press(); await page.mouse.move(2,2);
      waiting(before,await next(),lang,"google "+search);
      await press(); await page.keyboard.press("Enter"); await page.keyboard.press("Space");
      assert.equal((await next()).busy,"true");
      assert.equal(sent.length,1);
      slow.give({status:200,headers:quiet,contentType:"text/html",body:"<title>elsewhere</title><style>@view-transition{navigation:auto}</style>"});
      await page.waitForFunction(() => document.title === "elsewhere");
      assert.equal(sent.length,1);
      await ctx.close();
    }
  });
  check("the button waits on after a sign-in until the next page is there, "+lang+" "+theme,async () => {
    const {ctx,page} = await flow(lang,"login",{"/auth/login":204}), slow = held();
    await dark(page,theme);
    await fill(page,"login");
    const next = await reports(page,page.locator("button[type=submit]")), before = await next();
    await page.route("**/*",async route => { if (route.request().isNavigationRequest()) await slow.reply; await route.fallback(); });
    await page.locator("input[name=password]").focus();
    await page.keyboard.press("Enter");
    waiting(before,await next(12),lang,"leaving","password");
    slow.give();
    await page.waitForURL(address("/"+lang));
    await ctx.close();
  });
  check("the human check ends the wait of the button and keeps its room, "+lang+" "+theme,async () => {
    const slow = queue(), {ctx,page,sent} = await flow(lang,"login",{"/auth/login":slow.reply}), send = page.locator("button[type=submit]");
    await page.route("https://challenges.cloudflare.com/**",route => route.fulfill({contentType:"text/javascript",
      body:"window.turnstile={render(node,options){node.style.height='65px';window.answer=()=>options.callback('synthetic');return '0'},remove(){}}"}));
    await dark(page,theme);
    await fill(page,"login");
    await waits(page,send,lang,() => sent.length,"before the check");
    slow.give({...human,body:JSON.stringify({code:"captcha_required",action:"login",siteKey:"test"})});
    await status(page,words[lang].ask);
    await page.waitForFunction(() => window.answer);
    const {waves,words:shown,busy,shut,said:heard,focus} = await sight(send);
    assert.deepEqual([waves,shown,busy,shut,heard,focus],[0,true,null,true,"",null]);
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute("role")),"status","the line that says what to do has the focus");
    await page.evaluate(() => window.answer());
    await page.waitForFunction(node => !node.disabled,await send.elementHandle());
    const state = await waits(page,send,lang,() => sent.length,"with the check on the page");
    assert.equal(JSON.parse(sent[1].body).captcha,"synthetic");
    slow.give(plain(500));
    await status(page,w.failed);
    await rests(page,state,"after the check");
    await ctx.close();
  });
}
check("a button stops waiting when the reader stops the page or opens a link beside it",async () => {
  const slow = held(), logins = [500,204], {ctx,page} = await flow("tr","login",{"/auth/google":() => slow.reply,"/auth/login":() => logins.shift() ?? slow.reply}), w = said.tr;
  const google = page.locator("form[action='/auth/google'] button"), send = page.locator("button[type=submit]").last(), open = button => sight(button).then(({waves,words,shut}) => [waves,words,shut]);
  // The stop button of the browser. The page presses it by itself once it leaves, because it answers nothing from then on.
  const stopped = [];
  await page.exposeFunction("report",found => stopped.push(found));
  await page.evaluate(() => navigation.addEventListener("navigate",event => { if (!event.destination.sameDocument) setTimeout(() => {
    const waited = !!document.querySelector("main button [data-signal]"); window.stop(); setTimeout(() => window.report(waited),100);
  },200); }));
  const over = async count => { for (const end = Date.now()+8000; stopped.length < count;) { assert.ok(Date.now() < end,"never stopped"); await new Promise(done => setTimeout(done,20)); } };
  const box = await google.boundingBox();
  await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
  await over(1);
  assert.deepEqual([stopped,await open(google),await open(send)],[[true],[0,true,false],[0,true,false]]);
  // A sign-in that worked after one that failed. The words of the failure do not come back with the page.
  await fill(page,"login");
  await send.click();
  await status(page,w.failed);
  await page.route("**/*",async route => { if (route.request().isNavigationRequest()) await slow.reply; await route.fallback(); });
  await page.locator("input[name=password]").focus();
  await page.keyboard.press("Enter");
  await over(2);
  assert.deepEqual([stopped,await open(google),await open(send),await page.locator("p[role=status][tabindex]").innerText()],[[true,true],[0,true,false],[0,true,false],""]);
  await page.unroute("**/*");
  // The link to a new account in another tab gives the request up. This page stays.
  await fill(page,"login");
  await send.click();
  await page.locator("main button [data-signal]").waitFor();
  const [other] = await Promise.all([ctx.waitForEvent("page"),page.locator("main").getByRole("link",{name:w.create,exact:true}).click({modifiers:["ControlOrMeta"]})]);
  await other.close();
  await page.waitForFunction(() => !document.querySelector("main button [data-signal]"));
  assert.deepEqual([await open(google),await open(send)],[[0,true,false],[0,true,false]]);
  await ctx.close();
});
check("the wave in a button stands still for a reader who asked for less motion",async () => {
  const seen = {};
  for (const reducedMotion of ["no-preference","reduce"]) {
    const {ctx,page} = await flow("tr","login",{"/auth/login":() => new Promise(() => {})},false,{reducedMotion});
    await fill(page,"login");
    await page.locator("button[type=submit]").click();
    const wave = page.locator("button[type=submit] canvas[data-painted]"), picture = () => wave.evaluate(node => node.toDataURL());
    await wave.waitFor();
    // The wave is drawn twice as it appears, the second time by the watcher of its size. Both are over after two frames.
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    const first = await picture();
    await page.waitForTimeout(250);
    seen[reducedMotion] = first === await picture();
    await ctx.close();
  }
  assert.deepEqual(seen,{"no-preference":false,reduce:true});
});
for (const colorScheme of ["light","dark"]) check("forced colours show the wave alone and in the colour of the system, "+colorScheme,async () => {
  const {ctx,page} = await flow("tr","login",{"/auth/login":() => new Promise(() => {})},false,{forcedColors:"active",colorScheme,reducedMotion:"reduce"});
  await fill(page,"login");
  await page.locator("button[type=submit]").click();
  await page.locator("button[type=submit] [data-signal] svg").waitFor();
  const {face,fill:letters,ink,drawn} = await page.locator("button[type=submit]").evaluate(node => {
    const probe = document.createElement("i"), wave = node.querySelector("[data-signal]"), shown = [...wave.children].filter(part => part.checkVisibility({visibilityProperty:true})).map(part => part.localName);
    probe.style.cssText = "color:ButtonText;background:ButtonFace"; node.append(probe);
    const system = getComputedStyle(probe), found = {face:system.backgroundColor,fill:getComputedStyle(node).webkitTextFillColor,ink:system.color}; probe.remove();
    return {...found,drawn:[...shown,...new Set([...wave.querySelectorAll("stop")].map(stop => getComputedStyle(stop).stopColor))].join(" ")};
  });
  assert.deepEqual([letters,drawn],[face,"svg "+ink]);
  assert.notEqual(face,ink);
  await ctx.close();
});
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
