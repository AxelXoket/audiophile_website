import assert from "node:assert/strict";
import { chromium } from "playwright";
import { build } from "vite";

// Mount two saved models without a server: one that is in the catalog and one that left it.
const result = await build({ configFile:false, publicDir:false, envFile:false,
  define:{"process.env.NODE_ENV":JSON.stringify("production")},
  oxc:{ jsx:{ runtime:"automatic" } }, logLevel:"error",
  build:{ write:false, minify:false, lib:{ entry:"./app/Reading.tsx", name:"TestReading",
    formats:["iife"], fileName:"test" } },
  plugins:[{name:"test-mount",transform(code,id) {
    if (!id.replaceAll("\\","/").endsWith("/app/Reading.tsx")) return;
    return code + '\nimport { createRoot } from "react-dom/client";\nimport { createElement } from "react";' +
      '\nconst page = { lang:location.hash.slice(1), market:"DE", shipTo:"FR", currency:"EUR" };' +
      '\ncreateRoot(document.body).render(createElement("ul",null,' +
      'createElement("li",{id:"gone"},createElement(ProductLink,{id:"lost-model",page,resolve:true,gone:true})),' +
      'createElement("li",{id:"here"},createElement(ProductLink,{id:"kept-model",page,resolve:true}))));\n';
  }}]
});
const chunks = [result].flat().flatMap(v => v.output).filter(v => v.type === "chunk");
assert.equal(chunks.length,1);
const origin = "https://reading.invalid";
const browser = await chromium.launch({ executablePath:process.env.WEB_TEST_BROWSER,headless:true,
  args:["--headless=new","--disable-gpu","--no-first-run","--disable-background-networking",
    "--disable-component-update","--disable-sync","--proxy-server=http://127.0.0.1:1",
    "--host-resolver-rules=MAP * ~NOTFOUND"] });
try {
  const profile = await browser.newContext({serviceWorkers:"block"});
  for (const [lang,words] of [["en","No longer in the catalog"],["tr","Artık katalogda yok"]]) {
    const page = await profile.newPage(), asked = [], errors = [];
    page.on("pageerror",error => errors.push(error.message));
    await page.route("**/*",route => {
      const url = new URL(route.request().url());
      if (url.origin === origin && url.pathname === "/")
        return route.fulfill({contentType:"text/html",body:'<!doctype html><html lang="'+lang+'"><body></body></html>'});
      asked.push(url.pathname);
      return route.abort();
    });
    page.setDefaultTimeout(4000);
    await page.goto(origin+"/#"+lang);
    await page.addScriptTag({content:chunks[0].code});
    const here = page.locator("#here a"), gone = page.locator("#gone");
    assert.match(await here.getAttribute("href"),new RegExp("^/"+lang+"/products/kept-model\\?"));
    // The model that is here is asked for its name. It comes second on the page, so a lookup of the first would be seen by now.
    for (let i = 0; i < 60 && !asked.includes("/api/v1/products/kept-model"); i++) await page.waitForTimeout(50);
    assert.ok(asked.includes("/api/v1/products/kept-model"),"the present model is looked up: "+asked);
    await page.waitForTimeout(400);
    assert.equal(await gone.locator("a").count(),0,"a model that left has no page to open");
    assert.equal((await gone.innerText()).trim(),"lost-model "+words);
    assert.ok(!asked.some(path => path.includes("lost-model")),"and nothing is asked about it: "+asked);
    assert.deepEqual(errors,[]);
    console.log("PASS saved model",lang,asked.length);
    await page.close();
  }
} finally { await browser.close(); }
