import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { address, modelName, openSite, parallel, settled } from "./local-site.mjs";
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
  tr:{list:"Oturumları göster",current:/Bu oturum/,alerts:"Takipleri getir",inbox:"Bildirimleri getir",read:"Okundu işaretle",save:"Takibi kaydet",out:"Çıkış yap",refresh:"Yenile",
    open:"Oturum açık",history:"İstek geçmişi",library:"Araştırma kütüphanesi",empty:"Kütüphane boş.",catalog:"Kataloğa git",remove:"Takibi kaldır",
    invite:"Kişisel alanına erişmek için giriş yap.",closed:"Oturum kapalı",lost:"Hesaba ulaşılamadı",erase:"İsteği sil",
    unwatched:"Henüz takip yok.",silent:"Yeni bildirim yok.",setup:"Doğrulayıcı kur",confirm:"Doğrulayıcıyı onayla",gate:/etkin Premium/,
    noCollection:"Koleksiyon alınamadı",noPlan:"Üyelik alınamadı",noChoice:"Kayıt tercihi alınamadı"},
  en:{list:"List sessions",current:/Current session/,alerts:"List watches",inbox:"List notifications",read:"Mark read",save:"Save watch",out:"Sign out",refresh:"Refresh",
    open:"Signed in",history:"Request history",library:"Research library",empty:"No reports yet.",catalog:"Open catalog",remove:"Remove watch",
    invite:"Sign in to access your account.",closed:"Signed out",lost:"Account unavailable",erase:"Delete request",
    unwatched:"No watches yet.",silent:"No notifications.",setup:"Set up authenticator",confirm:"Confirm authenticator",gate:/active Premium/,
    noCollection:"Collection unavailable",noPlan:"Membership unavailable",noChoice:"History preference unavailable"}
};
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
    await button(w.setup).click();
    await page.locator("input[name=code]").fill("123456");
    await button(w.confirm).click();
    await page.locator("[data-recovery]").nth(7).waitFor();
    await page.getByText(w.current).waitFor();
    assert.equal(await button(w.list).count(),0);
  },(request,url) => url.pathname === "/api/v1/authenticator/setup" ? {headers,json:{enrollment:"synthetic",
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
    await button(nextPage).click();
    await button(firstPage).waitFor();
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
  check("a download forgets its next page when the account is read again in place","premium","/privacy",async ({button}) => {
    await button(firstPage).click();
    await button(nextPage).waitFor();
    // Saving the choice reads the account again on the same page, and the account starts every download over.
    await button(tr ? "Yeni sohbetleri kaydet" : "Save new chats").click();
    await button(tr ? "Sohbet kaydını durdur" : "Stop saving new chats").waitFor();
    assert.equal(await button(nextPage).count(),0);
    assert.equal(await button(firstPage).count(),1);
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
    // The card with the heading of a block holds the notice of that block, and no other place repeats it.
    const held = async (text,title) => {
      await page.getByRole("status").filter({hasText:text}).waitFor();
      assert.equal(await page.getByRole("status").filter({hasText:text}).count(),1,title);
      assert.equal(await page.evaluate(([text,title]) => {
        const box = node => node.getBoundingClientRect();
        const note = box([...document.querySelectorAll("[role=status]")].find(node => node.textContent === text));
        const card = box([...document.querySelectorAll("h2")].find(node => node.textContent === title).parentElement);
        return note.height > 0 && note.top >= card.top && note.bottom <= card.bottom;
      },[text,title]),true,title);
    };
    const failed = tr ? "İstek tamamlanamadı. Yeniden dene." : "Request failed. Try again.";
    await button(w.setup).click();
    assert.deepEqual(await copied(page),[]);
    await button(tr ? "Anahtarı kopyala" : "Copy key").click();
    await held(tr ? "Kopyalandı." : "Copied.",tr ? "İki adımlı doğrulama" : "Two-step verification");
    await button(tr ? "Tüm oturumları kapat" : "Sign out everywhere").click();
    await held(failed,tr ? "Cihazlar ve oturumlar" : "Devices and sessions");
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
      down = false;
      await button(w.refresh).click();
      await text(line).waitFor({state:"detached"});
      assert.equal(await button(w.refresh).count(),0);
    },(request,url) => url.pathname === "/api/v1/"+api && down ? {status:503,headers,body:""} : undefined);
  }

  // The export service refuses a sign-in older than five minutes, so the history is asked for only on its button.
  let left = 2;
  check("reports arrive by themselves and the request history waits for its button","premium","/history",async ({page,calls,button,text}) => {
    await text(w.empty).waitFor();
    await page.waitForTimeout(300);
    assert.equal(calls.filter(call => call === "POST export").length,0);
    assert.equal(await button(w.library).count(),0);
    await button(w.history).click();
    await button(w.erase).nth(1).waitFor();
    // Each request is a row of its own: its kind, its own time, and the button at the end.
    const rows = await page.locator("li").filter({has:button(w.erase)}).evaluateAll(nodes => nodes.map(node =>
      [node.firstElementChild.innerText.split(" · ")[0],node.querySelectorAll("time").length,node.lastElementChild.tagName]));
    assert.ok(rows.length > 1);
    for (const row of rows) assert.deepEqual(row,[tr ? "Araştırma" : "Research",1,"BUTTON"]);
    left = 1;
    const before = calls.filter(call => call === "GET research").length;
    await button(w.erase).first().click();
    await page.waitForFunction(name => [...document.querySelectorAll("button")].filter(node => node.innerText === name).length === 1,w.erase);
    await text(w.empty).waitFor();
    assert.equal(calls.filter(call => call === "GET research").length,before+1);
    assert.equal(await button(w.library).count(),0);
  },(request,url) => {
    if (request.method() === "DELETE" && url.pathname.startsWith("/api/v1/history/")) return {status:204,headers,body:""};
    if (url.pathname === "/api/v1/export") return requests(left);
  });

  check("a watch starts from a model in the catalog","premium","/watches",async ({page,button}) => {
    assert.equal(await page.locator("form").count(),0);
    assert.equal(await button(w.alerts).count(),0);
    const link = page.getByRole("link",{name:w.catalog,exact:true});
    assert.equal(new URL(await link.getAttribute("href"),address("/tr")).pathname,"/"+lang+"/catalog");
  });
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
  check("a saved model shows what it is under its name","premium","/collection",async ({page,button}) => {
    const about = page.locator("li [data-about]");
    await about.nth(1).waitFor();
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
  for (const section of ["collection","premium","privacy","security","history","watches","notifications","research","assistant"]) {
    check(section+" opens with its content","premium","/"+section,async ({button,text}) => {
      for (const item of [text(w.open),button(w.out),button(w.refresh)]) assert.equal(await item.count(),0);
    });
    check(section+" gives a guest one invitation","guest","/"+section,async ({page,button,text}) => {
      await text(w.invite).waitFor();
      assert.equal(await text(w.closed).count()+await button(w.refresh).count(),0);
      assert.equal(await page.locator("main,body").first().locator("a[href*='/login']").count(),1);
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
    assert.equal(await page.locator("main,body").first().locator("a[href*='/login']").count(),1);
  },(request,url) => url.pathname === "/api/v1/collection" ? {headers,json:[{variantId:"one",available:true}]} :
    url.pathname === "/api/v1/collection/one" ? {status:401,headers,body:""} : undefined);
  check("a session that closes during a download says why and asks for no retry","premium","/privacy",async ({page,button,text}) => {
    await button(tr ? "Profil \u00b7 JSON" : "Export profile").click();
    await page.getByRole("status").filter({hasText:over}).waitFor();
    assert.equal(await page.getByText(tr ? "İstek tamamlanamadı." : "Request failed.").count(),0);
    assert.equal(await text(w.invite).count(),0);
  },(request,url) => url.pathname === "/api/v1/export" ? {status:401,headers,body:""} : undefined);
  for (const section of ["account","security"]) {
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
    assert.match(line,tr ? / · 1\.234,50 TRY \(/ : / · 1,234\.50 TRY \(/);
    assert.doesNotMatch(line,/\bone\b/);
  },(request,url) => url.pathname === "/api/v1/notifications" ? {headers,json:[{id:uuid(1),watchId:uuid(2),variantId:"one",topic:"price",
    occurredAt:"2026-12-20T12:00:00Z",read:false,destination:place,details:{source:"Studio",condition:"new",total:1234.5,url:"https://store.example/one"}}]} : undefined,
    {timezoneId:"Asia/Tokyo"});
  check("a watch names its model and keeps its button on the row","premium","/watches",async ({page,button}) => {
    const row = page.locator("li").filter({has:button(w.remove)});
    await row.locator("a",{hasText:modelName("two")}).waitFor();
    assert.equal(await row.count(),1);
    assert.doesNotMatch(await row.innerText(),/\btwo\b/);
    // At this width the button stands beside the words, at the end of their line.
    const [words,press] = await row.evaluate(node => [node.firstElementChild,node.lastElementChild].map(part => {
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
  const refusal = tr ? "İşlem tamamlanmadı. Yeniden giriş yapıp tekrar dene." : "That did not go through. Sign in again and retry.";
  const eraseNow = async button => { await button(tr ? "Hesabı sil" : "Delete account").click(); await button(tr ? "Kalıcı olarak sil" : "Delete for good").click(); };
  const fresh = tr ? "Çıkış yapıp yeniden giriş yap. Bu işlem yeni giriş ister." : "Sign out, then sign in again. This step needs a fresh sign-in.";
  const everywhere = tr ? "Tüm oturumları kapat" : "Sign out everywhere";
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
  const old = {out:false};
  check("a download refused for an old sign-in keeps the page and offers the way out","premium","/privacy",async ({page,button,text}) => {
    await button(tr ? "Profil \u00b7 JSON" : "Export profile").click();
    await page.getByRole("status").filter({hasText:fresh}).waitFor();
    assert.equal(await page.getByText(over).count()+await text(w.invite).count(),0);
    // The advice comes with its button, and the button signs out.
    await button(w.out).click();
    await text(w.invite).waitFor();
    assert.equal(await page.getByText(fresh).count(),0);
  },(request,url) => {
    if (url.pathname === "/api/v1/export") return {status:403,headers,body:""};
    if (url.pathname === "/api/v1/logout") { old.out = true; return {status:204,headers,body:""}; }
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
