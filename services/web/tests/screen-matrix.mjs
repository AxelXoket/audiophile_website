import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sections } from "../app/journey.ts";

export const widths = [1440,768,390,320];

export function pathsFor(product) {
  const suffixes=["","/catalog","/products/"+product,"/compare","/login","/register", ...Object.keys(sections).map(area=>"/"+area)];
  const routes=["/","/account", ...["tr","en"].flatMap(lang=>suffixes.map(suffix=>"/"+lang+suffix))];
  assert.equal(new Set(routes).size,34);
  assert.equal(routes.length,34);
  return routes;
}

/** The pictures of the logo and of the orbits by their address. They share the name of a drawing. The moving one gives way to its still picture, so two captures of one page compare. */
const assets=new URL("../build/client/assets/",import.meta.url),marks=new URL("../app/assets/mark/",import.meta.url),orbits=new URL("../app/assets/orbit/",import.meta.url);
const picture=name=>new URL(name+"/hero.webp",marks);
const pictures=new Map([...readdirSync(marks).map(name=>[picture(name),name]),...readdirSync(orbits).map(name=>[new URL(name+"/hero.webp",orbits),"orbit-"+name])]
  .map(([file,name])=>[readFileSync(file).toString("base64"),name]));
export const markFiles=new Map(readdirSync(assets).filter(file=>/^hero-.*webp$/.test(file))
  .map(file=>["/assets/"+file,pictures.get(readFileSync(new URL(file,assets)).toString("base64"))]).filter(([,name])=>name));
assert.deepEqual([...markFiles.values()].sort(),[...pictures.values()].sort(),"every picture of the logo and of the orbits is part of the build");
export const stillMark=path=>["day","night"].includes(markFiles.get(path)) ? fileURLToPath(picture(markFiles.get(path)+"-still")) : undefined;
export const assetFile=path=>stillMark(path) ?? join("build/client",path);

/** Waits for the picture of the mark, also right after the theme has changed. */
export async function markReady(page) {
  const mark=page.locator("header [class*=crest]");
  if(!await mark.count()) return;
  const address=await page.waitForFunction(node=>/^url\("(.*)"\)$/.exec(getComputedStyle(node).backgroundImage)?.[1],await mark.elementHandle());
  await address.evaluate(async src=>{const picture=new Image();picture.src=src;await picture.decode();});
}

export async function checkScroll(page,touch,width,audit) {
  const mark=(key,values={})=>{ if(audit) Object.assign(audit,{key},values); };
  mark("listen");
  const gesture=await page.evaluateHandle(trace=>{
    const events={starts:0,moves:0,ends:0,wheels:0,scrolls:0,scrollend:0};
    const controller=new AbortController();
    const listeners={touchstart:"starts",touchmove:"moves",touchend:"ends",wheel:"wheels",scroll:"scrolls",scrollend:"scrollend"};
    for(const [kind,key] of Object.entries(listeners)) {
      window.addEventListener(kind,event=>{
        if(trace && (kind==="scroll" || kind==="scrollend") && (event.target!==document || !event.isTrusted)) return;
        events[key]++;
      },{capture:true,passive:true,signal:controller.signal});
    }
    return {room:document.documentElement.scrollHeight-innerHeight,events,stop:()=>{controller.abort();return controller.signal.aborted;}};
  },Boolean(audit));
  let input,room,scroll,end;
  try {
    room=await gesture.evaluate(value=>value.room);
    mark("input",{room});
    if(width<500) {
      await dragPage(touch);
      await page.waitForFunction(state=>state.events.ends===1,gesture);
    } else {
      await page.mouse.move(32,72);
      await page.mouse.wheel(0,Math.min(360,Math.max(32,room)));
      await page.waitForFunction(state=>state.events.wheels>0,gesture);
    }
    mark("touch or wheel received");
    if(room>0) await page.waitForFunction(state=>state.events.scrollend>0 && scrollY>0,gesture,{timeout:2500});
    input=await gesture.evaluate(value=>({...value.events}));
    scroll=await page.evaluate(()=>scrollY);
    mark("gesture sampled",{input,scroll});
    if(room>0) assert.ok(scroll>0 && input.scrolls>0 && input.scrollend>0);
    if(width<500) assert.ok(input.starts===1 && input.moves>0 && input.ends===1);
    end=await topOfPage(page);
    mark("end captured",{end});
  } catch(error) {
    error.gesture=await gesture.evaluate(value=>({input:value.events,room:value.room,scroll:scrollY}));
    throw error;
  } finally {
    try {assert.equal(await gesture.evaluate(value=>value.stop()),true);} finally {await gesture.dispose();}
  }
  mark("Home");
  const returned=await returnHome(page,audit);
  mark("returned",{returned});
  if(width<500 && room<=2) await settledTop(page,audit);
  return {scroll,room,end,returned,input};
}

/** After a gesture on a page with no room to scroll: waits for the page to rest at its top, then checks what is painted.
 * The document cannot emit scrollend at zero range, so real frames are compared. Three equal frames alone do not
 * prove rest: under load a page that is still stretched repeats its frame. */
export async function settledTop(page,audit) {
  const samples=await steadyFrames(page,paintedInPlace);
  if(audit) Object.assign(audit,{key:"steadyFrames",samples});
  assert.ok(samples.length>=3 && new Set(samples.slice(-3)).size===1,"overscroll in progress");
  const settled=await captureViewport(page);
  if(audit) Object.assign(audit,{key:"settled viewport",settled});
  checkTop(settled.first,audit);
}

/** Puts a finger down and moves it. The finger stays down until liftFinger. */
export async function pressPage(touch,x=96,distance=400) {
  for(let i=0;i<=5;i++) {
    await touch.send("Input.dispatchTouchEvent",{type:i?"touchMove":"touchStart",
      touchPoints:[{x,y:640-Math.round(distance*i/5)}]});
  }
}

export function liftFinger(touch) {
  return touch.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
}

export async function dragPage(touch,x,distance) {
  await pressPage(touch,x,distance);
  await liftFinger(touch);
}

/** Samples frames until three in a row are equal and, when a check is given, the last one passes it. Three seconds at most. */
export async function steadyFrames(page,resting) {
  const start=performance.now(),samples=[];
  while(performance.now()-start<3000) {
    const bytes=await page.screenshot({type:"jpeg",quality:82,animations:"disabled"});
    const hash=createHash("sha256").update(bytes).digest("hex");
    samples.push(hash);
    if(samples.length>=3 && samples.slice(-3).every(item=>item===hash) && (!resting || await resting(page,bytes))) break;
  }
  return samples;
}

export async function returnHome(page,audit) {
  await page.keyboard.press("Home");
  if(audit) audit.key="Home sent";
  await page.waitForFunction(()=>scrollY===0,undefined,{timeout:2500});
  if(audit) audit.key="Home zero observed";
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  const state=await topOfPage(page);
  if(audit) Object.assign(audit,{key:"Home viewport",home:state});
  checkTop(state,audit);
  return state;
}

// A member never stays on the fixed account address, so only a guest sees it.
export function visitor(path) {
  if(path==="/account") return "guest";
  const page=path.split("/")[2];
  if(!page || ["catalog","products","compare"].includes(page)) return "public";
  return ["login","register"].includes(page)?"guest":"premium";
}

/** Wait for the first line that a member page draws only after the session answer. */
export function memberReady(page,tr) {
  return page.getByText(tr ?
    /^(Oturum açık|Katalogdan ekle|Verilerini indir|Oturumlar|İstek geçmişi|Önceki raporlar|Üyeliği incele|Kataloğa git|Takibi kaydet|Yeni bildirim yok\.|Okundu işaretle|Üyeliğim)$/ :
    /^(Signed in|Add from catalog|Download your data|Sessions|Past requests|Previous reports|View membership|Open catalog|Save watch|No notifications\.|Mark read|Membership)$/
  ).first().waitFor();
}

export async function checkAccount(page,path,role) {
  if(role==="public") return;
  const tr=path.startsWith("/tr/");
  const signed=role!=="guest";
  const plan=role==="premium"?"Premium":tr?"Ücretsiz":"Free";
  const section=path.split("/")[2] || "account";
  const entry=!signed && ["account","login","register"].includes(section);
  const identity=page.getByText(signed ? tr?"Oturum açık":"Signed in" : tr?"Oturum kapalı":"Signed out",{exact:true});
  // Only the account page reports the session, and a guest sees that line on the shared /account address alone.
  if(signed) await memberReady(page,tr);
  else if(entry) await page.locator("input[name=password]").waitFor();
  else await page.locator("main [class*=_guest_]").getByRole("link",{name:tr?"Giriş yap":"Sign in",exact:true}).waitFor();
  assert.equal(await identity.count(),(signed ? section==="account" : path==="/account")?1:0,"session line");
  if(signed && ["account","premium"].includes(section))
    await page.locator("h2 + p").filter({hasText:new RegExp("^"+plan+"$")}).waitFor();
  const preview=["research","assistant"].includes(section);
  const restricted=["watches","notifications"].includes(section);
  if (preview || restricted) {
    const link=name=>page.getByRole("link",{name,exact:true});
    assert.equal(await link(tr?"Üyeliği incele":"View membership").isVisible(),role==="free" || preview && role==="guest","membership gate");
    if(preview)
      assert.equal(await link(tr?"Önceki raporlar":"Previous reports").isVisible(),role==="premium","archive link");
    if(section==="watches")
      assert.equal(await page.getByRole("link",{name:tr?"Kataloğa git":"Open catalog",exact:true}).isVisible(),role==="premium","watch start");
  }
  if (section==="notifications") {
    const empty=page.getByText(tr?"Yeni bildirim yok.":"No notifications.",{exact:true});
    if(role==="premium") await empty.waitFor();
    assert.equal(await empty.isVisible(),role==="premium","notification list");
  }
}

async function focusReport(png) {
  const el=document.activeElement, css=getComputedStyle(el);
  function luminance(value) {
    const rgb=value.match(/[\d.]+/g)?.map(Number);
    if(rgb?.length!==3) return null;
    const [r,g,b]=rgb.map(x=>x/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4);
    return .2126*r+.7152*g+.0722*b;
  }
  const ink=luminance(css.outlineColor);
  let bg=null;
  if (png) {
    const bytes=Uint8Array.from(atob(png),c=>c.charCodeAt(0));
    const image=await createImageBitmap(new Blob([bytes],{type:"image/png"}));
    const surface=new OffscreenCanvas(image.width,image.height);
    const ctx=surface.getContext("2d");
    ctx.drawImage(image,0,0);
    image.close();
    // The catalog banner paints its gradient over the CSS background color.
    // Read the clear strip between the focus ring and the centered search glyph.
    const rect=el.getBoundingClientRect();
    const x=Math.floor((rect.left+rect.width/2)*devicePixelRatio), y=Math.floor((rect.top+rect.height*.16)*devicePixelRatio);
    if(x<0 || y<0 || x>=surface.width || y>=surface.height) throw new Error("Focus outside the viewport");
    bg=luminance("rgb("+ctx.getImageData(x,y,1,1).data.slice(0,3).join(",")+")");
  }
  for(let p=el.parentElement;p && bg===null;p=p.parentElement) bg=luminance(getComputedStyle(p).backgroundColor);
  const ratio=ink===null || bg===null ? 0 : (Math.max(ink,bg)+.05)/(Math.min(ink,bg)+.05);
  const targets=[...document.querySelectorAll("header button[aria-pressed],form[role=search] button,form[action='/auth/google'] button,button[type=submit]")].filter(b=>b.offsetWidth && !b.disabled);
  // A small button is drawn smaller than its press area, and that area is the box after its words.
  const press=(b,side,drawn)=>{const after=getComputedStyle(b,"::after"); return Math.max(drawn,after.pointerEvents==="auto" && parseFloat(after[side]) || 0)>=44;};
  return {tag:el.localName,color:css.outlineColor,ratio:+ratio.toFixed(3),count:targets.length,
    target:targets.length>0 && targets.every(b=>press(b,"width",b.offsetWidth) && press(b,"height",b.offsetHeight)),
    shown:el.getBoundingClientRect().width>0 && !el.closest("[inert]"),
    visible:css.outlineStyle!=="none" && parseFloat(css.outlineWidth)>=2 && ratio>=3};
}

export async function measureFocus(page) {
  const banner=await page.locator("form[role=search] button:focus-visible").count();
  const png=banner ? (await page.screenshot({type:"png",animations:"disabled"})).toString("base64") : null;
  return page.evaluate(focusReport,png);
}

/** Compares the mark on a capture with its own picture. A spot says where the page laid the mark out at that moment,
    and the density counts the pixels of the capture in one CSS pixel. */
export async function readMark(page,data,spots,density=1) {
  return page.evaluate(async ({data,spots,density})=>{
    const header=document.querySelector("header"),picture=new Image();
    picture.src=getComputedStyle(header.querySelector("[class*=crest]")).backgroundImage.slice(5,-2);
    await picture.decode();
    const shot=await createImageBitmap(new Blob([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],{type:"image/jpeg"}));
    const {width,height}=shot;
    const canvas=()=>new OffscreenCanvas(width,160*density).getContext("2d",{willReadFrequently:true});
    const seen=canvas(),drawn=canvas();
    seen.drawImage(shot,0,0);
    shot.close();
    drawn.imageSmoothingQuality="medium";
    const marks=spots.map(spot=>{
      // The browser paints a picture from one whole pixel to another.
      const [left,top,right,bottom]=[spot.left,spot.top,spot.left+spot.width,spot.top+spot.height].map(edge=>Math.round(edge*density));
      const area=[left,top,right-left,bottom-top];
      drawn.fillStyle=getComputedStyle(header).backgroundColor;
      drawn.fillRect(0,0,width,160*density);
      const paper=drawn.getImageData(0,0,1,1).data;
      drawn.drawImage(picture,...area);
      const wanted=drawn.getImageData(...area).data,found=seen.getImageData(...area).data;
      const ink=(pixels,i)=>(pixels[i]+pixels[i+1]+pixels[i+2]-paper[0]-paper[1]-paper[2])/3;
      let filled=0,missing=0,extra=0;
      for(let i=0;i<wanted.length;i+=4) {
        const due=ink(wanted,i),got=ink(found,i);
        if(Math.abs(due)>40) {
          filled++;
          if(!found[i+3] || got/due<.4) missing++;
        } else if(Math.abs(due)<4 && found[i+3] && Math.abs(got)>40) extra++;
      }
      return {filled,missing,extra};
    });
    return {width,height,marks};
  },{data,spots,density});
}

export async function topOfPage(page,bytes) {
  const state=await page.evaluate(()=>{
    const header=document.querySelector("header");
    const crest=header.querySelector("a [class*=crest]");
    const bounds=node=>{
      const {left,top,width,height}=node.getBoundingClientRect();
      return {left,top,width,height};
    };
    const inner=[];
    for(let parent=crest;parent;parent=parent.parentElement) {
      if(parent.scrollTop || parent.scrollLeft) inner.push([parent.tagName,parent.scrollTop,parent.scrollLeft]);
    }
    return {width:innerWidth,density:devicePixelRatio,doc:document.scrollingElement.scrollTop,scroll:scrollY,
      offset:visualViewport.offsetTop,view:visualViewport.pageTop,scale:visualViewport.scale,inner,
      focus:document.activeElement.tagName,header:bounds(header),logo:bounds(crest.closest("a")),crest:bounds(crest)};
  });
  return bytes ? {...state,shape:(await readMark(page,bytes.toString("base64"),[state.crest],state.density)).marks[0]} : state;
}

const inPlace=state=>state.shape.filled>0 && state.shape.missing+state.shape.extra<=state.shape.filled*.1;

/** Tells whether a frame shows the masthead logo where the page lays it out. */
async function paintedInPlace(page,bytes) {
  return inPlace(await topOfPage(page,bytes));
}

export function checkTop(state,audit) {
  const mark=key=>{ if(audit) audit.key=(audit.settled?"settled.":"Home.")+key; };
  mark("scroll");
  assert.equal(state.scroll,0);
  mark("doc");
  assert.equal(state.doc,0);
  mark("offset");
  assert.equal(state.offset,0);
  mark("view");
  assert.equal(state.view,0);
  mark("inner");
  assert.deepEqual(state.inner,[]);
  mark("header.top");
  assert.equal(state.header.top,0);
  mark("geometry");
  assert.ok(state.logo.top>=0 && state.logo.left>=0 && state.crest.height>0);
  if("shape" in state) {
    mark("mask");
    assert.ok(inPlace(state),"painted logo is clipped or displaced");
  }
}

export async function captureViewport(page,file) {
  const bytes=await page.screenshot({path:file,type:"jpeg",quality:82,animations:"disabled"});
  const first=await topOfPage(page,bytes);
  return {file,sha256:createHash("sha256").update(bytes).digest("hex"),first};
}

export function checkPair(paint,full) {
  checkTop(paint.first);
  checkTop(full);
  assert.deepEqual(paint.first.crest,full.crest,"logo moved during full-page capture");
  assert.deepEqual(paint.first.header,full.header,"header moved during full-page capture");
}

/** Where the drum of the home page stands, in degrees. While it turns by itself, its movements know it. Two runs of one of them are a turn. */
/** Opens each panel of a model once, as it appears. The suites that read what stands inside the panels start from here. */
export const openPanels=()=>{
  const met=new WeakSet();
  new MutationObserver(()=>{for(const panel of document.querySelectorAll("details:has(>summary>h2)")) if(!met.has(panel)){met.add(panel);panel.open=true;}})
    .observe(document,{childList:true,subtree:true});
};
export const drumTurn=()=>{
  const drum=document.querySelector("[data-cylinder]"), way=drum.querySelector("[data-art]").getAnimations().find(item=>item instanceof CSSAnimation);
  return way ? way.currentTime/way.effect.getComputedTiming().duration*180 : parseFloat(drum.style.getPropertyValue("--turn")) || 0;
};
