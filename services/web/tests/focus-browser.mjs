import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { address, openSite, parallel, settled } from "./local-site.mjs";
import { pathsFor, visitor } from "./screen-matrix.mjs";

// Walk every page with Tab and read the painted outline from the screenshot.
// Computed styles still report a full outline when a neighbour covers it.
const list = (name,fallback) => process.env[name]?.split(",") ?? fallback;
const widths = list("FOCUS_WIDTHS",["320","390","768","1440"]).map(Number);
const themes = list("FOCUS_THEMES",["light"]);
const height = Number(process.env.FOCUS_HEIGHT ?? 730);
const only = process.env.FOCUS_PATHS && new RegExp(process.env.FOCUS_PATHS);
const capture = process.env.WEB_CAPTURE;

function current() {
  const el = document.activeElement;
  if (!el || el === document.body || el === document.documentElement) return null;
  const known = window.__seen ??= new Map();
  const repeated = known.has(el);
  if (!repeated) known.set(el,known.size);
  const name = (el.getAttribute("aria-label") ?? el.innerText ?? el.name ?? "").replace(/\s+/g," ").trim().slice(0,50) || el.name || el.localName;
  const found = { order:known.get(el), repeated, tag:el.localName, name };
  // A transparent native field leaves the outline to its label.
  for (let node = el; node && node !== document.body; node = node.parentElement) {
    const css = getComputedStyle(node);
    if (css.outlineStyle !== "solid" || parseFloat(css.outlineWidth) < 2 || !node.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) continue;
    const { left, top, right, bottom } = node.getBoundingClientRect();
    const margin = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
    return { ...found, lines:node.getClientRects().length, left, top, right, bottom, view:[innerWidth,innerHeight],
      tall:bottom-top+2*margin > innerHeight,
      thick:parseFloat(css.outlineWidth), offset:parseFloat(css.outlineOffset), round:css.borderTopLeftRadius === "50%",
      radius:parseFloat(css.borderTopLeftRadius) || 0,
      ink:css.outlineColor.match(/[\d.]+/g).map(Number) };
  }
  return { ...found, missing:true };
}

function edges({ left, top, right, bottom, thick, offset }) {
  const grow = offset + thick;
  return [Math.round(left)-grow,Math.round(top)-grow,Math.round(right)+grow,Math.round(bottom)+grow];
}

// Return the painted share of each outline row, outermost first. A neighbour's translucent shadow may tint the ink.
// The middle of a circle is antialiased, so it gets a wider tolerance than a straight edge.
async function coverage({ png, ring, clip, box }) {
  const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(png),c => c.charCodeAt(0))],{type:"image/png"}));
  const surface = new OffscreenCanvas(bitmap.width,bitmap.height), ctx = surface.getContext("2d");
  ctx.drawImage(bitmap,0,0);
  bitmap.close();
  const { data, width } = ctx.getImageData(0,0,surface.width,surface.height);
  const tolerance = ring.round ? 60 : 16;
  const inked = (x,y) => {
    x -= clip.x; y -= clip.y;
    if (x < 0 || y < 0 || x >= width || y >= surface.height) return false;
    const i = (y*width+x)*4;
    return ring.ink.slice(0,3).every((value,k) => Math.abs(value-data[i+k]) <= tolerance);
  };
  const [left,top,right,bottom] = box, high = ring.tall ? Math.max(0,top) : top, low = ring.tall ? Math.min(ring.view[1],bottom) : bottom;
  const curve = ring.radius ? Math.max(0,ring.radius+ring.offset)+ring.thick+1 : ring.thick;
  const line = (from,to,read) => {
    const middle = Math.round((from+to)/2);
    const [start,end] = !ring.round && to-from > 2*curve+4 ? [from+curve,to-curve] : [middle-1,middle+1];
    let hit = 0;
    for (let at = start; at < end; at++) hit += read(at);
    return +(hit/(end-start)).toFixed(3);
  };
  return Object.fromEntries(Object.entries({
    top:row => line(left,right,x => inked(x,top+row)), bottom:row => line(left,right,x => inked(x,bottom-1-row)),
    left:row => line(high,low,y => inked(left+row,y)), right:row => line(high,low,y => inked(right-1-row,y))
  }).map(([side,read]) => [side,Array.from({length:ring.thick},(_,row) => read(row))]));
}

export async function outline(page,ring) {
  const box = edges(ring), [viewWidth,viewHeight] = ring.view;
  const x = Math.max(0,box[0]), y = Math.max(0,box[1]);
  const clip = { x, y, width:Math.min(viewWidth,box[2])-x, height:Math.min(viewHeight,box[3])-y };
  if (clip.width <= 0 || clip.height <= 0) return { lost:["outside"] };
  const bytes = await page.screenshot({type:"png",clip,animations:"disabled",caret:"hide"});
  const sides = await page.evaluate(coverage,{png:bytes.toString("base64"),ring,clip,box});
  // An item taller than the scroll area cannot show both of its horizontal edges at once. Its visible sides still count.
  return { sides, bytes, lost:Object.keys(sides).filter(side =>
    !(ring.tall && (side === "top" || side === "bottom")) && sides[side].some(value => value < 1)) };
}

/** Name every visible native control that the walk missed, whatever its tabindex. A radio group counts once. */
const missed = () => {
  const groups = new Set();
  return [...document.querySelectorAll("a[href],button,input:not([type=hidden]),select,textarea,summary")].filter(node => {
    if (node.matches(":disabled") || node.closest("[inert]") || !node.checkVisibility({checkVisibilityCSS:true})) return false;
    if (node.type === "radio") {
      if (groups.has(node.name)) return false;
      groups.add(node.name);
    }
    return !window.__seen?.has(node);
  }).map(node => node.getAttribute("aria-label") || node.innerText.trim().slice(0,30) || node.name || node.localName);
};

async function walk(page,job) {
  const found = [];
  // Pictures and their captions load near the screen. Show each part once, so every link exists before the walk.
  await page.evaluate(async () => {
    for (const part of document.querySelectorAll("section,figure")) {
      part.scrollIntoView({block:"center",behavior:"instant"});
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    }
    await Promise.all([...document.images].filter(image => image.currentSrc).map(image => image.decode().catch(() => {})));
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    scrollTo({top:0,behavior:"instant"});
  });
  for (let step = 0; step < 220; step++) {
    await page.keyboard.press("Tab");
    const ring = await page.evaluate(current);
    if (!ring || ring.repeated) break;
    const row = { ...job, ...ring };
    // A wrapped inline link has one outline per line. Its rectangle does not describe the painted shape.
    if (!ring.missing && ring.lines === 1) Object.assign(row,await outline(page,ring));
    else row.lost = ring.missing ? ["missing"] : [];
    if (capture && row.bytes && row.lost.length)
      await writeFile(join(capture,[job.width,job.theme,job.role,job.path.replaceAll("/","_"),ring.order].join("-")+".png"),row.bytes);
    delete row.bytes;
    found.push(row);
  }
  const names = await page.evaluate(missed);
  if (names.length) found.push({...job,tag:"page",name:names.length+" of "+(found.length+names.length)+", first "+names[0],lost:["unreached"]});
  return found;
}

const started = performance.now(), site = await openSite();
try {
  if (capture) await mkdir(capture,{recursive:true});
  const jobs = [];
  for (const theme of themes) for (const width of widths) for (const path of pathsFor("one")) {
    const role = visitor(path);
    const roles = role === "premium" ? ["premium","guest"] : ["guest"];
    for (const item of roles) if (!only || only.test(path)) jobs.push({theme,width,path,role:item});
  }
  const contexts = new Map();
  for (const { theme, width, role } of jobs) {
    const key = [theme,width,role].join();
    if (!contexts.has(key)) contexts.set(key,await site.context(role,{theme,viewport:{width,height},reducedMotion:"reduce"}));
  }
  const rows = (await parallel(jobs,12,async job => {
    const page = await contexts.get([job.theme,job.width,job.role].join()).newPage();
    try {
      await page.goto(address(job.path));
      await settled(page);
      return await walk(page,job);
    } finally { await page.close(); }
  })).flat();

  // Positive control. One covered pixel row must be reported on exactly that side.
  const control = await contexts.values().next().value.newPage();
  await control.goto(address("/tr/login"));
  await settled(control);
  await control.locator("input[name=identifier]").focus();
  const ring = await control.evaluate(current);
  assert.deepEqual((await outline(control,ring)).lost,[]);
  await control.evaluate(([left,top,right]) => {
    const cover = document.body.appendChild(document.createElement("div"));
    cover.style.cssText = "position:fixed;z-index:99;height:1px;background:#888;left:"+left+"px;top:"+top+"px;width:"+(right-left)+"px";
  },edges(ring));
  assert.deepEqual((await outline(control,ring)).lost,["top"]);
  await control.close();

  const lost = rows.filter(row => row.lost.length);
  const seconds = +((performance.now()-started)/1000).toFixed(1);
  if (capture) await writeFile(join(capture,"focus.json"),JSON.stringify({seconds,pages:jobs.length,rows},null,1));
  const groups = Map.groupBy(lost,row => [row.width,row.tag,row.name,row.lost.join("+")].join(" | "));
  for (const [key,items] of groups)
    console.log(key,"|",JSON.stringify(items[0].sides ?? null),"|",[...new Set(items.map(row => row.role+":"+row.path))].join(" "));
  console.log("focus",JSON.stringify({pages:jobs.length,stops:rows.length,lost:lost.length,seconds}));
  assert.deepEqual(site.errors,[]);
  assert.deepEqual(site.rejected,[]);
  assert.ok(rows.length >= jobs.length*5,"focus stops");
  assert.equal(lost.length,0,"covered focus outlines");
} finally { await site.close(); }
