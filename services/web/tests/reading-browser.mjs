import assert from "node:assert/strict";
import { chromium } from "playwright";
import { build } from "vite";

// Mount saved models without a server: one that is in the catalog, one that left it, one that tells what it is,
// one whose answer is slow and one that cannot be read.
const result = await build({ configFile:false, publicDir:false, envFile:false,
  define:{"process.env.NODE_ENV":JSON.stringify("production")},
  oxc:{ jsx:{ runtime:"automatic" } }, logLevel:"error",
  build:{ write:false, minify:false, lib:{ entry:"./app/Reading.tsx", name:"TestReading",
    formats:["iife"], fileName:"test" } },
  plugins:[{name:"test-mount",transform(code,id) {
    if (!id.replaceAll("\\","/").endsWith("/app/Reading.tsx")) return;
    return code + '\nimport { createRoot } from "react-dom/client";\nimport { createElement } from "react";' +
      '\nfunction Later() { const [id, set] = useState(); useEffect(() => { window.later = set; }, []);' +
        ' return id && createElement("li",{id:"later"},createElement(ProductLink,{id,page,resolve:true})); }' +
      '\nconst page = { lang:location.hash.slice(1), market:"DE", shipTo:"FR", currency:"EUR" };' +
      '\ncreateRoot(document.body).render(createElement("ul",null,' +
      'createElement("li",{id:"gone"},createElement(ProductLink,{id:"lost-model",page,resolve:true,gone:true})),' +
      'createElement("li",{id:"here"},createElement(ProductLink,{id:"kept-model",page,resolve:true})),' +
      'createElement("li",{id:"told"},createElement(ProductLink,{id:"told-model",page,resolve:true,about:true})),' +
      'createElement("li",{id:"plain"},createElement(ProductLink,{id:"told-model",page,resolve:true})),' +
      'createElement("li",{id:"slow"},createElement(ProductLink,{id:"slow-model",page,resolve:true})),' +
      'createElement(Later),' +
      'createElement("li",{id:"code"},createElement(ProductLink,{id:"kept-model",page})),' +
      'createElement("li",{id:"picked"},createElement(SelectedModel,{id:"told-model",page})),' +
      'createElement("li",{id:"unread"},createElement(SelectedModel,{id:"kept-model",page})),' +
      'createElement("li",{id:"report"},createElement(Reading,{page,evidence:{basis:"current-evidence",items:[{variantId:"told-model",offer:null,issueGroups:[],' +
        'facts:[{kind:"weight",label:null,number:5.5,unit:"g",proofs:[]}],opinions:{truncated:false,groups:[]},measurements:{truncated:false,series:[]}}]}}))));\n';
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
    let answer, revived = false, held;
    const slow = new Promise(done => { answer = done; });
    await page.clock.install();
    page.on("pageerror",error => errors.push(error.message));
    await page.route("**/*",route => {
      const url = new URL(route.request().url());
      if (url.origin === origin && url.pathname === "/")
        // The waiting sign of a chosen model draws with two colours of the site.
        return route.fulfill({contentType:"text/html",body:'<!doctype html><html lang="'+lang+'"><head><style>:root{--wave:#777;--wave-hi:#ccc}</style></head><body></body></html>'});
      asked.push(url.pathname);
      // Two models are in the catalog, one with a weight and one that answers late. Every other question stays without an answer.
      const known = { "told-model":"Told", "slow-model":"Slow", "other-model":"Other", "kept-model":revived && "Kept" }[url.pathname.replace("/api/v1/products/","")];
      if (!known) return route.abort();
      const reply = () => route.fulfill({headers:{"Cache-Control":"private, no-store"},json:{
        asOf:"2026-12-23T12:00:00Z",displayUntil:"2026-12-23T12:04:00Z",synthetic:true,rightsVersion:1,publicationVersion:1,
        context:{market:"DE",shipTo:"FR",currency:"EUR",lang},
        data:{variant:{id:known.toLowerCase()+"-model",brand:"Example",model:known,form:"wireless-in-ear"},lowestTotal:null,fields:[{value:{kind:"weight",number:5.5,unit:"g"},
          proofs:[{source:"Bench",digest:"0".repeat(64),license:"Fixture",url:"https://example.org/weight",expiresAt:"2026-12-23T12:04:00Z"}]}]}}});
      return known === "Slow" ? slow.then(reply) : known === "Told" && held ? held.promise.then(reply) : reply();
    });
    page.setDefaultTimeout(4000);
    await page.goto(origin+"/#"+lang);
    await page.addScriptTag({content:chunks[0].code});
    const here = page.locator("#here a"), gone = page.locator("#gone");
    assert.match(await here.getAttribute("href"),new RegExp("^/"+lang+"/products/kept-model\\?"));
    // The model that is here is asked for its name. It comes second on the page, so a lookup of the first would be seen by now.
    for (let i = 0; i < 60 && !asked.includes("/api/v1/products/kept-model"); i++) await page.waitForTimeout(50);
    assert.ok(asked.includes("/api/v1/products/kept-model"),"the present model is looked up: "+asked);
    // A chosen model waits for its name and then shows it. One that cannot be read stops waiting: its code stands with the reason.
    const failed = lang === "tr" ? "Okunamadı" : "Could not be read";
    await page.locator("#unread [data-model]").waitFor();
    assert.equal((await page.locator("#unread").innerText()).trim(),"kept-model "+failed);
    await page.locator("#picked").getByText("Example Told",{exact:true}).waitFor();
    await page.waitForTimeout(400);
    assert.equal(await gone.locator("a").count(),0,"a model that left has no page to open");
    assert.equal((await gone.innerText()).trim(),"lost-model "+words);
    assert.ok(!asked.some(path => path.includes("lost-model")),"and nothing is asked about it: "+asked);
    // A list that asks for it gets one line on what the model is. A link that does not ask stays a name.
    const told = page.locator("#told");
    await told.getByRole("link",{name:"Example Told"}).waitFor();
    assert.equal(await told.locator("[data-about]").innerText(),lang === "tr" ? "Kablosuz kulak içi · 2\u00a0×\u00a05,5\u00a0g" : "Wireless in-ear · 2\u00a0×\u00a05.5\u00a0g","the line on what the model is");
    await page.locator("#plain").getByRole("link",{name:"Example Told"}).waitFor();
    assert.equal(await page.locator("#plain [data-about]").count(),0);
    assert.equal(await page.locator("#here [data-about]").count(),0);
    // A model whose name is on its way is a link that says so, not a code. The name takes its place.
    const late = page.locator("#slow a");
    assert.equal(await late.innerText(),lang === "tr" ? "Model okunuyor" : "Reading the model");
    assert.equal(await late.getAttribute("aria-busy"),"true");
    assert.match(await late.getAttribute("href"),new RegExp("^/"+lang+"/products/slow-model\\?"));
    // A second row of a model that is being read waits with the first one.
    const before = asked.length;
    await page.evaluate(() => window.later("slow-model"));
    await page.locator("#later a[aria-busy]").waitFor();
    await page.waitForTimeout(200);
    assert.equal(asked.length,before,"nothing is asked twice: "+asked.slice(before));
    // A name that came before the slow one has an end of its own, also when the reader looks at another tab meanwhile.
    held = Promise.withResolvers();
    const conceal = hidden => page.evaluate(hidden => { Object.defineProperty(document,"hidden",{ configurable:true, value:hidden }); document.dispatchEvent(new Event("visibilitychange")); },hidden);
    await conceal(true);
    await page.clock.fastForward(3_600_000);
    await conceal(false);
    await page.locator("#told a[aria-busy]").waitFor();
    held.resolve();
    await told.getByRole("link",{name:"Example Told"}).waitFor();
    answer();
    await page.locator("#later").getByRole("link",{name:"Example Slow",exact:true}).waitFor();
    await page.locator("#slow").getByRole("link",{name:"Example Slow",exact:true}).waitFor();
    assert.equal(await late.getAttribute("aria-busy"),null);
    // A model that cannot be read keeps its code and says why there is no name. A link that asks for no name is a code and nothing else.
    await page.locator("#here").getByRole("link",{name:"kept-model "+failed,exact:true}).waitFor();
    assert.equal((await page.locator("#here").innerText()).trim(),"kept-model "+failed);
    assert.equal((await page.locator("#code").innerText()).trim(),"kept-model");
    // The catalog is asked again. A model that answers now gets its name, and the reason leaves.
    revived = true;
    await page.clock.fastForward(15100);
    await page.locator("#here").getByRole("link",{name:"Example Kept",exact:true}).waitFor();
    // A research answer weighs a pair of earbuds as the catalog does.
    await page.locator("#report").getByRole("link",{name:"Example Told"}).waitFor();
    assert.equal((await page.locator("#report article > p").nth(1).innerText()).trim(),lang === "tr" ? "Ağırlık · 2\u00a0×\u00a05,5\u00a0g" : "Weight · 2\u00a0×\u00a05.5\u00a0g","the weight in an answer");
    await page.locator("#unread").getByText("Example Kept",{exact:true}).waitFor();
    assert.equal(await page.getByText(failed).count(),0);
    assert.equal((await page.locator("#code").innerText()).trim(),"kept-model");
    // A row that leaves and returns while the others are read again keeps the name it comes back for.
    const later = id => page.evaluate(id => window.later(id),id), other = page.locator("#later").getByRole("link",{name:"Example Other",exact:true});
    await later("other-model");
    await other.waitFor();
    await later();
    const again = page.waitForRequest(request => request.url().includes("told-model"));
    held = Promise.withResolvers();
    await page.clock.fastForward(15100);
    await again;
    await later("other-model");
    await page.waitForTimeout(200);
    held.resolve();
    await other.waitFor();
    await page.waitForTimeout(300);
    assert.equal(await other.count(),1,"the name of a row that returned stays");
    assert.deepEqual(errors,[]);
    console.log("PASS saved model",lang,asked.length);
    await page.close();
  }
} finally { await browser.close(); }
