import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const hash=bytes=>createHash("sha256").update(bytes).digest("hex");

function imageGrid(bytes) {
  if(bytes.length<24 || bytes.toString("ascii",1,4)!=="PNG" || bytes.toString("ascii",12,16)!=="IHDR")
    return {png:false,bytes:bytes.length};
  return {png:true,bytes:bytes.length,width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20)};
}

async function captureGrid(tab) {
  return tab.evaluate(()=>{
    const box=node=>{
      if(!node) return null;
      const {left,top,right,bottom}=node.getBoundingClientRect();
      return [left,top,right,bottom];
    };
    const root=document.documentElement;
    const art=document.querySelector("article:has(>h1) [data-artwork]");
    return {ms:performance.now(),viewport:[innerWidth,innerHeight],ratio:devicePixelRatio,
      visual:[visualViewport.width,visualViewport.height,visualViewport.scale,visualViewport.offsetTop,visualViewport.offsetLeft],
      client:[root.clientWidth,root.clientHeight],document:[root.scrollWidth,root.scrollHeight],scroll:[scrollX,scrollY],
      artwork:box(art),image:box(art?.querySelector("img")),links:[...document.querySelectorAll("article:has(>h1) figcaption a")].map(box)};
  });
}

async function saveTrace(tag,timeline,stable,early) {
  const {start,end,frames,trace}=timeline;
  const spread=Math.max(start.uncertainty,end.uncertainty);
  const capture=process.env.WEB_CAPTURE;
  const ranges=[];
  for(const [i,{stamp,shot,device}] of frames.entries()) {
    const name=tag+"-frame-"+i+".png";
    const ms=[start,end].map(c=>stamp-c.wall+c.ms);
    const interval=[Math.min(...ms)-spread,Math.max(...ms)+spread];
    const previous=trace.events.findLast(e=>e.ms<=interval[0])?.ms;
    const next=trace.events.find(e=>e.ms>=interval[1])?.ms;
    if(capture) await writeFile(join(capture,name),shot);
    ranges.push({name,sha256:hash(shot),stamp,interval,previous,next,device,grid:imageGrid(shot)});
  }
  const snapshot=({shot,...data})=>({...data,grid:imageGrid(shot),sha256:hash(shot)});
  if(capture) await appendFile(join(capture,"photo-input.jsonl"),
    JSON.stringify({tag,start,end,trace,ready:stable.ready,early:early.map(snapshot),
      stable:stable.samples.map(snapshot),frames:ranges})+"\n");
  return ranges;
}

function localFailure(error) {
  const key=error?.message ?? "";
  if(key.includes("Wrong image grid")) return "viewport mismatch";
  if(key.includes("getImageData")) return "pixel read";
  if(key.includes("createImageBitmap") || key.includes("decoded")) return "image decode";
  if(key.includes("Execution context")) return "document changed";
  if(key.includes("closed")) return "closed";
  if(key.includes("OffscreenCanvas")) return "canvas";
  return "unclassified";
}

function correctGrid(png,device,viewport) {
  if(!png.png || png.width!==viewport[0] || png.height!==viewport[1] ||
      device.deviceWidth!==viewport[0] || device.deviceHeight!==viewport[1])
    throw new Error("Wrong image grid");
}

async function gridControls(tab,tag,trace) {
  const viewport=trace.events[0].viewport;
  const [width,height]=viewport;
  const device={deviceWidth:width,deviceHeight:height};
  for(const w of [width,1048,width-1]) {
    const bytes=await tab.evaluate(async({w,height})=>{
      const surface=new OffscreenCanvas(w,height);
      surface.getContext("2d").fillRect(0,0,w,height);
      return Array.from(new Uint8Array(await (await surface.convertToBlob({type:"image/png"})).arrayBuffer()));
    },{w,height});
    const png=Buffer.from(bytes),grid=imageGrid(png);
    assert.deepEqual([grid.width,grid.height],[w,height]);
    if(w===width) correctGrid(grid,device,viewport);
    else assert.throws(()=>correctGrid(grid,device,viewport),/Wrong image grid/);
    if(process.env.WEB_CAPTURE) await appendFile(join(process.env.WEB_CAPTURE,"photo-grid-probes.jsonl"),
      JSON.stringify({tag,sha256:hash(png),grid,device,viewport,rejected:w!==width})+"\n");
  }
}

async function record(tab) {
  const channel=await tab.context().newCDPSession(tab);
  await channel.send("Performance.enable");
  async function calibration() {
    const stamp=async()=>{
      const {metrics}=await channel.send("Performance.getMetrics");
      return metrics.find(m=>m.name==="Timestamp").value*1000;
    };
    const left=await stamp();
    const {ms,wall}=await tab.evaluate(()=>({ms:performance.now(),wall:Date.now()}));
    const right=await stamp();
    return {left,right,ms,wall,uncertainty:right-left+1};
  }
  const start=await calibration();
  const frames=[];
  const painted=Promise.withResolvers();
  const deliveries=[];
  const receipts=[];
  const clock=()=>performance.now();
  function capture({data,metadata,sessionId}) {
    const receipt={received:clock(),ack:null,failed:false};
    receipts.push(receipt);
    const {deviceWidth,deviceHeight,pageScaleFactor,offsetTop,scrollOffsetX,scrollOffsetY}=metadata;
    frames.push({shot:Buffer.from(data,"base64"),stamp:metadata.timestamp*1000,
      device:{deviceWidth,deviceHeight,pageScaleFactor,offsetTop,scrollOffsetX,scrollOffsetY}});
    deliveries.push(channel.send("Page.screencastFrameAck",{sessionId}).then(()=>{
      receipt.ack=clock();
      painted.resolve();
    },error=>{
      receipt.failed=true;
      painted.reject(error);
    }));
  }
  await tab.evaluate(()=>{
    const img=document.querySelector("article:has(>h1) figure img");
    const art=img.closest("[data-artwork]");
    const controller=new AbortController();
    const events=[];
    let id;
    const sample=kind=>{
      let opacity=1;
      for(let node=img;node;node=node.parentElement) {
        const css=getComputedStyle(node);
        opacity*=Number(css.opacity);
      }
      const links=[...art.parentElement.querySelectorAll("figcaption a")];
      const signals=[...art.querySelectorAll("[data-signal] :is(svg,canvas)")];
      const visible=el=>el.checkVisibility({opacityProperty:true,visibilityProperty:true});
      events.push({kind,ms:performance.now(),opacity,hidden:document.hidden,scrollY,
        viewport:[innerWidth,innerHeight],ratio:devicePixelRatio,document:[document.documentElement.scrollWidth,document.documentElement.scrollHeight],
        focus:document.activeElement.localName,state:art.dataset.artwork,busy:art.ariaBusy,
        visible:visible(img),complete:img.complete,credits:links.filter(visible).length,
        signals:signals.filter(visible).length,animations:img.getAnimations().map(a=>[a.playState,a.currentTime])});
    };
    const frame=()=>{sample("frame");id=requestAnimationFrame(frame);};
    const observer=new MutationObserver(()=>sample("change"));
    observer.observe(art.parentElement,{subtree:true,childList:true,attributes:true,attributeFilter:["data-artwork","aria-busy"]});
    for(const type of ["load","error","animationstart","animationend","animationcancel"]) {
      img.addEventListener(type,()=>{
        sample(type);
      },{signal:controller.signal});
    }
    frame();
    window.stopImageTrace=()=>{
      controller.abort();
      observer.disconnect();
      cancelAnimationFrame(id);
      sample("stop");
      const timing=performance.getEntriesByName(img.src).at(-1);
      const network=timing && {start:timing.startTime,end:timing.responseEnd,size:timing.transferSize};
      return {origin:performance.timeOrigin,network,events};
    };
  });
  channel.on("Page.screencastFrame",capture);
  await channel.send("Page.startScreencast",{format:"png",everyNthFrame:1});
  const deadline=clock()+7000;
  const timeout=AbortSignal.timeout(7000);
  await Promise.race([painted.promise,new Promise((_,reject)=>
    timeout.addEventListener("abort",()=>reject(new Error("No initial paint")),{once:true}))]);
  return async trackLate=>{
    // Keep the original end marker. Waiting for deliveries cannot certify the final pixels.
    const arrival={unit:"ms from Node performance origin",cutoff:clock(),count:frames.length,
      quietMs:trackLate ? 500 : 0,expired:false,receipts};
    while(trackLate) {
      const last=receipts.at(-1);
      const until=Math.max(arrival.cutoff,last.ack ?? last.received)+arrival.quietMs;
      const delay=Math.ceil(Math.min(until,deadline)-clock());
      if(delay<=0 || timeout.aborted) break;
      await new Promise(done=>setTimeout(done,delay));
    }
    arrival.stopRequest=clock();
    arrival.expired=timeout.aborted || arrival.stopRequest>=deadline;
    await channel.send("Page.stopScreencast");
    arrival.stopped=clock();
    channel.off("Page.screencastFrame",capture);
    await Promise.all(deliveries);
    arrival.drained=clock();
    arrival.accepted=receipts.filter(row=>row.ack!==null).length;
    const end=await calibration();
    await channel.detach();
    const trace=await tab.evaluate(()=>{
      const data=window.stopImageTrace();
      delete window.stopImageTrace;
      return data;
    });
    trace.arrival=arrival;
    return {trace,frames,start,end};
  };
}

async function stableRegion(tab,art,tag,screen) {
  const ready=await art.evaluate(async node=>{
    const img=node.querySelector("img");
    if(img) await Promise.all(img.getAnimations().map(a=>a.finished));
    for(let i=0;i<2;i++) await new Promise(done=>requestAnimationFrame(done));
    const {x,y,width,height}=node.getBoundingClientRect();
    const credits=[...node.parentElement.querySelectorAll("figcaption a")].map(link=>{
      const box=link.getBoundingClientRect();
      return [Math.ceil(box.left),Math.ceil(box.top),Math.floor(box.width),Math.floor(box.height)];
    });
    return {x:Math.round(x),y:Math.round(y),width:Math.floor(width),height:Math.floor(height),credits};
  });
  assert.equal(ready.credits.length,2);
  const samples=[];
  for(let i=0;i<3;i++) {
    await tab.evaluate(()=>new Promise(done=>requestAnimationFrame(done)));
    const file=tag+"-stable-"+i;
    const before=await captureGrid(tab);
    const shot=await screen(tab,file,"allow");
    const after=await captureGrid(tab);
    const base64=await tab.evaluate(async({data,ready})=>{
      const {x,y,width,height}=ready;
      const png=new Blob([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],{type:"image/png"});
      const bitmap=await createImageBitmap(png,x,y,width,height);
      const ctx=new OffscreenCanvas(width,height).getContext("2d");
      ctx.drawImage(bitmap,0,0);
      bitmap.close();
      const bytes=ctx.getImageData(0,0,width,height).data;
      let binary="";
      for(let j=0;j<bytes.length;j+=8192) binary+=String.fromCharCode(...bytes.subarray(j,j+8192));
      return btoa(binary);
    },{data:shot.toString("base64"),ready});
    samples.push({file,before,after,digest:hash(Buffer.from(base64,"base64")),shot});
  }
  return {ready,samples};
}

async function inspectTimeline(tab,tag,{trace,frames,start,end,ranges},stable,blank) {
  const {ready,samples}=stable;
  const output=[];
  const enc=buffer=>buffer.toString("base64");
  const scene=await tab.evaluateHandle(async({ready,full,none})=>{
    const decode=async data=>{
      const shot=await createImageBitmap(new Blob([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],{type:"image/png"}));
      const ctx=new OffscreenCanvas(shot.width,shot.height).getContext("2d",{willReadFrequently:true});
      ctx.drawImage(shot,0,0);
      shot.close();
      return ctx;
    };
    const load=async data=>{
      const ctx=await decode(data);
      const {x,y,width,height}=ready;
      if(ctx.canvas.width!==innerWidth || ctx.canvas.height<y+height)
        throw new Error("Wrong image grid");
      return {pixels:ctx.getImageData(x,y,width,height).data,
        caption:ready.credits.map(area=>ctx.getImageData(...area).data)};
    };
    const original=await load(full),empty=await load(none);
    return async data=>{
      const {pixels,caption}=await load(data);
      const {width,height}=ready;
      let possible=0,tinted=0,matching=0;
      let sumX=0,sumY=0,sumXX=0,sumXY=0,sumYY=0;
      for(let y=0;y<height;y++) {
        if(Math.abs(y-height/2)<60) continue;
        for(let x=0;x<width;x++) {
          const i=4*(y*width+x);
          let contrast=0,fit=0,spread=0;
          for(let k=i;k<i+3;k++) {
            const d=original.pixels[k]-empty.pixels[k];
            contrast+=d*d;
            fit+=(pixels[k]-empty.pixels[k])*d;
            spread=Math.max(spread,Math.abs(pixels[k]-original.pixels[k]));
          }
          if(contrast<3*60*60) continue;
          possible++;
          const difference=rgb=>rgb[i]+rgb[i+1]+rgb[i+2]-empty.pixels[i]-empty.pixels[i+1]-empty.pixels[i+2];
          const expected=difference(original.pixels),actual=difference(pixels);
          sumX+=expected;sumY+=actual;
          sumXX+=expected*expected;sumXY+=expected*actual;sumYY+=actual*actual;
          if(spread<=32) matching++;
          if(fit/contrast>.02) tinted++;
        }
      }
      const links=caption.map((observed,index)=>{
        const expected=original.caption[index];
        let total=0,present=0;
        for(let i=0;i<expected.length;i+=4) {
          if(Math.max(expected[i],expected[i+1],expected[i+2])>200) continue;
          total++;
          if([0,1,2].every(k=>Math.abs(expected[i+k]-observed[i+k])<=20)) present++;
        }
        return {total,present};
      });
      const covariance=possible*sumXY-sumX*sumY;
      const dx=possible*sumXX-sumX*sumX,dy=possible*sumYY-sumY*sumY;
      const alpha=dx>0?covariance/dx:0;
      const correlation=dx>0 && dy>0?covariance/Math.sqrt(dx*dy):0;
      return {possible,matching,tinted,links,alpha,correlation};
    };
  },{ready,full:enc(samples[0].shot),none:enc(blank)});
  try {
    for(const [index,{shot}] of frames.entries()) {
      const entry=ranges[index];
      const before=await captureGrid(tab);
      try {
        correctGrid(entry.grid,entry.device,trace.events[0].viewport);
        const scores=await scene.evaluate((compute,data)=>compute(data),enc(shot));
        output.push({...entry,...scores});
      } catch(error) {
        const after=await captureGrid(tab);
        const {x,y,width,height,credits}=ready;
        const target=[x,y,x+width,y+height];
        const links=credits.map(([left,top,w,h])=>[left,top,left+w,top+h]);
        const fits=([left,top,right,bottom])=>left>=0 && top>=0 && right<=entry.grid.width && bottom<=entry.grid.height;
        const reason=localFailure(error);
        if(process.env.WEB_CAPTURE) await appendFile(join(process.env.WEB_CAPTURE,"photo-grid.jsonl"),
          JSON.stringify({tag,index,entry,before,after,target,links,reason,
            widthMatches:entry.grid.width===before.viewport[0],fits:fits(target),linkFits:links.map(fits)})+"\n");
        throw error;
      }
    }
    const hasMask=frame=>frame.links.length===2 && frame.links.every(link=>link.total>0);
    const masks=output.length>0 && output.every(hasMask);
    const credits=frame=>hasMask(frame) && frame.links.every(link=>link.present/link.total>=.9);
    const traceColor=frame=>frame.possible>0 && frame.alpha>.01 && frame.correlation>.6 && frame.tinted/frame.possible>.2;
    const complete=frame=>frame.possible>0 && frame.matching/frame.possible>=.75;
    const first=output.at(0),last=output.at(-1);
    const endpoint=trace.events.at(-1);
    const waiting=!!first && !credits(first) && !traceColor(first) && trace.events[0].signals===1 &&
      trace.events[0].state==="pending" && first.interval[1]<trace.network?.end;
    const ending=frame=>!!frame && credits(frame) && complete(frame) && endpoint.state==="ready" &&
      endpoint.opacity===1 && !endpoint.signals && !endpoint.animations.length && endpoint.credits===2;
    const readyEnd=ending(last);
    const {arrival}=trace;
    const beforeTail=output[arrival.count-1];
    const firstCredit=output.find(credits);
    const after=output.slice(arrival.count);
    const delivery={beforeTail:ending(beforeTail),countBefore:arrival.count,countAfter:after.length,
      lastReceived:arrival.receipts.at(-1)?.received,lastAck:arrival.receipts.at(-1)?.ack,
      accepted:arrival.accepted,complete:!arrival.expired && output.length===arrival.receipts.length &&
        arrival.accepted===output.length && arrival.receipts.every(r=>r.ack!==null && r.ack>=r.received && !r.failed)};
    // These observations describe the sample. The onset brackets below decide temporal order.
    const coVisible=firstCredit ? {frame:firstCredit.name,tinted:firstCredit.tinted,
      matching:firstCredit.matching,possible:firstCredit.possible,trace:traceColor(firstCredit),
      complete:complete(firstCredit)} : null;
    function onset(test) {
      const i=output.findIndex(test);
      if(i<1) return null;
      return {from:output[i-1].interval[0],to:output[i].interval[1],frame:output[i].name};
    }
    const credit=onset(credits),color=onset(traceColor),full=onset(complete);
    const ordered=output.every((frame,i)=>Number.isFinite(frame.stamp) && (!i || frame.stamp>output[i-1].stamp));
    const visible=trace.events.every(e=>!e.hidden && e.scrollY===0);
    let order="uncertain";
    if(masks && waiting && readyEnd && visible && ordered && credit && color && full) {
      if(credit.to<color.from) order="credit observed first";
      if(color.to<credit.from) order="photo observed first";
    }
    const evidence={order,unit:"ms from navigation",visible,ordered,masks,waiting,readyEnd,credit,color,full,delivery,coVisible};
    if(process.env.WEB_CAPTURE) await appendFile(join(process.env.WEB_CAPTURE,"photo-timeline.jsonl"),
      JSON.stringify({tag,start,end,trace,ready,evidence,frames:output,steady:samples.map(s=>s.digest)})+"\n");
    // Exercise the same end predicate on a truncated trace and on real attribution-only pixels.
    const firstComplete=output.findIndex(complete);
    const prior=firstComplete>0 ? output[firstComplete-1] : null;
    const empty=await scene.evaluate((compute,data)=>compute(data),enc(blank));
    const checks={tag,readyEnd,firstComplete,truncated:prior?.name ?? null,
      captionMask:credits(empty),matching:empty.matching,possible:empty.possible,transparent:hash(blank),
      missingTail:ending(prior),creditOnly:ending(empty)};
    if(process.env.WEB_CAPTURE) await appendFile(join(process.env.WEB_CAPTURE,"photo-end-probes.jsonl"),
      JSON.stringify(checks)+"\n");
    assert.ok(output.length>0 && masks && output.every(frame=>frame.possible>0));
    assert.ok(delivery.complete,"Incomplete frame delivery");
    assert.ok(waiting && readyEnd,"Missing pending or settled screenshot");
    assert.ok(prior && checks.captionMask && checks.possible>0 && checks.matching===0);
    assert.deepEqual([checks.readyEnd,checks.missingTail,checks.creditOnly],[true,false,false]);
    assert.equal(new Set(samples.map(s=>s.digest)).size,1);
  } finally {await scene.dispose();}
}

export async function paintTransitions({browser,origin,photoPath,firstDetail,productScreen,measureFrame,sameSize}) {

  async function capturePaint(tab,name,animation="allow") {
    const state=()=>tab.evaluate(()=>{
      const art=document.querySelector('article:has(>h1) [data-artwork]');
      const img=art?.querySelector('img');
      const indicator=art?.querySelectorAll("[data-signal] canvas,[data-signal] svg") ?? [];
      return {at:document.timeline.currentTime,state:art?.dataset.artwork,
        loaded:!!img?.complete,width:img?.naturalWidth ?? 0,signals:[...indicator].filter(
          node=>node.checkVisibility({opacityProperty:true,visibilityProperty:true})).length,
        opacity:img && Number(getComputedStyle(img).opacity),visible:!!img?.checkVisibility({opacityProperty:true,visibilityProperty:true}),
        active:img?.getAnimations().map(a=>({state:a.playState,time:a.currentTime,duration:a.effect.getTiming().duration}))};
    });
    const before={...await state(),grid:await captureGrid(tab)};
    const shot=await productScreen(tab,name,animation);
    const after={...await state(),grid:await captureGrid(tab)};
    return {name,animation,before,after,shot};
  }

  async function inspectPaint(tab,lang,early,stable,timeline) {
    const art=tab.locator("article:has(>h1) [data-artwork=ready]");
    const image=art.locator("img");
    const rect=await image.evaluate(async node=>{
      const frames=[];
      for(let index=0;index<3;index++) {
        await new Promise(done=>requestAnimationFrame(done));
        await Promise.all(node.getAnimations().map(a=>a.finished));
        const style=getComputedStyle(node),box=node.getBoundingClientRect();
        frames.push({width:box.width,height:box.height,left:box.left+scrollX,top:box.top+scrollY,
          opacity:Number(style.opacity),visible:node.checkVisibility(),animations:node.getAnimations().length});
      }
      const {width,height,left,top}=frames.at(-1);
      const {paddingLeft,paddingRight,paddingTop,paddingBottom}=getComputedStyle(node);
      const w=width-parseFloat(paddingLeft)-parseFloat(paddingRight);
      const h=height-parseFloat(paddingTop)-parseFloat(paddingBottom);
      const scale=Math.min(w/node.naturalWidth,h/node.naturalHeight);
      const photoWidth=scale*node.naturalWidth,photoHeight=scale*node.naturalHeight;
      const x=left+parseFloat(paddingLeft)+(w-photoWidth)/2,y=top+parseFloat(paddingTop)+(h-photoHeight)/2;
      const source=document.createElement("canvas");
      source.width=Math.round(photoWidth);
      source.height=Math.round(photoHeight);
      const ctx=source.getContext("2d",{willReadFrequently:true});
      ctx.drawImage(node,0,0,source.width,source.height);
      const points=[];
      for(let i=2;i<38;i++) for(let j=2;j<62;j++) {
        const u=(j+.5)/64,v=(i+.5)/40;
        const expected=Array.from(ctx.getImageData(Math.floor(u*source.width),Math.floor(v*source.height),1,1).data).slice(0,3);
        points.push({x:Math.floor(x+photoWidth*u),y:Math.floor(y+photoHeight*v),expected});
      }
      return {frames,points};
    });
    assert.equal(rect.points.length,2160);
    assert.equal(rect.frames.length,3);
    assert.deepEqual(rect.frames,[rect.frames[0],rect.frames[0],rect.frames[0]]);
    assert.ok(rect.frames.every(f=>f.opacity===1 && f.visible && !f.animations));
    const records=[];
    async function score({shot,...frame}) {
      const observed=await tab.evaluate(async({points,data})=>{
        const picture=await createImageBitmap(new Blob([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],{type:"image/png"}));
        const ctx=new OffscreenCanvas(picture.width,picture.height).getContext("2d",{willReadFrequently:true});
        ctx.drawImage(picture,0,0);
        picture.close();
        const distances=points.map(({x,y,expected})=>{
          const color=ctx.getImageData(x,y,1,1).data;
          return Math.max(...expected.map((c,i)=>Math.abs(c-color[i])));
        });
        return {points:distances.length,matches:distances.filter(d=>d<=32).length};
      },{points:rect.points,data:shot.toString("base64")});
      const shown=observed.points===rect.points.length && observed.matches/observed.points>=.75;
      records.push({...frame,...observed,shown});
      return shown;
    }
    for(const record of early) await score(record);
    const clean=await score({name:lang+"-settled",shot:stable.samples.at(-1).shot});
    const holder=await image.evaluateHandle(node=>({node,parent:node.parentElement,opacity:node.style.opacity}));
    try {
      const bad=async action=>{
        await tab.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
        assert.equal(await art.locator("..").locator("figcaption a:visible").count(),2);
        const shots=await stableRegion(tab,art,lang+"-"+action,productScreen);
        assert.equal(new Set(shots.samples.map(s=>s.digest)).size,1);
        const shot=shots.samples.at(-1).shot;
        const shown=await score({name:lang+"-"+action,shot,steady:shots.samples.map(s=>s.digest)});
        return {shown,shot};
      };
      await holder.evaluate(({node})=>node.style.opacity=".03");
      const faint=await bad("faint");
      await holder.evaluate(({node})=>node.style.opacity="0");
      const transparent=await bad("transparent");
      await holder.evaluate(({node})=>node.remove());
      const missing=await bad("removed");
      if(process.env.WEB_CAPTURE) await appendFile(join(process.env.WEB_CAPTURE,"photo-ink.jsonl"),
        JSON.stringify({lang,frames:rect.frames,records})+"\n");
      assert.deepEqual([clean,faint.shown,transparent.shown,missing.shown],[true,false,false,false]);
      await inspectTimeline(tab,lang,timeline,stable,transparent.shot);
      return async frame=>{
        await score(frame);
        return records.at(-1);
      };
    } finally {
      await holder.evaluate(({node,parent,opacity})=>{
        node.style.opacity=opacity;
        if(!node.isConnected) parent.append(node);
      });
      await holder.dispose();
    }
  }

  const failures=[],rejected=[];
  let reducedFailure;
  const preview=await browser.newContext({serviceWorkers:"block",viewport:{width:1440,height:940}});
  const visit=await preview.newPage();
  visit.setDefaultTimeout(7000);
  preview.on("page",other=>{rejected.push("popup");void other.close();});
  visit.on("pageerror",()=>failures.push("natural image"));
  await preview.route("**/*",route=>{
    const req=route.request();
    if(req.method()==="GET" && new URL(req.url()).origin===origin) return route.continue();
    rejected.push("image");
    return route.abort();
  });
  async function fromDocument(lang,observe) {
    await visit.goto("about:blank");
    const block=Promise.withResolvers();
    const request=visit.waitForRequest(origin+photoPath);
    await visit.route(origin+photoPath,async route=>{await block.promise;await route.continue();},{times:1});
    try {
      await visit.goto(firstDetail.replace("/tr/","/"+lang+"/"),{waitUntil:"domcontentloaded"});
      const article=visit.locator("article:has(>h1)");
      await request;
      const pending=await measureFrame(article,"pending");
      await visit.evaluate(()=>document.fonts.ready);
      assert.equal(await article.locator("[aria-busy=true]").count(),1);
      assert.equal(await article.locator("figcaption").count(),0);
      await article.getByRole("status").filter({hasText:lang==="tr"?"Yükleniyor":"Loading"}).waitFor();
      const art=article.locator("[data-artwork=ready]");
      const image=article.locator("figure img");
      async function release(decode=false) {
        const done=visit.waitForResponse(origin+photoPath);
        block.resolve();
        const response=await done;
        assert.equal(response.status(),200);
        const decodedAt=decode ? await image.evaluate(async node=>{await node.decode();return performance.now();}) : null;
        await art.waitFor({state:"attached"});
        return {response,decodedAt};
      }
      return await observe({article,art,image,pending,release});
    } finally {block.resolve();}
  }

  try {
    for(const [lang,animation,decoding,motion] of [
      ["tr","allow",false,"no-preference"],["tr","disabled",false,"no-preference"],
      ["tr","allow",true,"no-preference"],["tr","disabled",true,"no-preference"],
      ["tr","allow",false,"reduce"],["en","allow",false,"no-preference"]
    ]) {
      const tag=[lang,animation,decoding?"decoded":"direct",motion].join("-");
      await visit.emulateMedia({reducedMotion:motion});
      let phase="natural";
      try {
        const natural=await fromDocument(lang,async({article,art,image,pending,release})=>{
          const first=await capturePaint(visit,tag+"-waiting");
          assert.equal(first.before.signals,1);
          assert.equal(first.before.visible,false);
          const stop=await record(visit);
          const {response}=await release();
          const cutoffMs=await image.evaluate(async node=>{
            const next=()=>new Promise(done=>requestAnimationFrame(done));
            await next();
            await Promise.all(node.getAnimations().map(a=>a.finished));
            await next();
            await next();
            return performance.now();
          });
          const timeline=await stop(motion==="reduce");
          timeline.trace.cutoffMs=cutoffMs;
          phase="natural references";
          timeline.trace.photo=hash(await response.body());
          assert.equal(photoPath,"/media/products/airpods-pro-3/"+timeline.trace.photo+".jpg");
          sameSize(pending,await measureFrame(article,"ready"));
          const stable=await stableRegion(visit,art,tag,productScreen);
          timeline.ranges=await saveTrace(tag,timeline,stable,[first]);
          await gridControls(visit,tag,timeline.trace);
          const score=await inspectPaint(visit,tag,[first],stable,timeline);
          return {score,origin:timeline.trace.origin,photo:timeline.trace.photo,grid:stable.samples[0].before};
        });
        // A second navigation isolates screenshot settings and explicit decoding from the screencast.
        phase="controlled screenshot";
        await fromDocument(lang,async({article,pending,release})=>{
          const {response,decodedAt}=await release(decoding);
          const immediate=await capturePaint(visit,tag+"-ready",animation);
          const originMs=await visit.evaluate(()=>performance.timeOrigin);
          assert.notEqual(originMs,natural.origin);
          assert.equal(hash(await response.body()),natural.photo);
          sameSize(pending,await measureFrame(article,"ready"));
          assert.equal(immediate.before.signals,0);
          sameSize(natural.grid.artwork,immediate.before.grid.artwork);
          assert.deepEqual(immediate.before.grid.viewport,natural.grid.viewport);
          const result=await natural.score(immediate);
          if(process.env.WEB_CAPTURE) await appendFile(join(process.env.WEB_CAPTURE,"photo-comparison.jsonl"),
            JSON.stringify({tag,originMs,decodedAt,naturalOrigin:natural.origin,result})+"\n");
        });
      } catch(error) {
        if(process.env.WEB_CAPTURE) await appendFile(join(process.env.WEB_CAPTURE,"photo-failure.jsonl"),
          JSON.stringify({tag,phase,name:error.name,reason:localFailure(error),line:error.stack?.match(/product-paint\.mjs:(\d+)/)?.[1]})+"\n");
        if(motion!=="reduce") throw error;
        reducedFailure=error;
      }
    }
    if(reducedFailure) throw reducedFailure;
  } finally {
    await preview.close();
  }
  assert.deepEqual(failures,[]);
  assert.deepEqual(rejected,[]);
}
