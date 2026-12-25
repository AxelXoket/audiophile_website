import test from "node:test";
import assert from "node:assert/strict";
import { registrationError, restoreCheckpoint } from "../app/access.ts";
import { entryTarget, entryUrl, homeMarket, rememberGoogle, workspace } from "../app/journey.ts";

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
  for (const step of ["email","google-check","google-factor","factor"]) {
    const end = time + (step === "email" ? 600000 : 300000);
    assert.equal(restoreCheckpoint({ step,time },end-1),step);
    assert.equal(restoreCheckpoint({ step,time },end),undefined);
    assert.equal(restoreCheckpoint({ step,time },time-1),undefined);
  }
  for (const invalid of [null, {}, {step:"login",time}, {step:"email",time:NaN}])
    assert.equal(restoreCheckpoint(invalid,time),undefined);
});
test("Keep public selection across login and registration without a return URL", () => {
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
