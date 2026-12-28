import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { address, modelName, openSite, parallel, productReply, settled } from "./local-site.mjs";
import { memberReady } from "./screen-matrix.mjs";

// Member pages open with their own content. A button appears only for a choice or a retry.
const started = performance.now(), site = await openSite();
const headers = { "Cache-Control":"private, no-store", "X-Session-Scope":"F".repeat(64) };
const uuid = n => "00000000-0000-4000-8000-00000000000" + n;
const requests = count => ({headers:{...headers,"Content-Disposition":"attachment; filename=account.json"},
  json:{version:1,section:"requests",next:null,items:Array.from({length:count},(_,i) =>
    ({id:uuid(i+1),operation:"research",createdAt:"2026-12-20T12:00:00Z",variantIds:["one"],lang:"en",topics:[],maximum:null,
      destination:null,preferences:[]}))}});
const words = {
  tr:{list:"Oturumları göster",current:/Bu oturum/,alerts:"Takipleri getir",inbox:"Bildirimleri getir",read:"Okundu işaretle",save:"Takibi kaydet",out:"Çıkış yap",refresh:"Yeniden dene",
    open:"Oturum açık",history:"İstek geçmişi",library:"Araştırma kütüphanesi",empty:"Kütüphane boş.",catalog:"Kataloğa git",remove:"Takibi kaldır",
    invite:"Kişisel alanına erişmek için giriş yap.",closed:"Oturum kapalı",lost:"Hesap servisi şu an cevap vermiyor.",erase:"İsteği sil",
    unwatched:"Henüz takip yok.",silent:"Yeni bildirim yok.",setup:"Doğrulayıcı kur",confirm:"Doğrulayıcıyı onayla",gate:/etkin Premium/,
    noCollection:"Koleksiyon alınamadı",noPlan:"Üyelik alınamadı",noChoice:"Kayıt tercihi alınamadı"},
  en:{list:"List sessions",current:/Current session/,alerts:"List watches",inbox:"List notifications",read:"Mark read",save:"Save watch",out:"Sign out",refresh:"Retry",
    open:"Signed in",history:"Past requests",library:"Research library",empty:"No reports yet.",catalog:"Open catalog",remove:"Remove watch",
    invite:"Sign in to access your account.",closed:"Signed out",lost:"The account service is not answering right now.",erase:"Delete request",
    unwatched:"No watches yet.",silent:"No notifications.",setup:"Set up authenticator",confirm:"Confirm authenticator",gate:/active Premium/,
    noCollection:"Collection unavailable",noPlan:"Membership unavailable",noChoice:"History preference unavailable"}
};
/** An answer that waits until the scenario lets it go. */
function gate() {
  let open;
  const shut = new Promise(done => { open = done; });
  return {open,shut};
}
/** From here on, every control that changes, comes or goes in any drawn frame is noted by its words, and so is a page-wide wait. */
const watch = page => page.evaluate(() => {
  const all = () => document.querySelectorAll("button,input,select,header a,nav a"), state = node => [node.disabled,node.getAttribute("aria-busy"),node.textContent].join();
  const known = new Map([...all()].map(node => [node,[node.textContent.trim(),state(node)]]));
  window.noted = new Map(); window.waits = 0; window.frames = 0;
  (function look() {
    frames++;
    for (const [node,[name,was]] of known) if (!node.isConnected || state(node) !== was) noted.set(node,name);
    for (const node of all()) if (!known.has(node)) noted.set(node,"new "+node.textContent.trim());
    if ([...document.querySelectorAll("[role=status] [data-signal]")].some(node => node.checkVisibility())) waits++;
    requestAnimationFrame(look);
  })();
});
const noted = async page => {
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  const [names,waits,frames] = await page.evaluate(() => [[...window.noted.values()],window.waits,window.frames]);
  assert.ok(frames > 1);
  assert.equal(waits,0,"a wait of the whole page");
  return names.sort();
};
/** The button waits by itself: the wave stands in it, it keeps its box and the focus, and nothing else is shut. */
async function waiting(page,button,shut = 0) {
  await button.locator("[data-signal]").waitFor();
  assert.deepEqual(await button.evaluate(node => [node.getAttribute("aria-busy"),node.disabled,node === document.activeElement]),["true",false,true]);
  assert.equal(await page.locator("button:disabled").count(),shut);
}
const box = button => button.evaluate(node => { const {width,height} = node.getBoundingClientRect(); return [width,height]; });
const checks = [];
for (const lang of ["tr","en"]) {
  const w = words[lang], tr = lang === "tr";
  const check = (name,role,path,run,answer,options) => checks.push({name:lang+" "+name,async run() {
    const calls = [];
    const ctx = await site.context(role,{viewport:{width:1000,height:800},...options},async (request,url) => {
      if (url.pathname.startsWith("/api/v1/")) calls.push(request.method()+" "+url.pathname.slice(8));
      return answer?.(request,url,calls);
    });
    // No check reaches the desktop's clipboard. Every page gets a stand-in that keeps what it is handed.
    await ctx.addInitScript(() => { if (navigator.clipboard) { window.copied = []; navigator.clipboard.writeText = async text => { window.copied.push(text); }; } });
    const page = await ctx.newPage();
    page.on("dialog",dialog => dialog.accept());
    await page.goto(address("/"+lang+path));
    await settled(page);
    if (role !== "guest" && role !== "lost" && !/^(a|two) (missing part|failed list)/.test(name)) await memberReady(page,tr);
    const button = name => page.getByRole("button",{name,exact:true});
    await run({page,calls,button,text:value => page.getByText(value,{exact:true})});
    await ctx.close();
  }});

  check("sessions arrive without a button","free","/security",async ({page,button}) => {
    await page.getByText(w.current).waitFor();
    assert.equal(await button(w.list).count(),0);
    // Each of the two times says what it is.
    const [line,times] = await page.getByText(w.current).first().evaluate(node => [node.innerText,node.querySelectorAll("time").length]);
    assert.match(line,tr ? /^Bu oturum · Başlangıç .+ · Bitiş .+/ : /^Current session · Started .+ · Ends .+/);
    assert.equal(times,2);
  });
  for (const [path,api,label,result] of [["/security","sessions",w.list,w.current],["/history","research",w.library,w.empty],
    ["/watches","watchlist",w.alerts,w.unwatched],["/notifications","notifications",w.inbox,w.silent]]) {
    let refused = 0;
    check("a failed list offers a retry on "+path,"premium",path,async ({page,button}) => {
      await button(label).waitFor();
      // Another action on the page must not take the retry away.
      if (path === "/history") { await button(w.history).click(); await page.waitForTimeout(300); assert.equal(await button(label).count(),1); }
      await button(label).click();
      await page.getByText(result).waitFor();
      assert.equal(await button(label).count(),0);
    },(request,url) => {
      if (url.pathname === "/api/v1/"+api && !refused++) return {status:503,headers,body:""};
      if (url.pathname === "/api/v1/export") return requests(0);
    });
  }
  check("a new authenticator keeps the session list","free","/security",async ({page,button}) => {
    await page.getByText(w.current).waitFor();
    await button(tr ? "Sonraki oturumlar" : "Next sessions").click();
    await page.getByText(w.current).waitFor({state:"detached"});
    await button(w.setup).click();
    await page.locator("input[name=code]").fill("123456");
    await button(w.confirm).click();
    await page.locator("[data-recovery]").nth(7).waitFor();
    await page.getByText(w.current).waitFor();
    assert.equal(await button(w.list).count(),0);
  },(request,url) => url.pathname === "/api/v1/sessions" ? {headers,json:{hasMore:url.searchParams.get("page") === "1",items:[
    {current:url.searchParams.get("page") === "1",issuedAt:"2026-12-20T12:00:00Z",expiresAt:"2026-12-21T12:00:00Z",mobile:false}]}} :
    url.pathname === "/api/v1/authenticator/setup" ? {headers,json:{enrollment:"synthetic",
      uri:"otpauth://totp/Catalog?secret="+"A".repeat(32)+"&algorithm=SHA1&digits=6&period=30"}} :
    url.pathname === "/api/v1/authenticator/confirm" ? {headers,json:{recoveryCodes:Array.from({length:8},(_,i) => String(i).repeat(32))}} : undefined);
  check("a page that reads the account again forgets the next page","premium","/privacy",async ({page,button}) => {
    await button(tr ? "İstekler \u00b7 JSON" : "Export requests").click();
    await button(tr ? "İstekler \u00b7 sonraki sayfa" : "Next page of requests").waitFor();
    // Another tab signs in. The page starts a new account object, and that one knows no page.
    await page.evaluate(() => new BroadcastChannel("account-change").postMessage("refresh"));
    await button(tr ? "İstekler \u00b7 JSON" : "Export requests").waitFor();
  },(request,url) => {
    if (url.pathname !== "/api/v1/export") return;
    const page = requests(1);
    return {...page,json:{...page.json,next:uuid(9)}};
  });
  const asked = [];
  const firstPage = tr ? "İstekler \u00b7 JSON" : "Export requests", nextPage = tr ? "İstekler \u00b7 sonraki sayfa" : "Next page of requests";
  check("a long download names its part until the last page","premium","/privacy",async ({page,button,text}) => {
    await text(tr ? "Her düğme bir bölümü JSON dosyası olarak indirir." : "Each button downloads one part as a JSON file.").waitFor();
    const pending = page.waitForEvent("download");
    await button(firstPage).click();
    assert.equal((await pending).suggestedFilename(),"requests.json");
    await page.getByRole("status").filter({hasText:tr ? "İstekler: sonraki sayfayı indir." : "Download the next page of requests."}).waitFor();
    // Only the part with more pages changes its button.
    assert.equal(await button(nextPage).count()+await button(tr ? "Profil \u00b7 JSON" : "Export profile").count(),2);
    const last = page.waitForEvent("download");
    await button(nextPage).click();
    await button(firstPage).waitFor();
    // The page may close only once the file is written.
    assert.equal(await (await last).failure(),null);
    assert.equal(await button(nextPage).count(),0);
    assert.deepEqual(asked,[undefined,uuid(9)]);
  },(request,url) => {
    if (url.pathname !== "/api/v1/export") return;
    const page = requests(1);
    return asked.push(request.postDataJSON().after) === 1 ? {...page,json:{...page.json,next:uuid(9)}} : page;
  });
  let restarted = 0;
  check("a download that must start over drops its next page","premium","/privacy",async ({page,button}) => {
    await button(firstPage).click();
    await button(nextPage).click();
    await page.getByRole("status").filter({hasText:tr ? "Bu bölümü baştan indir." : "Restart this export section."}).waitFor();
    await button(firstPage).waitFor();
    assert.equal(await button(nextPage).count(),0);
  },(request,url) => {
    if (url.pathname !== "/api/v1/export") return;
    const page = requests(1);
    return restarted++ ? {status:409,headers,body:""} : {...page,json:{...page.json,next:uuid(9)}};
  });
  const chats = {save:false};
  check("a download keeps its next page while the chat choice is saved, and forgets it with the account","premium","/privacy",async ({page,button,text}) => {
    await button(firstPage).click();
    await button(nextPage).waitFor();
    // Saving the choice is no business of the download.
    const saving = state => text((tr ? "Sohbet kaydı · " : "Chat saving · ")+state);
    await saving(tr ? "Kapalı" : "Off").waitFor();
    await button(tr ? "Yeni sohbetleri kaydet" : "Save new chats").click();
    await button(tr ? "Sohbet kaydını durdur" : "Stop saving new chats").waitFor();
    // The state above the button follows the change, and only one state shows.
    assert.deepEqual([await saving(tr ? "Açık" : "On").count(),await saving(tr ? "Kapalı" : "Off").count()],[1,0]);
    assert.equal(await button(nextPage).count(),1);
    // A sign-in in another tab reads the account anew, and every download starts over with it.
    await page.evaluate(() => new BroadcastChannel("account-change").postMessage("refresh"));
    await button(firstPage).waitFor();
    assert.equal(await button(nextPage).count(),0);
  },(request,url) => {
    if (url.pathname === "/api/v1/preferences/chat-history") {
      if (request.method() === "PUT") chats.save = true;
      return {headers,json:{save:chats.save}};
    }
    if (url.pathname !== "/api/v1/export") return;
    const page = requests(1);
    return {...page,json:{...page.json,next:uuid(9)}};
  });
  const enrol = {headers,json:{enrollment:"synthetic",uri:"otpauth://totp/Catalog?secret="+"A".repeat(32)+"&algorithm=SHA1&digits=6&period=30"}};
  // An empty list is the stand-in at work. Without it the check stops here, before anything is copied.
  const copied = page => page.evaluate(() => window.copied);
  check("the authenticator key can be copied","free","/security",async ({page,button}) => {
    await button(w.setup).click();
    assert.deepEqual(await copied(page),[]);
    await button(tr ? "Anahtarı kopyala" : "Copy key").click();
    await page.getByRole("status").filter({hasText:tr ? "Kopyalandı." : "Copied."}).waitFor();
    assert.deepEqual(await copied(page),["A".repeat(32)]);
    // The form keeps one button, the one that sends the code.
    assert.equal(await page.locator("form:has(input[name=code]) button").count(),1);
  },(request,url) => url.pathname === "/api/v1/authenticator/setup" ? enrol : undefined);
  check("a refused clipboard says so","free","/security",async ({page,button}) => {
    await button(w.setup).click();
    assert.deepEqual(await copied(page),[]);
    await page.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new DOMException("refused","NotAllowedError")); });
    await button(tr ? "Anahtarı kopyala" : "Copy key").click();
    await page.getByRole("status").filter({hasText:tr ? "Kopyalanamadı. Elle seç." : "Could not copy. Select it by hand."}).waitFor();
  },(request,url) => url.pathname === "/api/v1/authenticator/setup" ? enrol : undefined);
  const state = tr ? ["Açık","Kapalı"] : ["On","Off"], twoStep = {asked:0};
  check("the security page says that two-step sign-in is on","free","/security",async ({page,button}) => {
    await page.getByText(state[0],{exact:true}).waitFor();
    // An authenticator that is on cannot be set up a second time.
    assert.equal(await button(w.setup).count()+await page.getByText(state[1],{exact:true}).count(),0);
  },(request,url) => url.pathname === "/api/v1/authenticator" ? {headers,json:{enabled:true}} : undefined);
  check("a confirmed setup turns the two-step line on","free","/security",async ({page,button}) => {
    await page.getByText(state[1],{exact:true}).waitFor();
    await button(w.setup).click();
    await page.locator("input[name=code]").fill("123456");
    await button(w.confirm).click();
    await page.getByText(state[0],{exact:true}).waitFor();
    assert.equal(await button(w.setup).count()+await page.getByText(state[1],{exact:true}).count(),0);
  },(request,url) => url.pathname === "/api/v1/authenticator/setup" ? enrol :
    url.pathname === "/api/v1/authenticator/confirm" ? {headers,json:{recoveryCodes:Array.from({length:8},(_,i) => String(i).repeat(32))}} : undefined);
  check("an unanswered two-step question leaves the setup in reach","free","/security",async ({page,button}) => {
    await button(w.setup).waitFor();
    await settled(page);
    assert.equal(twoStep.asked > 0,true);
    assert.equal(await page.getByText(state[0],{exact:true}).count()+await page.getByText(state[1],{exact:true}).count(),0);
    assert.equal(await page.getByText(tr ? "İstek tamamlanamadı. Yeniden dene." : "Request failed. Try again.").count(),0);
  },(request,url) => url.pathname === "/api/v1/authenticator" ? (twoStep.asked++,{status:503,headers,body:""}) : undefined);
  check("a notice on the security page stands in the block that was used","free","/security",async ({page,button}) => {
    // The card with the heading of a block holds the notice of that block, and a press in another block leaves it there.
    const told = {}, held = async (text,title) => {
      const card = page.locator("div").filter({has:page.getByRole("heading",{name:title,exact:true})}).last();
      await card.getByRole("status").filter({hasText:text}).waitFor();
      told[title] = text;
      assert.deepEqual(await page.evaluate(() => Object.fromEntries([...document.querySelectorAll("p[role=status]")].filter(node => node.textContent)
        .map(node => [node.parentElement.querySelector("h2")?.textContent ?? "",node.textContent]))),told,title);
    };
    const failed = tr ? "İstek tamamlanamadı. Yeniden dene." : "Request failed. Try again.";
    await button(w.setup).click();
    assert.deepEqual(await copied(page),[]);
    await button(tr ? "Anahtarı kopyala" : "Copy key").click();
    await held(tr ? "Kopyalandı." : "Copied.",tr ? "İki adımlı doğrulama" : "Two-step verification");
    await button(tr ? "Tüm oturumları kapat" : "Sign out everywhere").click();
    await held(failed,tr ? "Oturumlar" : "Sessions");
    await button(tr ? "Hesabı sil" : "Delete account").click();
    await button(tr ? "Kalıcı olarak sil" : "Delete for good").click();
    await held(failed,tr ? "Hesabı sil" : "Delete account");
  },(request,url) => url.pathname === "/api/v1/authenticator/setup" ? enrol :
    request.method() === "DELETE" && ["/api/v1/sessions","/api/v1/me"].includes(url.pathname) ? {status:503,headers,body:""} : undefined);
  const sent = [], many = {out:false};
  check("a wrong setup code says so and keeps the setup","free","/security",async ({page,button}) => {
    await button(w.setup).click();
    const code = page.locator("input[name=code]");
    await code.fill("123456");
    await button(w.confirm).click();
    await page.getByRole("status").filter({hasText:tr ? "Kodu yeniden dene. Olmazsa kurulumu yeniden başlat." : "Try the code again. If it fails, start the setup again."}).waitFor();
    assert.equal(await button(w.setup).count(),1);
    // The keyboard is in the field with the old code selected, so the next code replaces it.
    assert.deepEqual(await code.evaluate(node => [document.activeElement === node,node.selectionStart,node.selectionEnd]),[true,0,6]);
    await page.keyboard.type("654321");
    await page.keyboard.press("Enter");
    await page.locator("[data-recovery]").nth(7).waitFor();
    assert.deepEqual(sent,["123456","654321"]);
  },(request,url) => url.pathname === "/api/v1/authenticator/setup" ? enrol :
    url.pathname !== "/api/v1/authenticator/confirm" ? undefined : sent.push(request.postDataJSON().code) === 1 ? {status:422,headers,body:""} :
      {headers,json:{recoveryCodes:Array.from({length:8},(_,i) => String(i).repeat(32))}});
  check("too many setup codes close the setup and offer a new sign-in","free","/security",async ({page,button,text}) => {
    await button(w.setup).click();
    await page.locator("input[name=code]").fill("123456");
    await button(w.confirm).click();
    await page.getByRole("status").filter({hasText:tr ? "Çok deneme oldu. Çıkış yapıp yeniden giriş yap." : "Too many attempts. Sign out, then sign in again."}).waitFor();
    // A new setup would meet the same count. The setup is gone, and the keyboard is on the way out.
    assert.equal(await page.locator("input[name=code],[data-enrollment]").count()+await button(w.setup).count(),0);
    assert.equal(await page.evaluate(() => document.activeElement.innerText),w.out);
    assert.equal(many.out,false);
    await page.keyboard.press("Enter");
    await text(w.invite).waitFor();
    assert.equal(many.out,true);
  },(request,url) => url.pathname === "/api/v1/authenticator/setup" ? enrol :
    url.pathname === "/api/v1/authenticator/confirm" ? {status:429,headers,body:""} :
    url.pathname === "/api/v1/logout" ? (many.out = true,{status:204,headers,body:""}) :
    url.pathname === "/api/v1/me" && many.out ? {status:401,headers,body:""} : undefined);
  check("a setup code that could not be checked keeps the setup","free","/security",async ({page,button}) => {
    await button(w.setup).click();
    await page.locator("input[name=code]").fill("123456");
    await button(w.confirm).click();
    await page.getByRole("status").filter({hasText:tr ? "İstek tamamlanamadı. Yeniden dene." : "Request failed. Try again."}).waitFor();
    assert.equal(await page.locator("[data-enrollment]").count(),1);
    assert.equal(await button(w.out).count(),0);
  },(request,url) => url.pathname === "/api/v1/authenticator/setup" ? enrol :
    url.pathname === "/api/v1/authenticator/confirm" ? {status:503,headers,body:""} : undefined);
  check("recovery codes can be copied and kept as a file","free","/security",async ({page,button}) => {
    await button(w.setup).click();
    await page.locator("input[name=code]").fill("123456");
    await button(w.confirm).click();
    await page.locator("[data-recovery]").nth(7).waitFor();
    const codes = Array.from({length:8},(_,i) => String(i).repeat(32)).join("\n");
    assert.deepEqual(await copied(page),[]);
    await button(tr ? "Kodları kopyala" : "Copy codes").click();
    await page.getByRole("status").filter({hasText:tr ? "Kopyalandı." : "Copied."}).waitFor();
    assert.deepEqual(await copied(page),[codes]);
    const pending = page.waitForEvent("download");
    await button(tr ? "Kodları indir" : "Download codes").click();
    const file = await pending;
    assert.equal(file.suggestedFilename(),"recovery-codes.txt");
    assert.equal(await readFile(await file.path(),"utf8"),codes+"\n");
  },(request,url) => url.pathname === "/api/v1/authenticator/setup" ? enrol :
    url.pathname === "/api/v1/authenticator/confirm" ? {headers,json:{recoveryCodes:Array.from({length:8},(_,i) => String(i).repeat(32))}} : undefined);
  for (const [path,api,line] of [["/collection","collection",w.noCollection],["/watches","membership",w.noPlan],["/privacy","preferences/chat-history",w.noChoice]]) {
    let down = true;
    check("a missing part offers another read on "+path,"premium",path,async ({page,button,text}) => {
      await text(line).waitFor();
      assert.equal(await page.getByText(w.gate).count(),0);
      // No state of chat saving shows while the choice is unread. It shows once the choice is read.
      const saving = page.getByText(tr ? "Sohbet kaydı ·" : "Chat saving ·");
      assert.equal(await saving.count(),0);
      down = false;
      await button(w.refresh).click();
      await text(line).waitFor({state:"detached"});
      assert.equal(await button(w.refresh).count(),0);
      if (path === "/privacy") await saving.waitFor();
    },(request,url) => url.pathname === "/api/v1/"+api && down ? {status:503,headers,body:""} : undefined);
  }

  // The export service refuses a sign-in older than five minutes, so the history is asked for only on its button.
  check("reports arrive by themselves and the request history waits for its button","premium","/history",async ({page,calls,button,text}) => {
    await text(w.empty).waitFor();
    await page.waitForTimeout(300);
    assert.equal(calls.filter(call => call === "POST export").length,0);
    assert.equal(await button(w.library).count(),0);
    await button(w.history).click();
    await button(w.erase).nth(1).waitFor();
    // Each request is a row of its own: its kind, its own time, and the button at the end.
    const rows = await page.locator("li").filter({has:button(w.erase)}).evaluateAll(nodes => nodes.map(node =>
      [node.firstElementChild.innerText.split(" · ")[0],node.querySelectorAll("time").length,node.querySelector("button").getBoundingClientRect().left > node.firstElementChild.getBoundingClientRect().right]));
    assert.ok(rows.length > 1);
    for (const row of rows) assert.deepEqual(row,[tr ? "Araştırma" : "Research",1,true]);
    const before = calls.length;
    await button(w.erase).first().click();
    await page.waitForFunction(name => [...document.querySelectorAll("button")].filter(node => node.innerText === name).length === 1,w.erase);
    await text(w.empty).waitFor();
    // The row goes by itself. Neither list is read again.
    assert.deepEqual(calls.slice(before),["DELETE history/"+uuid(1)]);
    assert.equal(await button(w.library).count(),0);
  },(request,url) => {
    if (request.method() === "DELETE" && url.pathname.startsWith("/api/v1/history/")) return {status:204,headers,body:""};
    if (url.pathname === "/api/v1/export") return requests(2);
  });

  check("a watch starts from a model in the catalog","premium","/watches",async ({page,button}) => {
    assert.equal(await page.locator("form").count(),0);
    assert.equal(await button(w.alerts).count(),0);
    const link = page.getByRole("link",{name:w.catalog,exact:true});
    assert.equal(new URL(await link.getAttribute("href"),address("/tr")).pathname,"/"+lang+"/catalog");
    // The way to the catalog is a button in a row of its own under the sentence, and nothing but its words is drawn in it.
    const [apart,height,rim,extra] = await link.evaluate(node => { const look = getComputedStyle(node), said = node.closest("div").previousElementSibling;
      return [node.getBoundingClientRect().top >= said.getBoundingClientRect().bottom && said.tagName === "P",node.getBoundingClientRect().height,
        look.backgroundImage !== "none",node.children.length]; });
    assert.ok(apart && height >= 44 && rim && extra === 0,[apart,height,rim,extra].join(" "));
  },undefined,{viewport:{width:1440,height:900}});
  const saved = [];
  check("the watch form asks only for a topic and a price","premium","/watches#market=DE&shipTo=FR&currency=EUR&id=one",async ({page,button}) => {
    const form = page.locator("form"), visible = () => form.locator("input:visible,select:visible").evaluateAll(nodes => nodes.map(node => node.name));
    assert.deepEqual(await visible(),["topic","maximum"]);
    assert.equal(await form.locator("option[value=alternative]").count(),0);
    assert.equal(await form.locator("option").count(),8);
    await button(w.save).click();
    assert.equal(await page.evaluate(() => document.activeElement.name),"maximum");
    assert.equal(saved.length,0);
    await form.locator("[name=maximum]").fill("515.25");
    await button(w.save).click();
    await button(w.remove).waitFor();
    await form.locator("select").selectOption("restock");
    assert.deepEqual(await visible(),["topic"]);
    await button(w.save).click();
    await button(w.remove).nth(1).waitFor();
    const destination = {market:"DE",shipTo:"FR",currency:"EUR"};
    assert.deepEqual(saved,[
      {variantId:"one",topic:"price",maximum:515.25,alternative:null,seller:null,destination},
      {variantId:"one",topic:"restock",maximum:null,alternative:null,seller:null,destination}]);
  },(request,url) => {
    if (url.pathname !== "/api/v1/watchlist") return;
    if (request.method() === "POST") { saved.push(request.postDataJSON()); return {status:201,headers,json:{id:uuid(saved.length)}}; }
    return {headers,json:saved.map((row,i) => ({...row,id:uuid(i+1),paused:false}))};
  });

  let unread = true;
  check("unavailable watches leave the inbox alone","premium","/notifications",async ({button,page}) => {
    await button(w.read).click();
    await button(w.read).waitFor({state:"detached"});
    await page.locator("a[href*='/products/one']").waitFor();
    assert.equal(await button(w.inbox).count()+await page.locator("[role=alert]:visible").count(),0);
  },(request,url) => {
    if (url.pathname === "/api/v1/watchlist") return {status:503,headers,body:""};
    if (!url.pathname.startsWith("/api/v1/notifications")) return;
    if (request.method() !== "GET") { unread = false; return {status:204,headers,body:""}; }
    return {headers,json:[{id:uuid(1),watchId:uuid(2),variantId:"one",topic:"restock",occurredAt:"2026-12-20T12:00:00Z",read:!unread,
      destination:{market:"TR",shipTo:"TR",currency:"TRY"},details:{source:"Studio"}}]};
  });

  check("the collection lists every saved model","premium","/collection",async ({page}) => {
    const rows = page.locator("a[href*='/products/']:not(header a)");
    await rows.first().waitFor();
    assert.deepEqual(await rows.evaluateAll(list => [...new Set(list.map(link => new URL(link.href).pathname.split("/").at(-1)))]),["one","two"]);
    assert.match(await page.locator("h1").innerText(),/2$/);
  },(request,url) => url.pathname === "/api/v1/collection" ?
    {headers,json:["one","two"].map(variantId => ({variantId,available:true}))} : undefined);
  const filed = "66666666-6666-4666-8666-666666666666";
  check("a saved report names its models, its reasons and its gaps in words","premium","/history",async ({page,button}) => {
    await button(tr ? "Araştırmayı aç" : "Read research").click();
    await page.getByRole("link",{name:modelName("two"),exact:true}).waitFor();
    const lines = await page.locator("p").filter({has:page.locator("a[href*='/products/']")}).evaluateAll(nodes => nodes.map(node =>
      node.innerText.replace(/\s+/g," ").trim().split(" \u00b7 ").slice(0,2)));
    assert.deepEqual(lines,[[modelName("one"),tr ? "Bütçeye uygun" : "Within budget"],[modelName("two"),tr ? "Seçtiğin model" : "A model you chose"]]);
    assert.deepEqual(await page.getByText(tr ? /^Eksik / : /^Missing /).allInnerTexts(),
      tr ? ["Eksik \u00b7 Fiyat","Eksik \u00b7 Ölçüm"] : ["Missing \u00b7 Price","Missing \u00b7 Measurement"]);
  },(request,url) => {
    const at = ms => new Date(Date.now()+ms).toISOString();
    if (url.pathname === "/api/v1/research") return {headers,json:{items:[{id:filed,state:"Completed",createdAt:at(-60000)}],allowance:null,next:null}};
    if (url.pathname === "/api/v1/research/"+filed) return {headers:{...headers,Date:new Date().toUTCString()},json:{
      id:filed,operation:"research",sequence:5,state:"Completed",events:null,cost:{state:"Settled",spentMicros:12,ceilingMicros:100},
      report:{lang:"en",gaps:["price","measurement"],choices:[
        {variantId:"one",reason:"within-budget",offer:{source:"Test offer",total:120,destination:{market:"DE",shipTo:"FR",currency:"EUR"},observedAt:at(-1000),validUntil:at(120000)}},
        {variantId:"two",reason:"reference"}]}}};
  });
  // The exact variant that one of the drawings shows.
  const drawn = "gtin-04961310152406", note = tr ? "Temsili görsel · Yapay zekâ" : "AI illustration";
  check("a saved model that was drawn shows its drawing in a row of the same height","premium","/collection",async ({page,button,text}) => {
    const rows = page.locator("li").filter({has:button(tr ? "Kaldır" : "Remove")});
    await page.locator("li [data-about]").nth(1).waitFor();
    await page.waitForFunction(() => { const art = document.querySelector("li img"); return art?.complete && art.naturalWidth > 0; });
    const got = {}, want = {};
    for (const width of [320,390,768,1000,1440]) {
      await page.setViewportSize({width,height:800});
      const seen = await rows.evaluateAll(list => list.map(row => {
        const art = row.querySelector("img"), name = row.querySelector("a"), press = row.querySelector("button");
        const box = node => node.getBoundingClientRect(), middle = node => (box(node).top+box(node).bottom)/2;
        return {first:row.firstElementChild.tagName,alt:art ? art.getAttribute("alt") : null,
          art:art && {width:Math.round(box(art).width),height:Math.round(box(art).height),fit:getComputedStyle(art).objectFit,
            before:box(art).right <= box(name).left,centred:Math.abs(middle(art)-middle(row)) < 1.5,
            opens:name.contains(document.elementFromPoint((box(art).left+box(art).right)/2,middle(art)))},
          row:Math.round(box(row).height),press:[Math.round(box(press).right),Math.round(box(press).top-box(row).top)]};
      }));
      const [drawing,plain] = seen, art = drawing.art ?? {};
      got[width] = {
        // Only the model that was drawn has a picture. It decorates, so it carries no name, and it stands first in its row.
        rows:seen.map(row => [row.first,row.alt,!!row.art]),
        // The picture stands before the name and in the middle of the row. It is whole, 44 high and 32 to 48 wide.
        picture:[art.before,art.centred,art.fit,art.width >= 32 && art.width <= 48,art.height],
        // A row with a picture is as high as one without, also where its name takes two lines, and its button keeps its place.
        row:[drawing.row,drawing.press],
        // On a phone the whole row opens the model, and the picture is part of the row.
        opens:art.opens};
      want[width] = {rows:[["IMG","",true],["SPAN",null,false]],picture:[true,true,"contain",true,44],row:[plain.row,plain.press],opens:width <= 600};
    }
    assert.deepEqual(got,want);
    // The picture is one of the app's own files, and one line under the list says what it is.
    assert.match(await page.locator("li img").getAttribute("src"),/^\/assets\/[\w.-]+\.webp$/);
    assert.equal(await text(note).count(),1);
  },(request,url) => url.pathname === "/api/v1/collection" ? {headers,json:[drawn,"two"].map(variantId => ({variantId,available:true}))} :
    url.pathname === "/api/v1/products/"+drawn ? productReply(url,{id:drawn,brand:"Studio",model:"Reference 01",form:"over-ear"}) : undefined);
  check("a saved model shows what it is under its name","premium","/collection",async ({page,button,text}) => {
    const about = page.locator("li [data-about]");
    await about.nth(1).waitFor();
    // Neither model was drawn: no picture and no note.
    assert.equal(await page.locator("li img").count()+await text(note).count(),0);
    assert.deepEqual(await about.allInnerTexts(),Array(2).fill(tr ? "Kulak çevreleyen" : "Over-ear"));
    // The line stands under the name and starts where the name starts. The button keeps its place at the end of the row.
    const rows = await page.locator("li").filter({has:page.locator("[data-about]")}).evaluateAll(list => list.map(row => {
      const box = node => { const {left,top,right,bottom} = node.getBoundingClientRect(); return {left,top,right,bottom}; };
      return {name:box(row.querySelector("a")),about:box(row.querySelector("[data-about]")),button:box(row.querySelector("button"))};
    }));
    assert.equal(rows.length,2);
    for (const row of rows)
      assert.ok(row.about.top >= row.name.bottom-1 && Math.abs(row.about.left-row.name.left) < 2 && row.button.left >= row.name.right && row.button.left >= row.about.right,JSON.stringify(row));
    assert.equal(await button(tr ? "Kaldır" : "Remove").count(),2);
  },(request,url) => url.pathname === "/api/v1/collection" ?
    {headers,json:["one","two"].map(variantId => ({variantId,available:true}))} : undefined);
  check("two missing parts are both named","premium","/collection",async ({button,page}) => {
    await page.getByText(w.noCollection+" \u00b7 "+w.noPlan,{exact:true}).waitFor();
    assert.ok(await button(w.refresh).isEnabled());
  },(request,url) => /^\/api\/v1\/(collection|membership)$/.test(url.pathname) ? {status:503,headers,body:""} : undefined);
  let kept = [];
  check("an unavailable inbox leaves the watches alone","premium","/watches#market=DE&shipTo=FR&currency=EUR&id=one",async ({button,page}) => {
    await page.getByText(w.unwatched).waitFor();
    await page.locator("form select").selectOption("restock");
    await button(w.save).click();
    await button(w.remove).waitFor();
    assert.equal(await button(w.alerts).count()+await page.locator("[role=alert]:visible").count(),0);
    await button(w.remove).click();
    await page.getByText(w.unwatched).waitFor();
  },(request,url) => {
    if (url.pathname === "/api/v1/notifications") return {status:503,headers,body:""};
    if (!url.pathname.startsWith("/api/v1/watchlist")) return;
    if (request.method() === "DELETE") { kept = []; return {status:204,headers,body:""}; }
    if (request.method() === "POST") { kept.push(request.postDataJSON()); return {status:201,headers,json:{id:uuid(1)}}; }
    return {headers,json:kept.map(row => ({...row,id:uuid(1),paused:false}))};
  });
  check("the account page owns the session controls","free","/account",async ({button,text}) => {
    assert.ok(await text(w.open).isVisible() && await button(w.out).isVisible());
    assert.equal(await button(w.refresh).count(),0);
  });
  // The links to sign-in in the page itself, without the item of the top bar.
  const invitations = async page => await page.locator("a[href*='/login']").count()-await page.locator("header a[href*='/login']").count();
  for (const section of ["collection","premium","privacy","security","history","watches","notifications","research","assistant"]) {
    check(section+" opens with its content","premium","/"+section,async ({button,text}) => {
      for (const item of [text(w.open),button(w.out),button(w.refresh)]) assert.equal(await item.count(),0);
    });
    check(section+" gives a guest one invitation","guest","/"+section,async ({page,button,text}) => {
      // A closed section has its own card, and the invitation is one of its links.
      await (["research","assistant"].includes(section) ? page.locator("[class*=_closed_] a[href*='/login']") : text(w.invite)).waitFor();
      assert.equal(await text(w.closed).count()+await button(w.refresh).count(),0);
      // The page invites once. The top bar offers sign-in too, except on the pages of the account place, where its item marks the place.
      assert.deepEqual([await invitations(page),await page.locator("header a[href*='/login']").count()],
        [1,["privacy","security","history"].includes(section) ? 0 : 1]);
    });
    check(section+" explains a lost account","lost","/"+section,async ({button,text}) => {
      await text(w.lost).waitFor();
      assert.ok(await button(w.refresh).isEnabled());
    },(request,url) => url.pathname === "/api/v1/me" ? {status:503,headers,body:""} : undefined);
  }
  const over = tr ? "Oturumun sona erdi. Yeniden giriş yap." : "Your session ended. Sign in again.";
  check("a session that closes during a change says why and asks for no retry","premium","/collection",async ({page,button,text}) => {
    await button(tr ? "Kaldır" : "Remove").click();
    await page.getByRole("status").filter({hasText:over}).waitFor();
    assert.equal(await text(w.invite).count(),0);
    assert.equal(await page.getByText(tr ? "Değişiklik kaydedilemedi. Yeniden dene." : "Could not save. Try again.").count(),0);
    assert.equal(await invitations(page),1);
  },(request,url) => url.pathname === "/api/v1/collection" ? {headers,json:[{variantId:"one",available:true}]} :
    url.pathname === "/api/v1/collection/one" ? {status:401,headers,body:""} : undefined);
  check("a session that closes during a download says why and asks for no retry","premium","/privacy",async ({page,button,text}) => {
    await button(tr ? "Profil \u00b7 JSON" : "Export profile").click();
    await page.getByRole("status").filter({hasText:over}).waitFor();
    assert.equal(await page.getByText(tr ? "İstek tamamlanamadı." : "Request failed.").count(),0);
    assert.equal(await text(w.invite).count(),0);
  },(request,url) => url.pathname === "/api/v1/export" ? {status:401,headers,body:""} : undefined);
  for (const section of ["account","security","research"]) {
    const door = {shut:false};
    check("a session closed by the server says why on "+section,"premium","/"+section,async ({page,text}) => {
      door.shut = true;
      // The reader leaves the tab and comes back. The page reads the account again.
      await page.evaluate(() => {
        for (const state of ["hidden","visible"]) {
          Object.defineProperty(document,"visibilityState",{configurable:true,value:state});
          document.dispatchEvent(new Event("visibilitychange"));
        }
        delete document.visibilityState;
      });
      await page.getByRole("status").filter({hasText:over}).waitFor();
      assert.equal(await text(w.open).count(),0);
      // One way to sign in: the line that gives the reason brings its own.
      if (section === "research") {
        assert.equal(await invitations(page),1);
        // The reason stands above the preview, where the reader was.
        const top = async place => (await place.boundingBox()).y;
        assert.ok(await top(page.getByRole("status").filter({hasText:over})) < await top(page.locator("[class*=_closed_]")));
      }
    },(request,url) => door.shut && url.pathname === "/api/v1/me" ? {status:401,headers,body:""} : undefined);
  }
  const place = {market:"TR",shipTo:"TR",currency:"TRY"};
  check("a notification names its model, its own time and its price","premium","/notifications",async ({page}) => {
    const row = page.locator("li").filter({has:page.locator("time")});
    await row.locator("a",{hasText:modelName("one")}).waitFor();
    assert.equal(await row.count(),1);
    assert.equal(await row.locator("time").getAttribute("datetime"),"2026-12-20T12:00:00Z");
    // Noon in Greenwich is nine in the evening for this reader.
    await row.locator("time").filter({hasText:"21:00"}).waitFor();
    const line = await row.innerText();
    // The reader sees a clock time and an amount in the page's own writing, never the stored forms.
    assert.doesNotMatch(line,/2026-12-20T12|1234\.5 /);
    assert.match(line,tr ? / · ₺1\.234,50 \(/ : / · TRY\s1,234\.50 \(/);
    assert.doesNotMatch(line,/\bone\b/);
    // It says what happened. The bare name of the topic would say nothing.
    assert.match(line,tr ? / · Fiyat hedefine indi · / : / · The price reached your target · /);
    assert.doesNotMatch(line,tr ? / · Fiyat · / : / · Price · /);
  },(request,url) => url.pathname === "/api/v1/notifications" ? {headers,json:[{id:uuid(1),watchId:uuid(2),variantId:"one",topic:"price",
    occurredAt:"2026-12-20T12:00:00Z",read:false,destination:place,details:{source:"Studio",condition:"new",total:1234.5,url:"https://store.example/one"}}]} : undefined,
    {timezoneId:"Asia/Tokyo"});
  // The top bar offers sign-in to a visitor and the account to a member, on the member pages too.
  for (const [role,path,names] of [["guest","/premium",tr ? ["Giriş yap","Hesabım"] : ["Sign in","Account"]],
    ["free","/collection",tr ? ["Hesabım","Giriş yap"] : ["Account","Sign in"]]])
    check("the top bar of a member page knows who reads it, "+role,role,path,async ({page}) => {
      const bar = page.locator("header");
      await bar.getByRole("link",{name:names[0],exact:true}).waitFor();
      assert.equal(await bar.getByRole("link",{name:names[1],exact:true}).count(),0);
    });
  const slow = {};
  check("the top bar keeps its item while the account is read again","guest","/premium",async ({page}) => {
    const bar = page.locator("header"), names = tr ? ["Giriş yap","Hesabım"] : ["Sign in","Account"];
    const items = async () => [await bar.getByRole("link",{name:names[0],exact:true}).count(),await bar.getByRole("link",{name:names[1],exact:true}).count()];
    await bar.getByRole("link",{name:names[0],exact:true}).waitFor();
    // The next read of the account waits for this check. Meanwhile the bar says what it said.
    let answer; slow.me = new Promise(done => { answer = done; });
    await page.evaluate(() => new BroadcastChannel("account-change").postMessage("refresh"));
    await page.getByRole("status").filter({hasText:tr ? "Yükleniyor" : "Loading"}).first().waitFor();
    const during = await items();
    answer();
    await page.getByText(w.invite,{exact:true}).waitFor();
    assert.deepEqual([during,await items()],[[1,0],[1,0]]);
  },async (request,url) => { if (url.pathname === "/api/v1/me" && slow.me) await slow.me; });
  check("a closed research says so and offers nothing to try again","premium","/history",async ({page,button,text,calls}) => {
    await text(tr ? "Yeni araştırma şu an kapalı." : "New research is closed right now.").waitFor();
    // It is a state and no failed read: one read, and no button that would read again.
    assert.deepEqual([calls.filter(call => call === "GET research").length,await button(w.refresh).count()],[1,0]);
  });
  // Sales are told to a visitor and to a member who is known to have no Premium.
  for (const [role,told,line,answer] of [["premium",0,tr ? "Üyeliğim" : "Membership"],["free",1,tr ? "Ücretsiz" : "Free"],["guest",1,w.invite],
    ["premium",0,w.noPlan,(request,url) => url.pathname === "/api/v1/membership" ? {status:503,headers,body:""} : undefined],
    ["lost",0,w.lost,(request,url) => url.pathname === "/api/v1/me" ? {status:503,headers,body:""} : undefined]])
    check("sales are told only where they matter, "+role+(answer ? " unread" : ""),role,"/premium",async ({text}) => {
      await text(line).first().waitFor();
      const sales = text(tr ? "Yeni üyelik satışı kapalı." : "New membership sales are closed.");
      if (told) await sales.waitFor();
      assert.equal(await sales.count(),told);
    },answer);
  check("a price watch shows its target and a stock watch shows none","premium","/watches",async ({page,button}) => {
    const rows = page.locator("li").filter({has:button(w.remove)});
    await rows.nth(1).waitFor();
    const [price,stock] = await rows.allInnerTexts();
    assert.match(price,tr ? / · Fiyat · Hedef ₺1\.234,50 · / : / · Price · Target TRY\s1,234\.50 · /);
    assert.doesNotMatch(stock,/Hedef|Target/);
  },(request,url) => url.pathname === "/api/v1/watchlist" ? {headers,json:[
    {id:uuid(4),variantId:"one",topic:"price",maximum:1234.5,alternative:null,seller:null,destination:place,paused:false},
    {id:uuid(5),variantId:"two",topic:"restock",maximum:null,alternative:null,seller:null,destination:place,paused:false}]} : undefined);
  check("the watch form names the model it is for","premium","/watches#market=DE&shipTo=FR&currency=EUR&id=one",async ({page,button}) => {
    const form = page.locator("form").filter({has:button(w.save)});
    await form.getByRole("link",{name:modelName("one"),exact:true}).waitFor();
    assert.match(await form.locator("p").first().innerText(),tr ? /^Takip edilecek model · / : /^Model to watch · /);
    // The model stands in the form only: no row of chosen models repeats it above.
    const address = await form.getByRole("link",{name:modelName("one"),exact:true}).getAttribute("href");
    assert.equal(await page.locator("a[href='"+address+"']").count(),1);
  });
  for (const area of ["research","assistant"])
    check("a preview says once that it is closed, "+area,"premium","/"+area,async ({page}) => {
      const panel = page.locator("[data-preview]");
      await panel.waitFor();
      assert.equal(await page.getByRole("status").filter({hasText:tr ? "henüz kullanılamıyor" : "not available yet"}).count(),1);
      // The panel is read: its own words are there. It repeats the closed state neither as a label nor in its field.
      const words = await panel.innerText();
      assert.match(words,tr ? /Seçilen modeller/ : /Selected models/);
      assert.doesNotMatch(words,tr ? /Önizleme|kapalı|kullanılamıyor/i : /Preview|unavailable|not available/i);
      assert.equal(await panel.locator("textarea").getAttribute("placeholder"),null);
    });
  // The card of a closed section says what it will need and leads there. A guest may also sign in and comes back to this section.
  for (const area of ["research","assistant"]) for (const [role,links] of [
    ["guest",tr ? [["Üyeliği incele","/tr/premium"],["Giriş yap","/tr/login"]] : [["View membership","/en/premium"],["Sign in","/en/login"]]],
    ["free",tr ? [["Üyeliği incele","/tr/premium"]] : [["View membership","/en/premium"]]],
    ["lost",tr ? [["Üyeliği incele","/tr/premium"]] : [["View membership","/en/premium"]]],
    ["premium",tr ? [["Önceki raporlar","/tr/history"]] : [["Previous reports","/en/history"]]]]) {
    const slow = {}, closed = area === "research" ? tr ? "Derin araştırma henüz kullanılamıyor." : "Deep research is not available yet." :
      tr ? "Asistan henüz kullanılamıyor." : "The assistant is not available yet.";
    check("a closed section names Premium and the way to it, "+area+" "+role,role,"/"+area+"#market=TR&shipTo=TR&currency=TRY&id=one",async ({page,text}) => {
      const card = page.locator("[class*=_closed_]"), row = card.locator("a");
      const read = () => row.evaluateAll(list => list.map(link => [link.innerText.trim(),new URL(link.href).pathname]));
      await row.first().waitFor();
      assert.equal(await card.getByRole("status").innerText(),closed);
      assert.equal(await card.getByText(tr ? "Açıldığında Premium üyelik gerekecek." : "It will require Premium when it opens.",{exact:true}).count(),1);
      assert.deepEqual(await read(),links);
      assert.equal(await text(w.invite).count(),0);
      if (role === "guest") {
        // The section and the chosen model wait on the other side of the sign-in.
        const kept = new URLSearchParams(new URL(await row.nth(1).evaluate(link => link.href)).hash.slice(1));
        assert.deepEqual([kept.get("section"),kept.getAll("id")],[area,["one"]]);
      }
      // While the account is read again no link is guessed, and the page keeps its height.
      const height = async () => (await card.boundingBox()).height, before = await height();
      let answer; slow.me = new Promise(done => { answer = done; });
      await page.evaluate(() => new BroadcastChannel("account-change").postMessage("refresh"));
      await row.first().waitFor({state:"detached"});
      const during = await height();
      answer();
      await row.first().waitFor();
      assert.deepEqual([during,await height(),await read()],[before,before,links]);
      await row.first().click();
      await page.waitForURL(url => url.pathname === links[0][1]);
      await settled(page);
    },async (request,url) => {
      if (url.pathname !== "/api/v1/me") return;
      if (slow.me) await slow.me;
      if (role === "lost") return {status:503,headers,body:""};
    },role === "guest" ? {viewport:{width:320,height:800},isMobile:true} : {});
  }
  check("the membership page says that research and the assistant are closed","guest","/premium",async ({page,text}) => {
    await text(tr ? "Derin araştırma ve asistan henüz kullanılamıyor. Açıldıklarında Premium üyelik gerekecek." :
      "Deep research and the assistant are not available yet. They will require Premium when they open.").waitFor();
    await page.getByRole("link",{name:tr ? "Derin araştırma \u00b7 Önizleme" : "Deep research \u00b7 Preview",exact:true}).click();
    await page.waitForURL(url => url.pathname === "/"+lang+"/research");
    await settled(page);
  });
  check("an open research shows its budget and no closed line","premium","/history",async ({page,text}) => {
    await text(tr ? "Günlük bakiye" : "Daily balance").waitFor();
    assert.equal(await text(tr ? "Yeni araştırma şu an kapalı." : "New research is closed right now.").count(),0);
  },(request,url) => url.pathname === "/api/v1/research" ? {headers,json:{items:[],next:null,allowance:{asOf:new Date().toISOString(),defaultProvider:"local",
    assistantCeilingMicros:1000000,researchCeilingMicros:1000000,dailyRemainingMicros:5000000,monthlyRemainingMicros:9000000,openSlots:2}}} : undefined);
  // Every topic has its own sentence. The order is the order of the answer.
  const topics = [["price",tr ? "Fiyat hedefine indi" : "The price reached your target"],["restock",tr ? "Yeniden stokta" : "Back in stock"],
    ["alternative",tr ? "Alternatif daha ucuz" : "The alternative costs less"],["launch",tr ? "Çıkış duyuruldu" : "Launch announced"],
    ["update",tr ? "Güncelleme duyuruldu" : "Update announced"],["issue",tr ? "Sorun duyuruldu" : "Issue announced"],
    ["firmware",tr ? "Donanım yazılımı duyuruldu" : "Firmware announced"],["promotion-start",tr ? "İndirim başlangıcı duyuruldu" : "Promotion start announced"],
    ["promotion-end",tr ? "İndirim sonu duyuruldu" : "Promotion end announced"]];
  check("every notification says what happened in its own words","premium","/notifications",async ({page}) => {
    const rows = page.locator("li").filter({has:page.locator("time")});
    await rows.nth(topics.length-1).waitFor();
    const said = (await rows.allInnerTexts()).map(line => line.split(" · ")[1]);
    assert.deepEqual(said,topics.map(([,sentence]) => sentence));
  },(request,url) => url.pathname === "/api/v1/notifications" ? {headers,json:topics.map(([topic],index) => ({id:uuid(index+1),watchId:uuid(1),
    variantId:"one",topic,occurredAt:"2026-12-20T12:00:00Z",read:false,destination:place,details:{source:"Studio"}}))} : undefined);
  check("the history page says what it holds before its button","free","/history",async ({page,button,text}) => {
    const said = text(tr ? "Önceki isteklerini burada görür ve silersin." : "See and delete your earlier requests here.");
    await said.waitFor();
    const [words,press] = await Promise.all([said,button(w.history)].map(part => part.boundingBox()));
    assert.ok(words.y+words.height <= press.y,JSON.stringify([words,press]));
  });
  const priced = [];
  check("the watch price takes two decimals at most","premium","/watches#market=DE&shipTo=FR&currency=EUR&id=one",async ({page,button}) => {
    const price = page.locator("form [name=maximum]"), told = () => price.evaluate(node => node.validationMessage);
    const refusal = tr ? "Fiyatı en çok iki ondalık haneyle yaz." : "Enter the price with at most two decimals.";
    const unfit = tr ? "Bu değer geçersiz." : "This value is not valid.", empty = tr ? "Bu alanı doldur." : "Fill in this field.";
    // "1e" is text that is no number yet. The field holds it, so it is not asked for again.
    for (const [typed,said] of [["12.345",refusal],["0.001",refusal],["1e",unfit],["-5",unfit],["",empty]]) {
      await price.fill("");
      await price.pressSequentially(typed);
      await button(w.save).click();
      assert.deepEqual([await told(),priced.length],[said,0],typed || "empty");
    }
    // Zero and a price above the limit are refused before any request, in the words of a refused price.
    for (const typed of ["0","1000000001"]) {
      await price.fill(typed);
      assert.equal(await told(),"",typed);
      await button(w.save).click();
      await page.getByRole("status").filter({hasText:tr ? "Fiyatı kontrol et." : "Check the price."}).waitFor();
      assert.deepEqual([priced.length,await page.evaluate(() => document.activeElement.name)],[0,"maximum"],typed);
    }
    await price.fill("12.34");
    assert.equal(await told(),"");
    await button(w.save).click();
    await button(w.remove).waitFor();
    assert.deepEqual(priced.map(sent => sent.maximum),[12.34]);
  },(request,url) => {
    if (url.pathname !== "/api/v1/watchlist") return;
    if (request.method() === "POST") { priced.push(request.postDataJSON()); return {status:201,headers,json:{id:uuid(6)}}; }
    return {headers,json:priced.map(sent => ({id:uuid(6),...sent,paused:false}))};
  });
  const stopped = {now:true,sent:[]};
  check("a paused watch resumes with its own price and destination","premium","/watches",async ({page,button}) => {
    const rows = page.locator("li").filter({has:button(w.remove)}), resume = button(tr ? "Devam ettir" : "Resume");
    // The state stands right after the model, before the topic and the place.
    const states = () => rows.evaluateAll(list => list.map(row => row.firstElementChild.innerText.split(" · ")[1]));
    await rows.nth(1).waitFor();
    assert.deepEqual(await states(),tr ? ["Duraklatıldı","Etkin"] : ["Paused","Active"]);
    // Only the paused watch offers to go on, and it stands on its own row.
    assert.deepEqual([await resume.count(),await rows.nth(0).locator("button").count(),await rows.nth(1).locator("button").count()],[1,2,1]);
    await resume.click();
    await page.waitForFunction(() => !document.querySelector("li button ~ button"));
    assert.deepEqual([await states(),await resume.count()],[tr ? ["Etkin","Etkin"] : ["Active","Active"],0]);
    // What was saved is the watch itself: no row number and no state. A target saved with four decimals goes back whole.
    assert.deepEqual(stopped.sent,[{variantId:"one",topic:"price",maximum:1234.5678,alternative:null,seller:null,destination:place}]);
  },(request,url) => {
    if (url.pathname !== "/api/v1/watchlist") return;
    if (request.method() === "POST") { stopped.sent.push(request.postDataJSON()); stopped.now = false; return {status:200,headers,json:{id:uuid(4)}}; }
    return {headers,json:[{id:uuid(4),variantId:"one",topic:"price",maximum:1234.5678,alternative:null,seller:null,destination:place,paused:stopped.now},
      {id:uuid(5),variantId:"two",topic:"restock",maximum:null,alternative:null,seller:null,destination:place,paused:false}]};
  });
  check("a watch names its model and keeps its button on the row","premium","/watches",async ({page,button}) => {
    const row = page.locator("li").filter({has:button(w.remove)});
    await row.locator("a",{hasText:modelName("two")}).waitFor();
    assert.equal(await row.count(),1);
    assert.doesNotMatch(await row.innerText(),/\btwo\b/);
    // At this width the button stands beside the words, at the end of their line.
    const [words,press] = await row.evaluate(node => [node.firstElementChild,node.querySelector("button")].map(part => {
      const {left,right,top,bottom} = part.getBoundingClientRect(); return {left,right,top,bottom}; }));
    assert.ok(press.left >= words.right && press.top < words.bottom && press.bottom > words.top,JSON.stringify([words,press]));
  },(request,url) => url.pathname === "/api/v1/watchlist" ? {headers,json:[{id:uuid(3),variantId:"two",topic:"restock",maximum:null,
    alternative:null,seller:null,destination:place,paused:false}]} : undefined);
  const gone = {left:false};
  check("deleting the account names what goes and asks on the page","free","/security",async ({page,button,calls,text}) => {
    let dialogs = 0;
    page.on("dialog",() => dialogs++);
    const erase = tr ? "Hesabı sil" : "Delete account", sure = tr ? "Kalıcı olarak sil" : "Delete for good", cancel = tr ? "Vazgeç" : "Cancel";
    const box = page.locator("div").filter({has:page.getByRole("heading",{name:erase,exact:true})}).last();
    assert.deepEqual(await box.locator("li").allInnerTexts(),tr ?
      ["Oturumlar","Koleksiyon","Takipler ve bildirimler","Yorumlar ve beğeniler","Araştırma ve asistan istekleri","Premium üyelik ve kalan süresi"] :
      ["Sessions","Collection","Watches and notifications","Comments and likes","Research and assistant requests","Premium membership and its remaining time"]);
    // The two-step setup and the session list live in boxes of their own.
    assert.equal(await box.getByRole("button").count(),1);
    await box.getByRole("button",{name:erase,exact:true}).click();
    await box.getByRole("alert").filter({hasText:tr ? "Bu işlem geri alınamaz." : "This cannot be undone."}).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.textContent),cancel);
    // The button that deletes for good keeps its distance from the one that does not.
    const [red,calm] = [await button(sure).boundingBox(),await button(cancel).boundingBox()];
    assert.ok(calm.y > red.y || calm.x-red.x-red.width >= 16,JSON.stringify([red,calm]));
    await button(cancel).click();
    await button(erase).waitFor();
    assert.equal(await button(sure).count(),0);
    assert.equal(await page.evaluate(() => document.activeElement?.textContent),erase);
    assert.equal(calls.includes("DELETE me"),false);
    await button(erase).click();
    await button(sure).click();
    await text(w.invite).waitFor();
    assert.ok(calls.includes("DELETE me"));
    assert.equal(dialogs,0);
  },(request,url) => {
    if (url.pathname !== "/api/v1/me") return;
    if (request.method() === "DELETE") { gone.left = true; return {status:204,headers,body:""}; }
    if (gone.left) return {status:401,headers,body:""};
  });
  const refusal = tr ? "İşlem tamamlanmadı. Yeniden giriş yap, sonra yeniden dene." : "That did not go through. Sign in again and retry.";
  const eraseNow = async button => { await button(tr ? "Hesabı sil" : "Delete account").click(); await button(tr ? "Kalıcı olarak sil" : "Delete for good").click(); };
  const fresh = tr ? "Çıkış yapıp yeniden giriş yap. Bu işlem yeni giriş ister." : "Sign out, then sign in again. This step needs a fresh sign-in.";
  const everywhere = tr ? "Tüm oturumları kapat" : "Sign out everywhere";
  check("a setup refused for an old sign-in asks for a fresh sign-in","free","/security",async ({page,button}) => {
    await button(w.setup).click();
    await page.locator("input[name=code]").fill("123456");
    await button(w.confirm).click();
    await page.getByRole("status").filter({hasText:fresh}).waitFor();
    // A reload would bring the same refusal, so the page does not ask for one.
    assert.equal(await page.getByText(tr ? "Devam etmek için sayfayı yenile." : "Reload the page to continue.").count(),0);
  },(request,url) => url.pathname === "/api/v1/authenticator/setup" ? enrol :
    url.pathname === "/api/v1/authenticator/confirm" ? {status:409,headers,body:""} : undefined);
  // A session that the server has already closed cannot delete the account. The reader signs in again.
  check("a deletion refused with 401 is not told as a finished one","free","/security",async ({page,button,calls}) => {
    await eraseNow(button);
    await page.getByRole("status").filter({hasText:refusal}).waitFor();
    assert.ok(calls.includes("DELETE me"));
    assert.equal(await page.getByText(over).count(),0);
  },(request,url) => url.pathname === "/api/v1/me" && request.method() === "DELETE" ? {status:401,headers,body:""} : undefined);
  // A sign-in that is too old for the step leaves the session open. The member page stays and offers the way out.
  check("a deletion refused with 403 is not told as a finished one","free","/security",async ({page,button,calls,text}) => {
    await eraseNow(button);
    await page.getByRole("status").filter({hasText:fresh}).waitFor();
    await button(everywhere).waitFor();
    assert.ok(calls.includes("DELETE me"));
    assert.equal(await text(w.invite).count()+await page.getByText(refusal).count()+await page.getByText(over).count(),0);
    assert.equal(await button(w.out).count(),1);
  },(request,url) => url.pathname === "/api/v1/me" && request.method() === "DELETE" ? {status:403,headers,body:""} : undefined);
  check("a deletion that fails keeps the member page and its question","free","/security",async ({page,button,text}) => {
    await eraseNow(button);
    await page.getByRole("status").filter({hasText:tr ? "İstek tamamlanamadı. Yeniden dene." : "Request failed. Try again."}).waitFor();
    assert.equal(await button(tr ? "Kalıcı olarak sil" : "Delete for good").count(),1);
    assert.equal(await text(w.invite).count()+await page.getByText(refusal).count(),0);
  },(request,url) => url.pathname === "/api/v1/me" && request.method() === "DELETE" ? {status:503,headers,body:""} : undefined);
  check("a refused sign-out everywhere is not told as a finished one","free","/security",async ({page,button,calls,text}) => {
    await button(everywhere).click();
    await page.getByRole("status").filter({hasText:fresh}).waitFor();
    await button(everywhere).waitFor();
    assert.ok(calls.includes("DELETE sessions"));
    assert.equal(await text(w.invite).count(),0);
  },(request,url) => url.pathname === "/api/v1/sessions" && request.method() === "DELETE" ? {status:403,headers,body:""} : undefined);
  const old = {out:false,gate:gate()};
  check("a download refused for an old sign-in keeps the page and offers the way out","premium","/privacy",async ({page,button,text}) => {
    await button(tr ? "Profil \u00b7 JSON" : "Export profile").click();
    await page.getByRole("status").filter({hasText:fresh}).waitFor();
    assert.equal(await page.getByText(over).count()+await text(w.invite).count(),0);
    // The advice comes with its button, and the button signs out. Nothing else can be asked for meanwhile.
    await button(w.out).click();
    await waiting(page,button(w.out),7);
    old.gate.open();
    await text(w.invite).waitFor();
    assert.equal(await page.getByText(fresh).count(),0);
  },async (request,url) => {
    if (url.pathname === "/api/v1/export") return {status:403,headers,body:""};
    if (url.pathname === "/api/v1/logout") { await old.gate.shut; old.out = true; return {status:204,headers,body:""}; }
    if (url.pathname === "/api/v1/me" && old.out) return {status:401,headers,body:""};
  });
  check("a watch that must wait shows the wait","premium","/watches#market=DE&shipTo=FR&currency=EUR&id=one",async ({page,button}) => {
    await page.locator("form [name=maximum]").fill("500");
    await button(w.save).click();
    await page.getByRole("status").filter({hasText:tr ? "30 saniye sonra dene." : "Retry in 30 seconds."}).waitFor();
  },(request,url) => url.pathname === "/api/v1/watchlist" && request.method() === "POST" ? {status:429,headers:{...headers,"Retry-After":"30"},body:""} : undefined);
  check("a refused watch names the price, the only value typed","premium","/watches#market=DE&shipTo=FR&currency=EUR&id=one",async ({page,button}) => {
    const form = page.locator("form"), price = tr ? "Fiyatı kontrol et." : "Check the price.";
    await form.locator("[name=maximum]").fill("500");
    await button(w.save).click();
    await page.getByRole("status").filter({hasText:price}).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.name),"maximum");
    // A watch without a price has nothing typed to correct.
    await form.locator("select").selectOption("restock");
    await button(w.save).click();
    await page.getByRole("status").filter({hasText:tr ? "Bu takip kaydedilemedi." : "This watch could not be saved."}).waitFor();
    assert.equal(await page.getByText(price).count(),0);
  },(request,url) => url.pathname === "/api/v1/watchlist" && request.method() === "POST" ? {status:422,headers,body:""} : undefined);
  const ended = {premium:false};
  check("a save refused because Premium ended asks for no new sign-in","premium","/watches#market=DE&shipTo=FR&currency=EUR&id=one",async ({page,button}) => {
    await page.locator("form [name=maximum]").fill("500");
    await button(w.save).click();
    await page.getByText(w.gate).waitFor();
    await settled(page);
    assert.equal(await page.getByText(fresh).count()+await button(w.out).count(),0);
  },(request,url) => {
    // The save is refused, and the account that the page then reads holds no Premium.
    if (url.pathname === "/api/v1/watchlist" && request.method() === "POST") { ended.premium = true; return {status:403,headers,body:""}; }
    if (!ended.premium || request.method() !== "GET") return;
    if (url.pathname === "/api/v1/me") return {headers,json:{plan:"free",csrfToken:"synthetic"}};
    if (url.pathname === "/api/v1/membership") return {headers,json:{plan:"free",state:"none",paidUntil:null,cadence:null}};
  });
  check("a save refused while Premium holds still offers the way out","premium","/watches#market=DE&shipTo=FR&currency=EUR&id=one",async ({page,button}) => {
    await page.locator("form [name=maximum]").fill("500");
    await button(w.save).click();
    await page.getByRole("status").filter({hasText:fresh}).waitFor();
    assert.equal(await button(w.out).count(),1);
  },(request,url) => url.pathname === "/api/v1/watchlist" && request.method() === "POST" ? {status:403,headers,body:""} : undefined);
  const later = {closed:false};
  check("a later exit that goes through carries no old refusal","free","/security",async ({page,button,text}) => {
    await eraseNow(button);
    await page.getByRole("status").filter({hasText:refusal}).waitFor();
    // Another tab signs in, and this page reads the account again.
    later.closed = false;
    await page.evaluate(() => new BroadcastChannel("account-change").postMessage("refresh"));
    await button(everywhere).click();
    await text(w.invite).waitFor();
    assert.equal(await page.getByText(refusal).count(),0);
  },(request,url) => {
    // The server has closed the session before the deletion, and again after the exit that goes through.
    const closing = url.pathname === "/api/v1/me" && request.method() === "DELETE" ? 401 :
      url.pathname === "/api/v1/sessions" && request.method() === "DELETE" ? 204 : 0;
    if (closing) { later.closed = true; return {status:closing,headers,body:""}; }
    if (url.pathname === "/api/v1/me" && later.closed) return {status:401,headers,body:""};
  });
  const shut = {now:false};
  check("a refusal that left the page open does not colour a later ended session","premium","/collection",async ({page,button,calls}) => {
    const reads = () => calls.filter(call => call === "GET me").length, before = reads();
    await button(tr ? "Kaldır" : "Remove").click();
    await page.getByRole("status").filter({hasText:fresh}).waitFor();
    await button(tr ? "Kaldır" : "Remove").waitFor();
    // The refused change has read the account once already. The page does not read it a second time.
    assert.equal(reads(),before+1);
    assert.equal(await page.getByText(refusal).count(),0);
    shut.now = true;
    await button(tr ? "Kaldır" : "Remove").click();
    await page.getByRole("status").filter({hasText:over}).waitFor();
    assert.equal(await page.getByText(refusal).count(),0);
  },(request,url) => url.pathname === "/api/v1/collection" ? {headers,json:[{variantId:"one",available:true}]} :
    url.pathname === "/api/v1/collection/one" ? {status:shut.now ? 401 : 403,headers,body:""} : undefined);
  // A press belongs to the thing it changes. Everything else on the page stays open and stays as it is.
  const name = (part,more) => more ? tr ? part[0]+" \u00b7 sonraki sayfa" : "Next page of "+part[1] : tr ? part[0]+" \u00b7 JSON" : "Export "+part[1];
  const drop = tr ? "Kaldır" : "Remove", taken = {one:gate(),two:gate(),withdrawn:gate()};
  check("removing a model takes its row alone, also two at once","premium","/collection",async ({page,calls,button}) => {
    const rows = page.locator("li"), names = () => rows.evaluateAll(list => list.map(row => row.querySelector("a,[data-gone]").textContent.trim()));
    await rows.nth(2).locator("[data-gone]").waitFor();
    const all = await names(), first = button(drop).first(), second = button(drop).nth(1), size = await box(first), before = calls.length;
    await watch(page);
    await first.focus();
    await page.keyboard.press("Enter");
    await waiting(page,first);
    assert.deepEqual(await box(first),size);
    await second.focus();
    await page.keyboard.down("Enter");
    await waiting(page,second);
    assert.equal(await page.locator("li button[aria-busy=true]").count(),2);
    assert.deepEqual(calls.slice(before),["DELETE collection/one","DELETE collection/two"]);
    taken.one.open();
    await page.waitForFunction(() => document.querySelectorAll("li").length === 2);
    assert.deepEqual(await names(),all.slice(1));
    // The focus stands in the second row, and that one goes now. The row after it takes the focus.
    await rows.first().locator("a").focus();
    taken.two.open();
    await page.waitForFunction(() => document.querySelectorAll("li").length === 1);
    assert.deepEqual(await names(),[all[2]]);
    assert.equal(await button(drop).evaluate(node => node === document.activeElement),true);
    // The key is still held down there. It removes nothing more.
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    assert.match(await page.locator("h1").innerText(),/1$/);
    assert.deepEqual(await noted(page),[drop,drop]);
    assert.equal(calls.length,before+2);
    // After the last row the first control of the block has the focus.
    taken.withdrawn.open();
    await button(drop).click();
    await page.waitForFunction(() => !document.querySelector("li"));
    assert.equal(await page.evaluate(() => document.activeElement.textContent.trim()),tr ? "Katalogdan ekle" : "Add from catalog");
  },async (request,url) => {
    if (url.pathname === "/api/v1/collection") return {headers,json:["one","two","withdrawn"].map(variantId => ({variantId,available:variantId !== "withdrawn"}))};
    const id = /^\/api\/v1\/collection\/(\w+)$/.exec(url.pathname)?.[1];
    if (id) { await taken[id].shut; return {status:204,headers,body:""}; }
  });
  check("a later page that loses its last model gives way to the page before it","premium","/collection",async ({page,button}) => {
    const further = button(tr ? "Sonraki" : "Next"), names = () => page.locator("li [data-gone]").evaluateAll(all => all.map(node => node.textContent.trim()));
    await further.click();
    await further.click();
    assert.equal((await names()).length,1);
    await button(drop).click();
    await page.waitForFunction(() => document.querySelectorAll("li").length === 6);
    assert.equal(await further.count(),0);
    assert.equal(await button(tr ? "Önceki" : "Previous").count(),1);
  },(request,url) => url.pathname === "/api/v1/collection" ? {headers,json:Array.from({length:13},(_,n) => ({variantId:"gone-"+n,available:false}))} :
    url.pathname.startsWith("/api/v1/collection/") ? {status:204,headers,body:""} : undefined);
  const unsaved = gate();
  check("a model that could not be removed keeps its row and its button","premium","/collection",async ({page,button}) => {
    await watch(page);
    await button(drop).first().click();
    await waiting(page,button(drop).first());
    unsaved.open();
    await page.getByRole("status").filter({hasText:tr ? "İstek tamamlanamadı." : "Request failed."}).waitFor();
    assert.equal(await page.locator("li").count(),2);
    assert.deepEqual(await button(drop).first().evaluate(node => [node.disabled,node.hasAttribute("aria-busy"),node === document.activeElement]),[false,false,true]);
    assert.deepEqual(await noted(page),[drop]);
    // The network goes away while the second one is removed.
    await page.route("**/api/v1/collection/two",route => route.abort("internetdisconnected"));
    await button(drop).nth(1).click();
    await page.waitForFunction(() => !document.querySelector("button[aria-busy=true]"));
    await page.getByRole("status").filter({hasText:tr ? "İstek tamamlanamadı." : "Request failed."}).waitFor();
    assert.equal(await page.locator("li").count(),2);
    assert.deepEqual(await noted(page),[drop,drop]);
  },async (request,url) => {
    if (url.pathname === "/api/v1/collection") return {headers,json:["one","two"].map(variantId => ({variantId,available:true}))};
    if (url.pathname === "/api/v1/collection/one") { await unsaved.shut; return {status:503,headers,body:""}; }
  },{viewport:{width:390,height:844}});
  const pack = {profile:gate(),comments:gate(),chats:gate()}, profile = name(["Profil","profile"]), comments = name(["Yorumlar","comments"]);
  check("two downloads and the chat choice run side by side","premium","/privacy",async ({page,calls,button}) => {
    const choice = button(tr ? "Yeni sohbetleri kaydet" : "Save new chats"), before = calls.length, files = [];
    await choice.waitFor();
    // The heading of the downloads keeps its distance from the button above it.
    const near = await choice.evaluate(node => document.querySelector("main h2").getBoundingClientRect().top-node.getBoundingClientRect().bottom);
    assert.ok(near >= 26,String(near));
    await watch(page);
    for (const press of [button(profile),button(comments),choice]) { await press.click(); await waiting(page,press); }
    assert.equal(await page.locator("button[aria-busy=true]").count(),3);
    const arrives = async part => { const file = page.waitForEvent("download"); part.open(); files.push((await file).suggestedFilename()); };
    await arrives(pack.comments);
    await page.waitForFunction(() => document.querySelectorAll("button[aria-busy=true]").length === 2);
    pack.chats.open();
    await button(tr ? "Sohbet kaydını durdur" : "Stop saving new chats").waitFor();
    // The change of the choice leaves the download that still runs alone.
    assert.equal(await button(profile).getAttribute("aria-busy"),"true");
    await arrives(pack.profile);
    await page.waitForFunction(() => !document.querySelector("button[aria-busy=true]"));
    assert.deepEqual(files,["comments.json","profile.json"]);
    assert.deepEqual(await noted(page),[tr ? "Yeni sohbetleri kaydet" : "Save new chats",profile,comments].sort());
    assert.deepEqual(calls.slice(before),["POST export","POST export","PUT preferences/chat-history"]);
  },async (request,url) => {
    if (url.pathname === "/api/v1/preferences/chat-history" && request.method() === "PUT") { await pack.chats.shut; return {headers,json:{save:true}}; }
    if (url.pathname !== "/api/v1/export") return;
    const {section} = request.postDataJSON(), page = requests(0);
    await pack[section].shut;
    return {...page,json:{...page.json,section,items:section === "profile" ? [{signIn:"password",authenticator:false,membership:{plan:"free",state:"none",paidUntil:null,cadence:null}}] : []}};
  });
  for (const [path,press] of [["/collection",drop],["/privacy",profile]]) {
    const side = {down:true,held:gate(),read:gate()};
    check("trying again beside a running press ends neither on "+path,"premium",path,async ({page,button,calls}) => {
      const again = button(w.refresh);
      await again.waitFor();
      await button(press).first().click();
      await waiting(page,button(press).first());
      side.down = false;
      await again.click();
      await waiting(page,again);
      assert.equal(await page.locator("button[aria-busy=true]").count(),2);
      if (path === "/collection") assert.equal(await page.locator("li").count(),2);
      side.read.open();
      await again.waitFor({state:"detached"});
      assert.equal(await button(press).first().getAttribute("aria-busy"),"true");
      const file = path === "/privacy" && page.waitForEvent("download");
      side.held.open();
      await page.waitForFunction(() => !document.querySelector("button[aria-busy=true]"));
      if (file) assert.equal((await file).suggestedFilename(),"profile.json");
      else assert.equal(await page.locator("li").count(),1);
      assert.deepEqual(await page.locator("p[role=status]").allInnerTexts().then(all => all.filter(Boolean)),[]);
      assert.equal(calls.filter(call => /^(DELETE|POST)/.test(call)).length,1);
    },async (request,url) => {
      if (url.pathname === "/api/v1/membership") {
        if (side.down) return {status:503,headers,body:""};
        await side.read.shut;
        return;
      }
      if (url.pathname === "/api/v1/collection") return {headers,json:["one","two"].map(variantId => ({variantId,available:true}))};
      if (url.pathname.startsWith("/api/v1/collection/")) { await side.held.shut; return {status:204,headers,body:""}; }
      if (url.pathname !== "/api/v1/export") return;
      const page = requests(0);
      await side.held.shut;
      return {...page,json:{...page.json,section:"profile",items:[{signIn:"password",authenticator:false,membership:{plan:"free",state:"none",paidUntil:null,cadence:null}}]}};
    });
  }
  const keyed = [gate(),gate()], parted = gate();
  check("the way out shuts the page, and a setup shuts only itself","free","/security",async ({page,calls,button,text}) => {
    const setup = button(w.setup), out = button(everywhere), erase = tr ? "Hesabı sil" : "Delete account";
    await page.getByText(w.current).waitFor();
    await watch(page);
    await setup.click();
    await waiting(page,setup);
    keyed[0].open();
    await page.locator("[data-enrollment]").waitFor();
    assert.deepEqual((await noted(page)).filter(name => !name.startsWith("new ") && name),[w.setup]);
    // The key stays until the next one comes. The code cannot be sent meanwhile.
    await setup.click();
    await waiting(page,setup,1);
    assert.equal(await page.locator("[data-enrollment]").count(),1);
    assert.equal(await button(w.confirm).isDisabled(),true);
    keyed[1].open();
    await page.waitForFunction(() => !document.querySelector("button[aria-busy=true]"));
    const before = calls.length;
    await out.click();
    // Each button that asks something of the account is shut now. Copying the key asks nothing.
    await waiting(page,out,3);
    assert.deepEqual(await page.locator("button:disabled").allInnerTexts(),[w.setup,w.confirm,erase]);
    parted.open();
    await text(w.invite).waitFor();
    assert.deepEqual(calls.slice(before).filter(call => call !== "GET me"),["DELETE sessions"]);
  },async (request,url,calls) => {
    if (url.pathname === "/api/v1/authenticator/setup") { await keyed[calls.filter(call => call === "POST authenticator/setup").length-1].shut; return enrol; }
    if (url.pathname === "/api/v1/me" && parted.done) return {status:401,headers,body:""};
    if (url.pathname === "/api/v1/sessions" && request.method() === "DELETE") { await parted.shut; parted.done = true; return {status:204,headers,body:""}; }
  });
  const asks = {count:0};
  check("a second setup that fails takes the old key away","free","/security",async ({page,button}) => {
    await button(w.setup).click();
    await page.locator("[data-enrollment]").waitFor();
    await button(w.setup).click();
    await page.getByRole("status").filter({hasText:tr ? "İstek tamamlanamadı. Yeniden dene." : "Request failed. Try again."}).waitFor();
    assert.equal(await page.locator("[data-enrollment],input[name=code]").count(),0);
  },(request,url) => url.pathname === "/api/v1/authenticator/setup" ? asks.count++ ? {status:503,headers,body:""} : enrol : undefined);
  const proof = {code:gate(),page:gate()};
  check("the way out waits for the recovery codes, and a hidden page forgets them","free","/security",async ({page,button}) => {
    await button(w.setup).click();
    await page.locator("input[name=code]").fill("123456");
    await button(tr ? "Hesabı sil" : "Delete account").click();
    // The next sessions are asked for first and answered last. By then the list of the new authenticator is there.
    const further = button(tr ? "Sonraki oturumlar" : "Next sessions");
    await further.click();
    await waiting(page,further);
    await button(w.confirm).click();
    await waiting(page,button(w.confirm),3);
    assert.deepEqual(await page.locator("button:disabled").allInnerTexts(),[everywhere,w.setup,tr ? "Kalıcı olarak sil" : "Delete for good"]);
    proof.code.open();
    await page.locator("[data-recovery]").nth(7).waitFor();
    assert.equal(await button(everywhere).isEnabled(),true);
    const last = page.waitForResponse(answer => answer.url().endsWith("sessions?page=2"));
    proof.page.open();
    await last;
    await page.waitForFunction(() => !document.querySelector("button[aria-busy=true]"));
    assert.equal(await page.getByText(w.current).count(),1);
    await page.evaluate(() => { Object.defineProperty(document,"visibilityState",{configurable:true,get:() => "hidden"}); document.dispatchEvent(new Event("visibilitychange")); });
    await page.waitForFunction(() => !document.querySelector("[data-recovery]"));
    assert.equal(await page.getByText(w.current).count(),0);
  },async (request,url) => {
    if (url.pathname === "/api/v1/authenticator/setup") return enrol;
    if (url.pathname === "/api/v1/authenticator/confirm") { await proof.code.shut; return {headers,json:{recoveryCodes:Array.from({length:8},(_,i) => String(i).repeat(32))}}; }
    if (url.pathname !== "/api/v1/sessions") return;
    const own = url.searchParams.get("page") === "1";
    if (!own) await proof.page.shut;
    return {headers,json:{hasMore:own,items:[{current:own,issuedAt:"2026-12-20T12:00:00Z",expiresAt:"2026-12-21T12:00:00Z",mobile:false}]}};
  });
  const unlisted = {reads:0,page:gate()};
  check("sessions that cannot be read after a new authenticator leave no old row","free","/security",async ({page,button}) => {
    const further = button(tr ? "Sonraki oturumlar" : "Next sessions");
    await button(w.setup).click();
    await page.locator("input[name=code]").fill("654321");
    // The code of the old key goes with the key.
    await button(w.setup).click();
    await page.waitForFunction(() => document.querySelector("[data-enrollment]")?.textContent.startsWith("B"));
    assert.equal(await page.locator("input[name=code]").inputValue(),"");
    await page.locator("input[name=code]").fill("123456");
    await further.click();
    await waiting(page,further);
    await button(w.confirm).click();
    await button(w.list).waitFor();
    assert.equal(await page.getByText(w.current).count(),0);
    // The page that was asked for before the confirmation comes now, and it is out of date.
    const last = page.waitForResponse(answer => answer.url().endsWith("sessions?page=2"));
    unlisted.page.open();
    await last;
    await page.waitForFunction(() => !document.querySelector("button[aria-busy=true]"));
    assert.equal(await page.getByText(tr ? /Diğer oturum/ : /Other session/).count(),0);
    await button(w.list).click();
    await page.getByText(w.current).waitFor();
  },async (request,url) => {
    if (url.pathname === "/api/v1/authenticator/setup") return unlisted.set ? {headers,json:{...enrol.json,uri:enrol.json.uri.replace("A".repeat(32),"B".repeat(32))}} : (unlisted.set = true,enrol);
    if (url.pathname === "/api/v1/authenticator/confirm") return {headers,json:{recoveryCodes:Array.from({length:8},(_,i) => String(i).repeat(32))}};
    if (url.pathname !== "/api/v1/sessions") return;
    const own = url.searchParams.get("page") === "1";
    if (!own) await unlisted.page.shut;
    else if (++unlisted.reads === 2) return {status:503,headers,body:""};
    return {headers,json:{hasMore:own,items:[{current:own,issuedAt:"2026-12-20T12:00:00Z",expiresAt:"2026-12-21T12:00:00Z",mobile:false}]}};
  });
  const listed = {one:gate(),two:gate(),new:gate()};
  check("each watch waits for itself, and a saved one takes its place in the list","premium","/watches#market=TR&shipTo=TR&currency=TRY&id=one",async ({page,calls,button}) => {
    const rows = page.locator("li"), resume = tr ? "Devam ettir" : "Resume", lift = button(w.remove), price = page.locator("form [name=maximum]");
    await rows.nth(1).locator("a").waitFor();
    // The two buttons of a row stand together: beside the words on a wide page, and under them on a phone.
    for (const [width,height,under] of [[390,844,true],[1000,800,false]]) {
      await page.setViewportSize({width,height});
      const [words,left,right] = await rows.nth(0).evaluate(node => [node.firstElementChild,...node.querySelectorAll("button")].map(part => {
        const {left,right,top,bottom} = part.getBoundingClientRect(); return {left,right,top,bottom}; }));
      assert.ok(right.left-left.right > 0 && right.left-left.right <= 16 && left.top === right.top,JSON.stringify([width,left,right]));
      assert.equal(left.top >= words.bottom,under,JSON.stringify([width,words,left]));
    }
    const before = calls.length, size = await box(lift.nth(1));
    await price.fill("500");
    await watch(page);
    // The two buttons of one row wait for each other. The other row and the form do not.
    await button(resume).click();
    await waiting(page,button(resume),1);
    await button(resume).click();
    assert.equal(await rows.nth(0).locator("button:disabled").innerText(),w.remove);
    await lift.nth(1).click();
    await button(w.save).click();
    await waiting(page,button(w.save),1);
    assert.deepEqual(await box(lift.nth(1)),size);
    listed.two.open();
    await page.waitForFunction(() => document.querySelectorAll("li").length === 1);
    listed.one.open();
    await button(resume).waitFor({state:"detached"});
    listed.new.open();
    await page.waitForFunction(() => document.querySelectorAll("li").length === 2);
    // The new watch has a lower number than the other one, so it stands first, as after a reload.
    assert.deepEqual(await rows.evaluateAll(list => list.map(row => /500/.test(row.textContent))),[true,false]);
    assert.equal(await price.inputValue(),"500");
    assert.deepEqual(await noted(page),["new "+w.remove,resume,w.remove,w.remove,w.save].sort());
    // The new row asks for the name of its model, and nothing reads the list again.
    assert.deepEqual(calls.slice(before),["POST watchlist","DELETE watchlist/"+uuid(8),"POST watchlist","GET products/one"]);
  },async (request,url) => {
    if (!url.pathname.startsWith("/api/v1/watchlist")) return;
    if (request.method() === "DELETE") { await listed.two.shut; return {status:204,headers,body:""}; }
    if (request.method() === "POST") {
      const old = request.postDataJSON().maximum === 1234.5678;
      await listed[old ? "one" : "new"].shut;
      return {status:old ? 200 : 201,headers,json:{id:uuid(old ? 7 : 6)}};
    }
    return {headers,json:[{id:uuid(7),variantId:"one",topic:"price",maximum:1234.5678,alternative:null,seller:null,destination:place,paused:true},
      {id:uuid(8),variantId:"two",topic:"restock",maximum:null,alternative:null,seller:null,destination:place,paused:false}]};
  });
  const first = {saved:false};
  check("a watch saved before the list was there is read with it","premium","/watches#market=TR&shipTo=TR&currency=TRY&id=one",async ({page,button}) => {
    await button(w.alerts).waitFor();
    await page.locator("form [name=maximum]").fill("500");
    await button(w.save).click();
    await page.locator("li").filter({hasText:/500/}).waitFor();
    assert.equal(await button(w.alerts).count(),0);
  },(request,url) => {
    if (url.pathname !== "/api/v1/watchlist") return;
    if (request.method() === "POST") { first.saved = true; return {status:201,headers,json:{id:uuid(6)}}; }
    return first.saved ? {headers,json:[{id:uuid(6),variantId:"one",topic:"price",maximum:500,alternative:null,seller:null,destination:place,paused:false}]} : {status:503,headers,body:""};
  });
  const race = {reads:0,first:gate()};
  check("a watch saved while the list was read stands in it, also when the list comes late","premium","/watches#market=TR&shipTo=TR&currency=TRY&id=one",async ({page,button}) => {
    await button(w.alerts).click();
    await waiting(page,button(w.alerts));
    await page.locator("form [name=maximum]").fill("500");
    // The list that is read after the save fails. The one that was asked for before it comes last.
    const failed = page.waitForResponse(answer => answer.request().method() === "GET" && answer.url().endsWith("/watchlist"));
    await button(w.save).click();
    assert.equal((await failed).status(),503);
    race.first.open();
    await page.waitForFunction(() => document.querySelectorAll("li").length === 2);
    // The save went through, so nothing is said about the list.
    assert.equal(await page.getByRole("status").filter({hasText:/./}).count(),0);
    assert.deepEqual(await page.locator("li").evaluateAll(list => list.map(row => /500/.test(row.textContent))),[true,false]);
  },async (request,url) => {
    if (url.pathname !== "/api/v1/watchlist") return;
    if (request.method() === "POST") return {status:201,headers,json:{id:uuid(6)}};
    if (++race.reads !== 2) return {status:503,headers,body:""};
    await race.first.shut;
    return {headers,json:[{id:uuid(8),variantId:"two",topic:"restock",maximum:null,alternative:null,seller:null,destination:place,paused:false}]};
  });
  check("a watch that another tab removed goes here as well","premium","/watches",async ({page,button}) => {
    await button(w.remove).click();
    await page.getByText(w.unwatched).waitFor();
    assert.equal(await page.getByRole("status").filter({hasText:/./}).count(),0);
  },(request,url) => request.method() === "DELETE" ? {status:404,headers,body:""} : url.pathname === "/api/v1/watchlist" ?
    {headers,json:[{id:uuid(8),variantId:"two",topic:"restock",maximum:null,alternative:null,seller:null,destination:place,paused:false}]} : undefined);
  const seen = gate(), news = (n,read) => ({id:uuid(n),watchId:uuid(n+3),variantId:"one",topic:"restock",occurredAt:"2026-12-20T12:00:00Z",read,destination:place,details:{source:"Studio"}});
  check("a notification that was read loses its button alone","premium","/notifications",async ({page,calls,button}) => {
    const rows = page.locator("li"), tab = page.locator("nav a[aria-current=page]").last(), count = () => tab.innerText();
    await rows.nth(1).locator("a").waitFor();
    assert.match(await count(),/2$/);
    const before = calls.length;
    await watch(page);
    await button(w.read).first().click();
    await waiting(page,button(w.read).first());
    seen.open();
    await page.waitForFunction(() => document.querySelectorAll("li button").length === 1);
    assert.equal(await rows.count(),2);
    assert.match(await count(),/1$/);
    assert.equal(await rows.nth(0).locator("a").evaluate(node => node === document.activeElement),true);
    const changed = await noted(page);
    assert.deepEqual([changed.length,changed.filter(name => name === w.read).length],[2,1],changed.join());
    assert.deepEqual(calls.slice(before),["PUT notifications/"+uuid(1)+"/read"]);
  },async (request,url) => {
    if (url.pathname === "/api/v1/notifications") return {headers,json:[news(1,false),news(2,false)]};
    if (url.pathname.startsWith("/api/v1/notifications/")) { await seen.shut; return {status:204,headers,body:""}; }
  });
  const book = {erase:gate()};
  check("a deleted request goes from both lists, and a next page that began after it starts the list over","premium","/history",async ({page,calls,button,text}) => {
    const rows = page.locator("li"), report = page.locator("p").filter({has:button(tr ? "Araştırmayı aç" : "Read research")});
    await report.first().waitFor();
    await button(w.history).click();
    await rows.nth(1).waitFor();
    const before = calls.length;
    await watch(page);
    await button(w.erase).nth(1).click();
    // The report of the same request waits with it. The other request and the other report stay open.
    await waiting(page,button(w.erase).nth(1),1);
    assert.equal(await report.nth(1).locator("button").isDisabled(),true);
    book.erase.open();
    await page.waitForFunction(() => document.querySelectorAll("li").length === 1);
    assert.equal(await report.count(),1);
    assert.equal(await button(w.erase).evaluate(node => node === document.activeElement),true);
    assert.deepEqual(calls.slice(before),["DELETE history/"+uuid(2)]);
    assert.deepEqual(await noted(page),[w.erase,tr ? "Araştırmayı aç" : "Read research"].sort());
    // The next page would start after the request that is gone. The list starts over instead of asking for a reload.
    await button(tr ? "Sonraki istekler" : "Next requests").click();
    await page.waitForFunction(() => document.querySelectorAll("li").length === 1 && !document.querySelector("button[aria-busy=true]"));
    assert.equal(await page.getByRole("status").filter({hasText:/./}).count(),0);
    assert.deepEqual(calls.slice(before+1),["POST export","POST export"]);
    await button(tr ? "Sonraki araştırmalar" : "Next research page").click();
    await button(tr ? "Sonraki araştırmalar" : "Next research page").waitFor({state:"detached"});
    assert.equal(await report.count(),1);
    assert.equal(await page.getByRole("status").filter({hasText:/./}).count(),0);
    assert.deepEqual(calls.slice(before+3),["GET research","GET research"]);
  },async (request,url) => {
    if (url.searchParams.has("before")) return {status:404,headers,body:""};
    if (url.pathname === "/api/v1/research") return {headers,json:{next:book.gone ? null : uuid(2),allowance:null,items:(book.gone ? [1] : [1,2]).map(n => ({id:uuid(n),operation:"research",state:"Completed",createdAt:"2026-12-20T12:00:00Z"}))}};
    if (request.method() === "DELETE" && url.pathname.startsWith("/api/v1/history/")) { await book.erase.shut; book.gone = true; return {status:204,headers,body:""}; }
    if (url.pathname !== "/api/v1/export") return;
    if (request.postDataJSON().after) return {status:409,headers,body:""};
    const page = requests(book.gone ? 1 : 2);
    return {...page,json:{...page.json,next:book.gone ? null : uuid(2)}};
  });
  check("an emptied later page does not say that nothing is left","premium","/history",async ({page,button,text}) => {
    const library = tr ? "Sonraki araştırmalar" : "Next research page";
    await button(library).click();
    await button(library).waitFor({state:"detached"});
    await button(w.history).click();
    await button(tr ? "Sonraki istekler" : "Next requests").click();
    await button(tr ? "Sonraki istekler" : "Next requests").waitFor({state:"detached"});
    // The one request of the last page stands in both lists.
    await button(w.erase).click();
    await button(w.erase).waitFor({state:"detached"});
    assert.equal(await text(w.empty).count()+await text(tr ? "Geçmiş boş." : "No requests.").count(),0);
    await button(w.library).click();
    await button(library).waitFor();
    assert.equal(await button(w.library).count(),0);
  },(request,url) => {
    const one = n => [{id:uuid(n),operation:"research",state:"Completed",createdAt:"2026-12-20T12:00:00Z"}];
    if (url.pathname === "/api/v1/research") return {headers,json:{allowance:null,...url.searchParams.has("before") ? {items:one(1),next:null} : {items:one(2),next:uuid(2)}}};
    if (request.method() === "DELETE" && url.pathname.startsWith("/api/v1/history/")) return {status:204,headers,body:""};
    if (url.pathname !== "/api/v1/export") return;
    const page = requests(1);
    return request.postDataJSON().after ? page : {...page,json:{...page.json,items:[{...page.json.items[0],id:uuid(2)}],next:uuid(2)}};
  });
  const freed = {slots:0};
  check("a deleted request gives its slot back","premium","/history",async ({page,calls,button}) => {
    const slots = page.locator("dl dd").last();
    await slots.waitFor();
    assert.equal(await slots.innerText(),"0");
    await button(w.history).click();
    await button(w.erase).nth(1).waitFor();
    const before = calls.length;
    // The second one is no research, so the list of the reports does not know it.
    await button(w.erase).nth(1).click();
    await page.waitForFunction(() => [...document.querySelectorAll("dl dd")].at(-1).innerText === "1");
    assert.deepEqual(calls.slice(before),["DELETE history/"+uuid(2),"GET research"]);
  },(request,url) => {
    if (url.pathname === "/api/v1/research") return {headers,json:{next:null,allowance:{asOf:new Date().toISOString(),researchCeilingMicros:1000000,dailyRemainingMicros:5000000,monthlyRemainingMicros:9000000,openSlots:freed.slots},
      items:[{id:uuid(1),operation:"research",state:"Completed",createdAt:"2026-12-20T12:00:00Z"}]}};
    if (request.method() === "DELETE" && url.pathname.startsWith("/api/v1/history/")) { freed.slots = 1; return {status:204,headers,body:""}; }
    if (url.pathname !== "/api/v1/export") return;
    const page = requests(2);
    page.json.items[1].operation = "assistant";
    return page;
  });
  // The first request runs until it is cancelled, and the second one has failed. Nobody tells the state of the first one by itself.
  const cancelled = {asked:gate(),read:gate(),late:gate()}, never = new Promise(() => {});
  const files = [1,2].map(n => ({id:uuid(n),operation:"research",state:n === 1 ? "Running" : "Failed",createdAt:"2026-12-20T12:00:00Z"}));
  const sheet = (n,state) => ({headers,json:{id:uuid(n),operation:"research",sequence:5,state,events:null,
    cost:{state:state === "Running" ? "Reserved" : "Settled",spentMicros:state === "Running" ? null : 12,ceilingMicros:100},report:null}});
  const standing = page => page.getByText(tr ? /^İstek durumu/ : /^Request status/), stop = tr ? "İsteği iptal et" : "Cancel request", read = tr ? "Araştırmayı aç" : "Read research";
  check("a cancelled request stays in its place until its new state is there","premium","/history",async ({page,button}) => {
    await button(read).first().click();
    await button(stop).click();
    await waiting(page,button(stop),1);
    const again = page.waitForRequest(request => request.method() === "GET" && request.url().endsWith("/research/"+uuid(1)));
    cancelled.asked.open();
    await again;
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    await waiting(page,button(stop),1);
    cancelled.read.open();
    await button(stop).waitFor({state:"detached"});
    assert.match(await standing(page).innerText(),tr ? /İptal edildi$/ : /Cancelled$/);
  },async (request,url) => {
    if (url.pathname === "/api/v1/research") return {headers,json:{next:null,allowance:null,items:files}};
    if (url.pathname.endsWith("/events")) return never;
    if (request.method() === "DELETE") { await cancelled.asked.shut; cancelled.now = true; return {status:204,headers,body:""}; }
    if (url.pathname !== "/api/v1/research/"+uuid(1)) return;
    if (cancelled.now) await cancelled.read.shut;
    return sheet(1,cancelled.now ? "Cancelled" : "Running");
  });
  check("a late cancellation leaves the report that was opened after it alone","premium","/history",async ({page,calls,button}) => {
    await button(read).first().click();
    await button(stop).click();
    await waiting(page,button(stop),1);
    await button(read).nth(1).click();
    await page.getByText(tr ? /^İstek durumu · Başarısız$/ : /^Request status · Failed$/).waitFor();
    cancelled.late.open();
    await page.waitForFunction(() => !document.querySelector("button[aria-busy=true]"));
    assert.match(await standing(page).innerText(),tr ? /Başarısız$/ : /Failed$/);
    assert.deepEqual(calls.filter(call => /^GET research\/[^/]+$/.test(call)),["GET research/"+uuid(1),"GET research/"+uuid(2)]);
  },async (request,url) => {
    if (url.pathname === "/api/v1/research") return {headers,json:{next:null,allowance:null,items:files}};
    if (url.pathname.endsWith("/events")) return never;
    if (request.method() === "DELETE") { await cancelled.late.shut; return {status:204,headers,body:""}; }
    if (url.pathname === "/api/v1/research/"+uuid(1)) return sheet(1,"Running");
    if (url.pathname === "/api/v1/research/"+uuid(2)) return sheet(2,"Failed");
  });
  check("a deletion refused for an old sign-in leaves the list and says what to do","premium","/history",async ({page,button}) => {
    await button(w.history).click();
    await button(w.erase).nth(1).waitFor();
    await watch(page);
    await button(w.erase).first().click();
    await page.getByRole("status").filter({hasText:fresh}).waitFor();
    assert.equal(await button(w.erase).count(),2);
    // The advice brings its own button. Nothing else on the page changes.
    assert.deepEqual(await noted(page),["new "+w.out,w.erase].sort());
  },(request,url) => request.method() === "DELETE" ? {status:403,headers,body:""} : url.pathname === "/api/v1/export" ? requests(2) : undefined);
  const plan = {reads:0,told:0};
  check("Premium that goes and comes back closes the open report and leaves no wait","premium","/history",async ({page,button}) => {
    const lose = async () => { await button(w.history).click(); await button(w.library).or(button(read)).first().waitFor({state:"detached"}); };
    await button(read).nth(1).click();
    await standing(page).waitFor();
    // The refused export reads the account again, and that read does not get the membership.
    await lose();
    assert.equal(await standing(page).count(),0);
    await button(w.refresh).click();
    await button(read).nth(1).waitFor();
    // Nothing follows that report any more, so it does not come back by itself.
    assert.equal(await standing(page).count(),0);
    // The membership goes again while the notifications are still read.
    await page.waitForFunction(() => [...document.querySelectorAll("[role=status] [data-signal]")].some(node => node.checkVisibility()));
    await lose();
    await page.waitForFunction(() => ![...document.querySelectorAll("[role=status] [data-signal]")].some(node => node.checkVisibility()));
  },async (request,url) => {
    if (url.pathname === "/api/v1/membership") return plan.reads++ % 2 ? {status:503,headers,body:""} : undefined;
    if (url.pathname === "/api/v1/notifications") return plan.told++ ? never : undefined;
    if (url.pathname === "/api/v1/export") return {status:403,headers,body:""};
    if (url.pathname === "/api/v1/research") return {headers,json:{next:null,allowance:null,items:files}};
    if (url.pathname === "/api/v1/research/"+uuid(2)) return sheet(2,"Failed");
  });
  const overtaken = gate();
  check("the report that was opened last is the one that shows","premium","/history",async ({page,calls}) => {
    const open = page.getByRole("button",{name:tr ? "Araştırmayı aç" : "Read research",exact:true}), state = page.getByText(tr ? /^İstek durumu/ : /^Request status/);
    await open.nth(1).waitFor();
    await watch(page);
    await open.first().click();
    await waiting(page,open.first());
    await open.nth(1).click();
    await state.waitFor();
    overtaken.open();
    await page.waitForFunction(() => !document.querySelector("button[aria-busy=true]"));
    // The first one is refused only now. Nobody waits for it any more, so nothing is said about it.
    assert.deepEqual(await page.locator("p[role=status]").allInnerTexts().then(all => all.filter(Boolean)),[]);
    assert.equal(await state.count(),1);
    assert.deepEqual(await noted(page),Array(2).fill(tr ? "Araştırmayı aç" : "Read research"));
    assert.equal(calls.filter(call => call.startsWith("GET research/")).length,2);
  },async (request,url) => {
    if (url.pathname === "/api/v1/research") return {headers,json:{next:null,allowance:null,items:[1,2].map(n => ({id:uuid(n),operation:"research",state:"Failed",createdAt:"2026-12-20T12:00:00Z"}))}};
    if (url.pathname === "/api/v1/research/"+uuid(1)) { await overtaken.shut; return {status:404,headers,body:""}; }
    if (url.pathname === "/api/v1/research/"+uuid(2)) return {headers,json:{id:uuid(2),operation:"research",sequence:5,state:"Failed",events:null,
      cost:{state:"Settled",spentMicros:12,ceilingMicros:100},report:null}};
  });
  const held = [gate(),gate()];
  check("a hidden page keeps nothing private, and a press that was running does not stay","premium","/collection",async ({page,button,calls}) => {
    const turn = state => page.evaluate(state => { Object.defineProperty(document,"visibilityState",{configurable:true,get:() => state}); document.dispatchEvent(new Event("visibilitychange")); },state);
    await button(drop).first().click();
    await waiting(page,button(drop).first());
    await turn("hidden");
    await page.waitForFunction(() => !document.querySelector("li"));
    await turn("visible");
    await button(drop).nth(1).waitFor();
    assert.equal(await page.locator("button[aria-busy=true],main button:disabled").count(),0);
    // Another tab signs in while a press runs here. The page starts anew, and no button stays shut.
    await button(drop).first().click();
    await waiting(page,button(drop).first());
    // The answer to the press before the return comes now. It ends nothing that began after it.
    const answered = page.waitForResponse("**/api/v1/collection/one");
    held[0].open();
    await answered;
    await page.waitForTimeout(100);
    await waiting(page,button(drop).first());
    await page.evaluate(() => new BroadcastChannel("account-change").postMessage("refresh"));
    await button(drop).nth(1).waitFor();
    await page.waitForFunction(() => !document.querySelector("button[aria-busy=true]"));
    const last = page.waitForResponse("**/api/v1/collection/one");
    held[1].open();
    await last;
    await page.waitForTimeout(100);
    // The refusal belongs to the page before, so this one says nothing about it.
    assert.equal(await page.getByRole("status").filter({hasText:/./}).count()+await page.locator("button[aria-busy=true]").count(),0);
    assert.equal(await page.locator("li").count(),2);
    assert.equal(calls.filter(call => call === "DELETE collection/one").length,2);
  },async (request,url,calls) => {
    if (url.pathname === "/api/v1/collection") return {headers,json:["one","two"].map(variantId => ({variantId,available:true}))};
    if (url.pathname === "/api/v1/collection/one") {
      const second = calls.filter(call => call === "DELETE collection/one").length > 1;
      await held[+second].shut;
      return {status:second ? 503 : 204,headers,body:""};
    }
  });
  check("a guest who never signed in sees no ended session","guest","/account",async ({page}) => {
    await page.locator("input[name=password]").waitFor();
    assert.equal(await page.getByText(over).count(),0);
  });
  check("a model that left the catalog is named as gone and can be removed","premium","/collection",async ({page,button}) => {
    const gone = page.locator("[data-gone]");
    await gone.waitFor();
    assert.match(await gone.innerText(),tr ? /^withdrawn\s+Artık katalogda yok$/ : /^withdrawn\s+No longer in the catalog$/);
    assert.equal(await page.locator("a[href*='/products/withdrawn']").count(),0);
    assert.equal(await page.locator("a[href*='/products/one']:not(header a)").count() > 0,true);
    assert.equal(await button(tr ? "Kaldır" : "Remove").count(),2);
  },(request,url) => url.pathname === "/api/v1/collection" ?
    {headers,json:[{variantId:"one",available:true},{variantId:"withdrawn",available:false}]} : undefined);
}

try {
  const only = process.env.MEMBER_ONLY && new RegExp(process.env.MEMBER_ONLY);
  const results = await parallel(checks.filter(item => !only || only.test(item.name)),12,async ({name,run}) => {
    try { await run(); console.log("ok",name); return true; }
    catch (error) { console.log("not ok",name,"\n",error.stack?.slice(0,1200)); return false; }
  });
  console.log("member pages",JSON.stringify({passed:results.filter(Boolean).length,total:results.length,seconds:+((performance.now()-started)/1000).toFixed(1)}));
  assert.ok(results.length && results.every(Boolean));
  assert.deepEqual(site.errors,[]);
  assert.deepEqual(site.rejected,[]);
} finally { await site.close(); }
