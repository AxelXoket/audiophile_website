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
  check("a refused registration field shows its message under that field, "+lang,async () => {
    // Each value passes the browser's own check, so the page's message is the one that answers.
    for (const [name,value] of [["username","ab"],["email","listener@host"],["password","short"],["confirmation","another synthetic password"]]) {
      const {ctx,page} = await visit("/"+lang+"/register");
      await fill(page,"register");
      await page.locator("input[name="+name+"]").fill(value);
      await page.locator("button[type=submit]:enabled").click();
      await page.getByRole("alert").first().waitFor({timeout:3000});
      assert.equal(await page.getByRole("alert").count(),1,name);
      const place = await page.evaluate(name => {
        const box = node => { const {top,bottom} = node.getBoundingClientRect(); return {top:Math.round(top),bottom:Math.round(bottom)}; };
        const fields = [...document.querySelectorAll("main form input:not([type=hidden],[type=checkbox])")], field = fields.find(item => item.name === name);
        const next = fields[fields.indexOf(field)+1] ?? document.querySelector("main form button[type=submit]");
        return {field:box(field),message:box(document.getElementById(field.getAttribute("aria-describedby"))),next:box(next),focused:document.activeElement === field};
      },name);
      assert.ok(place.focused,name);
      // The message follows its own field and stands before the next one.
      assert.ok(place.message.top >= place.field.bottom && place.message.bottom <= place.next.top,name+" "+JSON.stringify(place));
      await ctx.close();
    }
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

// Where the picture and the form stand. Read in the page, so the numbers are what a reader sees.
const stand = () => {
  const box = node => { const {left,top,right,bottom} = node.getBoundingClientRect(); return {left,top,right,bottom}; };
  const words = node => { const range = document.createRange(); range.selectNodeContents(node); return box(range); };
  const heading = document.querySelector("main h1"), figure = document.querySelector("main figure"), art = figure.querySelector("[data-portrait]");
  // The picture drifts up and down. Its place at rest is what the page laid out.
  const rest = top => ({...box(art),top,bottom:top+art.offsetHeight});
  const field = [...document.querySelectorAll("main form input:not([type=checkbox],[type=hidden])")][0];
  return {width:document.documentElement.clientWidth,height:innerHeight,wide:document.documentElement.scrollWidth,
    header:box(document.querySelector("header")),heading:box(heading),card:box(heading.closest("main figure ~ *")),field:box(field),
    send:box([...document.querySelectorAll("main form button")].at(-1)),
    figure:box(figure),art:rest(box(figure).top+art.offsetTop),sky:box(figure.querySelector("[data-nebula]")),
    caption:box(figure.querySelector("figcaption")),name:words(figure.querySelector("figcaption strong"))};
};
const middle = box => (box.left+box.right)/2;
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
