import test from "node:test";
import assert from "node:assert/strict";
import { codeClock, codeGap, codeLife, lapsedCheckpoint, passwordError, registrationError, restoreCheckpoint, stepMinutes } from "../app/access.ts";
import { carriedStep, entryTarget, entryUrl, homeMarket, mailConfirmed, pageTitle, rememberGoogle, sections, workspace } from "../app/journey.ts";

const record = { username: "studio_1", email: "new@example.invalid" };
const check = (password, overrides = {}) =>
  registrationError({ ...record, password, confirmation:password, ...overrides });

test("Confirm the same password before sending either value", () => {
  const pass = "correct phrase with space ";
  assert.equal(check(pass), null);
  assert.equal(check(pass, { confirmation:pass.trim() }), "confirmation");
  assert.equal(check(pass, { confirmation:"" }), "confirmation");
});
test("Registration counts Unicode code points like the account service", () => {
  for (const count of [14,15,256,257]) {
    const value = "x" + "🎧".repeat(count - 1);
    assert.equal(check(value), count < 15 || count > 256 ? "password" : null);
  }
  assert.equal(check("a".repeat(16)), "password");
  assert.equal(check(" ".repeat(15) + "\t"), "password");
});
test("Check username and email before the password fields", () => {
  for (const name of ["ab","_no","a@b","a".repeat(33)]) assert.equal(check("",{ username:name }),"username");
  for (const name of ["A.b","A".repeat(32)]) assert.equal(check("",{ username:name,email:"a@b" }),"email");
  assert.equal(check("",{ email:"a".repeat(250)+"@b.cc" }),"email");
  assert.equal(check("",{ email:"a".repeat(249)+"@b.cc" }),"password");
});
test("Resume only an unexpired verification step", () => {
  const time = 1_800_000_000_000;
  assert.deepEqual(Object.keys(stepMinutes).sort(),["email","factor","forgot","google-check","google-factor","reset"]);
  for (const step of Object.keys(stepMinutes)) {
    const end = time + stepMinutes[step] * 60_000;
    assert.equal(restoreCheckpoint({ step,time },end-1),step);
    assert.equal(restoreCheckpoint({ step,time },end),undefined);
    assert.equal(restoreCheckpoint({ step,time },time-1),undefined);
    // The same step is reported as run out from the first moment it can no longer be resumed.
    assert.equal(lapsedCheckpoint({ step,time },end-1),undefined);
    assert.equal(lapsedCheckpoint({ step,time },end),step);
    assert.equal(lapsedCheckpoint({ step,time },end+86_400_000),step);
    assert.equal(lapsedCheckpoint({ step,time },time-1),undefined);
  }
  // A reset counts from its last code. A registration keeps its beginning.
  const sent = time + 60_000, life = stepMinutes.reset * 60_000;
  assert.equal(restoreCheckpoint({ step:"reset",time,sent },sent+life-1),"reset");
  assert.equal(restoreCheckpoint({ step:"reset",time,sent },sent+life),undefined);
  assert.equal(restoreCheckpoint({ step:"email",time,sent },time+stepMinutes.email*60_000),undefined);
  for (const invalid of [null, {}, {step:"login",time}, {step:"email",time:NaN}]) {
    assert.equal(restoreCheckpoint(invalid,time),undefined);
    assert.equal(lapsedCheckpoint(invalid,time+86_400_000),undefined);
  }
});
test("Keep public selection across login and registration and refuse every other return", () => {
  for (const lang of ["tr","en"]) for (const mode of ["login","register"]) {
    const target = workspace("/"+lang+"/research","#market=DE&shipTo=FR&currency=EUR&id=a&id=b");
    const link = new URL(entryUrl(mode,target),"https://example.invalid");
    assert.equal(link.pathname,"/"+lang+"/"+mode);
    assert.equal(link.search,"");
    assert.deepEqual(entryTarget(link.pathname,link.hash),target);
    for (const suffix of ["&section=history","&id=a","&market=TR","&next=https://invalid.example","&question=private"])
      assert.equal(entryTarget(link.pathname,link.hash+suffix).invalid,true);
    assert.equal(entryTarget(link.pathname,link.hash.replace("research","constructor")).invalid,true);
    assert.deepEqual(entryTarget(link.pathname,""),{area:"account",page:homeMarket(lang),ids:[]});
  }
});

test("every address has its own tab title", () => {
  const site = "The Audiophile Catalog", dot = " \u00b7 ";
  for (const path of ["/","/tr","/en","/tr/","/en/"]) assert.equal(pageTitle(path),site,path);
  const named = { "/account":"Sign in", "/tr/login":"Giriş yap", "/en/login":"Sign in", "/tr/register":"Hesap oluştur", "/en/register":"Create account",
    "/tr/catalog":"Katalog", "/en/catalog":"Catalog", "/tr/compare":"Karşılaştırma", "/en/compare":"Comparison",
    "/tr/products/one":"Kulaklık", "/en/products/one":"Headphone" };
  for (const [key,[turkish,english]] of Object.entries(sections)) Object.assign(named,{["/tr/"+key]:turkish,["/en/"+key]:english});
  assert.equal(Object.keys(named).length,11+2*Object.keys(sections).length);
  for (const [path,name] of Object.entries(named)) assert.equal(pageTitle(path),name+dot+site,path);
  for (const path of ["/tr/yok","/tr/catalog/extra","/tr/products","/tr/products/one/two","/tr/login/extra","/tr/account/extra"])
    assert.equal(pageTitle(path),"Sayfa bulunamadı"+dot+site,path);
  for (const path of ["/en/none","/none","/account/extra","/accounts","/en/compare/extra"])
    assert.equal(pageTitle(path),"Page not found"+dot+site,path);
});

test("A new password is judged by the registration rules", () => {
  const pass = "correct phrase 12";
  assert.equal(passwordError(pass,pass),null);
  assert.equal(passwordError("x" + "🎧".repeat(13),"x" + "🎧".repeat(13)),"password");
  assert.equal(passwordError(pass,pass + " "),"confirmation");
  assert.equal(check(pass),passwordError(pass,pass));
});
test("A kept step tells when its code left and when another may be asked for", () => {
  const time = 1_800_000_000_000, now = time + 90_000;
  assert.deepEqual(codeClock({ step:"email",time },now),{ sent:time,open:time + codeGap });
  assert.deepEqual(codeClock({ step:"email",time,sent:time + 70_000,open:now + 45_000 },now),{ sent:time + 70_000,open:now + 45_000 });
  // The latest moment each time may name is still believed.
  assert.deepEqual(codeClock({ time,sent:now,open:now + codeLife },now),{ sent:now,open:now + codeLife });
  // A time from the future or of another kind is not. A wait never outlasts the longest one.
  assert.deepEqual(codeClock({ time,sent:now + 1,open:"soon" },now),{ sent:time,open:time + codeGap });
  assert.deepEqual(codeClock({ time,sent:time,open:now + codeLife + 1 },now),{ sent:time,open:time + codeGap });
  assert.deepEqual(codeClock(null,now),{ sent:now,open:now + codeGap });
});
test("a step goes to the other language once, and never without storage", () => {
  let stored = null;
  const tab = { getItem:()=>stored, setItem:(_,value)=>{stored=value;}, removeItem:()=>{stored=null;} };
  const step = { step:"email",time:1,sent:2,open:3 };
  assert.equal(carriedStep("consume",undefined,tab),undefined);
  assert.equal(carriedStep("save",step,tab),step);
  assert.deepEqual(carriedStep("consume",undefined,tab),step);
  assert.equal(stored,null);
  assert.equal(carriedStep("consume",undefined,tab),undefined);
  // What this page did not write is taken away unread.
  stored = "{";
  assert.equal(carriedStep("consume",undefined,tab),undefined);
  assert.equal(stored,null);
  const closed = { getItem() { throw new Error("closed"); }, setItem() { throw new Error("closed"); }, removeItem() { throw new Error("closed"); } };
  assert.equal(carriedStep("save",step,closed),undefined);
  assert.equal(carriedStep("consume",undefined,closed),undefined);
});
test("a confirmed e-mail address is told once, and never without storage", () => {
  let stored = null;
  const tab = { getItem:()=>stored, setItem:(_,value)=>{stored=value;}, removeItem:()=>{stored=null;} };
  assert.equal(mailConfirmed("consume",tab),false);
  assert.equal(mailConfirmed("save",tab),true);
  assert.equal(mailConfirmed("consume",tab),true);
  assert.equal(stored,null);
  assert.equal(mailConfirmed("consume",tab),false);
  // A value that this page did not write is no note, and it is taken away.
  stored = "true";
  assert.equal(mailConfirmed("consume",tab),false);
  assert.equal(stored,null);
  const closed = { getItem() { throw new Error("closed"); }, setItem() { throw new Error("closed"); }, removeItem() { throw new Error("closed"); } };
  assert.equal(mailConfirmed("save",closed),false);
  assert.equal(mailConfirmed("consume",closed),false);
});

test("Google verification restores an explicit, recent choice only in its tab", () => {
  let stored = null;
  const tab = { getItem:()=>stored, setItem:(_,value)=>{stored=value;}, removeItem:()=>{stored=null;} };
  const time=1_800_000_000_000;
  assert.equal(rememberGoogle("read",tab,time),false);
  rememberGoogle("save",tab,time);
  assert.equal(rememberGoogle("read",tab,time-1),false);
  assert.equal(rememberGoogle("read",tab,time),true);
  assert.equal(rememberGoogle("read",tab,time+299999),true);
  assert.equal(rememberGoogle("read",tab,time+300000),false);
  rememberGoogle("clear",tab);
  assert.equal(rememberGoogle("read",tab,time+1),false);
  for (stored of ["true","0","",String(time)+".0"]) assert.equal(rememberGoogle("read",tab,time),false);
  assert.equal(rememberGoogle("read",{getItem(){throw Error("blocked");}}),false);
});
