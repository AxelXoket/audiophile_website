import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { sections } from "../app/journey.ts";
import { pathsFor, widths, checkScroll, returnHome, visitor, checkAccount, measureFocus, topOfPage, checkTop, captureViewport, checkPair, markReady, stillMark } from "./screen-matrix.mjs";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");

function requireCoverage(rows,expected) {
  const keys=list=>list.map(row=>JSON.stringify(row)).sort();
  const actual=keys(rows);
  assert.equal(actual.length,expected.length,"Missing or extra view");
  assert.equal(new Set(actual).size,actual.length,"Duplicate view");
  assert.deepEqual(actual,keys(expected),"Unexpected view");
}

// Capture input and visual offsets in the document's monotonic clock, without reading form values.
async function traceDocument(page) {
  return page.evaluateHandle(()=>{
    const controller=new AbortController(), timeline=[];
    const {documentElement:root,body}=document;
    const observe=(event,input)=>{
      const viewport=visualViewport;
      const header=document.querySelector("header");
      timeline.push({event,trusted:input?.isTrusted??false,document:input?.target===document,ms:performance.now(),scroll:scrollY,doc:document.scrollingElement.scrollTop,
        root:[root.clientWidth,root.clientHeight,root.scrollWidth,root.scrollHeight],
        body:[body.clientWidth,body.clientHeight,body.scrollWidth,body.scrollHeight],
        viewport:[innerWidth,innerHeight,viewport.width,viewport.height,viewport.pageTop,viewport.offsetTop],
        focus:document.activeElement?.tagName,top:header?.getBoundingClientRect().top});
    };
    const options={capture:true,passive:true,signal:controller.signal};
    for(const name of ["scroll","scrollend","touchstart","touchmove","touchend","wheel","focusin","focusout"])
      window.addEventListener(name,input=>observe(name,input),options);
    for(const name of ["keydown","keyup"]) window.addEventListener(name,event=>{
      if(event.key==="Home") {
        observe(name+" Home",event);
        if(name==="keydown") requestAnimationFrame(()=>{
          observe("Home frame 1");
          requestAnimationFrame(()=>observe("Home frame 2"));
        });
      }
      if(event.key==="Tab") observe(name+" Tab",event);
    },options);
    observe("initial");
    return {mark:observe,read:async()=>{
      observe("outcome");
      await new Promise(done=>requestAnimationFrame(()=>{
        observe("final frame 1");
        requestAnimationFrame(()=>{ observe("final frame 2");done(); });
      }));
      controller.abort();
      return {timeOrigin:performance.timeOrigin,timeline};
    }};
  });
}

function safeFailure(error) {
  const scalar=value=>Number.isFinite(value) || typeof value==="boolean" ? value : null;
  const frame=error.stack?.match(/(screen-matrix|gateway-screens)\.mjs:(\d+):(\d+)/);
  const type=["AssertionError","TimeoutError"].includes(error.name)?error.name:"Error";
  return {type,location:frame?.slice(1),actual:scalar(error.actual),expected:scalar(error.expected)};
}

async function finalSnapshots(page,trace,evidence,name) {
  const start=performance.now();
  const samples=[];
  const frames=[];
  do {
    const index=samples.length+1;
    await trace.evaluate((t,i)=>t.mark("before capture "+i),index);
    const bytes=await page.screenshot({type:"png",animations:"allow"});
    await trace.evaluate((t,i)=>t.mark("after capture "+i),index);
    const digest=hash(bytes);
    samples.push(digest);
    if(frames.length && frames.at(-1).digest!==digest) frames.length=0;
    frames.push({digest,bytes,index});
    if(frames.length===3) break;
  } while(performance.now()-start<3000);
  const images=[];
  for(const frame of frames) {
    const file=name+"-final-"+frame.index+".png";
    await writeFile(join(evidence,file),frame.bytes);
    images.push({file,index:frame.index,digest:frame.digest});
  }
  return {samples,images};
}

function inspectGesture({timeline,stable,wanted,room,width}) {
  const problems=[];
  const expect=(ok,reason)=>{if(!ok) problems.push(reason);};
  const home=timeline.findIndex(s=>s.event==="keydown Home" && s.trusted);
  const beforeHome=timeline.slice(0,Math.max(0,home));
  const nextFocus=timeline.findIndex((s,i)=>i>home && ["focusin","focusout","keydown Tab"].includes(s.event));
  const afterHome=timeline.slice(home+1,nextFocus<0?timeline.length:nextFocus);
  const first=timeline[0];
  const atTop=s=>s.doc===0 && s.scroll===0 && s.top===0 && s.viewport[4]===0 && s.viewport[5]===0;
  const root=s=>s.document && s.trusted;
  const scroll=s=>root(s) && s.event==="scroll";
  const end=s=>root(s) && s.event==="scrollend";
  expect(first.viewport[0]===width && first.viewport[1]===846-wanted && first.root[3]===846 &&
    first.root[3]-first.viewport[1]===room && room===wanted,"range");
  expect(atTop(first),"initial offset");
  expect(home>0,"Home missing");
  const touch=beforeHome.filter(s=>s.trusted && s.event.startsWith("touch"));
  expect(touch.length>=3 && touch[0].event==="touchstart" && touch.at(-1).event==="touchend" &&
    touch.slice(1,-1).every(s=>s.event==="touchmove"),"touch sequence");
  if(wanted===0) {
    expect(timeline.every(atTop) && !timeline.some(scroll),"unexpected movement");
  } else {
    const start=beforeHome.findIndex(s=>s.trusted && s.event==="touchstart");
    const moved=beforeHome.findLastIndex(s=>scroll(s) && s.scroll>0);
    const finished=beforeHome.findLastIndex(s=>end(s) && s.scroll>0);
    expect(start>=0 && moved>start && finished>moved && timeline[home]?.scroll>0 &&
      beforeHome.slice(finished).every(s=>s.scroll>0),"gesture completion");
    const restored=afterHome.findLastIndex(s=>scroll(s) && atTop(s));
    const returnEnd=afterHome.findLastIndex(s=>end(s) && atTop(s));
    expect(restored>=0 && returnEnd>restored && afterHome.slice(returnEnd).every(atTop),"Home completion");
  }
  expect(timeline.slice(-2).every(atTop),"final frames");
  const entries=stable?.images ?? [];
  expect(entries.length===3 && new Set(entries.map(x=>x.digest)).size===1,"three stable screenshots");
  for(const {index} of entries) {
    const pair=afterHome.filter(s=>s.event==="before capture "+index || s.event==="after capture "+index);
    expect(pair.length===2 && pair.every(atTop),"capture at top "+index);
  }
  return problems;
}

async function traceGesture({page,touch,width,name,evidence,toggle,before,wanted}) {
  const trace=await traceDocument(page);
  const record={name,before,wanted,width,phase:"gesture",key:"start"};
  let error;
  function remember(failure) {
    if(error) {
      record.secondary=safeFailure(failure);
      return;
    }
    error=failure;
    record.failure=safeFailure(failure);
    record.gesture=failure.gesture;
  }
  try {
    try { record.movement=await checkScroll(page,touch,width,record); }
    catch (failure) {remember(failure);}
    // Preserve the first assertion even if final paint is still moving.
    if(!error) record.phase="post-Home";
    record.stable=await finalSnapshots(page,trace,evidence,name);
    if(!error) {
      record.phase="focus";
      record.key="toggle";
      await toggle.focus();
      record.key="tab";
      await page.keyboard.press("Tab");
      record.key="measure";
      record.focus=await measureFocus(page);
      record.phase="complete";
    }
  } catch (failure) {remember(failure);}
  finally {
    try {
      Object.assign(record,await trace.evaluate(value=>value.read()));
      record.problems=inspectGesture(record);
    } catch (failure) {remember(failure);}
    finally {
      await appendFile(join(evidence,"gestures.jsonl"),JSON.stringify(record)+"\n");
      await trace.dispose();
    }
  }
  if(error) throw error;
  assert.deepEqual(record.problems,[]);
  const {movement,focus}=record;
  if(wanted>0) assert.ok(movement.scroll>0 && movement.input.scrollend>0);
  return {movement,focus};
}

// Toolbar geometry is measured from rendered fragments, including adjacent text nodes.
function toolbarMeasurements(button) {
  const bar=button.parentElement;
  const [filter,group,count,sort,view]=bar.children;
  const root=document.documentElement,zoom=Number(getComputedStyle(root).zoom);
  const box=node=>{
    const {left,top,right,bottom,width,height}=node.getBoundingClientRect();
    return {left,top,right,bottom,width,height};
  };
  const labels={filter,count,sort:sort.querySelector("span")};
  const controls={filter};
  [...group.querySelectorAll("a")].forEach((el,i)=>labels["group"+i]=controls["group"+i]=el);
  controls.sort=sort;
  [...view.querySelectorAll("button")].forEach((el,i)=>controls["view"+i]=el);
  const text={},targets={};
  for(const [key,node] of Object.entries(labels)) {
    const walker=document.createTreeWalker(node,NodeFilter.SHOW_TEXT);
    const bounds=box(node),lines=[],fragments=[],words=[];
    let value="";
    for(let current=walker.nextNode();current;current=walker.nextNode()) {
      if(current.parentElement.closest("svg")) continue;
      value+=current.textContent;
      const range=document.createRange();
      for(const match of current.data.matchAll(/\S+/gu)) {
        range.setStart(current,match.index);
        range.setEnd(current,match.index+match[0].length);
        const ticks=[],boxes=[];
        for(const r of range.getClientRects()) {
          if(!r.width || !r.height) continue;
          if(!ticks.some(y=>Math.abs(y-r.top)<1)) ticks.push(r.top);
          boxes.push([r.left,r.top,r.right,r.bottom]);
        }
        words.push({word:match[0],rows:ticks.length,boxes});
      }
      range.selectNodeContents(current);
      for(const rect of range.getClientRects()) {
        if(!rect.width || !rect.height) continue;
        if(!lines.some(y=>Math.abs(y-rect.top)<1)) lines.push(rect.top);
        fragments.push([rect.left,rect.top,rect.right,rect.bottom]);
      }
    }
    const contained=fragments.every(([x,y,r,b])=>x>=bounds.left-1 && r<=bounds.right+1 && y>=bounds.top-1 && b<=bounds.bottom+1);
    text[key]={value:value.trim().replace(/\s+/g," "),bounds,words,lines,fragments,contained,overrun:node.scrollWidth-node.clientWidth};
  }
  for(const [key,node] of Object.entries(controls)) {
    const bounds=box(node),{left,right,top,height}=bounds;
    const hits=[left+zoom,(left+right)/2,right-zoom].map(x=>node.contains(document.elementFromPoint(x,top+height/2)));
    const style=getComputedStyle(node);
    targets[key]={bounds,hits,minHeight:style.minHeight,height:style.height,minWidth:style.minWidth,
      padding:style.padding,whiteSpace:style.whiteSpace,overflowWrap:style.overflowWrap,lineHeight:style.lineHeight};
  }
  const cards=[...document.querySelectorAll("ul[data-list] article")].map(el=>{
    const image=el.querySelector("[data-artwork]");
    return {path:new URL(el.querySelector("a").href).pathname,card:box(el),
      image:image ? box(image) : null,artwork:image?.dataset.artwork};
  });
  const selector=sort.querySelector("select"),caption=sort.querySelector("span");
  return {zoom,text,targets,cards,select:box(selector),sortValue:selector.value,ellipsis:getComputedStyle(caption).textOverflow,bar:box(bar),width:innerWidth,client:root.clientWidth,scroll:scrollY,
    overflow:root.scrollWidth-root.clientWidth,theme:root.dataset.theme};
}

function toolbarProblems({text,targets,width,client,overflow,cards,scroll,theme,zoom,sortValue},plan) {
  const issues=[];
  const keys=["filter","group0","group1","group2","group3","sort","view0","view1"];
  if(width!==plan.width || zoom!==plan.zoom || theme!==plan.theme || overflow>0 || scroll!==0) issues.push("viewport");
  if(!cards.length || !cards.some(c=>c.artwork==="ready")) issues.push("cards");
  const expected=[...keys.slice(0,6),"count"];
  if(Object.keys(text).length!==expected.length || Object.keys(targets).length!==keys.length) issues.push("inventory");
  for(const key of expected) {
    const row=text[key];
    if(!row?.value || !row.lines.length) issues.push(key+".missing");
    else if(row.lines.length!==1 || !row.words.length || row.words.some(w=>w.rows!==1)) issues.push(key+".lines");
    else if(!row.contained || row.overrun>0) issues.push(key+".clip");
  }
  if(text.filter?.value && text.filter.value!==(plan.lang==="tr"?"Filtreler":"Filters")) issues.push("filter.label");
  const price=plan.caseName==="price";
  const label=price ? (plan.lang==="tr"?"Artan fiyat":"Lowest price") : "Model A-Z";
  if(text.sort?.value!==label || sortValue!==(price?"price-asc":"name")) issues.push("sort.label");
  if(text.count?.value!==cards.length+(plan.lang==="tr"?" model":" models")) issues.push("count.label");
  for(const [i,key] of keys.entries()) {
    const target=targets[key];
    if(!target) {issues.push(key+".absent");continue;}
    const b=target.bounds;
    if(b.left<0 || b.right>client || b.height<44*zoom || (key==="filter" && b.width<44*zoom) ||
        !target.hits.every(Boolean)) issues.push(key+".target");
    for(const other of keys.slice(0,i)) {
      const a=targets[other]?.bounds;
      if(a && a.left<b.right && b.left<a.right && a.top<b.bottom && b.top<a.bottom) issues.push(key+"."+other+".overlap");
    }
  }
  return issues;
}

async function toolbarWheel(page,locked) {
  const watch=await page.evaluateHandle(()=>{
    const controller=new AbortController(),state={from:scrollY,wheel:0,scroll:0,end:0};
    for(const [kind,key] of [["wheel","wheel"],["scroll","scroll"],["scrollend","end"]]) {
      window.addEventListener(kind,event=>{
        if(event.isTrusted && (kind==="wheel" || event.target===document)) state[key]++;
      },{passive:true,capture:true,signal:controller.signal});
    }
    return {state,stop:()=>controller.abort()};
  });
  try {
    await page.mouse.move(3,3);
    await page.mouse.wheel(0,360);
    await page.waitForFunction(w=>w.state.wheel>0,watch);
    if(!locked) await page.waitForFunction(w=>w.state.end>0 && scrollY>w.state.from,watch);
    return await watch.evaluate(async w=>{
      await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
      return {...w.state,to:scrollY,overflow:getComputedStyle(document.documentElement).overflowY};
    });
  } finally {
    try { await watch.evaluate(w=>w.stop()); } finally { await watch.dispose(); }
  }
}

// Watch the original browser events. Do not scroll the target or end animations for the camera.
function dialogTimeline(button,opening) {
  const start=performance.now(),events=[],controller=new AbortController();
  const box=el=>{
    if(!el) return null;
    const {top,left,width,height,right,bottom}=el.getBoundingClientRect();
    const overlap=Math.max(0,Math.min(right,document.documentElement.clientWidth)-Math.max(0,left))*
      Math.max(0,Math.min(bottom,innerHeight)-Math.max(0,top));
    return {top,left,width,height,right,bottom,overlap};
  };
  const scroller=el=>el && ({top:el.scrollTop,left:el.scrollLeft,max:el.scrollHeight-el.clientHeight,
    client:el.clientHeight,height:el.scrollHeight,overflow:getComputedStyle(el).overflowY});
  const nodeName=node=>node?.nodeName??null;
  const sample=(phase,source=null)=>{
    const d=document.querySelector("dialog[open]"),heading=d?.querySelector("h2");
    const close=d?.querySelector(":scope > button"),r=box(close),active=document.activeElement;
    const root=document.documentElement,v=visualViewport;
    const which=el=>!el?null:el===document?"document":el===button?"filter":el===close?"close":
      el===d?"dialog":el===heading?"heading":nodeName(el);
    const hits=[];
    if(close) {
      for(const [x,y] of [[r.left+r.width/2,r.top+r.height/2],[r.left+1,r.top+r.height/2],
          [r.right-1,r.top+r.height/2],[r.left+r.width/2,r.top+1],[r.left+r.width/2,r.bottom-1]]) {
        const hit=document.elementFromPoint(x,y);
        hits.push({x,y,element:which(hit),belongs:close.contains(hit)});
      }
    }
    const animations=d?.getAnimations().map(item=>({state:item.playState,time:item.currentTime}))??[];
    const state={opening,phase,ms:performance.now()-start,eventSource:source?which(source):null,
      view:{width:innerWidth,height:innerHeight,client:root.clientWidth,scale:v.scale,top:v.offsetTop,
        left:v.offsetLeft,w:v.width,h:v.height,zoom:Number(getComputedStyle(root).zoom)},
      root:scroller(document.scrollingElement),scrollY,scrollX,pageFocus:document.hasFocus(),
      active:which(active),within:d?.contains(active)??false,visibleFocus:active?.matches(":focus-visible")??false,
      opener:box(button),connected:button.isConnected,dialog:box(d),heading:box(heading),button:r,
      hits,animations,panel:scroller(d),maxHeight:d?getComputedStyle(d).maxHeight:null};
    events.push(state);
    return state;
  };
  for(const type of ["focusin","transitionend","animationstart","animationend","scroll","scrollend",
      "touchstart","touchend","wheel","click","cancel","close"]) {
    window.addEventListener(type,event=>{
      if(event.isTrusted) sample(type,event.target);
    },{capture:true,passive:true,signal:controller.signal});
  }
  const observer=new MutationObserver(()=>{
    if(document.querySelector("dialog[open]")) {
      sample("inserted");
      observer.disconnect();
    }
  });
  observer.observe(document.body,{childList:true,subtree:true,attributeFilter:["open"]});
  sample("before");
  return {sample,finish:()=>{
    observer.disconnect();
    controller.abort();
    sample("last");
    return {origin:performance.timeOrigin,start,events};
  }};
}

async function observeModal(page,filter,save,result,opening) {
  const key=opening==="enter",dialog=page.locator("dialog[open]");
  const trace=await filter.evaluateHandle(dialogTimeline,opening);
  const sample=phase=>trace.evaluate((watch,name)=>watch.sample(name),phase);
  const turn={opening};
  result.dialogs.push(turn);
  turn.beginAt=performance.now();
  try {
    if(key) await page.keyboard.press("Enter");
    else await filter.click();
    await dialog.waitFor();
    turn.first=await sample("open");
    await save(opening+"-open",true);
    await dialog.evaluate(async el=>{
      await Promise.all(el.getAnimations().filter(a=>a.effect.getTiming().iterations!==Infinity)
        .map(a=>a.finished.catch(()=>{})));
      await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
    });
    turn.settled=await sample("settled");
    await save(opening+"-settled",true);
    if(!turn.settled.within) result.issues.push(opening+".panel-focus");
    const final=turn.settled;
    if(!final.button || final.button.height<44*final.view.zoom || final.button.width<44*final.view.zoom ||
       final.button.overlap!==final.button.width*final.button.height || !final.hits.every(h=>h.belongs))
      result.issues.push(opening+".close-target");
    if(!final.heading || final.heading.overlap!==final.heading.width*final.heading.height)
      result.issues.push(opening+".heading");
    if(key) {
      result.inside=turn.settled.within;
      result.locked=await toolbarWheel(page,true);
      turn.beforeClose=await sample("before-escape");
      await page.keyboard.press("Escape");
    } else {
      turn.beforeClose=await sample("before-tap");
      turn.tapAt=performance.now();
      await dialog.getByRole("button",{name:result.lang==="tr"?"Kapat":"Close",exact:true}).tap();
    }
    await dialog.waitFor({state:"hidden"});
    turn.closed=await sample("closed");
    const returned=await filter.evaluate(el=>el===document.activeElement);
    if(key) result.escape=returned;
    else result.tap=returned;
  } catch(error) {
    turn.errorAt=performance.now();
    turn.failure=safeFailure(error);
    turn.errorState=await sample("error-observed").catch(()=>null);
    await save(opening+"-error",true).catch(()=>{turn.imageMissing=true;});
    throw error;
  } finally {
    try { turn.trace=await trace.evaluate(state=>state.finish()); } finally { await trace.dispose(); }
  }
}

async function toolbarNavigation(page,filter,save,result) {
  const focus=async()=>{
    const item=await filter.evaluate(button=>{
      const [control,group,,sort,view]=button.parentElement.children;
      const list=[control,...group.querySelectorAll("a"),sort.querySelector("select"),...view.querySelectorAll("button")];
      const node=document.activeElement,index=list.indexOf(node);
      const target=node===list[5]?sort:node;
      const css=getComputedStyle(target),rect=target.getBoundingClientRect();
      const edge=(parseFloat(css.outlineWidth)+parseFloat(css.outlineOffset))*Number(getComputedStyle(document.documentElement).zoom);
      return {index,visible:node.matches(":focus-visible"),style:css.outlineStyle,outline:parseFloat(css.outlineWidth),
        fits:rect.left>=edge && rect.top>=edge && rect.right+edge<=document.documentElement.clientWidth && rect.bottom+edge<=innerHeight};
    });
    result.focus.push(item);
  };
  result.focus=[];
  await page.locator("form[role=search] input").focus();
  for(let i=0;i<8;i++) {
    await page.keyboard.press("Tab");
    await focus();
    if(i===0 || i===5) await save(i?"sort":"focus");
  }
  for(let i=0;i<7;i++) await page.keyboard.press("Shift+Tab");
  await focus();
  if(result.focus.some((s,i)=>s.index!==(i%8) || !s.visible || s.style==="none" || s.outline<2 || !s.fits))
    result.issues.push("focus");
  if(result.focus.at(-1).index!==0) return;
  result.dialogs=[];
  await observeModal(page,filter,save,result,"enter");
  await observeModal(page,filter,save,result,"click");
  result.released=await toolbarWheel(page,false);
  const {locked,released}=result;
  if(!result.inside || !result.escape || !result.tap) result.issues.push("dialog.focus");
  if(locked.overflow!=="hidden" || locked.to!==locked.from || locked.scroll || released.overflow==="hidden" ||
      released.from!==locked.from || released.to<=released.from || !released.scroll || !released.end) result.issues.push("dialog.scroll");
  result.top=await returnHome(page);
}


function watchToolbarEdit(button,expected) {
  const counter=button.parentElement.children[2];
  const target=expected==="count.lines"?counter:button;
  const original=target.getAttribute("style");
  const nodes=[...target.childNodes].filter(child=>child.nodeType===Node.TEXT_NODE);
  const values=nodes.map(node=>node.data);
  const snapshots=[],initialFocus=document.activeElement;
  let frames;
  const describe=node=>{
    if(!node) return null;
    const {left,top,width,height,right,bottom}=node.getBoundingClientRect();
    const css=getComputedStyle(node),inline={};
    for(const property of ["min-height","height","width","white-space"]) {
      inline[property]={value:node.style.getPropertyValue(property),priority:node.style.getPropertyPriority(property)};
    }
    const zoom=Number(getComputedStyle(document.documentElement).zoom);
    const hits=[left+zoom,left+width/2,right-zoom].map(x=>{
      const y=top+height/2,hit=document.elementFromPoint(x,y);
      return {x,y,node:hit?.nodeName??null,belongs:node.contains(hit),filter:button.contains(hit)};
    });
    return {connected:node.isConnected,styleAttribute:node.hasAttribute("style"),inline,
      minHeight:css.minHeight,height:css.height,width:css.width,whiteSpace:css.whiteSpace,
      rect:{left,top,right,bottom,width,height},hits,zoom,active:node===document.activeElement,
      animations:node.getAnimations().map(a=>a.playState)};
  };
  const sample=phase=>{
    const resolved=document.querySelector("main label > select")?.parentElement.parentElement.firstElementChild;
    snapshots.push({phase,time:performance.now(),scrollY,scrollX,doc:document.scrollingElement.scrollTop,
      visualOffset:visualViewport.offsetTop,active:document.activeElement?.nodeName??null,
      focusUnchanged:initialFocus===document.activeElement,same:resolved===button,
      button:describe(button),current:resolved===button?null:describe(resolved),target:describe(target)});
  };
  return {
    change:()=>{
      sample("before-change");
      if(expected==="filter.missing") {
        button.style.width=button.getBoundingClientRect().width/Number(getComputedStyle(document.documentElement).zoom)+"px";
        for(const node of nodes) node.data="";
      } else if(expected==="filter.target") {
        button.style.minHeight=button.style.height="43px";
      } else {
        target.style.whiteSpace="pre-line";
        for(const node of nodes) node.data=node.data.replace(" ","\n");
      }
      sample("after-change");
    },
    undo:()=>{
      sample("before-undo");
      if(original===null) target.removeAttribute("style");
      else target.setAttribute("style",original);
      nodes.forEach((node,i)=>node.data=values[i]);
      sample("after-undo");
      frames=new Promise(resolve=>requestAnimationFrame(()=>{
        sample("frame-1");
        requestAnimationFrame(()=>{sample("frame-2");resolve(snapshots);});
      }));
    },
    collect:()=>frames
  };
}

async function toolbarProbes(filter,result) {
  result.probes=[];
  for(const expected of ["filter.missing","filter.target","count.lines"]) {
    const probe={expected};
    result.probes.push(probe);
    const edit=await filter.evaluateHandle(watchToolbarEdit,expected);
    try {
      await edit.evaluate(watch=>watch.change());
      probe.actual=toolbarProblems(await filter.evaluate(toolbarMeasurements),result);
    } finally {
      try {
        await edit.evaluate(watch=>watch.undo());
        probe.restored=toolbarProblems(await filter.evaluate(toolbarMeasurements),result);
        probe.snapshots=await edit.evaluate(watch=>watch.collect());
      } finally { await edit.dispose(); }
    }
    const [first,...rest]=probe.snapshots;
    const sameTarget=sample=>sample.same && sample.button.connected && sample.focusUnchanged &&
      sample.scrollY===first.scrollY && sample.scrollX===first.scrollX && sample.doc===first.doc &&
      sample.visualOffset===first.visualOffset;
    const preserved=sample=>sameTarget(sample) && ["button","target"].every(kind=>{
      const before=first[kind],now=sample[kind];
      return ["minHeight","height","width","whiteSpace","inline","rect","hits","styleAttribute"]
        .every(prop=>JSON.stringify(now[prop])===JSON.stringify(before[prop]));
    });
    probe.sameNode=probe.snapshots.every(sample=>sample.same && sample.button.connected);
    probe.undoMatches=rest.slice(2).map(preserved);
    if(expected==="filter.target") {
      const altered=rest.slice(0,2);
      probe.measured43=altered.every(({button})=>button.rect.height===43*button.zoom);
      assert.equal(probe.measured43,true);
    }
    assert.equal(probe.sameNode,true);
    assert.deepEqual(probe.actual,[expected]);
    assert.deepEqual(probe.restored,[]);
    assert.deepEqual(probe.undoMatches,[true,true,true]);
  }
}

// Freeze the public fixture before looking at the dialog, including off-screen options.
async function expectedFilters(doc,lang) {
  const {catalog,parsePage}=await import("../app/catalog.ts");
  const {options,label}=await import("../app/catalogDesign.ts");
  const url=new URL(doc.url),tr=lang==="tr";
  const reply=await catalog(url.origin).filters(parsePage(lang,url.searchParams),AbortSignal.timeout(7500));
  const choices={brand:reply.data.brands,form:reply.data.forms,
    connection:Object.keys(options.connection),driver:Object.keys(options.driver),enclosure:Object.keys(options.enclosure)};
  const titles=tr?["Marka","Yerleşim","Bağlantı","Sürücü","Kabin"]:["Brand","Fit","Connection","Driver","Enclosure"];
  const groups=Object.entries(choices).map(([name,list],k)=>{
    const items=list.map(item=>({value:item.toLowerCase(),text:name==="brand"?item:label(name,item,tr)}));
    assert.ok(items.length && items.every(item=>item.value && item.text.trim()));
    assert.equal(new Set(items.map(i=>i.value)).size,items.length);
    return {name,legend:titles[k],items};
  });
  assert.deepEqual(groups.map(g=>g.name),["brand","form","connection","driver","enclosure"]);
  return {groups,rightsVersion:reply.rightsVersion,publicationVersion:reply.publicationVersion};
}

// Keep physical references. A hidden last row must not silently promote its predecessor.
function filterObserver(dialog) {
  const close=dialog.querySelector(":scope > button"),form=dialog.querySelector("form");
  const apply=form.querySelector("footer > button"),heading=form.querySelector("h2"),room=form.querySelector("[class*=_choices_]");
  const fields=[...form.querySelectorAll("fieldset")].filter(field=>field.querySelector("[type=checkbox]")).map(field=>{
    const inputs=[...field.querySelectorAll("input[type=checkbox]")];
    const last=inputs.at(-1),label=last?.closest("label");
    return {inputs,last,label,list:label?.parentElement,legend:field.querySelector("legend")?.textContent.trim()};
  });
  const steps=[close,...form.querySelectorAll("input,button")];
  const groups=fields.map(({inputs,legend})=>({legend,name:inputs[0]?.name,
    items:inputs.map(el=>({value:el.value,text:el.closest("label").textContent.trim()}))}));
  const events=[],abort=new AbortController();
  const zoom=Number(getComputedStyle(document.documentElement).zoom);
  const frame=()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
  const scroller=target=>target===document?"document":target===room?"dialog":
    fields.findIndex(f=>f.list===target);
  for(const type of ["scroll","scrollend","wheel","touchstart","touchend","change","focusin"]) {
    document.addEventListener(type,e=>{
      if(e.isTrusted) events.push({type,ms:performance.now(),area:scroller(e.target),
        index:steps.indexOf(e.target),y:e.target===document?scrollY:e.target.scrollTop});
    },{capture:true,passive:true,signal:abort.signal});
  }
  const rect=el=>{
    const {left,top,right,bottom,width,height}=el.getBoundingClientRect();
    return {left,top,right,bottom,width,height};
  };
  const scroll=el=>({top:el.scrollTop,max:el.scrollHeight-el.clientHeight,client:el.clientHeight});
  const screen={left:0,top:0,right:innerWidth,bottom:innerHeight};
  const inside=(r,area)=>r.left>=area.left && r.right<=area.right && r.top>=area.top && r.bottom<=area.bottom;
  const inspect=(el,list,text=false)=>{
    const r=rect(el),{left,top,right,bottom,width,height}=r;
    const x=(left+right)/2,y=(top+bottom)/2;
    const hit=(x,y)=>el.contains(document.elementFromPoint(x,y));
    const points=[[x,y],[left+1,y],[right-1,y],[x,top+1],[x,bottom-1]];
    const visible=box=>box.width>0 && box.height>0 && inside(box,screen) && inside(box,rect(dialog)) &&
      (!list || inside(box,rect(list)));
    const words=[];
    if(text) for(const node of el.childNodes) if(node.nodeType===Node.TEXT_NODE && node.data.trim()) {
      const range=new Range();
      range.selectNodeContents(node);
      for(const line of range.getClientRects()) words.push({visible:visible(line),
        hit:hit(line.left+line.width/2,line.top+line.height/2)});
    }
    const css=getComputedStyle(el);
    return {r,x,y,contains:visible(r),shown:el.isConnected && el.checkVisibility({opacityProperty:true,visibilityProperty:true}),
      hits:points.map(([a,b])=>hit(a,b)),words,focus:document.activeElement===el,
      ring:el.matches(":focus-visible") && css.outlineStyle!=="none" && parseFloat(css.outlineWidth)>=2};
  };
  const base=()=>({ms:performance.now(),zoom,root:scrollY,doc:document.scrollingElement.scrollTop,
    dialog:rect(dialog),scroll:scroll(room),focus:steps.indexOf(document.activeElement),screen});
  const observe=async (kind,i)=>{
    await frame();
    const view=base();
    if(kind==="option") {
      const {last,label,list}=fields[i];
      return {...view,index:i,list:rect(list),inner:scroll(list),label:inspect(label,list,true),
        input:inspect(last,list),value:last.value,checked:last.checked};
    }
    if(kind==="apply") return {...view,apply:inspect(apply,null,true)};
    return {...view,topGap:view.dialog.top,bottomGap:innerHeight-view.dialog.bottom,
      title:inspect(heading,null,true),close:inspect(close),limit:getComputedStyle(dialog).maxHeight};
  };
  const info={groups,zoom,origin:performance.timeOrigin,root:scrollY,
    steps:steps.map(el=>el===close?"close":el===apply?"apply":el.name || el.textContent.trim()),
    end:fields.map(f=>steps.indexOf(f.last)),enabled:steps.every(el=>!el.disabled && el.tabIndex>=0),
    heading:heading.textContent.trim(),apply:apply.textContent.trim(),close:close.getAttribute("aria-label"),
    normal:fields.every(f=>f.inputs.every(el=>el.name===f.last.name && !el.checked))};
  function change(kind,i) {
    if(kind==="short") {
      const old=close.style.cssText;
      close.style.minHeight=close.style.height="43px";
      return ()=>{close.style.cssText=old;};
    }
    const el=kind==="limit"?dialog:fields[i].label;
    const property=kind==="limit"?"max-height":"visibility";
    const prior=el.style.getPropertyValue(property),priority=el.style.getPropertyPriority(property);
    el.style.setProperty(property,kind==="limit"?"94dvh":"hidden","important");
    return ()=>prior?el.style.setProperty(property,prior,priority):el.style.removeProperty(property);
  }
  return {info,observe,events,change,stop:()=>abort.abort(),focus:()=>steps.indexOf(document.activeElement),
    chosen:()=>fields.flatMap(f=>f.inputs.filter(el=>el.checked).map(el=>el.name+"="+el.value)),
    wheelPoint:(index)=>{
      const el=index==="dialog"?room:fields[index].list,box=rect(el);
      const x=index==="dialog"?box.left+7*zoom:box.left+box.width/2,y=box.top+box.height/2;
      const hit=document.elementFromPoint(x,y);
      return {x,y,belongs:el.contains(hit) && (el!==room || !fields.some(f=>f.list.contains(hit))),
        start:events.length,scroll:scroll(el)};
    }};
}

function filterFindings(view,root,keyboard) {
  const issues=[],z=view.zoom;
  const check=(valid,key)=>{if(!valid) issues.push(key);};
  const clear=item=>item.shown && item.contains && item.hits[0];
  const words=item=>clear(item) && item.words.length>0 && item.words.every(line=>line.visible && line.hit);
  const button=item=>clear(item) && item.r.width>=44*z && item.r.height>=44*z && item.hits.every(Boolean);
  const focus=item=>!keyboard || item.focus && item.ring;
  check(view.root===root && view.doc===root,"background");
  if(view.close) {
    check(view.topGap>=0,"top");
    check(view.bottomGap>=0,"bottom");
    check(words(view.title),"heading");
    check(button(view.close),"close");
    check(view.close.focus && focus(view.close),"close.focus");
  } else if(view.apply) {
    check(button(view.apply) && words(view.apply),"apply");
    check(focus(view.apply),"apply.focus");
  } else {
    check(clear(view.input) && words(view.label),"option."+view.index);
    check(focus(view.input),"option.focus");
  }
  return issues;
}

async function moveFilterWheel(page,watch,area,distance,row) {
  const point=await watch.evaluate((w,i)=>w.wheelPoint(i),area);
  const step={area,point,distance};
  row.moves.push(step);
  assert.ok(point.belongs && point.scroll.top<point.scroll.max && distance>0);
  await page.mouse.move(point.x,point.y);
  await page.mouse.wheel(0,distance);
  await page.waitForFunction(({watch,area,start})=>{
    const tail=watch.events.slice(start);
    const wheel=tail.findIndex(e=>e.type==="wheel");
    const scroll=tail.findIndex((e,i)=>i>wheel && e.type==="scroll" && e.area===area);
    return wheel>=0 && scroll>wheel && tail.some((e,i)=>i>scroll && e.type==="scrollend" && e.area===area);
  },{watch,area,start:point.start});
  step.after=await watch.evaluate((w,i)=>w.wheelPoint(i).scroll,area);
  assert.ok(step.after.top>point.scroll.top);
}

async function revealOption(page,watch,row,i,view) {
  const inspect=()=>watch.evaluate((w,n)=>w.observe("option",n),i);
  const outer=view.list.bottom-view.dialog.bottom;
  if(outer>0) {
    await moveFilterWheel(page,watch,"dialog",Math.ceil(outer+12*view.zoom),row);
    view=await inspect();
  }
  if(view.inner.top<view.inner.max) {
    await moveFilterWheel(page,watch,i,Math.ceil((view.inner.max-view.inner.top)*view.zoom),row);
    view=await inspect();
  }
  return view;
}

async function filterAction(page,watch,row,save) {
  const keys=row.mode==="keyboard",info=row.info;
  const inspect=(kind,index)=>watch.evaluate((w,[key,i])=>w.observe(key,i),[kind,index]);
  const validate=(phase,view)=>{
    const issues=filterFindings(view,info.root,keys);
    row.samples.push({phase,view,issues});
    for(const issue of issues) row.issues.push(phase+"."+issue);
    return !issues.length;
  };
  const tab=async reverse=>{
    await page.keyboard.press(reverse?"Shift+Tab":"Tab");
    const index=await watch.evaluate(w=>w.focus());
    row.tabs.push(index);
    return index;
  };
  const last=info.steps.length-1;
  const route=async(reverse,visit)=>{
    for(let offset=1;offset<=last;offset++) {
      const index=reverse?last-offset:offset;
      assert.equal(await tab(reverse),index);
      const group=info.end.indexOf(index);
      if(visit && group!==-1) await visit(group);
    }
  };
  const chosen=()=>watch.evaluate(w=>w.chosen());
  const activate=async i=>{
    row.phase="option-"+i;
    let view=await inspect("option",i);
    if(!keys) view=await revealOption(page,watch,row,i,view);
    const usable=validate(row.phase,view);
    await save(row.phase);
    const field=info.groups[i],value=field.items.at(-1).value;
    assert.equal(view.value,value);
    assert.ok(!view.checked);
    if(!keys && !usable) throw new Error("Touch point is clipped");
    const prior=await chosen();
    const action=async()=>{
      const start=await watch.evaluate(w=>w.events.length);
      if(keys) await page.keyboard.press("Space");
      else await page.touchscreen.tap(view.input.x,view.input.y);
      const events=await watch.evaluate((w,n)=>w.events.slice(n),start);
      assert.ok(events.some(e=>e.type==="change" && e.index===info.end[i]));
      if(!keys) assert.ok(events.some(e=>e.type==="touchstart" && e.index===info.end[i]));
    };
    await action();
    const selected=await chosen();
    assert.deepEqual(selected,[...prior,field.name+"="+value]);
    await action();
    assert.deepEqual(await chosen(),prior);
    row.toggles.push({name:field.name,value,selected});
  };
  if(keys) {
    await route(false,activate);
    validate("apply-focus",await inspect("apply"));
    await save("apply-focus");
    row.phase="reverse";
    await route(true);
    validate("return",await inspect("header"));
    await save("return");
    row.phase="forward";
    await route(false,async i=>{if(i===0) await page.keyboard.press("Space");});
  } else {
    for(let i=0;i<info.end.length;i++) {
      await activate(i);
      if(i===0) {
        const {input}=row.samples.at(-1).view;
        await page.touchscreen.tap(input.x,input.y);
      }
    }
    const {scroll,zoom}=await inspect("apply");
    if(scroll.top<scroll.max)
      await moveFilterWheel(page,watch,"dialog",Math.ceil((scroll.max-scroll.top)*zoom),row);
  }
  row.phase="apply";
  row.chosen=await chosen();
  const brand=info.groups[0].items.at(-1).value;
  assert.deepEqual(row.chosen,["brand="+brand]);
  const final=await inspect("apply");
  const ready=validate("apply",final);
  await save("apply");
  if(!keys && !ready) throw new Error("Apply point is clipped");
  if(keys) assert.equal(final.apply.focus,true);
  const expected=new URL(page.url());
  expected.searchParams.set("brand",brand);
  expected.searchParams.sort();
  row.events=await watch.evaluate(w=>w.events);
  const [response]=await Promise.all([
    page.waitForResponse(r=>r.request().isNavigationRequest() && r.frame()===page.mainFrame()),
    keys?page.keyboard.press("Enter"):page.touchscreen.tap(final.apply.x,final.apply.y)
  ]);
  const request=response.request();
  await page.waitForURL(response.url());
  await page.locator("header button[aria-pressed]:enabled").waitFor();
  const chip=(row.lang==="tr"?"Filtreyi kaldır ":"Remove filter ")+brand;
  const active=page.getByRole("link",{name:chip,exact:true});
  await active.waitFor({state:"visible"});
  row.submitted={method:request.method(),status:response.status(),origin:await page.evaluate(()=>performance.timeOrigin),
    selected:await active.count(),hash:hash(await response.body())};
  assert.equal(row.submitted.method,"GET");
  assert.equal(response.status(),200);
  assert.notEqual(row.submitted.origin,info.origin);
  assert.equal(row.submitted.selected,1);
  for(const address of [request.url(),response.url(),page.url()]) {
    const url=new URL(address);
    url.searchParams.sort();
    assert.equal(url.href,expected.href);
  }
  row.submitted.path=expected.pathname+expected.search;
  row.phase="submitted";
}

// No positive result is inferred from a control which already failed before mutation.
async function filterControls(page,watch,row,save) {
  const limit=row.zoom===2;
  const indexes=limit?[-1]:[-1,...row.info.end.map((_,i)=>i)];
  for(const i of indexes) {
    const key=limit?"limit":i<0?"short":"option";
    const read=()=>watch.evaluate((w,[name,index])=>w.observe(name,index),[i<0?"header":"option",i]);
    const expected=limit?["top","bottom","heading","close"]:i<0?["close"]:["option."+i];
    const entry={key,i,expected,before:await read()};
    row.controls.push(entry);
    if(i>=0) entry.before=await revealOption(page,watch,row,i,entry.before);
    const findings=view=>filterFindings(view,row.info.root,false);
    entry.initial=findings(entry.before);
    assert.deepEqual(entry.initial,[]);
    const undo=await watch.evaluateHandle((w,args)=>w.change(...args),[key,i]);
    try {
      entry.changed=await read();
      entry.actual=findings(entry.changed);
      await save(key+"-"+i+"-changed");
    } finally {
      try { await undo.evaluate(reset=>reset()); } finally { await undo.dispose(); }
    }
    entry.after=await read();
    entry.restored=findings(entry.after);
    assert.deepEqual(entry.actual,expected);
    assert.deepEqual(entry.restored,[]);
    if(limit) assert.ok(entry.changed.topGap<0 && entry.changed.close.r.bottom<0);
    else if(i<0) assert.equal(entry.changed.close.r.height,43*row.zoom);
    else assert.ok(!entry.changed.label.shown && entry.changed.value===entry.before.value);
  }
  row.phase="controlled";
}

async function inspectFilterAccess({page,open,settle,evidence},plan,previous) {
  const rows=[],references=new Map(),origins=new Set(previous.map(row=>row.originMs));
  const cases=plan.flatMap(item=>["keyboard","touch",...(item.width===1440?["control"]:[])]
    .map(mode=>({...item,mode})));
  await writeFile(join(evidence,"filter-access-plan.json"),JSON.stringify(cases));
  for(const item of cases) {
    const row={...item,phase:"document",samples:[],tabs:[],moves:[],toggles:[],files:{},controls:[],issues:[]};
    const {lang,theme,width,key,mode,zoom}=item;
    const save=async phase=>{
      const name="access-"+key+"-"+mode+"-"+phase+".png";
      const image=await page.screenshot({path:join(evidence,name),animations:"allow"});
      row.files[name]=hash(image);
    };
    let watch;
    try {
      await page.setViewportSize({width,height:width<500?844:900});
      const doc=await open("/"+lang+"/catalog","public");
      row.url=doc.url;
      row.docHash=doc.docHash;
      if(!references.has(lang)) references.set(lang,await expectedFilters(doc,lang));
      row.expected=references.get(lang);
      const toggle=page.locator("header button[aria-pressed]");
      if(await toggle.getAttribute("aria-pressed")!==String(theme==="dark")) await toggle.click();
      await page.waitForFunction(t=>document.documentElement.dataset.theme===t,theme);
      await page.evaluate(z=>{document.documentElement.style.zoom=z===2?"2":"";},zoom);
      await settle();
      const opener=page.getByRole("button",{name:lang==="tr"?"Filtreler":"Filters",exact:true});
      row.phase="open";
      if(mode==="keyboard") {
        await page.locator("form[role=search] input").focus();
        await page.keyboard.press("Tab");
        assert.ok(await opener.evaluate(el=>el===document.activeElement));
        await page.keyboard.press("Enter");
      } else await opener.click();
      const panel=page.locator("dialog[open]");
      await panel.waitFor();
      await settle();
      watch=await panel.evaluateHandle(filterObserver);
      const info=row.info=await watch.evaluate(w=>w.info);
      assert.equal(origins.has(info.origin),false);
      origins.add(info.origin);
      assert.equal(info.zoom,zoom);
      assert.equal(info.heading,lang==="tr"?"Filtreler":"Filters");
      assert.equal(info.close,lang==="tr"?"Kapat":"Close");
      assert.match(info.apply,lang==="tr"?/^\d+ modeli göster$/:/^Show \d+ models?$/);
      assert.deepEqual(info.groups,row.expected.groups);
      assert.deepEqual(info.steps,["close",lang==="tr"?"Temizle":"Clear","inStock",...info.groups.flatMap(g=>g.items.map(()=>g.name)),
        ...(await import("../app/catalogDesign.ts")).weights.map(stop=>stop+" g"),"maxWeight","maxTotal","apply"]);
      assert.ok(info.enabled && info.normal && info.end.every(n=>n>0));
      const initial=await watch.evaluate(w=>w.observe("header"));
      const issues=filterFindings(initial,info.root,mode==="keyboard");
      row.samples.push({phase:"open",view:initial,issues});
      row.issues.push(...issues.map(reason=>"open."+reason));
      await save("open");
      if(mode==="control") await filterControls(page,watch,row,save);
      else await filterAction(page,watch,row,save);
    } catch(error) {
      row.failure=safeFailure(error);
      row.issues.push(row.phase+".execution");
      await save("failure").catch(()=>{row.imageMissing=true;});
    } finally {
      if(watch) {
        if(!row.submitted) {
          const events=await watch.evaluate(w=>{w.stop();return w.events;}).catch(()=>null);
          if(events) row.events=events;
        }
        await watch.dispose();
      }
    }
    rows.push(row);
    await appendFile(join(evidence,"filter-access.jsonl"),JSON.stringify(row)+"\n");
  }
  const summary={entries:rows.length,languages:references.size,
    unique:new Set(rows.map(r=>r.key+"-"+r.mode)).size,
    keyboard:rows.filter(r=>r.mode==="keyboard" && !r.issues.length && r.phase==="submitted" && r.toggles.length===4).length,
    touch:rows.filter(r=>r.mode==="touch" && !r.issues.length && r.phase==="submitted" && r.toggles.length===4).length,
    negatives:rows.filter(r=>!r.issues.length && r.phase==="controlled").reduce((n,r)=>n+r.controls.length,0),
    errors:rows.filter(r=>r.issues.length).map(({key,mode,issues})=>({key,mode,issues}))};
  await writeFile(join(evidence,"filter-access-result.json"),JSON.stringify(summary));
  return summary;
}

function priorToolbarEvidence(plan,rows,probes) {
  const original=plan.filter(item=>item.lang==="tr" && (item.zoom===2 || [761,768].includes(item.width)));
  const keys=original.map(item=>item.key);
  const expected=plan.filter(item=>!keys.includes(item.key)).map(item=>item.key);
  const baseline=probes.filter(row=>expected.includes(row.key) && !row.issues.length && row.probes?.length===3);
  const lines=rows.filter(row=>row.issues.some(name=>name.endsWith(".lines")))
    .map(row=>({key:row.key,issues:row.issues.filter(name=>name.endsWith(".lines"))}));
  return {keys,lines,expected,observed:baseline.map(row=>row.key),
    probes:baseline.reduce((count,row)=>count+row.probes.length,0)};
}

// Capture positions in visual CSS pixels. A scrollbar or a border is not part of the scrollport.
function focusWitness(dialog) {
  const elements=()=>Array.from(dialog.querySelectorAll("fieldset"),
    group=>Array.from(group.querySelectorAll("input[type=checkbox]")).at(-1));
  const boxes=elements();
  const rect=element=>{
    const {left,top,right,bottom,width,height}=element.getBoundingClientRect();
    return {left,top,right,bottom,width,height};
  };
  const position=index=>{
    const input=boxes[index],label=input.closest("label"),list=label.parentElement;
    const style=getComputedStyle(input),zoom=Number(getComputedStyle(document.documentElement).zoom);
    const port=element=>{
      const r=rect(element);
      const {clientTop,clientLeft,clientHeight,clientWidth,offsetHeight,offsetWidth}=element;
      const right=offsetWidth-clientWidth-clientLeft,bottom=offsetHeight-clientHeight-clientTop;
      return {left:r.left+clientLeft*zoom,top:r.top+clientTop*zoom,
        right:r.right-right*zoom,bottom:r.bottom-bottom*zoom,
        x:element.scrollLeft,y:element.scrollTop,max:element.scrollHeight-clientHeight};
    };
    const v=visualViewport;
    const screen={left:v.offsetLeft,top:v.offsetTop,right:v.offsetLeft+v.width,bottom:v.offsetTop+v.height,
      x:scrollX,y:scrollY,width:innerWidth,height:innerHeight,scale:v.scale};
    const frame={screen,dialog:port(dialog),list:port(list)};
    const outline={width:parseFloat(style.outlineWidth),offset:parseFloat(style.outlineOffset),
      type:style.outlineStyle,color:style.outlineColor,radius:style.borderRadius};
    const box=rect(input),pad=(outline.width+outline.offset)*zoom;
    const ring={left:box.left-pad,top:box.top-pad,right:box.right+pad,bottom:box.bottom+pad};
    const labelBox=rect(label);
    const margins=r=>Object.fromEntries(Object.entries(frame).map(([name,area])=>[name,{
      left:r.left-area.left,top:r.top-area.top,right:area.right-r.right,bottom:area.bottom-r.bottom}]));
    return {index,zoom,frame,outline,box,ring,label:labelBox,
      clearance:{box:margins(box),label:margins(labelBox),ring:margins(ring)},
      same:input.isConnected && elements()[index]===input,
      active:document.activeElement===input,keyboard:input.matches(":focus-visible"),
      value:input.value,group:input.name};
  };
  const snapshot=node=>({node,style:node.getAttribute("style")});
  const saved=boxes.flatMap(node=>[snapshot(node),snapshot(node.closest("label"))]);
  const neighbours=[...dialog.querySelectorAll("fieldset label")];
  const fields=()=>[...dialog.querySelectorAll("fieldset input[type=checkbox]")];
  const items=fields().map(node=>({node,label:node.closest("label"),checked:node.checked,
    value:node.value,name:node.name}));
  const sameFields=()=>{
    const current=fields();
    return items.length===current.length && items.every(({node,label,checked,name,value},i)=>
      node===current[i] && node.closest("label")===label && node.checked===checked &&
      node.name===name && node.value===value);
  };
  const clones=new Set();
  const inspect=index=>({
    ms:performance.now(),position:position(index),
    neighbours:neighbours.map(rect),animations:dialog.getAnimations({subtree:true})
      .map(a=>({state:a.playState,time:a.currentTime,name:a.animationName || a.transitionProperty || null})),
    original:saved.every(({node,style})=>node.isConnected && node.getAttribute("style")===style),
    unchanged:sameFields(),
    copies:[...clones].filter(node=>node.isConnected).length
  });
  let copy;
  const reset=()=>{
    copy?.remove();
    copy=undefined;
    for(const {node,style} of saved) {
      if(node.getAttribute("style")===style) continue;
      if(style===null) node.removeAttribute("style");
      else node.setAttribute("style",style);
    }
    if([...clones].some(node=>node.isConnected)) throw Error("Reference still connected");
    clones.clear();
  };

  const paint=({index,mode,cut})=>{
    reset();
    const node=boxes[index],label=node.closest("label"),p=position(index);
    if(mode==="cut" || mode==="cut-off") {
      const inset=(p.label.bottom-cut)/p.zoom;
      if(inset<=0 || cut<=p.box.bottom) throw Error("Invalid crop position");
      label.style.setProperty("clip-path","inset(0 0 "+inset+"px 0)","important");
    }
    if(["off","reference","blank","hidden","cut-off"].includes(mode))
      node.style.setProperty("outline-color","transparent","important");
    if(mode==="reference" || mode==="blank") {
      // A non-interactive counterpart sits outside the scrolling list. The focused control stays put.
      const px=n=>n/p.zoom+"px";
      copy=node.cloneNode(false);
      clones.add(copy);
      copy.removeAttribute("name");
      copy.removeAttribute("id");
      copy.tabIndex=-1;
      copy.setAttribute("aria-hidden","true");
      Object.assign(copy.style,{position:"fixed",pointerEvents:"none",margin:"0",zIndex:"20",
        left:px(p.box.left),top:px(p.box.top),width:px(p.box.width),height:px(p.box.height),
        borderRadius:p.outline.radius,outlineStyle:p.outline.type,outlineWidth:p.outline.width+"px",
        outlineOffset:p.outline.offset+"px",outlineColor:mode==="blank"?"transparent":p.outline.color});
      dialog.append(copy);
    }
    return {position:position(index),reference:copy?rect(copy):null};
  };
  return {position,paint,reset,inspect};
}

// Compare complete physical masks, including the bottom row. The control itself is outside the mask.
async function ringPixels({geometry,frames}) {
  const {frame,ring,box,zoom,outline}=geometry;
  const masks={},sizes={};
  let scaleX,scaleY,region;
  for(const [key,base64] of Object.entries(frames)) {
    const bytes=Uint8Array.from(atob(base64),c=>c.charCodeAt(0));
    const image=await createImageBitmap(new Blob([bytes],{type:"image/png"}));
    try {
      const {width,height}=image;
      sizes[key]=[width,height];
      if(!region) {
        scaleX=width/frame.screen.width;
        scaleY=height/frame.screen.height;
        if(scaleX!==scaleY || !(scaleX>0)) throw Error("Invalid viewport scale");
        const left=Math.max(0,Math.floor(ring.left*scaleX)-2),top=Math.max(0,Math.floor(ring.top*scaleY)-2);
        const right=Math.min(width,Math.ceil(ring.right*scaleX)+2),bottom=Math.min(height,Math.ceil(ring.bottom*scaleY)+2);
        region={left,top,width:right-left,height:bottom-top};
      }
      if(width!==frame.screen.width*scaleX || height!==frame.screen.height*scaleY ||
         region.width<=0 || region.height<=0) throw Error("Different image extents");
      const context=new OffscreenCanvas(region.width,region.height).getContext("2d");
      context.drawImage(image,-region.left,-region.top);
      masks[key]=context.getImageData(0,0,region.width,region.height).data;
    } finally {image.close();}
  }
  const shape=(on,off)=>{
    const pixels=[];
    for(let i=0;i<on.length;i+=4) {
      const x=region.left+(i/4)%region.width,y=region.top+Math.floor(i/4/region.width);
      if(x+1>box.left*scaleX && x<box.right*scaleX && y+1>box.top*scaleY && y<box.bottom*scaleY) continue;
      if(on[i]!==off[i] || on[i+1]!==off[i+1] || on[i+2]!==off[i+2]) pixels.push({x,y,i});
    }
    return pixels;
  };
  const reference=shape(masks.reference,masks.blank),real=shape(masks.on,masks.off);
  const removed=(a,b)=>{
    const keep=new Set(b.map(pt=>pt.i));
    return a.filter(pt=>!keep.has(pt.i));
  };
  const missing=removed(reference,real),extra=removed(real,reference);
  const midX=Math.floor((box.left+box.right)*scaleX/2),midY=Math.floor((box.top+box.bottom)*scaleY/2);
  const sides=list=>[list.filter(p=>p.y===midY && p.x<midX).length,list.filter(p=>p.y===midY && p.x>midX).length,
    list.filter(p=>p.x===midX && p.y<midY).length,list.filter(p=>p.x===midX && p.y>midY).length];
  const bottom=reference.length?Math.max(...reference.map(pt=>pt.y)):null;
  const bottomCount=reference.filter(pt=>pt.y===bottom).length;
  const colors=outline.color.match(/[\d.]+/g)?.map(Number);
  const core=reference.filter(pt=>colors?.slice(0,3).every((c,k)=>c===masks.reference[pt.i+k]));
  const luminance=(data,i)=>[.2126,.7152,.0722].reduce((total,k,channel)=>{
    const c=data[i+channel]/255;
    return total+k*(c<=.04045?c/12.92:((c+.055)/1.055)**2.4);
  },0);
  const ratio=pt=>{
    const a=luminance(masks.on,pt.i),b=luminance(masks.off,pt.i);
    return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
  };
  const present=new Set(real.map(p=>p.i));
  const shared=core.filter(pt=>present.has(pt.i));
  const painted=shared.filter(pt=>colors.slice(0,3).every((c,k)=>c===masks.on[pt.i+k]));
  const regions=[p=>p.y===midY && p.x<midX,p=>p.y===midY && p.x>midX,
    p=>p.x===midX && p.y<midY,p=>p.x===midX && p.y>midY];
  const actualSides=regions.map(select=>{
    const values=painted.filter(select);
    return {count:values.length,color:values.length?colors.slice(0,3):null,
      contrast:values.length?Math.min(...values.map(ratio)):null};
  });
  const expected=Math.round(outline.width*zoom*scaleX);
  return {sizes,scaleX,scaleY,region,expected,actualSides,wrongColor:shared.length-painted.length,full:reference.length,actual:real.length,
    sides:sides(real),referenceSides:sides(reference),opaqueSides:sides(core),
    missing:missing.length,extra:extra.length,lostRows:[...new Set(missing.map(pt=>pt.y))],
    bottom,bottomCount,cut:bottom===null?null:bottom/scaleY};
}

function ringFindings(pixels) {
  const {full,actual,referenceSides,expected,missing,extra,opaqueSides}=pixels;
  if(!full || expected<1 || referenceSides.some(n=>n<expected) || opaqueSides.some(n=>!n)) return ["reference"];
  if(!actual) return ["ring.missing"];
  const issues=[];
  if(extra) issues.push("ring.changed");
  else if(missing) issues.push("ring.partial");
  if(pixels.wrongColor) issues.push("ring.color");
  if(!missing && pixels.actualSides.some(side=>!side.count || side.contrast<3)) issues.push("ring.contrast");
  return issues;
}

// Equality is a result, not a reason to discard subsequent observations.
async function captureRing(page,watch,witness,row,index,direction,evidence) {
  const id=[row.key,"doc"+row.serial,direction,index].join("-");
  const sample={id,direction,index,files:{},shots:[],issues:[],controls:[],pairs:[],complete:false};
  row.samples.push(sample);
  const issue=code=>{
    if(!sample.issues.includes(code)) sample.issues.push(code);
    sample.firstIssue ??= code;
  };
  let stage="initial";
  const inspect=()=>witness.evaluate((w,i)=>w.inspect(i),index);
  let start,geometry;
  const verify=state=>{
    assert.ok(state.original && state.unchanged && state.copies===0);
    assert.deepEqual(state.position,geometry);
    assert.deepEqual(state.neighbours,start.neighbours);
    assert.ok(state.position.active && state.position.keyboard && state.position.same);
  };
  const restore=async()=>{
    await witness.evaluate(w=>w.reset());
    assert.ok(start);
    verify(await inspect());
  };
  const placement=p=>({...p,outline:{...p.outline,color:null}});
  const frames={};
  const shot=async (name,mode=null,cut=null)=>{
    stage=name;
    // No witness write before or between the two natural observations.
    const changed=mode && await witness.evaluate((w,arg)=>w.paint(arg),{index,mode,cut});
    const pre=await inspect();
    if(!mode) verify(pre);
    else {
      assert.deepEqual(placement(pre.position),placement(geometry));
      assert.deepEqual(pre.neighbours,start.neighbours);
      assert.ok(pre.unchanged);
      const clone=mode==="reference" || mode==="blank";
      assert.equal(pre.copies,Number(clone));
      if(clone) assert.deepEqual(changed.reference,geometry.box);
      assert.equal(pre.position.outline.color,mode==="cut"?geometry.outline.color:"rgba(0, 0, 0, 0)");
    }
    const file=id+"-"+name+".png";
    const bytes=await page.screenshot({type:"png",path:join(evidence,file),animations:"allow"});
    sample.files[file]=hash(bytes);
    const entry={name,file,mode,cut,sha256:sample.files[file],before:pre.ms,position:pre.position,
      animations:[pre.animations],scroll:[pre.position.frame]};
    let post;
    try {
      post=await inspect();
      entry.after=post.ms;
      entry.animations.push(post.animations);
      entry.scroll.push(post.position.frame);
    } finally {
      sample.shots.push(entry);
      await appendFile(join(evidence,"focus-frames.jsonl"),JSON.stringify({id,...entry})+"\n");
    }
    assert.deepEqual(post.position,pre.position);
    assert.deepEqual(post.neighbours,pre.neighbours);
    assert.equal(post.copies,pre.copies);
    assert.equal(post.original,pre.original);
    assert.equal(post.unchanged,true);
    frames[name]=bytes;
    return bytes;
  };
  const compare=(a,b)=>{
    const match=frames[a].equals(frames[b]);
    sample.pairs.push({a,b,match});
    if(!match) issue("png."+a+"."+b);
    return match;
  };
  const pair=async name=>{
    await shot(name);
    const a=name==="natural" || compare("natural",name);
    await shot(name+"-repeat");
    const b=name==="natural" || compare("natural",name+"-repeat");
    const match=compare(name,name+"-repeat");
    return a && b && match;
  };
  const measure=(on,off)=>page.evaluate(ringPixels,{geometry,
    frames:Object.fromEntries(Object.entries({on,off,reference:"reference",blank:"blank"})
      .map(([slot,key])=>[slot,frames[key].toString("base64")]))});
  const recovered=async phase=>{
    const name=phase+"-restored",off=name+"-off",end=name+"-final";
    await restore();
    const match=await pair(name);
    await shot(off,"off");
    const ground=compare("off",off);
    await restore();
    await shot(end);
    const final=compare("natural",end);
    const pixels=await measure(name,off);
    return {match,ground,final,pixels,findings:ringFindings(pixels)};
  };
  const recordFailure=error=>{
    sample.failures ??= [];
    sample.failures.push({stage,...safeFailure(error)});
    issue("execution."+stage);
  };
  try {
    const initial=await watch.evaluate((w,i)=>w.observe("option",i),index);
    start=await inspect();
    geometry=start.position;
    Object.assign(sample,{option:initial,geometry,neighbours:start.neighbours});
    verify(start);
    assert.equal(geometry.group,row.info.groups[index].name);
    assert.equal(geometry.value,row.info.groups[index].items.at(-1).value);
    assert.equal(geometry.zoom,row.zoom);
    assert.deepEqual(geometry.box,initial.input.r);
    assert.deepEqual(geometry.label,initial.label.r);
    for(const code of filterFindings(initial,row.info.root,true)) issue(code);
    sample.natural=await pair("natural");
    for(const [part,limits] of Object.entries(geometry.clearance))
      for(const [port,edges] of Object.entries(limits))
        if(Object.values(edges).some(value=>value<0)) issue(part+"."+port);
    if(sample.issues.includes("ring.screen")) {
      issue("reference.offscreen");
      return;
    }
    for(const mode of ["off","reference","blank"]) await shot(mode,mode);
    sample.referenceRecovery=await recovered("reference");
    sample.match=sample.referenceRecovery.match;
    stage="reference.measure";
    sample.pixels=await measure("natural","off");
    for(const code of ringFindings(sample.pixels)) issue(code);
    for(const code of sample.referenceRecovery.findings) issue("restore."+code);
    if(!isDeepStrictEqual(sample.pixels,sample.referenceRecovery.pixels)) issue("reference.pixels");
    sample.complete=true;
    if(!row.control) return;
    sample.baselineClean=sample.issues.length===0;
    if(!sample.pixels.full || !sample.pixels.bottomCount || sample.pixels.cut<=geometry.box.bottom) {
      issue("control.unusable");
      return;
    }
    for(const mode of ["cut","hidden"]) {
      const trial={mode,expected:[mode==="cut"?"ring.partial":"ring.missing"],verified:false};
      sample.controls.push(trial);
      try {
        trial.cleanStart=sample.baselineClean && sample.issues.length===0;
        await shot(mode,mode,sample.pixels.cut);
        await shot(mode+"-background",mode==="cut"?"cut-off":"off",sample.pixels.cut);
        trial.recovery=await recovered(mode);
        stage=mode+".measure";
        trial.match=trial.recovery.match;
        trial.pixels=await measure(mode,mode+"-background");
        trial.actual=ringFindings(trial.pixels);
        trial.recovered=trial.recovery.pixels;
        trial.restored=trial.recovery.findings;
        trial.complete=true;
        assert.deepEqual(trial.actual,trial.expected);
        assert.deepEqual(trial.restored,[]);
        assert.deepEqual(trial.recovered,sample.pixels);
        if(mode==="cut") {
          assert.deepEqual(trial.pixels.lostRows,[sample.pixels.bottom]);
          assert.equal(trial.pixels.missing,sample.pixels.bottomCount);
          assert.ok(trial.pixels.missing>0 && !trial.pixels.extra);
        } else assert.equal(trial.pixels.missing,sample.pixels.full);
        trial.verified=trial.cleanStart && trial.match && trial.recovery.ground && trial.recovery.final;
      } catch(error) {
        recordFailure(error);
      } finally {
        stage=mode+".restore";
        await restore();
        trial.safe=true;
      }
    }
  } catch(error) {
    recordFailure(error);
  } finally {
    stage="final-restore";
    try {
      await restore();
      sample.safe=true;
    } catch(error) {
      sample.safe=false;
      recordFailure(error);
      throw error;
    } finally {
      await appendFile(join(evidence,"focus-targets.jsonl"),JSON.stringify(sample)+"\n");
    }
  }
}


async function inspectFocus({page,open,settle,evidence,failures,unexpected,attempts},plan) {
  const controls=plan.filter(c=>c.lang==="tr" && [320,390].includes(c.width));
  const run=[...plan.map(c=>({...c,control:false})),...controls.map(c=>({...c,control:true,key:c.key+"-probe"}))];
  await writeFile(join(evidence,"focus-plan.json"),JSON.stringify(run));
  const refs=new Map(),entries=[],origins=new Set();
  const seen=new Set();
  const expected=run.flatMap(({key})=>["forward","backward"].flatMap(dir=>[0,1,2,3].map(i=>[key,dir,i])));
  const expectedTrials=expected.filter(([key])=>key.endsWith("-probe"))
    .flatMap(key=>["cut","hidden"].map(mode=>[...key,mode]));
  const visit=async (item,recovery=false)=>{
    const row={...item,serial:entries.length+1,recovery,samples:[],tabs:[],issues:[],phase:"document"};
    const {lang,width,zoom,theme}=item;
    let watch,witness;
    try {
      await page.setViewportSize({width,height:width<500?844:900});
      const doc=await open("/"+lang+"/catalog","public");
      row.document={url:doc.url,sha256:doc.docHash};
      if(!refs.has(lang)) refs.set(lang,await expectedFilters(doc,lang));
      const toggle=page.locator("header button[aria-pressed]");
      if(await toggle.getAttribute("aria-pressed")!==String(theme==="dark")) await toggle.click();
      await page.waitForFunction(t=>document.documentElement.dataset.theme===t,theme);
      await page.evaluate(z=>{document.documentElement.style.zoom=z===2?"2":"";},zoom);
      await settle();
      row.phase="open";
      const opener=page.getByRole("button",{name:lang==="tr"?"Filtreler":"Filters",exact:true});
      await page.locator("form[role=search] input").focus();
      await page.keyboard.press("Tab");
      assert.ok(await opener.evaluate(el=>el===document.activeElement));
      await page.keyboard.press("Enter");
      const panel=page.locator("dialog[open]");
      await panel.waitFor();
      await settle();
      watch=await panel.evaluateHandle(filterObserver);
      witness=await panel.evaluateHandle(focusWitness);
      row.info=await watch.evaluate(w=>w.info);
      assert.equal(origins.has(row.info.origin),false);
      origins.add(row.info.origin);
      assert.deepEqual(row.info.groups,refs.get(lang).groups);
      assert.ok(row.info.enabled && row.info.normal && row.info.end.every(i=>i>0));
      assert.equal(await watch.evaluate(w=>w.focus()),0);
      const end=row.info.steps.length-1;
      for(const reverse of [false,true]) {
        const direction=reverse?"backward":"forward";
        row.phase=direction;
        for(let n=1;n<=end;n++) {
          const target=reverse?end-n:n;
          await page.keyboard.press(reverse?"Shift+Tab":"Tab");
          const actual=await watch.evaluate(w=>w.focus());
          row.tabs.push(actual);
          assert.equal(actual,target);
          const index=row.info.end.indexOf(target);
          if(index<0) continue;
          const targetId=JSON.stringify([row.key,direction,index]);
          if(seen.has(targetId)) {
            assert.ok(row.recovery);
            continue;
          }
          seen.add(targetId);
          await captureRing(page,watch,witness,row,index,direction,evidence);
        }
      }
      row.phase="return";
      assert.equal(await watch.evaluate(w=>w.focus()),0);
      await page.keyboard.press("Escape");
      await panel.waitFor({state:"hidden"});
      assert.ok(await opener.evaluate(el=>el===document.activeElement));
      row.phase="complete";
    } catch(error) {
      row.failure=safeFailure(error);
      row.issues.push(row.phase+".execution");
    } finally {
      async function finish(name,action) {
        try {await action();}
        catch(error) {
          row.cleanup ??= [];
          row.cleanup.push({name,...safeFailure(error)});
          row.issues.push("cleanup."+name);
        }
      }
      if(witness) await finish("witness",()=>witness.dispose());
      if(watch) {
        await finish("events",async()=>{row.events=await watch.evaluate(w=>{w.stop();return w.events;});});
        await finish("watch",()=>watch.dispose());
      }
    }
    for(const sample of row.samples) {
      if(!sample.complete || !sample.safe || sample.issues.length)
        row.issues.push([sample.direction,sample.index,...sample.issues]);
    }
    entries.push(row);
    await appendFile(join(evidence,"focus-travel.jsonl"),JSON.stringify(row)+"\n");
    return row;
  };
  for(const item of run) {
    let row=await visit(item);
    const missing=()=>expected.some(key=>key[0]===item.key && !seen.has(JSON.stringify(key)));
    // A fresh document can only collect unseen targets. Never retry a PNG comparison.
    while(row.failure && missing()) {
      if(row.recovery && !row.samples.length) break;
      row=await visit(item,true);
    }
  }
  const targets=[],trials=[],observedPlan=[];
  for(const row of entries) {
    for(const s of row.samples) {
      const key=[row.key,s.direction,s.index];
      const complete=Boolean(s.complete && s.safe);
      const verified=complete && !s.issues.length;
      targets.push({key,complete,verified});
      observedPlan.push([row.width,row.lang,row.theme,row.key,row.zoom,s.direction,s.index,
        s.geometry?.group,row.control?"cut|hidden":""].join(","));
      for(const t of s.controls)
        trials.push({key:[...key,t.mode],complete:Boolean(t.complete && t.safe),
          verified:Boolean(s.baselineClean && t.safe && t.verified)});
    }
  }
  function coverage(required,records) {
    const reached=records.map(r=>r.key);
    const completed=records.filter(r=>r.complete).map(r=>r.key);
    const verified=records.filter(r=>r.verified).map(r=>r.key);
    const missing=list=>{
      const present=new Set(list.map(k=>JSON.stringify(k)));
      return required.filter(k=>!present.has(JSON.stringify(k)));
    };
    return {required,reached,completed,verified,missing:missing(reached),
      incomplete:missing(completed),unverified:missing(verified)};
  }
  const all=coverage(expected,targets),probes=coverage(expectedTrials,trials);
  // Compare observed group names and keys to the frozen, independent CSV in canonical order.
  const signature=hash(observedPlan.sort().join("\n"));
  const primary=entries.filter(r=>!r.recovery).length;
  const issues=entries.filter(r=>r.issues.length).map(r=>({key:r.key,serial:r.serial,issues:r.issues}));
  const result={documents:entries.length,signature,primary,recoveries:entries.length-primary,origins:origins.size,
    samples:all.reached.length,completed:all.completed.length,valid:all.verified.length,
    failures,unexpected,attempts,started:probes.reached.length,finished:probes.completed.length,
    verified:probes.verified.length,required:expectedTrials.length,issues};
  await writeFile(join(evidence,"focus-coverage.json"),JSON.stringify({targets:all,controls:probes}));
  await writeFile(join(evidence,"focus-result.json"),JSON.stringify(result));
  assert.equal(plan.length,36);
  assert.equal(controls.length,4);
  assert.equal(primary,40);
  assert.equal(origins.size,entries.length);
  assert.equal(entries.length,run.length);
  assert.equal(signature,"99d45731e0786c691b149ca03bb6e91dd8cd82a04f7210aff1678129f6411212");
  assert.equal(expected.length,320);
  assert.equal(expectedTrials.length,64);
  for(const group of [all,probes]) {
    requireCoverage(group.reached,group.required);
    requireCoverage(group.completed,group.required);
    requireCoverage(group.verified,group.required);
  }
  assert.deepEqual(failures,[]);
  assert.deepEqual(unexpected,[]);
  assert.deepEqual(attempts,[]);
  assert.deepEqual(result.issues,[]);
  assert.equal(result.verified,controls.length*4*2*2);
}

// Observe the first screenshot without modifying the document or the caret beforehand.
function observeCaret(dialog) {
  const target=document.activeElement;
  const nodes=Array.from(document.querySelectorAll("input,textarea,[contenteditable],label"));
  const label=target.closest("label");
  const ordinal=node=>nodes.indexOf(node);
  const describe=style=>style===null?"absent":style===""?"empty":"valued";
  const value=el=>"value" in el?el.value:el.textContent;
  const saved=nodes.map(el=>({el,label:el.closest("label"),value:value(el),checked:el.checked,
    style:el.getAttribute("style"),className:el.getAttribute("class")}));
  const mutations=[];
  const previousCaret=style=>{
    const match=style?.match(/(?:^|;)\s*caret-color\s*:\s*([^;!]+?)\s*(!important)?\s*(?:;|$)/i);
    return {value:match?.[1] ?? "",priority:match?.[2]?"important":""};
  };
  const observer=new MutationObserver(records=>{
    for(const record of records) {
      const index=ordinal(record.target);
      if(index>=0) mutations.push({index,ms:performance.now(),old:describe(record.oldValue),
        priorCaret:previousCaret(record.oldValue),current:describe(record.target.getAttribute("style")),
        caret:record.target.style.getPropertyValue("caret-color"),priority:record.target.style.getPropertyPriority("caret-color")});
    }
  });
  observer.observe(document.documentElement,{attributes:true,subtree:true,attributeFilter:["style"],attributeOldValue:true});
  const state=()=>{
    const order=Array.from(document.querySelectorAll("input,textarea,[contenteditable],label"));
    const data=saved.map(({el,label,value:original,checked,style,className},index)=>{
      const {left,top,width,height}=el.getBoundingClientRect();
      const raw=el.getAttribute("style");
      return {index,tag:el.localName,type:el.type || null,group:el.name || null,
        sameNode:el===order[index] && el.isConnected,sameLabel:el.closest("label")===label,
        sameValue:value(el)===original && checked===el.checked,sameClass:el.getAttribute("class")===className,
        style:describe(raw),sameStyle:raw===style,caret:el.style.getPropertyValue("caret-color"),
        priority:el.style.getPropertyPriority("caret-color"),rect:[left,top,width,height]};
    });
    return {ms:performance.now(),events:mutations.length,data,count:order.length,
      index:ordinal(target),label:ordinal(label),active:document.activeElement===target,
      visible:target.matches(":focus-visible"),inside:dialog.contains(target) && dialog.open,
      root:[scrollX,scrollY],dialog:[dialog.scrollLeft,dialog.scrollTop],
      list:[label.parentElement.scrollLeft,label.parentElement.scrollTop]};
  };
  const reset=()=>{
    for(const {el,style} of saved) if(el.getAttribute("style")!==style) {
      if(style===null) el.removeAttribute("style"); else el.setAttribute("style",style);
    }
  };
  return {state,reset,empty:()=>target.setAttribute("style",""),
    close:()=>{observer.disconnect();return mutations;}};
}

function styleDifferences(before,after) {
  const {ms,events,data,...context}=before;
  const {ms:end,events:count,data:next,...current}=after;
  const issues=[];
  if(!isDeepStrictEqual(context,current) || data.length!==next.length) issues.push("context");
  for(const [i,entry] of data.entries()) {
    const {style,sameStyle,...fixed}=entry;
    const {style:value,sameStyle:original,...observed}=next[i] || {};
    if(value!==style || original!==sameStyle) issues.push("style."+i);
    if(!isDeepStrictEqual(fixed,observed)) issues.push("element."+i);
  }
  return issues;
}

async function inspectCaret({page,open,settle,evidence,failures,unexpected,attempts}) {
  const records=[];
  const plan=["default","initial"];
  await writeFile(join(evidence,"caret-plan.json"),JSON.stringify(plan));
  for(const mode of plan) {
    const row={mode,issues:[],images:[],pairs:[],failures:[],probe:{verified:false}};
    let handle,watch;
    const failure=(stage,err)=>row.failures.push({stage,...safeFailure(err)});
    const original=mode==="default"?{}:{caret:"initial"};
    const state=()=>handle.evaluate(w=>w.state());
    const bytes=new Map();
    const shoot=async(name,option)=>{
      const file="caret-"+mode+"-"+name+".png",pre=await state();
      const picture=await page.screenshot({path:join(evidence,file),type:"png",animations:"allow",...option});
      bytes.set(name,picture);
      const shot={name,file,sha256:hash(picture),pre};
      row.images.push(shot);
      const post=await state();
      const differences=styleDifferences(pre,post);
      Object.assign(shot,{post,differences});
      await appendFile(join(evidence,"caret-images.jsonl"),JSON.stringify({mode,...shot})+"\n");
      return shot;
    };
    const check=(name,a="A")=>{
      const match=bytes.has(a) && bytes.has(name) && bytes.get(a).equals(bytes.get(name));
      row.pairs.push({a,b:name,match});
      if(!match) row.issues.push("png."+a+"."+name);
      return match;
    };
    const reset=async()=>{
      await handle.evaluate(w=>w.reset());
      const restored=await state();
      assert.deepEqual(styleDifferences(row.initial,restored),[]);
      return restored;
    };
    try {
      await page.setViewportSize({width:760,height:900});
      const doc=await open("/tr/catalog","public");
      row.document={url:doc.url,sha256:doc.docHash};
      const expected=await expectedFilters(doc,"tr");
      if(await page.locator("header button[aria-pressed]").getAttribute("aria-pressed")==="true")
        await page.locator("header button[aria-pressed]").click();
      await page.waitForFunction(()=>document.documentElement.dataset.theme==="light");
      await settle();
      const opener=page.getByRole("button",{name:"Filtreler",exact:true});
      await page.locator("form[role=search] input").focus();
      await page.keyboard.press("Tab");
      assert.ok(await opener.evaluate(el=>el===document.activeElement));
      await page.keyboard.press("Enter");
      const dialog=page.locator("dialog[open]");
      await dialog.waitFor();
      await settle();
      watch=await dialog.evaluateHandle(filterObserver);
      const info=await watch.evaluate(w=>w.info);
      row.origin=info.origin;
      assert.deepEqual(info.groups,expected.groups);
      assert.ok(info.enabled && info.normal && info.end[0]>0);
      assert.equal(info.zoom,1);
      assert.equal(await watch.evaluate(w=>w.focus()),0);
      for(let i=1;i<=info.end[0];i++) {
        await page.keyboard.press("Tab");
        assert.equal(await watch.evaluate(w=>w.focus()),i);
      }
      row.option=await watch.evaluate(w=>w.observe("option",0));
      assert.deepEqual(filterFindings(row.option,info.root,true),[]);
      assert.equal(row.option.value,expected.groups[0].items.at(-1).value);
      handle=await dialog.evaluateHandle(observeCaret);
      const initial=row.initial=await state();
      const i=initial.index,option=initial.data[i];
      assert.ok(i>=0 && initial.label>=0 && initial.visible && initial.active && initial.inside);
      assert.equal(option.type,"checkbox");
      assert.equal(option.group,expected.groups[0].name);
      assert.equal(initial.data[initial.label].tag,"label");
      assert.ok(initial.data.every(e=>e.sameNode && e.sameClass && e.sameLabel && e.sameValue && e.sameStyle));
      try {
        for(const name of ["A","B"]) {
          const snap=await shoot(name,original);
          for(const edge of ["pre","post"])
            for(const code of styleDifferences(initial,snap[edge])) row.issues.push(name+"."+edge+"."+code);
        }
        check("B");
        row.noWrite=row.images.every(s=>s.pre.events===initial.events && s.post.events===initial.events);
        if(mode==="initial" && !row.noWrite) row.issues.push("unexpected.style.write");
      } finally {row.firstRecovery=await reset();}
      const preserve={caret:"initial"};
      for(const name of ["restore-A","restore-B"]) {
        const snap=await shoot(name,preserve);
        for(const edge of ["pre","post"]) assert.deepEqual(styleDifferences(initial,snap[edge]),[]);
        check(name);
      }
      check("restore-B","restore-A");
      // A separate one-attribute probe never counts as evidence about the first two screenshots.
      assert.equal(option.style,"absent");
      try {
        row.probe.before=await state();
        assert.deepEqual(styleDifferences(initial,row.probe.before),[]);
        await handle.evaluate(w=>w.empty());
        const probe=await shoot("empty",preserve);
        row.probe.expected=["style."+i];
        row.probe.actual=styleDifferences(initial,probe.pre);
        assert.deepEqual(row.probe.actual,row.probe.expected);
        assert.equal(probe.pre.data[i].style,"empty");
        row.probe.changedAt=probe.pre.events;
        assert.equal(row.probe.changedAt-row.probe.before.events,1);
        assert.equal(probe.post.events,row.probe.changedAt);
        assert.deepEqual(probe.differences,[]);
        row.probe.equal=check("empty");
      } finally {row.probe.recovered=await reset();}
      const last=await shoot("clean",preserve);
      assert.deepEqual(styleDifferences(initial,last.pre),[]);
      assert.deepEqual(styleDifferences(initial,last.post),[]);
      row.probe.mutationObserved=row.probe.recovered.events===row.probe.changedAt+1 && last.post.events===row.probe.recovered.events;
      row.probe.restored=check("clean") && row.probe.equal && row.probe.mutationObserved;
      row.probe.verified=row.probe.restored && !row.issues.length;
      assert.ok(row.probe.restored);
    } catch(error) {failure("measure",error);}
    finally {
      if(handle) {
        try {row.final=await reset();} catch(error) {failure("reset",error);}
        try {row.mutations=await handle.evaluate(w=>w.close());} catch(error) {failure("observer",error);}
        try {await handle.dispose();} catch(error) {failure("handle",error);}
      }
      if(watch) {
        try {row.events=await watch.evaluate(w=>{w.stop();return w.events;});} catch(error) {failure("events",error);}
        try {await watch.dispose();} catch(error) {failure("watch",error);}
      }
      records.push(row);
      await appendFile(join(evidence,"caret-documents.jsonl"),JSON.stringify(row)+"\n");
    }
  }
  const [first,second]=records;
  const sameTarget=Boolean(first.initial && second.initial && !styleDifferences(first.initial,second.initial).length &&
    first.document.url===second.document.url && first.option.value===second.option.value);
  const result=records.map(r=>({mode:r.mode,origin:r.origin,images:r.images.length,failures:r.failures,
    changes:r.images.map(s=>({name:s.name,differences:s.differences})),issues:r.issues,probe:r.probe.verified}));
  await writeFile(join(evidence,"caret-result.json"),JSON.stringify({result,sameTarget,failures,unexpected,attempts}));
  requireCoverage(records.map(r=>r.mode),plan);
  assert.equal(new Set(records.map(r=>r.origin)).size,2);
  assert.ok(sameTarget);
  for(const row of records) {
    assert.deepEqual(row.failures,[]);
    requireCoverage(row.images.map(s=>s.name),["A","B","restore-A","restore-B","empty","clean"]);
    assert.ok(row.probe.verified && row.final && row.mutations.length);
    assert.deepEqual(row.issues,[]);
  }
  assert.deepEqual([failures,unexpected,attempts],[[],[],[]]);
}

async function inspectToolbar({page,open,settle,evidence,failures,unexpected,attempts}) {
  const rows=[],plan=[],caseName=process.env.WEB_TOOLBAR_CASE;
  for(const width of [760,761,768,920,921,320,390,1440]) {
    for(const lang of ["tr","en"]) for(const theme of ["light","dark"])
      plan.push({width,lang,theme,caseName,zoom:1,key:[lang,width,theme].join("-")});
  }
  plan.push(...plan.filter(row=>row.width===1440).map(row=>({...row,key:row.key+"-zoom",zoom:2})));
  if(caseName==="caret") return inspectCaret({page,open,settle,evidence,failures,unexpected,attempts});
  if(caseName==="focus") return inspectFocus({page,open,settle,evidence,failures,unexpected,attempts},plan);
  await writeFile(join(evidence,"toolbar-plan.json"),JSON.stringify(plan));
  const probeRows=[];
  // Finish all unmodified interactions before making the first deliberate change.
  async function run(item,probe,previous) {
    const {lang,theme,width,key}=item;
    const result={...item,phase:probe?"probe":"live",files:{},issues:[]};
    const save=async (phase,natural=false)=>{
      const name=key+"-"+phase+".png";
      const png=await page.screenshot({path:join(evidence,name),animations:natural?"allow":"disabled"});
      result.files[name]=hash(png);
    };
    try {
      await page.setViewportSize({width,height:width<500?844:900});
      const doc=await open("/"+lang+"/catalog","public");
      result.url=doc.url;
      result.docHash=doc.docHash;
      result.originMs=await page.evaluate(()=>performance.timeOrigin);
      if(caseName==="price") {
        const start=new URL(doc.url);
        const [response]=await Promise.all([
          page.waitForResponse(r=>r.request().isNavigationRequest() && r.frame()===page.mainFrame()),
          page.getByRole("combobox",{name:lang==="tr"?"Sırala":"Sort",exact:true}).selectOption("price-asc")
        ]);
        assert.equal(response.status(),200);
        const destination=new URL(response.url());
        assert.equal(destination.origin,start.origin);
        assert.equal(destination.pathname,start.pathname);
        start.searchParams.set("sort","price-asc");
        start.searchParams.sort();
        destination.searchParams.sort();
        assert.equal(destination.search,start.search);
        await page.waitForURL(response.url());
        await settle();
        await page.locator("article [data-artwork=ready]").first().waitFor();
        result.sorted={url:response.url(),docHash:hash(await response.body())};
      }
      const toggle=page.locator("header button[aria-pressed]");
      if(await toggle.getAttribute("aria-pressed")!==String(theme==="dark")) await toggle.click();
      await page.waitForFunction(t=>document.documentElement.dataset.theme===t,theme);
      await settle();
      await page.evaluate(scale=>{document.documentElement.style.zoom=scale===2?"2":"";},item.zoom);
      await settle();
      const filter=page.getByRole("button",{name:lang==="tr"?"Filtreler":"Filters",exact:true});
      const control=await filter.elementHandle();
      try {
        result.geometry=await control.evaluate(toolbarMeasurements);
        result.issues=toolbarProblems(result.geometry,item);
        if(probe) {
          if(!result.issues.length) await toolbarProbes(control,result);
        } else {
          await save("start");
          await toolbarNavigation(page,filter,save,result);
          result.after=await control.evaluate(toolbarMeasurements);
          if(JSON.stringify(result.geometry.cards)!==JSON.stringify(result.after.cards)) result.issues.push("cards.changed");
        }
      } finally { await control.dispose(); }
    } catch(error) {
      result.issues.push("execution");
      result.failure=safeFailure(error);
    }
    if(probe && result.originMs===previous) result.issues.push("document.reused");
    const name=probe?"toolbar-probes.jsonl":"toolbar.jsonl";
    await appendFile(join(evidence,name),JSON.stringify(result)+"\n");
    return result;
  }
  for(const item of plan) rows.push(await run(item,false));
  for(const item of plan) {
    const nav=rows.find(row=>row.key===item.key);
    if(!nav.geometry || toolbarProblems(nav.geometry,item).length) continue;
    probeRows.push(await run(item,true,nav.originMs));
  }
  const access=caseName==="filters" ?
    await inspectFilterAccess({page,open,settle,evidence},plan,[...rows,...probeRows]) : null;
  const bad=rows.filter(row=>row.issues.length).map(({key,issues})=>({key,issues}));
  const checked=probeRows.filter(row=>!row.issues.length && row.probes?.length===3).length;
  const probeErrors=probeRows.filter(row=>row.issues.length).map(({key,issues})=>({key,issues}));
  const status={caseName,cases:rows.length,unique:new Set(rows.map(row=>row.key)).size,checked,bad,probes:probeRows.length,probeErrors,failures,unexpected,attempts};
  await writeFile(join(evidence,"toolbar-result.json"),JSON.stringify(status));
  if(access) {
    const prior=priorToolbarEvidence(plan,rows,probeRows);
    await writeFile(join(evidence,"filter-prior.json"),JSON.stringify(prior));
    assert.equal(prior.expected.length,30);
    requireCoverage(prior.observed,prior.expected);
    assert.equal(prior.probes,90);
    assert.deepEqual(access,{entries:80,languages:2,unique:80,keyboard:36,touch:36,negatives:24,errors:[]});
  }
  assert.equal(status.cases,36);
  assert.equal(status.unique,36);
  assert.deepEqual(failures,[]);
  assert.deepEqual(unexpected,[]);
  assert.deepEqual(attempts,[]);
  assert.deepEqual(bad,[]);
  assert.deepEqual(probeErrors,[]);
  assert.equal(checked,36);
}

/** A 1440 px window at 200% lays the page out at half its width and draws each CSS pixel with two of its own. */
const zoomed=widths[0]/2;

export async function gatewayScreens(browser,origin,cookies) {
  const evidence=join(process.env.WEB_CAPTURE,"gateway-screens");
  await mkdir(evidence);
  const mode=process.env.WEB_MATRIX_SCROLL ?? "";
  if(mode!=="boundaries") {
    const asked=process.env.WEB_MATRIX_WIDTH;
    if(asked!==String(zoomed)) await gatewayRun(browser,origin,cookies,mode,evidence);
    if(asked ? asked!==String(zoomed) : mode) return;
    const folder=join(evidence,"zoom");
    await mkdir(folder);
    return gatewayRun(browser,origin,cookies,mode,folder,2);
  }

  const plan=["room0","room1","room2","room3","room66"];
  assert.equal(process.env.WEB_MATRIX_WIDTH,"320");
  await writeFile(join(evidence,"boundaries.json"),JSON.stringify(plan));
  const results=[];
  let firstError;
  for(const key of plan) {
    const folder=join(evidence,key);
    await mkdir(folder);
    const sample={key};
    try {
      // gatewayRun creates a new context and closes it before another case starts.
      await gatewayRun(browser,origin,cookies,key,folder);
      sample.complete=true;
    } catch(error) {
      sample.complete=false;
      sample.failure=safeFailure(error);
      firstError??=error;
    }
    results.push(sample);
    await appendFile(join(evidence,"boundaries.jsonl"),JSON.stringify(sample)+"\n");
  }
  assert.deepEqual(results.map(r=>r.key),plan);
  assert.equal(new Set(results.map(r=>r.key)).size,5);
  if(firstError) throw firstError;
}

async function gatewayRun(browser,origin,cookies,mode,evidence,density=1) {
  const profile=await browser.newContext({serviceWorkers:"block",hasTouch:true,deviceScaleFactor:density});
  try {
    return await runPage(profile,origin,cookies,mode,evidence,density);
  } finally { await profile.close(); }
}

async function runPage(profile,origin,cookies,mode,evidence,density) {
  const viewports=join(evidence,"viewports");
  await mkdir(viewports);
  assert.ok(["","original","room0","room1","room2","room3","room66"].includes(mode));
  const diagnose=mode!=="",original=mode==="original";
  const wanted=original ? 2 : Number(mode.slice(4));
  const paths=pathsFor("airpods-pro-3");
  const records=[], failures=[], unexpected=[], attempts=[];
  const page=await profile.newPage();
  const touch=await profile.newCDPSession(page);
  page.setDefaultTimeout(7500);
  profile.on("page",popup=>{ unexpected.push("popup");void popup.close(); });
  page.on("pageerror",()=>failures.push("script"));
  const requests=[];
  const pending=new Set();
  const probe="/api/v1/preview-probe";
  const observation=[];
  let checking=false;
  profile.on("request",request=>{
    const url=new URL(request.url());
    if(url.origin!==origin || !/^\/(api|auth)\//.test(url.pathname)) return;
    pending.add(request);
    requests.push({method:request.method(),category:url.pathname.split("/")[1],probe:url.pathname===probe});
  });
  for(const type of ["requestfinished","requestfailed"]) profile.on(type,request=>pending.delete(request));
  await profile.route("**/*",route=>{
    const req=route.request(), url=new URL(req.url());
    if(checking && req.method()==="GET" && url.origin===origin && url.pathname===probe)
      return route.fulfill({status:204,headers:{"Cache-Control":"no-store"}});
    if (req.method()==="POST") attempts.push(url.pathname);
    if (url.origin===origin && stillMark(url.pathname)) return route.fulfill({path:stillMark(url.pathname)});
    if (url.origin===origin && (req.method()==="GET" || req.method()==="POST" && url.pathname==="/api/v1/comparisons"))
      return route.continue();
    unexpected.push(req.method());
    return route.abort();
  });
  async function settle() {
    await page.locator("main h1:visible").waitFor();
    await page.locator("header button[aria-pressed]:enabled").waitFor();
    await page.locator("[role=status] canvas:visible,[aria-busy=true]:visible").first().waitFor({state:"hidden"});
    await markReady(page);
    await page.evaluate(async()=>{
      await document.fonts.ready;
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      await Promise.all(document.getAnimations().filter(a=>a.effect.getTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{})));
    });
  }
  async function inspectPreview(path,role) {
    const preview=page.locator("[data-preview]");
    const controls=preview.locator("button,textarea,select");
    await page.waitForFunction(()=>document.querySelectorAll("[data-preview] [data-model]").length===2);
    await settle();
    const selected=await preview.locator("[data-model]").evaluateAll(nodes=>nodes.map(el=>el.dataset.model));
    assert.deepEqual(selected,new URLSearchParams(new URL(page.url()).hash.slice(1)).getAll("id"));
    const field=preview.locator("textarea"),url=page.url();
    const count=await controls.count();
    assert.equal(count,5);
    assert.equal(await preview.evaluate(el=>el.inert && el.getAttribute("aria-disabled")==="true"),true);
    assert.ok(await controls.evaluateAll(list=>list.every(el=>el.disabled)));
    const draw=()=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    const drained=async()=>{
      const until=performance.now()+7500;
      do {
        await draw();
        if(!pending.size) return;
      } while(performance.now()<until);
      throw new Error("API activity during initialization");
    };
    await drained();
    const requireSilence=start=>assert.deepEqual(requests.slice(start),[],"Additional API request");
    if(!observation.length) {
      const start=requests.length;
      checking=true;
      try {
        const status=await page.evaluate(async path=>(await fetch(path,{cache:"no-store",credentials:"omit"})).status,probe);
        assert.equal(status,204);
        await drained();
        assert.deepEqual(requests.slice(start),[{method:"GET",category:"api",probe:true}]);
        assert.throws(()=>requireSilence(start),/Additional API request/);
        await appendFile(join(evidence,"preview-probe.jsonl"),JSON.stringify({status,detected:requests.length-start})+"\n");
      } finally {checking=false;}
    }
    const base=requests.length;
    const steps=[];
    const events=await preview.evaluateHandle(el=>{
      const controller=new AbortController();
      const log=[];
      for(const name of ["pointerdown","touchstart","keydown","focusin","input"]) {
        document.addEventListener(name,event=>{
          log.push({name,trusted:event.isTrusted,inside:el.contains(event.target),kind:event.pointerType});
        },{capture:true,passive:true,signal:controller.signal});
      }
      return {log,stop:()=>controller.abort()};
    });
    const step=async(label,action)=>{
      const start=requests.length;
      await action();
      await draw();
      const focused=await preview.evaluate(el=>el.contains(document.activeElement));
      const input=await events.evaluate(state=>state.log.splice(0));
      const width=page.viewportSize().width;
      const result={path,role,width,label,input,requests:requests.length-start,focused,sameURL:page.url()===url,empty:await field.inputValue()===""};
      await appendFile(join(evidence,"interaction.jsonl"),JSON.stringify(result)+"\n");
      steps.push(result);
      assert.ok(!focused && result.sameURL && result.empty,label);
      assert.ok(input.every(e=>!e.inside),label);
      if(label.startsWith("click")) assert.ok(input.some(e=>e.trusted && e.kind==="mouse"));
      if(label.startsWith("tap")) assert.ok(input.some(e=>e.trusted && e.name==="touchstart"));
      if(label.includes("Tab") || label==="keyboard") assert.ok(input.some(e=>e.trusted && e.name==="keydown"));
      requireSilence(start);
    };
    for(let i=0;i<count;i++) {
      const control=controls.nth(i);
      await step("click "+i,()=>control.click({force:true}));
      await step("tap "+i,()=>control.tap({force:true}));
      await step("focus "+i,()=>control.evaluate(node=>node.focus()));
    }
    await step("keyboard",async()=>{
      assert.ok(await page.evaluate(()=>document.activeElement===document.body));
      await page.keyboard.type("Test");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Space");
    });
    await returnHome(page);
    const pair=await preview.evaluateHandle(el=>{
      // The preview is the last part of the page. A button after it shows that the keyboard passes the panel in both directions.
      const end=document.body.appendChild(document.createElement("button"));
      const items=[...document.querySelectorAll("a[href],button,input,select,textarea,[tabindex]")].filter(node=>
        node.tabIndex>=0 && !node.matches(":disabled") && !node.closest("[inert],[hidden]") && node.checkVisibility());
      const from=items.findLast(node=>node.compareDocumentPosition(el)&Node.DOCUMENT_POSITION_FOLLOWING);
      const to=items.find(node=>node.compareDocumentPosition(el)&Node.DOCUMENT_POSITION_PRECEDING);
      return {from,to,end};
    });
    try {
      await step("Tab",async()=>{
        await pair.evaluate(({from})=>from.focus());
        await page.keyboard.press("Tab");
        assert.ok(await pair.evaluate(({to})=>document.activeElement===to));
      });
      await step("Shift+Tab",async()=>{
        await page.keyboard.press("Shift+Tab");
        assert.ok(await pair.evaluate(({from})=>document.activeElement===from));
      });
    } finally {
      await pair.evaluate(({end})=>end.remove());
      await pair.dispose();
      await events.evaluate(state=>state.stop());
      await events.dispose();
    }
    await returnHome(page);
    await drained();
    requireSilence(base);
    assert.deepEqual(unexpected,[]);
    observation.push({path,role,steps:steps.length,controls:count,calls:requests.length-base,selected});
  }
  const region="market=DE&shipTo=FR&currency=EUR";
  let stage="";
  async function open(path,role) {
    stage=path+" "+role;
    await page.goto("about:blank");
    await profile.clearCookies();
    if (role!=="guest" && role!=="public") {
      const [name,value]=cookies[role].split("=");
      await profile.addCookies([{name,value,url:origin+"/",httpOnly:true,secure:true,sameSite:"Lax"}]);
    }
    const area=path.split("/")[2];
    const member=path==="/account" || (area && !["catalog","products","compare"].includes(area));
    const selected=["research","assistant"].includes(area) ? "&id=airpods-pro-3&id=ananda-stealth":"";
    const entry=area==="register" || area==="login";
    const query=!area?"":entry?"#section=account&"+region:member?"#"+region+selected:"?"+region+(area==="compare"?"&id=airpods-pro-3&id=ananda-stealth":"");
    const check=member && page.waitForResponse(r=>r.url()===origin+"/api/v1/me" && r.frame()===page.mainFrame());
    const document=await page.goto(origin+path+query);
    assert.ok(document?.request().isNavigationRequest());
    const target=new URL(origin+path+query);
    const requested=new URL(document.request().url());
    const response=new URL(document.url());
    const arrived=new URL(page.url());
    for(const url of [requested,response,arrived]) {
      assert.equal(url.origin,origin);
      assert.equal(url.pathname,path);
      assert.equal(url.search,target.search);
    }
    assert.equal(requested.hash,"");
    assert.equal(response.hash,"");
    assert.equal(arrived.hash,target.hash);
    assert.equal(document.status(),200);
    assert.match(document.headers()["cache-control"],/no-store/);
    assert.match(document.headers()["content-type"],/^text\/html/);
    const docHash=hash(await document.body());
    let account=null;
    if (check) {
      const me=await check;
      assert.equal(me.status(),role==="guest"?401:200);
      account={status:me.status(),plan:role==="guest" ? null : (await me.json()).plan};
      if (role!=="guest") assert.equal(account.plan,role);
    }
    await settle();
    await checkAccount(page,path,role);
    const initial=await topOfPage(page);
    checkTop(initial);
    if (selected) await inspectPreview(path,role);
    if (["catalog","products","compare"].includes(area)) {
      await page.locator("article [data-artwork=ready]").first().waitFor();
      if (area==="compare") await page.locator("article [data-artwork=empty]").waitFor();
    }
    const current=new URL(page.url());
    assert.equal(current.origin,origin);
    assert.equal(current.pathname,path);
    assert.equal(current.search,target.search);
    assert.equal(current.hash,target.hash);
    return {path,role,account,docHash,url:document.url(),requestPath:requested.pathname+requested.search,
      targetFragment:target.hash,arrivedFragment:arrived.hash,fragment:current.hash,initial};
  }

  async function capture(doc,theme,width) {
    const zoom=width===zoomed;
    stage=[doc.path,theme,width,doc.role,zoom].join(" ");
    await page.setViewportSize({width,height:diagnose?846-wanted:zoom?450:width<500?844:900});
    const resized=await topOfPage(page);
    await appendFile(join(evidence,"resized.jsonl"),JSON.stringify({stage,resized})+"\n");
    const toggle=page.locator("header button[aria-pressed]");
    if (await toggle.getAttribute("aria-pressed")!==String(theme==="dark")) await toggle.click();
    await page.waitForFunction(value=>document.documentElement.dataset.theme===value,theme);
    await settle();
    const album = /\/(catalog|products|compare)\b/.test(doc.path);
    let artwork=[];
    if (album) {
      await page.locator("article [data-artwork=ready]").first().waitFor();
      await settle();
      artwork=await page.locator("article [data-artwork=ready] > :is(img,canvas)").evaluateAll(async nodes=>{
        // Only the settled matrix waits for decoding. Natural first paint has its own recording.
        await Promise.all(nodes.filter(el=>el.localName==="img").map(el=>el.decode()));
        await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
        return nodes.map(el=>({kind:el.localName,visible:el.checkVisibility({opacityProperty:true,visibilityProperty:true}),
          opacity:Number(getComputedStyle(el).opacity),animations:el.getAnimations().length,
          loaded:el.localName==="img" ? el.complete && el.naturalWidth>0 : el.width>0 && el.height>0}));
      });
      assert.ok(artwork.length && artwork.every(el=>el.visible && el.loaded && el.opacity===1 && !el.animations),"Unsettled artwork");
    }
    const measure=()=>page.evaluate(()=>{
      const root=document.documentElement;
      const fits=[...document.querySelectorAll("[role=region] article dl")].map(el=>el.getBoundingClientRect().top);
      const totals=[...document.querySelectorAll("[role=region] article dl")].map(dl=>{
        const price=dl.parentElement.querySelector(":scope > div:has(time)");
        return price ? price.getBoundingClientRect().top : null;
      });
      return {totals,theme:root.dataset.theme,width:innerWidth,zoom:devicePixelRatio,
        overflow:root.scrollWidth-root.clientWidth, height:root.scrollHeight,viewport:innerHeight,
        loaded:document.querySelectorAll("article [data-artwork=ready]").length,
        h1:document.querySelectorAll("main h1").length,fits};
    });
    if (zoom && !records.some(row=>row.zoom)) {
      // A line wider than the window must count as overflow.
      const line=await page.evaluateHandle(()=>{
        const node=document.createElement("div");
        node.style.cssText="width:"+(innerWidth+40)+"px;height:1px";
        document.querySelector("main").append(node);
        return node;
      });
      assert.ok((await measure()).overflow>0,"Overflow control");
      await line.evaluate(node=>node.remove());
    }
    const metrics=await measure();
    const stem=[doc.path.slice(1).replaceAll("/","-")||"home",doc.role,theme,width,zoom?"zoom":"normal"].join("-");
    const name=diagnose ? stem+"-"+mode : stem;
    const file=join(evidence,name+".jpg");
    const paint=await captureViewport(page,join(viewports,name+".jpg"));
    const shot=await page.screenshot({path:file,type:"jpeg",quality:82,fullPage:true,animations:"disabled"});
    const top=await topOfPage(page,shot);
    let movement,focus;
    if(diagnose) {
      const before={info:doc.account,docHash:doc.docHash,initial:doc.initial,metrics,resized,paint,top,sha256:hash(shot)};
      ({movement,focus}=await traceGesture({page,touch,width,name,evidence,toggle,before,wanted}));
    } else {
      movement=await checkScroll(page,touch,width);
      await toggle.focus();
      await page.keyboard.press("Tab");
      focus=await measureFocus(page);
    }
    const {scroll}=movement;
    const record={...doc,name,theme,width,zoom,artwork,metrics,resized,paint,top,scroll,movement,focus,sha256:hash(shot)};
    await appendFile(join(evidence,"views.jsonl"),JSON.stringify(record)+"\n");
    try {checkPair(paint,top);} catch {failures.push(name+" logo");}
    if (!focus.shown || !focus.visible || !focus.target || metrics.h1!==1 || metrics.overflow>0 || width!==metrics.width ||
        metrics.zoom!==density || metrics.theme!==theme) failures.push(name);
    if (doc.path.endsWith("/compare") && (metrics.fits.length!==2 || Math.abs(metrics.fits[0]-metrics.fits[1])>1)) failures.push(name);
    records.push(record);
  }
  try {
    if(process.env.WEB_TOOLBAR_CASE) {
      assert.ok(["filters","price","focus","caret"].includes(process.env.WEB_TOOLBAR_CASE));
      assert.equal(mode,"");
      assert.equal(process.env.WEB_MATRIX_WIDTH,"768");
      await inspectToolbar({page,open,settle,evidence,failures,unexpected,attempts});
      return;
    }
    const manifest=[];
    for(const path of paths) {
      const account=Object.hasOwn(sections,path.split("/")[2]);
      const primary=path==="/account" || path.endsWith("/register") || path.endsWith("/login") ? "guest":account?"premium":"public";
      for(const theme of ["light","dark"]) {
        manifest.push([path,primary,theme,zoomed,2]);
        for(const width of widths) {
          manifest.push([path,primary,theme,width,1]);
          if (account) for(const role of ["free","guest"]) manifest.push([path,role,theme,width,1]);
        }
      }
    }
    assert.equal(manifest.length,660);
    assert.equal(new Set(manifest.map(row=>JSON.stringify(row))).size,660);
    const requested=process.env.WEB_MATRIX_WIDTH;
    const sizes=density===2 ? [zoomed] : widths.filter(width=>!requested || String(width)===requested);
    assert.ok(sizes.length);
    await page.setViewportSize({width:sizes[0],height:sizes[0]<500?844:900});
    const expected=manifest.filter(row=>sizes.includes(row[3]));
    assert.equal(expected.length,density===2 ? 68 : requested ? 148 : 592);
    await writeFile(join(evidence,"manifest.json"),JSON.stringify(manifest));
    for(const list of [manifest,expected]) {
      assert.throws(()=>requireCoverage(list.slice(1),list),/Missing or extra view/);
      assert.throws(()=>requireCoverage([list[1],...list.slice(1)],list),/Duplicate view/);
      assert.throws(()=>requireCoverage([[...list[0],0],...list.slice(1)],list),/Unexpected view/);
      await appendFile(join(evidence,"coverage-probe.jsonl"),JSON.stringify({count:list.length,
        missing:true,duplicate:true,changed:true})+"\n");
    }
    if(diagnose) {
      // Restore the immediate predecessor only. This is a diagnostic, never a width result.
      assert.deepEqual(sizes,[320]);
      if(original) {
        const previous=await open("/en/account","free");
        const toggle=page.locator("header button[aria-pressed]");
        if(await toggle.getAttribute("aria-pressed")!=="true") await toggle.click();
        await page.waitForFunction(()=>document.documentElement.dataset.theme==="dark");
        await settle();
        await checkScroll(page,touch,320);
        await toggle.focus();
        await page.keyboard.press("Tab");
        const state=await topOfPage(page);
        await writeFile(join(evidence,"previous.json"),JSON.stringify({account:previous.account,state}));
        assert.equal(state.focus,"A");
      } else {
        await page.setViewportSize({width:320,height:846-wanted});
      }
      const single=await open("/en/collection","guest");
      await capture(single,"light",320);
      assert.equal(records.length,1);
      assert.deepEqual(unexpected,[]);
      assert.deepEqual(failures,[]);
      assert.deepEqual(attempts,[]);
      return;
    }
    for(const path of paths) {
      const role=visitor(path);
      const doc=await open(path,role);
      for (const theme of ["light","dark"]) {
        for (const width of sizes) await capture(doc,theme,width);
      }
      // The comparison asks again by itself every 15 seconds. A quick run would leave the page before that.
      if (path.endsWith("/compare") && !attempts.length) await page.waitForRequest(req=>req.method()==="POST" &&
        new URL(req.url()).pathname==="/api/v1/comparisons",{timeout:30000});
      await page.setViewportSize({width:1440,height:900});
    }
    for(const path of paths.filter(path=>Object.hasOwn(sections,path.split("/")[2]))) {
      for (const role of ["guest","free"]) {
        const doc=await open(path,role);
        for (const theme of ["light","dark"]) for (const width of sizes) if (width!==zoomed) await capture(doc,theme,width);
      }
    }
    const actual=records.map(r=>[r.path,r.role,r.metrics.theme,r.metrics.width,r.metrics.zoom]);
    requireCoverage(actual,expected);
    assert.equal(new Set(records.map(r=>r.name)).size,records.length);
    assert.ok(records.every(r=>r.artwork.length===r.metrics.loaded));
    assert.ok(attempts.length && attempts.every(p=>p==="/api/v1/comparisons"));
    assert.deepEqual(unexpected,[]);
    assert.equal(observation.length,12);
    assert.equal(new Set(observation.map(r=>r.path+" "+r.role)).size,12);
    assert.deepEqual(failures,[]);
  } catch(error) {
    if(diagnose) await writeFile(join(evidence,"failure.json"),JSON.stringify({stage,mode,...safeFailure(error)}));
    throw error;
  } finally {
    await writeFile(join(evidence,"summary.json"),JSON.stringify({stage,mode,count:records.length,attempts,unexpected,failures,observation}));
  }
}
