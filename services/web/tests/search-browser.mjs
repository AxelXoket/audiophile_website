import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { address, openSite, parallel, settled } from "./local-site.mjs";

// Real clicks and taps across the visible search field must place the caret in it. The submit button is separate.
// The field also lines up with the header and shows its whole hint.
const widths = (process.env.SEARCH_WIDTHS ?? "320,360,390,589,590,768,1021,1180,1181,1260,1280,1366,1440,1536,1920").split(",").map(Number);
const capture = process.env.WEB_CAPTURE;

function geometry(field) {
  const label = field.querySelector("label"), input = label.querySelector("input"), submit = field.querySelector("button[type=submit]");
  const box = node => { const {left,top,right,bottom,width,height} = node.getBoundingClientRect(); return {left,top,right,bottom,width,height}; };
  const area = box(label), button = box(submit), radius = Math.min(parseFloat(getComputedStyle(label).borderTopLeftRadius) || 0,area.height/2);
  // Sample the rounded shape. Every painted pixel should belong to the field or to the button.
  const dead = [];
  let samples = 0;
  for (let y = area.top+1.5; y < area.bottom; y += 4) for (let x = area.left+1.5; x < area.right; x += 4) {
    const cx = Math.min(Math.max(x,area.left+radius),area.right-radius), cy = Math.min(Math.max(y,area.top+radius),area.bottom-radius);
    if (Math.hypot(x-cx,y-cy) > radius-1.5) continue;
    samples++;
    const hit = document.elementFromPoint(x,y);
    if (!hit || !(label.contains(hit) || submit.contains(hit))) dead.push([Math.round(x),Math.round(y),hit?.localName]);
  }
  // The hint must fit, the field ends with the header, and no fit link stands alone on a row.
  const css = getComputedStyle(input), pen = document.createElement("canvas").getContext("2d");
  pen.font = css.font; pen.letterSpacing = css.letterSpacing;
  const hint = pen.measureText(input.placeholder).actualBoundingBoxRight;
  const edge = document.querySelector("header > div").getBoundingClientRect().right-field.getBoundingClientRect().right;
  const rows = [...field.parentElement.querySelectorAll('a[href*="form="]')].map(link => Math.round(link.getBoundingClientRect().top));
  // Each headline word stays on one line.
  const words = [...document.querySelectorAll("h1 *, h1")].flatMap(node => [...node.childNodes].filter(text => text.nodeType === 3 && text.data.trim()));
  const broken = words.filter(text => { const range = document.createRange(); range.selectNodeContents(text);
    const lines = new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size;
    return lines > text.data.trim().split(/\s+/).length; }).map(text => text.data);
  return {broken,label:area,input:box(input),submit:button,samples,dead,hint,edge,rows,view:[innerWidth,innerHeight]};
}

/** Last painted column of the hint, measured from the left side of the input. */
async function ink(page,{left,top,width,height}) {
  const png = await page.screenshot({clip:{x:left,y:top+8,width,height:height-16},animations:"disabled",caret:"hide"});
  return page.evaluate(async bytes => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(bytes),c => c.charCodeAt(0))],{type:"image/png"}));
    const canvas = new OffscreenCanvas(bitmap.width,bitmap.height), pen = canvas.getContext("2d");
    pen.drawImage(bitmap,0,0);
    const {data} = pen.getImageData(0,0,bitmap.width,bitmap.height);
    let last = 0;
    for (let i = 0; i < data.length; i += 4) if (Math.abs(data[i]-data[0])+Math.abs(data[i+1]-data[1])+Math.abs(data[i+2]-data[2]) > 90)
      last = Math.max(last,i/4%bitmap.width);
    return last+1;
  },png.toString("base64"));
}

// Chromium gives a tap within a few pixels of the button to the button, so the last point stays 8 px away.
const points = ({label,submit}) => {
  const middle = (label.top+label.bottom)/2, center = (label.left+submit.left)/2;
  return { left:[label.left+5,middle], icon:[label.left+22,middle], top:[center,label.top+3], bottom:[center,label.bottom-3], end:[submit.left-8,middle] };
};

const started = performance.now(), site = await openSite();
try {
  if (capture) await mkdir(capture,{recursive:true});
  // The headline column depends on the height, so wide screens also run at their full height.
  const screens = widths.flatMap(width => width < 1440 ? [[width,730]] : [[width,730],[width,Math.round(width*.5625)]]);
  if (widths.includes(1920)) screens.push([1600,950],[1720,1300],[2048,1040],[2560,1300]);
  const jobs = screens.flatMap(([width,height]) => ["tr","en"].map(lang => ({width,height,lang})));
  const rows = await parallel(jobs,10,async ({width,height,lang}) => {
    const ctx = await site.context("guest",{viewport:{width,height},reducedMotion:"reduce"});
    const page = await ctx.newPage();
    await page.goto(address("/"+lang));
    await settled(page);
    const form = page.locator("form[role=search]"), input = form.locator("input[name=q]");
    await form.evaluate(node => node.scrollIntoView({block:"center",behavior:"instant"}));
    const shape = await form.evaluate(geometry), result = {width,height,lang,...shape,typed:{},ink:await ink(page,shape.input)};
    for (const kind of ["mouse","touchscreen"]) for (const [name,[x,y]] of Object.entries(points(shape))) {
      await input.evaluate(node => { node.value = ""; document.activeElement.blur(); });
      assert.equal(await page.evaluate(() => document.activeElement === document.body),true);
      await (kind === "mouse" ? page.mouse.click(x,y) : page.touchscreen.tap(x,y));
      await page.keyboard.type("hd");
      result.typed[kind+"."+name] = await input.inputValue();
    }
    if (capture && width <= 390) await writeFile(join(capture,width+"-"+lang+".png"),await page.screenshot());
    // The button submits the typed model and never focuses the field.
    await input.fill("hd 800");
    const {left,right,top,bottom} = shape.submit;
    await page.mouse.click((left+right)/2,(top+bottom)/2);
    // A press that opens nothing is a finding, not a stopped run.
    await page.waitForURL(url => url.pathname === "/"+lang+"/catalog").catch(() => {});
    result.submitted = new URL(page.url()).searchParams.get("q");
    await ctx.close();
    return result;
  });
  if (capture) await writeFile(join(capture,"search.json"),JSON.stringify(rows,null,1));
  const problems = [];
  for (const {width,height,lang,broken,label,input,submit,samples,dead,hint,ink,edge,rows:fits,typed,submitted} of rows) {
    const missed = Object.keys(typed).filter(key => typed[key] !== "hd");
    console.log(width+"x"+height,lang,"label",label.width+"x"+label.height,"input",input.width+"x"+input.height.toFixed(2),
      "submit",submit.width+"x"+submit.height,"samples",samples,"dead",dead.length,"missed",missed.join()||"none","q",submitted,"hint",hint.toFixed(1),"painted",ink,"edge",edge.toFixed(1),"rows",fits.join());
    if (missed.length) problems.push([width,lang,"missed",missed]);
    if (dead.length) problems.push([width,lang,"dead",dead.slice(0,4)]);
    if (Math.min(submit.width,submit.height) < 44 || label.height < 44) problems.push([width,lang,"target size"]);
    if (Math.abs(ink-hint) > 4) problems.push([width,lang,"hint cut",ink,hint]);
    if (broken.length) problems.push([width,height,lang,"headline",broken]);
    // A wider scene passes the header on both sides.
    if (width > 1020 && width < 1715 && Math.abs(edge) > 2) problems.push([width,lang,"edge",edge]);
    if (fits.length !== 2 || fits[0] !== fits[1]) problems.push([width,lang,"links",fits]);
    if (submitted !== "hd 800") problems.push([width,lang,"submit",submitted]);
    assert.ok(samples > 400 && Object.keys(typed).length === 10);
  }
  console.log("search",JSON.stringify({pages:rows.length,problems:problems.length,seconds:+((performance.now()-started)/1000).toFixed(1)}));
  assert.deepEqual(problems,[]);
  assert.deepEqual(site.errors,[]);
  assert.deepEqual(site.rejected,[]);
} finally { await site.close(); }
