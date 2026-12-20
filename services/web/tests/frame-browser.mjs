import assert from "node:assert/strict";
import { chromium } from "playwright";
import { stripTypeScriptTypes } from "node:module";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";

const path = new URL("../app/frame.ts", import.meta.url);
const code = await readFile(path,"utf8");
const source = "data:text/javascript;base64," + Buffer.from(stripTypeScriptTypes(code)).toString("base64");
const browser = await chromium.launch({ executablePath:process.env.WEB_TEST_BROWSER,headless:true,
  args:["--headless=new","--disable-gpu","--no-first-run","--disable-background-networking",
    "--disable-component-update","--disable-sync","--proxy-server=http://127.0.0.1:1",
    "--host-resolver-rules=MAP * ~NOTFOUND"] });
try {
  const profile = await browser.newContext({serviceWorkers:"block",offline:true});
  const requests = [];
  await profile.route("**/*",route => { requests.push(true);return route.abort(); });
  const page = await profile.newPage();
  const samples = await page.evaluate(async url => {
    const {frame,frameSize} = await import(url);
    const test = document.createElement("canvas");
    test.width = 1280;
    test.height = 960;
    const art = test.getContext("2d");
    art.fillStyle = "#008833";
    art.fillRect(0,0,1280,960);
    art.fillStyle = "#3040a0";
    art.fillRect(140,180,1000,600);
    const image = new Image();
    image.src = test.toDataURL();
    await image.decode();
    const result = document.createElement("canvas");
    result.width = result.height = frameSize;
    const ctx = result.getContext("2d",{willReadFrequently:true});
    const photo = { width:1280,height:960,original:{width:1280,height:960,sha256:"a".repeat(64)},
      mask:{originalSha256:"a".repeat(64),contours:[
        [140,180,1140,180,1140,780,140,780], [600,400,680,400,680,560,600,560]
      ]} };
    const read = (x,y) => Array.from(ctx.getImageData(x,y,1,1).data);
    return [false,true].map(dark => {
      frame(ctx,image,photo,dark);
      return {width:result.width,height:result.height,dark,outside:read(0,0),inside:read(1024,1024),
        before:read(163,1024),cup:read(400,1024),after:read(1884,1024),other:read(1800,1024)};
    });
  },source);
  assert.equal(samples.length,2);
  for (const shot of samples) {
    const background = shot.dark ? [0,0,0,255] : [255,255,255,255];
    assert.equal(shot.width,2048);
    assert.equal(shot.height,2048);
    for (const key of ["outside","inside","before","after"]) assert.deepEqual(shot[key],background);
    for (const key of ["cup","other"]) assert.deepEqual(shot[key],[48,64,160,255]);
  }
  assert.equal(requests.length,0);
  console.log(JSON.stringify({path:path.href,sha256:createHash("sha256").update(code).digest("hex"),samples}));
} finally { await browser.close(); }
