import assert from "node:assert/strict";
import { chromium } from "playwright";
import { openPanels } from "./screen-matrix.mjs";
import { build } from "vite";

// Exercise the product component with a delayed poll and no external server.
const result = await build({ configFile:false, publicDir:false, envFile:false,
  define:{"process.env.NODE_ENV":JSON.stringify("production")},
  oxc:{ jsx:{ runtime:"automatic" } }, logLevel:"error",
  build:{ write:false, minify:false, lib:{ entry:"./app/Comments.tsx", name:"TestDiscussion",
    formats:["iife"], fileName:"test" } },
  plugins:[{name:"test-mount",transform(code,id) {
    if (!id.replaceAll("\\","/").endsWith("/app/Comments.tsx")) return;
    return code + '\nimport { createRoot } from "react-dom/client";\nimport { createElement } from "react";' +
      '\nimport theme from "./atelier.module.css";' +
      '\nfunction Fixture() { const [login,enter]=useState(); window.enter=enter; return createElement(Comments,{product:"fixture",drafts:useDrafts(),reader:{login,offline:false,retry(){}}}); }' +
      '\ncreateRoot(document.body).render(createElement("div",{className:theme.site},createElement(Fixture)));\n';
  }}]
});
const files = [result].flat().flatMap(v => v.output);
const chunks = files.filter(v => v.type === "chunk");
const styles = files.filter(v => v.type==="asset" && v.fileName.endsWith(".css"));
assert.ok(styles.length);
assert.equal(chunks.length,1);
const browser = await chromium.launch({ executablePath:process.env.WEB_TEST_BROWSER,headless:true,
  args:["--headless=new","--disable-gpu","--no-first-run","--disable-background-networking",
    "--disable-component-update","--disable-sync","--proxy-server=http://127.0.0.1:1",
    "--host-resolver-rules=MAP * ~NOTFOUND"] });
try {
  const profile = await browser.newContext({serviceWorkers:"block",offline:true});
  await profile.addInitScript(openPanels);
  const requests = [];
  await profile.route("**/*",route => { requests.push(true);return route.abort(); });
  for (const status of [200,503,401]) {
    const page = await profile.newPage();
    const errors=[];
    page.on("pageerror",error => errors.push(error.message));
    for (const style of styles) await page.addStyleTag({content:String(style.source)});
    await page.evaluate(theme=>document.documentElement.dataset.theme=theme,status===401?"dark":"light");
    page.setDefaultTimeout(4000);
    await page.clock.install();
    await page.evaluate(() => {
      let liked = false;
      let reads = 0;
      const headers = { "cache-control":"private, no-store", "X-Session-Scope":"D".repeat(64) };
      const pending = Promise.withResolvers();
      window.logout = false;
      const thread = () => Response.json({items:[{
        id:"019f2868-2100-7001-9000-0123456789ab",text:"Product impression",
        parent:null,createdAt:"2026-12-20T01:01:01Z",name:"Author",mine:false,
        likes:liked ? 1 : 0, liked, replies:0
      }],myName:"Reader",remainingMs:60000,next:null},{headers});
      const old = thread();
      window.finishOldPoll = code => pending.resolve(code === 200 ? old : new Response(null,{status:code,headers}));
      window.fetch = async (url, init) => {
        if (window.logout) return url.includes("member-") ? new Response(null,{status:401,headers}) :
          Response.json({items:[],next:null},{headers});
        if (init.method === "PUT") {
          liked = true;
          return new Response(null,{status:204,headers});
        }
        if (++reads === 2) { window.waiting = true; return pending.promise; }
        return thread();
      };
    });
    await page.addScriptTag({content:chunks[0].code});
    const signal = page.locator("[role=status] canvas");
    await signal.waitFor();
    const colors=await signal.evaluate(node=>["--wave","--wave-hi"].map(name=>getComputedStyle(node).getPropertyValue(name).trim()));
    assert.ok(colors.every(color=>color.length>0) && colors[0]!==colors[1]);
    console.log("discussion palette",status,colors);
    // The page itself reads who is here, and tells the conversation.
    await page.evaluate(()=>window.enter({csrf:"test",tag:"D".repeat(64)}));
    await signal.waitFor({state:"detached"});
    const input = page.getByLabel("Comment",{exact:true});
    await input.fill("Sentence 41");
    await page.clock.runFor(15001);
    assert.equal(await page.evaluate(() => window.waiting),true);
    await page.getByRole("button",{name:"Like",exact:true}).click();
    await page.getByText("Likes 1",{exact:true}).waitFor();
    await page.evaluate(code => window.finishOldPoll(code),status);
    await page.clock.runFor(100);
    if (status !== 401) {
      assert.equal(await input.inputValue(),"Sentence 41");
      await page.getByText("Likes 1",{exact:true}).waitFor();
      await page.evaluate(() => { window.logout = true; });
      await page.clock.fastForward(60001);
      await page.getByText("Your session ended.").waitFor();
      assert.equal(await input.count(),0);
      assert.doesNotMatch(await page.content(),/Sentence 41|Product impression|Posting as Reader/);
      await page.evaluate(() => window.enter(null));
      await page.getByText("Sign in to comment").waitFor();
      assert.equal(await input.count(),0);
      assert.doesNotMatch(await page.content(),/Sentence 41|Product impression|Posting as Reader/);
    } else {
      await page.getByRole("button",{name:"Reopen comments"}).waitFor();
      assert.equal(await input.count(),0);
      assert.doesNotMatch(await page.content(),/Sentence 41|Product impression|Posting as Reader/);
    }
    assert.deepEqual(errors,[]);
    console.log("PASS late poll",status,"draft visible",await input.count());
    await page.close();
  }
  assert.equal(requests.length,0);
} finally { await browser.close(); }
