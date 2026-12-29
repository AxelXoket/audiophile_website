import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { address, openSite, parallel, productReply, settled } from "./local-site.mjs";

// Every text field on every page shares one frame, one typeface and one behaviour. Every button on every page takes its look from one rule: a rim and stars, and a film when it acts or is pressed.
const capture = process.env.WEB_CAPTURE, headers = {"Cache-Control":"private, no-store","X-Session-Scope":"F".repeat(64)};
const later = kind => async page => {
  await page.evaluate(step => history.replaceState({...history.state,check:{step,time:Date.now()}},""),kind);
  await page.reload(); await settled(page);
};
const setup = {headers,json:{enrollment:"x",uri:"otpauth://totp/Audiophile?secret="+"A".repeat(32)+"&algorithm=SHA1&digits=6&period=30"}};
// page: who reads it, its address, how many fields it has, and what opens them.
const pages = {
  home:["guest","/tr",4,page => page.locator("form[role=search] summary").click()],
  catalog:["guest","/tr/catalog",1],
  filters:["guest","/tr/catalog",2,async page => { await page.getByRole("button",{name:"Filtreler"}).click(); await page.locator("dialog[open] form").waitFor(); }],
  product:["free","/tr/products/one?sourceCurrency=USD",3,page => page.locator("textarea").waitFor()],
  login:["guest","/tr/login",2], register:["guest","/tr/register",4],
  email:["guest","/tr/register",1,later("email")], factor:["guest","/tr/login",1,later("factor")],
  security:["premium","/tr/security",1,async page => { await page.getByRole("button",{name:"Doğrulayıcı kur"}).click(); await page.locator("input[name=code]").waitFor(); }],
  watches:["premium","/tr/watches#currency=TRY&market=TR&shipTo=TR&id=one",2,page => page.locator("input[name=maximum]").waitFor()]
};

const time = "2026-12-20T12:00:00Z", id = n => "019f2868-2100-7001-9000-"+String(n).padStart(12,"0"), destination = {market:"TR",shipTo:"TR",currency:"TRY"};
const note = (n,more) => ({id:id(n),text:"Fits well.",parent:null,createdAt:time,likes:1,replies:n === 25 ? 2 : 0,name:"Listener",mine:n === 24,liked:n === 25,...more});
const answers = {
  collection:["one","two","three","four","five","six","seven"].map(variantId => ({variantId,available:true})),
  watchlist:[{id:id(1),topic:"price",variantId:"one",seller:null,alternative:null,maximum:11000,destination,paused:false}],
  notifications:[{id:id(3),watchId:id(1),read:false,variantId:"one",topic:"price",occurredAt:time,destination,details:{source:"Store",condition:"new",url:"https://store.example/one",total:10999}}],
  "member-comments/one":{items:Array.from({length:25},(_,index) => note(25-index)),next:id(1),myName:"Listener",remainingMs:55000},
  "member-comments/two":{items:[],next:null,myName:"Listener",remainingMs:55000}
};
/** A model with a summary of its own. The other models of this file have specifications alone. */
const described = url => { const reply = productReply(url,{id:"two",brand:"Studio",model:"Monitor 02",form:"over-ear"});
  reply.json.data.editorial = [{variantId:"two",revision:"r1",source:"Fixture",license:"Test",url:"https://example.org/text",expiresAt:"2026-12-22T12:00:00Z",lang:url.searchParams.get("lang"),kind:"description",body:"A closed studio headphone.",digest:"a".repeat(64),reviewedAt:"2026-12-20T11:00:00Z"}]; return reply; };
const rich = url => { const key = url.pathname.slice("/api/v1/".length); if (key === "products/two") return described(url); return Object.hasOwn(answers,key) && !url.searchParams.has("parent") ? {headers,json:answers[key]} : undefined; };
// room: who reads it, its address, and what brings more buttons into view.
const rooms = {
  home:["guest","/tr"], login:["guest","/tr/login"], missing:["guest","/tr/nowhere"], filters:pages.filters.toSpliced(2,1),
  catalog:["premium","/tr/catalog",async page => { for (const index of [0,1,2]) await page.locator("article input[type=checkbox]").nth(index).check(); }],
  story:["premium","/tr/catalog",async page => { await page.locator("article button[aria-expanded]").first().click(); await page.locator("[data-open] [class*=_reactions_]").first().waitFor(); }],
  list:["premium","/tr/catalog",page => page.getByRole("button",{name:"Liste",exact:true}).click()],
  look:["premium","/tr/catalog",async page => { await page.getByRole("button",{name:/^Hızlı incele/}).first().click(); await page.locator("dialog[open] [class*=_reactions_]").first().waitFor(); }],
  product:["free","/tr/products/one",async page => { await page.getByRole("button",{name:"Yanıtla"}).first().click(); await page.getByRole("button",{name:"Vazgeç"}).waitFor(); }],
  compare:["premium","/tr/compare"], collection:["premium","/tr/collection"], watches:pages.watches.toSpliced(2,1), notifications:["premium","/tr/notifications"],
  security:["premium","/tr/security"], erase:["premium","/tr/security",page => page.getByRole("button",{name:"Hesabı sil"}).click()], privacy:["premium","/tr/privacy"], account:["free","/tr/account"]
};

/** Mark the box of each visible field: the field itself, or the frame around a search input and its icon. */
function boxes() {
  const root = document.querySelector("dialog[open]") ?? document.querySelector("main") ?? document.body;
  const seen = [...root.querySelectorAll("input:not([type=checkbox],[type=hidden]),textarea,select")].filter(node => !node.closest("[inert]") && node.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}));
  return seen.map((node,index) => {
    let box = node;
    while (getComputedStyle(box).borderBottomStyle !== "solid" && box.parentElement !== root) box = box.parentElement;
    node.dataset.field = box.dataset.box = String(index);
    return node.name;
  });
}
function look(index) {
  const node = document.querySelector(`[data-field="${index}"]`), box = document.querySelector(`[data-box="${index}"]`), css = getComputedStyle(box), type = getComputedStyle(node), area = box.getBoundingClientRect(), text = node.getBoundingClientRect();
  const number = value => +parseFloat(value).toFixed(1), rings = [];
  for (let at = node; at; at = at.parentElement) { const line = getComputedStyle(at); if (line.outlineStyle === "solid") rings.push([line.outlineWidth,line.outlineOffset,line.outlineColor].join(" ")); }
  return {frame:{corner:css.borderRadius,width:css.borderTopWidth,paper:css.backgroundColor,font:type.fontFamily.split(",")[0]+" "+type.fontSize+" "+type.fontWeight,ink:type.color},
    edge:css.borderTopColor,height:number(area.height),place:[area.x,area.y,area.width,area.height,text.x+number(type.paddingLeft),text.y].map(number),
    hint:node.placeholder ? getComputedStyle(node,"::placeholder").color : null,rings};
}
/** What reads as brown among the words, faces, edges and rims on the screen. A drawing keeps its own colors. */
const browns = () => {
  const pen = new OffscreenCanvas(1,1).getContext("2d",{willReadFrequently:true}), base = getComputedStyle(document.querySelector("[class*=_site_]")).backgroundColor, known = new Map();
  const brown = color => {
    if (known.has(color)) return known.get(color);
    for (const tone of [base,color]) { pen.fillStyle = tone; pen.fillRect(0,0,1,1); }
    const [r,g,b] = pen.getImageData(0,0,1,1).data, high = Math.max(r,g,b), low = Math.min(r,g,b), gap = high-low, light = (high+low)/510;
    // A dark face reads as brown from a pink hue on. A brighter rose is no brown.
    const hue = (g-b)/gap*60, found = high === r && gap >= 9 && light > .06 && light < .62 && gap/255/(1-Math.abs(2*light-1)) >= .07 && hue <= 48 && hue >= (light < .35 ? -30 : -8);
    known.set(color,found); return found;
  };
  return [...new Set([...document.querySelectorAll("body *")].filter(el => !el.closest("svg,[data-artwork]") && el.checkVisibility()).flatMap(el => {
    const css = getComputedStyle(el);
    return [css.color,css.backgroundColor,...parseFloat(css.borderTopWidth) ? [css.borderTopColor] : [],...css.backgroundImage.match(/(rgba?|color)\([^)]*\)/g) ?? []].filter(brown).map(color => el.localName+"."+String(el.className).slice(0,24)+" "+color);
  }))];
};
const frames = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
/** The painted pixels of one part of the screen, row by row, and how far apart the tones of a list of them lie. */
const pixels = async (page,clip) => page.evaluate(async bytes => {
  const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(bytes),c => c.charCodeAt(0))],{type:"image/png"})), {width,height} = bitmap, pen = new OffscreenCanvas(width,height).getContext("2d"); pen.drawImage(bitmap,0,0);
  const {data} = pen.getImageData(0,0,width,height); return Array.from({length:height},(_,y) => Array.from({length:width},(_,x) => [...data.slice((y*width+x)*4,(y*width+x)*4+3)]));
},(await page.screenshot({clip})).toString("base64"));
const spread = list => Math.max(...[0,1,2].map(part => { const tones = list.map(pixel => pixel[part]); return Math.max(...tones)-Math.min(...tones); }));
const ring = el => { const css = getComputedStyle(el); return [el.matches(":focus-visible"),css.outlineStyle,parseFloat(css.outlineWidth) >= 2,parseFloat(css.outlineOffset) >= 2,css.borderRadius]; };
const channel = value => (value /= 255) <= .04045 ? value/12.92 : ((value+.055)/1.055)**2.4;
const parse = colour => { const parts = colour.match(/[\d.]+/g).map(Number); return colour.startsWith("color(") ? parts.slice(0,3).map(part => part*255) : parts.slice(0,3); };
const light = colour => { const [r,g,b] = parse(colour).map(channel); return .2126*r+.7152*g+.0722*b; };
const contrast = (a,b) => { const [low,high] = [light(a),light(b)].sort((x,y) => x-y); return (high+.05)/(low+.05); };

/** What one phone screen breaks. It reads the place of the main button, then the size, the words and the touch area of every control. */
async function phone({name,main,view:[width,height]}) {
  const faults = [], say = (rule,list) => faults.push(...list.map(item => rule+": "+item)), dialog = document.querySelector("dialog[open]"), root = dialog ?? document.body;
  const shown = el => !el.closest("[inert]") && el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}), label = el => (el.getAttribute("aria-label") ?? (el.innerText || el.name)).trim().slice(0,32), box = el => el.getBoundingClientRect();
  const hit = (el,x,y) => { const top = document.elementFromPoint(x,y); return !!top && (el.contains(top) || top.closest("label")?.contains(el)); };
  const cover = el => el.matches("[class*=_photo_]>button,[class*=_print_]>button,[class*=_name_]"), controls = [...root.querySelectorAll("a[href],button,select,textarea,summary,input:not([type=hidden],[type=checkbox]),label:has(input[type=checkbox])")].filter(el => shown(el) && !cover(el));
  const buttons = controls.filter(el => el.matches("button,[class*=_tune_],[class*=_primary_],[class*=_pick_]"));
  if (main) { const r = box([...root.querySelectorAll("main button,main a,dialog button,dialog a")].filter(shown).find(el => label(el) === main) ?? root); if (r.top < 0 || r.bottom > height || !document.elementFromPoint((r.left+r.right)/2,r.bottom-6)?.closest("button,a")?.matches("[class*=_primary_],[class*=_tune_],button")) say("main action",[main+" "+Math.round(r.bottom)]); }
  say("height",buttons.filter(el => ![36,44,48].includes(Math.round(box(el).height))).map(el => label(el)+" "+Math.round(box(el).height)));
  // Words: no small type, no button on two lines, and the name of the site on two beside its mark.
  const lines = el => { const range = document.createRange(), tops = []; range.selectNodeContents(el); for (const r of range.getClientRects()) if (r.width > 2) tops.push((r.top+r.bottom)/2); tops.sort((a,b) => a-b); return tops.filter((y,i) => !i || y-tops[i-1] > 8).length; };
  say("two lines",buttons.filter(el => el.innerText?.trim() && lines(el) > 1).map(label));
  if (!dialog && lines(document.querySelector("[class*=_logo_]").lastChild) !== (width <= 600 ? 2 : 1)) say("name",[width]);
  // The words of a button keep clear of its rim, and each date of a session stands beside its own word, in one piece from 390 px.
  const words = el => { const range = document.createRange(); range.selectNodeContents(el); return range.getBoundingClientRect(); };
  say("tight",buttons.filter(el => el.innerText?.trim() && !el.matches("[class*=_name_],[class*=_photo_]>button") && Math.min(words(el).left-box(el).left,box(el).right-words(el).right) < 5.5).map(label));
  if (name === "security") { const dates = [...root.querySelectorAll("main time")].filter(shown); if (dates.length < 2) say("dates",[dates.length]);
    say("dates",dates.filter(el => { const word = document.createRange(); word.selectNode(el.parentElement.firstChild); return Math.abs(word.getClientRects()[0].top-el.getClientRects()[0].top) > 2 || width >= 390 && el.getClientRects().length > 1; }).map(el => el.parentElement.innerText)); }
  // The menu of a section takes two lines at most, hides nothing, and its count stands beside its word.
  const menu = root.querySelector("[class*=_side_]"), items = [...menu?.querySelectorAll("a") ?? []];
  if (menu && (new Set(items.map(el => Math.round(box(el).top))).size > 2 || box(menu).height > 110)) say("menu",[Math.round(box(menu).height)]);
  say("menu item",items.filter(el => lines(el) > 1 || box(el).height < 44 || box(el).right > width || (el.children[0] && box(el.children[0]).left-(range => (range.selectNode(el.firstChild),range.getBoundingClientRect().right))(document.createRange()) > 12)).map(label));
  // Every place in the menu floats: a shadow falls under it, and nothing is drawn along an edge inside it.
  say("menu lift",items.filter(el => { const cast = getComputedStyle(el).boxShadow; return cast === "none" || cast.includes("inset"); }).map(label));
  // What follows a list stands clear of its last line.
  say("list end",[...root.querySelectorAll("main [class*=_block_] ul+*")].filter(shown).filter(el => box(el).top-box(el.previousElementSibling).bottom < 15.5).map(label));
  // The way to the catalog is no row of the list under it.
  if (name === "collection") { const [add,model] = ["main a[class*=_add_]","main li a"].map(find => { const el = root.querySelector(find), css = getComputedStyle(el); return {color:css.color,line:css.textDecorationLine,mark:getComputedStyle(el,"::before").content,high:box(el).height,edge:parseFloat(css.borderBottomWidth)}; });
    if (add.color === model.color || add.line === model.line || !add.mark.includes("+") || add.high < 44 || !add.edge) say("add",[JSON.stringify([add,model])]); }
  // Every way out of the sign-in form looks like a link.
  if (name === "login") { const looks = [...root.querySelectorAll("[class*=_switchEntry_]")].filter(shown).map(el => { const css = getComputedStyle(el); return [css.color !== getComputedStyle(root.querySelector("main h1")).color,css.textDecorationLine].join(" "); }); if (looks.join() !== "true underline,true underline") say("links",[looks.join()]); }
  const type = new Set(), walk = document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
  let read = 0, pressed = 0;
  while (walk.nextNode()) { const el = walk.currentNode.parentElement, text = walk.currentNode.data.trim(); if (!text || !shown(el) || el.closest("[aria-hidden=true]")) continue; read++; if (parseFloat(getComputedStyle(el).fontSize) < 12) type.add(text.slice(0,24)); }
  say("small type",[...type]);
  if (document.documentElement.scrollWidth > width) say("overflow",[document.documentElement.scrollWidth]);
  if (["catalog","compare"].includes(name) && box(document.querySelector("main article")).top > 400) say("first product",[box(document.querySelector("main article")).top]);
  // The heading, the close button and the main action of the filters stay where they are while the choices scroll.
  if (name === "filters") {
    const fixed = () => [dialog.querySelector("h2"),dialog.querySelector("button[aria-label]"),dialog.querySelector("form button")].map(el => Math.round(box(el).top)), first = fixed(), form = dialog.querySelector("form");
    form.scrollTop = 1e5; if (!form.scrollTop) say("filters",["nothing scrolls"]); if (fixed().some((y,i) => Math.abs(y-first[i]) > 1)) say("filters",[first+" > "+fixed()]); form.scrollTop = 0;
  }
  // A finger that lands 21 px from the middle still finds its target. A link inside a sentence is as high as its line.
  for (const el of controls) {
    if (el.matches("a") && getComputedStyle(el).display === "inline" && [...el.parentElement.childNodes].some(n => n !== el && n.textContent.trim() && (n.nodeType === 3 || getComputedStyle(n).display.startsWith("inline")))) continue;
    el.scrollIntoView({block:"center",inline:"center",behavior:"instant"}); const r = box(el), x = (r.left+r.right)/2, y = (r.top+r.bottom)/2; if (x < 0 || x > width || y < 0 || y > height) continue; pressed++;
    const lost = [[-21,0],[21,0],[0,-21],[0,21]].filter(([dx,dy]) => x+dx >= 0 && x+dx < width && y+dy >= 0 && y+dy < height && !hit(el,x+dx,y+dy)); if (lost.length) say("touch",[label(el)+" "+lost.join(" ")]);
  }
  // An empty page breaks no rule, so the counts go along.
  return {faults,read,buttons:buttons.length,pressed};
}

const site = await openSite();
try {
  if (capture) await mkdir(capture,{recursive:true});
  const jobs = Object.entries(pages).flatMap(([name,rest]) => [[1440,"light"],[1440,"dark"],[390,"light"]].map(([width,theme]) => ({name,rest,width,theme})));
  const shots = await parallel(jobs,8,async ({name,rest:[role,path,count,open],width,theme}) => {
    const ctx = await site.context(role,{theme,hasTouch:width === 390,viewport:{width,height:844},reducedMotion:"reduce"},(request,url) => request.method() === "POST" && url.pathname === "/api/v1/authenticator/setup" ? setup : undefined);
    const page = await ctx.newPage(), at = name+" "+width+" "+theme;
    await page.goto(address(path)); await settled(page); await open?.(page);
    const names = await page.evaluate(boxes), rows = [];
    assert.equal(names.length,count,at+" fields: "+names);
    for (const [index,field] of names.entries()) {
      const node = page.locator(`[data-field="${index}"]`), tag = at+" "+field;
      await node.scrollIntoViewIfNeeded(); await page.mouse.move(1,1); await page.evaluate(() => document.activeElement?.blur());
      const rest = await page.evaluate(look,index);
      assert.equal(rest.rings.length,0,tag+" rests without a ring");
      assert.ok(rest.height >= 48,tag+" height "+rest.height);
      assert.ok(contrast(rest.edge,rest.frame.paper) >= 3,tag+" edge");
      if (rest.hint) assert.ok(contrast(rest.hint,rest.frame.paper) >= 4.5 && rest.hint !== rest.frame.ink,tag+" hint");
      await node.hover(); await frames(page);
      const hover = await page.evaluate(look,index);
      assert.equal(hover.edge !== rest.edge,width !== 390,tag+" colors its frame under a pointer, never under a finger");
      assert.deepEqual(hover.frame,rest.frame,tag+" keeps its frame under a pointer");
      assert.deepEqual(hover.place,rest.place,tag+" stays in place under a pointer");
      // A press on a select opens the native list, so the keyboard focus stands for it.
      if (await node.evaluate(el => el.localName === "select")) await node.focus(); else await node.click();
      const pressed = await page.evaluate(look,index);
      assert.equal(pressed.rings.length,1,tag+" shows one ring: "+pressed.rings);
      assert.match(pressed.rings[0],/^2px -1px /,tag+" ring lies on the frame");
      assert.deepEqual([pressed.place,pressed.frame],[rest.place,rest.frame],tag+" stays in place when pressed");
      rows.push([tag,JSON.stringify(rest.frame),field]);
    }
    if (capture) await page.screenshot({path:join(capture,at.replaceAll(" ","-")+".png")});
    // The control: a field with its own corner must break the comparison.
    if (at === "login 1440 light") {
      await page.locator("input[name=password]").evaluate(el => { el.style.borderRadius = "3px"; });
      assert.notEqual(JSON.stringify((await page.evaluate(look,1)).frame),rows[1][1]);
    }
    await ctx.close();
    return {theme,rows};
  });
  for (const theme of ["light","dark"]) {
    const rows = shots.filter(shot => shot.theme === theme).flatMap(shot => shot.rows), kinds = Map.groupBy(rows,row => row[1]);
    assert.equal(kinds.size,1,theme+" frames:\n"+[...kinds].map(([key,list]) => key+" "+list.map(row => row[0]).join(", ")).join("\n"));
    console.log(theme,"fields",rows.length,[...kinds.keys()][0]);
  }

  // At rest a button shows its film and nothing moves. Under a pointer fine stars and a frequency line appear, the film keeps its color, and reduced motion holds everything still.
  const buttons = [["guest","/tr/login","form button:has-text('Devam et')"],["guest","/tr","a:has-text('Hesap oluştur')"],["guest","/tr","form[role=search] button"],["free","/tr/products/one","button:has-text('Karşılaştır')"],
    ["free","/tr/products/one","button:has-text('Yorum gönder')"],["free","/tr/products/one?sourceCurrency=USD","button:has-text('Teklifleri getir')"],["premium","/tr/watches#currency=TRY&market=TR&shipTo=TR&id=one","button:has-text('Takibi kaydet')"],["premium","/tr/collection","a:has-text('Katalogdan ekle')"]];
  const films = await parallel(buttons.flatMap(button => [["no-preference","light"],["no-preference","dark"],["reduce","light"],["reduce","dark"]].map(kind => [...button,...kind])),6,async ([role,path,find,reducedMotion,theme]) => {
    const ctx = await site.context(role,{theme,hasTouch:false,viewport:{width:1440,height:844},reducedMotion}), page = await ctx.newPage(), tag = [path,find,reducedMotion,theme].join(" ");
    await page.goto(address(path)); await settled(page);
    const button = page.locator("main").locator(find).last();
    await button.waitFor(); await button.scrollIntoViewIfNeeded(); await page.mouse.move(1,1); await frames(page);
    const sky = () => button.evaluate(el => ({layers:["::before","::after"].map(part => +getComputedStyle(el,part).opacity),film:getComputedStyle(el).backgroundImage,
      moving:el.getAnimations({subtree:true}).filter(one => one.animationName && one.playState === "running").length}));
    const rest = await sky();
    assert.deepEqual([rest.layers,rest.moving],[[0,0],0],tag+" rests");
    // The rim sets the button off from whatever lies behind it.
    const [rim,behind] = await button.evaluate(el => { let node = el.parentElement; while (/, 0\)$|transparent/.test(getComputedStyle(node).backgroundColor)) node = node.parentElement; return [getComputedStyle(el).backgroundImage.split("conic-gradient(")[1].match(/rgba?\([^)]*\)/g),getComputedStyle(node).backgroundColor]; });
    assert.ok(rim.length > 3 && rim.every(stop => contrast(stop,behind) >= 3),tag+" rim on "+behind+": "+rim.map(stop => contrast(stop,behind).toFixed(1)));
    await button.hover();
    // The sky fades in. A busy machine draws its first frame late, so the test waits for the fade and not for a time.
    await button.evaluate(el => new Promise(done => { const from = performance.now(), look = () => ["::before","::after"].every(part => +getComputedStyle(el,part).opacity > .99) || performance.now()-from > 3000 ? done() : requestAnimationFrame(look); look(); }));
    const over = await sky();
    assert.ok(over.layers.every(opacity => opacity > .8),tag+" shows the stars and the frequency line: "+over.layers);
    assert.equal(over.moving,reducedMotion === "reduce" ? 0 : 3,tag+" motion");
    // Read every painted pixel without the words against the color of the words. A bright star is a point, so at night the stars may pass behind a few.
    await page.addStyleTag({content:"[data-bare],[data-bare] *{color:transparent!important;transition:none!important}[data-bare=stars]::after,[data-bare=bars]::before{visibility:hidden}"});
    const words = parse(await button.evaluate(el => getComputedStyle(el).color));
    const read = async bare => {
      await button.evaluate((el,value) => { el.dataset.bare = value; },bare); await frames(page);
      const box = await button.boundingBox(), png = await page.screenshot({clip:{x:box.x+3,y:box.y+3,width:box.width-6,height:box.height-6}});
      return {png,...await page.evaluate(async ([bytes,words]) => {
        const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(bytes),c => c.charCodeAt(0))],{type:"image/png"})), canvas = new OffscreenCanvas(bitmap.width,bitmap.height), pen = canvas.getContext("2d");
        pen.drawImage(bitmap,0,0);
        const one = v => (v /= 255) <= .04045 ? v/12.92 : ((v+.055)/1.055)**2.4, light = (r,g,b) => .2126*one(r)+.7152*one(g)+.0722*one(b)+.05, ink = light(...words);
        const {data} = pen.getImageData(0,0,bitmap.width,bitmap.height);
        let least = 21, low = 0; const mean = [0,0,0];
        for (let i = 0; i < data.length; i += 4) { mean.forEach((_,at) => { mean[at] += data[i+at]*4/data.length; }); const paper = light(data[i],data[i+1],data[i+2]); const ratio = Math.max(ink,paper)/Math.min(ink,paper); least = Math.min(least,ratio); if (ratio < 4.5) low++; }
        return {least,mean,share:low*4/data.length};
      },[png.toString("base64"),words])};
    };
    let least = 21, share = 0, png, mean;
    for (let moment = 0; moment < (reducedMotion === "reduce" ? 1 : 5); moment++) {
      least = Math.min(least,(await read("stars")).least);
      const seen = await read("sky"); share = Math.max(share,seen.share); ({png,mean} = seen);
      if (reducedMotion === "reduce") for (const layer of ["stars","bars"]) assert.ok(!png.equals((await read(layer)).png),tag+" paints "+layer);
      else if (moment < 4) await page.waitForTimeout(1300);
    }
    await page.mouse.move(1,1); await page.waitForTimeout(600);
    const still = await read("sky"), shift = Math.max(...still.mean.map((value,at) => Math.abs(value-mean[at])));
    least = Math.min(least,still.least);
    assert.ok(shift > 0 && shift < 10,tag+" keeps the color of its film: "+shift.toFixed(1));
    assert.ok(least >= 4.5,tag+" words on the film: "+least.toFixed(2));
    assert.ok(share <= (theme === "dark" ? .06 : 0),tag+" stars behind the words: "+(share*100).toFixed(1)+"%");
    // The keyboard opens the same sky, and its ring keeps clear of the button.
    const corner = await button.evaluate(el => getComputedStyle(el).borderRadius);
    await page.keyboard.press("Tab"); await button.focus(); await page.waitForTimeout(600);
    assert.deepEqual(await button.evaluate(ring),[true,"solid",true,true,corner],tag+" ring");
    assert.ok((await sky()).layers.every(opacity => opacity > .8),tag+" opens the sky for the keyboard");
    if (capture) await writeFile(join(capture,"button-"+buttons.findIndex(row => row[1] === path && row[2] === find)+"-"+reducedMotion+"-"+theme+".png"),png);
    await ctx.close();
    return {theme,film:rest.film,least,shift,share};
  });
  assert.deepEqual(["light","dark"].map(theme => new Set(films.filter(row => row.theme === theme).map(row => row.film)).size),[1,1],"one film for each theme");
  assert.match(films[0].film,/conic-gradient/);
  console.log("buttons",films.length,"least contrast",Math.min(...films.map(row => row.least)).toFixed(2),"color shift",Math.max(...films.map(row => row.shift)).toFixed(1),"star share",(Math.max(...films.map(row => row.share))*100).toFixed(1)+"%");
  // Every visible button of the site has one paint for its kind in each theme: the film of the one that acts, the flat tone of a pressed one, the danger rim of a final one, strong or soft, and the plain face of the rest. The cover of a photo and the large name on the home page are the only ones without the look.
  const census = await parallel([["light",1440],["dark",1440],["light",390]].flatMap(([theme,width]) => Object.entries(rooms).map(([name,room]) => ({name,room,theme,width}))),6,async ({name,room:[role,path,open],theme,width}) => {
    const ctx = await site.context(role,{theme,viewport:{width,height:1000},reducedMotion:"reduce"},(request,url) => request.method() === "GET" ? rich(url) : undefined), page = await ctx.newPage(), at = name+" "+theme+" "+width;
    await page.goto(address(path)); await settled(page); await open?.(page); assert.deepEqual(await page.evaluate(browns),[],at+" has a brown paint"); await page.keyboard.press("Tab");
    const seen = await page.evaluate(() => {
      const paint = el => { const css = getComputedStyle(el); return {back:css.backgroundImage,edge:css.borderTopWidth,ink:css.color,corner:css.borderRadius,glow:css.boxShadow !== "none",stars:getComputedStyle(el,"::before").opacity,dust:getComputedStyle(el,"::after").backgroundImage}; };
      const shown = el => !el.closest("[inert]") && el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true});
      return [...(document.querySelector("dialog[open]") ?? document).querySelectorAll("button,[class*=_tune_],label[class*=_pick_]")].filter(shown).map(el => {
        const rest = paint(el), area = el.getBoundingClientRect(), reach = getComputedStyle(el,"::after"), small = reach.pointerEvents === "auto", spare = side => small ? parseFloat(reach[side]) : 0;
        (el.querySelector("input") ?? el).focus({preventScroll:true});
        return {name:(el.getAttribute("aria-label") ?? el.textContent).trim().slice(0,30),bare:el.matches("[title]:not([aria-label]),[class*=_photo_]>button"),disabled:el.disabled,small,final:el.matches("[data-final]"),pressed:el.matches("[aria-pressed=true]:not([class*=_theme_]),:has(:checked)"),rest,lit:paint(el),
          size:[area.width-spare("left")-spare("right"),area.height-spare("top")-spare("bottom")]};
      });
    });
    // The row above the cards ends where the cards end.
    const ends = await page.evaluate(() => { const right = el => el?.getBoundingClientRect().right; return [right([...document.querySelectorAll("[class*=_view_] button")].at(-1)),right(document.querySelector("article")?.closest("[data-list]"))]; });
    if (["catalog","list","story"].includes(name)) assert.ok(ends[0] <= ends[1]+.5,at+" view buttons that pass the edge of the cards: "+ends);
    // Buttons that stand side by side in one card never touch.
    const near = await page.locator("article").evaluateAll(cards => cards.flatMap(card => { const list = [...card.querySelectorAll("button,label[class*=_pick_]")].filter(el => !el.closest("[inert]") && !el.matches("[class*=_photo_]>button") && el.checkVisibility()).map(el => ({row:card.closest("[data-list=true]") ?? el.parentElement,...el.getBoundingClientRect().toJSON()}));
      return list.flatMap((a,i) => list.slice(i+1).filter(b => a.row === b.row && a.top < b.bottom && b.top < a.bottom).map(b => Math.max(a.left,b.left)-Math.min(a.right,b.right))); }));
    assert.ok(near.every(gap => gap >= 4),at+" buttons that touch: "+near.map(gap => gap.toFixed(1)));
    await ctx.close(); return seen.map(button => ({...button,theme,tag:at+" "+button.name}));
  });
  for (const theme of ["light","dark"]) {
    const all = census.flat().filter(button => button.theme === theme), drawn = all.filter(button => !button.bare), live = drawn.filter(button => !button.disabled);
    assert.deepEqual(all.filter(button => button.bare === button.rest.back.includes("conic-gradient")).map(button => button.tag),[],theme+" buttons without the rim");
    const kind = ({rest,pressed,final,small}) => final ? small ? "soft" : "final" : [rest.glow,pressed].join(" ");
    const paints = Object.fromEntries(["true false","false true","false false","final","soft"].map(name => [name,[...new Set(drawn.filter(button => kind(button) === name).map(({rest}) => [rest.edge,rest.back].join(" ")))]]));
    assert.deepEqual(drawn.filter(button => kind(button) === "true true").map(button => button.tag),[],theme+" pressed buttons that look like the one that acts");
    assert.deepEqual(Object.values(paints).map(list => list.length),[1,1,1,1,1],theme+" has one paint for each kind: "+Object.values(paints).flat().map(value => value.slice(0,160)).join("\n"));
    assert.equal(new Set(Object.values(paints).flat()).size,5,theme+" kinds look different");
    // What deletes for good, and nothing else, speaks in the danger color. Its words and its rim stand off from its face, and no star falls on it.
    const finals = drawn.filter(button => button.final), danger = finals[0]?.rest.ink;
    assert.deepEqual([...new Set(finals.map(button => button.name))].sort(),["Hesabı sil","Kalıcı olarak sil","Yorumu sil"],theme+" buttons that delete");
    assert.deepEqual(drawn.filter(button => button.final !== (button.rest.ink === danger)).map(button => button.tag),[],theme+" buttons in the danger color");
    assert.deepEqual(live.filter(button => !button.small && button.final !== (button.rest.dust === "none")).map(button => button.tag),[],theme+" stars on a button that deletes");
    for (const {rest,tag} of finals) { const [paper,...stops] = rest.back.match(/(rgba?|color)\([^)]*\)/g).filter((_,i) => i !== 1); assert.ok(contrast(rest.ink,paper) >= 4.5 && stops.length > 1 && stops.every(stop => contrast(stop,paper) >= 3),tag+" "+[rest.ink,paper,...stops]); }
    // A small button keeps its face under the keyboard and its rim takes the strength of a pressed one.
    const [face,rim] = [0,1].map(part => back => back.split("conic-gradient(")[part]);
    assert.deepEqual(live.filter(({small,rest,lit,final}) => small && (face(lit.back) !== face(rest.back) || rim(lit.back) !== rim(paints[final ? "final" : "false true"][0]))).map(button => button.tag),[],theme+" small buttons that do not light their rim");
    assert.deepEqual(drawn.filter(button => button.small !== (button.rest.corner === "22px")).map(button => button.tag+" "+button.rest.corner),[],theme+" small buttons are round");
    assert.deepEqual(live.filter(button => !button.small && button.rest.stars+button.lit.stars !== "01").map(button => button.tag),[],theme+" buttons that do not open their stars");
    assert.deepEqual(live.filter(button => Math.min(...button.size) < 43.5).map(button => button.tag+" "+button.size.map(Math.round)),[],theme+" small targets");
    assert.ok(live.length >= 80 && live.some(button => button.small && button.pressed),theme+" buttons: "+live.length);
    console.log(theme,"every button",all.length,"small",live.filter(button => button.small).length,"filled",live.filter(button => button.rest.glow).length);
  }
  // Under a pointer a final button takes one soft flat tone, and its words stay readable on it.
  for (const theme of ["light","dark"]) {
    const ctx = await site.context("premium",{theme,hasTouch:false,viewport:{width:1440,height:844},reducedMotion:"reduce"}), page = await ctx.newPage(); await page.goto(address("/tr/security")); await settled(page);
    const erase = page.getByRole("button",{name:"Hesabı sil"}); await erase.scrollIntoViewIfNeeded(); await page.addStyleTag({content:"[data-final]{-webkit-text-fill-color:#0000;text-shadow:none!important}"});
    const face = async () => { await page.waitForTimeout(600); const r = await erase.boundingBox(), list = (await pixels(page,{x:r.x+6,y:r.y+6,width:r.width-12,height:r.height-12})).flat(); return {tone:"rgb("+list[0].join(", ")+")",spread:spread(list)}; };
    const rest = await face(); await erase.hover(); const over = await face(), ink = await erase.evaluate(el => getComputedStyle(el).color);
    assert.ok(rest.spread <= 2 && over.spread <= 2 && rest.tone !== over.tone,theme+" face of a final button: "+JSON.stringify([rest,over])); assert.ok(contrast(ink,over.tone) >= 4.5,theme+" words of a final button "+ink+" on "+over.tone);
    // It stands clear of the list above it, and the last question stands out from the text around it.
    assert.ok(await erase.evaluate(el => el.getBoundingClientRect().top-el.previousElementSibling.getBoundingClientRect().bottom) >= 16,theme+" room above a final button");
    await erase.click(); const [words,edge,title,paper,plain] = await page.getByRole("alert").evaluate(el => { const css = getComputedStyle(el), soft = document.createElement("i"); soft.style.background = "var(--soft)"; el.append(soft); const told = [css.color,css.borderInlineStartWidth === css.borderInlineEndWidth,getComputedStyle(el.closest("main").querySelector("h2")).color,css.backgroundColor,getComputedStyle(soft).backgroundColor]; soft.remove(); return told; });
    assert.deepEqual([words,edge],[title,true],theme+" last question before a deletion"); assert.ok(paper !== plain && paper !== "rgba(0, 0, 0, 0)",theme+" the tone of a last question "+[paper,plain]); assert.deepEqual(await page.evaluate(browns),[],theme+" brown beside a last question");
    // The control: the tone that a refusal had before must show up.
    if (theme === "dark") { const old = await page.addStyleTag({content:"[role=alert]{background:#32292b!important}"}); assert.equal((await page.evaluate(browns)).length,1,"the control for brown"); await old.evaluate(node => node.remove()); }
    // A shadow over Apply says that the choices go on below it.
    const [role,path,open] = rooms.filters, hand = await site.context(role,{theme,hasTouch:true,isMobile:true,viewport:{width:320,height:568},reducedMotion:"reduce"}), small = await hand.newPage(); await small.goto(address(path)); await settled(small); await open(small); await frames(small);
    const apply = await small.getByRole("button",{name:"Uygula"}).boundingBox(), column = (await pixels(small,{x:apply.x+apply.width-18,y:apply.y-12,width:1,height:12})).flat(), tones = [column[2][0],column[8][0]];
    assert.ok(Math.abs(tones[0]-tones[1]) >= 16,theme+" shadow above Apply "+tones); await hand.close();
    await ctx.close();
  }
  // A chosen item is close to the color of the ring, so the ring stands clear of it and leaves its corner alone.
  const chosen = await parallel(["light","dark"].flatMap(theme => [["guest","/tr/login"],["guest","/tr/catalog"],["premium","/tr/watches"],["premium","/tr/collection"]].map(row => [...row,theme])),4,async ([role,path,theme]) => {
    const ctx = await site.context(role,{theme,hasTouch:false,viewport:{width:1440,height:844},reducedMotion:"reduce"}), page = await ctx.newPage();
    await page.goto(address(path)); await settled(page);
    if (path.endsWith("login")) await page.locator("[name=remember][type=checkbox]").check();
    const items = await page.locator("main").locator("button[aria-pressed=true],a[href][aria-current],input:checked").filter({visible:true}).all();
    for (const item of items) {
      const corner = await item.evaluate(el => { el.blur(); return getComputedStyle(el).borderRadius; }), name = await item.evaluate(el => (el.getAttribute("aria-label") ?? el.name ?? el.textContent).slice(0,30));
      await page.keyboard.press("Tab"); await item.focus();
      const seen = await item.evaluate(ring);
      assert.deepEqual(seen,[true,"solid",true,true,corner === "0px" ? "3px" : corner],[path,theme,name].join(" ")+" ring of a chosen item");
    }
    await ctx.close(); return items.length;
  });
  assert.ok(chosen.reduce((sum,n) => sum+n,0) >= 8,"chosen items: "+chosen);
  console.log("chosen items",chosen.join(" "));
  // A phone gets its own sizes, gaps and places from the same rules.
  const act = {home:"Kataloğu aç",catalog:"Karşılaştır",filters:"Uygula",look:"Ürünü incele",login:"Devam et",product:"Karşılaştır",register:"Devam et",watches:"Takibi kaydet"}, finger = {hasTouch:true,isMobile:true,reducedMotion:"reduce"};
  const screens = await parallel(Object.entries({...rooms,register:pages.register.toSpliced(2,1)}).filter(([name]) => name !== "missing").flatMap(([name,room]) => [[320,568],[390,844]].map(view => ({name,room,view}))),6,async ({name,room:[role,path,open],view}) => {
    // The registration form is the longest one. Without the way through Google its button stands on the first screen of a 390 x 844 phone.
    const plain = name === "register" && view[0] === 390;
    const ctx = await site.context(role,{theme:"light",...finger,viewport:{width:view[0],height:view[1]}},(request,url) => request.method() !== "GET" ? undefined :
      plain && url.pathname === "/auth/session" ? {headers,json:{csrfToken:"synthetic",google:false,challengeSiteKey:"test"}} : rich(url)), page = await ctx.newPage(), at = name+" "+view[0];
    // Every room is measured the way a visitor sees it, without the strip that names sample data.
    await page.goto(address(path)); await settled(page); await page.addStyleTag({content:"[class*=_notice_],main [role=note]{display:none!important}"}); await open?.(page); if (!["filters","look"].includes(name)) await page.evaluate(() => scrollTo(0,0)); await frames(page);
    // The two longest forms need a taller phone than 320 x 568.
    const main = view[0] === 320 && ["register","watches"].includes(name) ? undefined : act[name], {faults,read,buttons,pressed} = await page.evaluate(phone,{name,main,view});
    assert.ok(read >= 12 && buttons >= 2 && pressed >= 8,at+" was read: "+[read,buttons,pressed]);
    // The control: a smaller button with smaller words must show up.
    if (at === "account 390") { await page.addStyleTag({content:"main button{min-height:40px!important;font-size:11px!important}"}); assert.deepEqual([...new Set((await page.evaluate(phone,{name,view})).faults.map(row => row.split(":")[0]))],["height","small type","touch"],"the control on "+at); }
    // The button that sends a form is as wide as its fields and close enough to the last one to show above the keyboard.
    const send = await page.evaluate(() => { const form = [...document.querySelectorAll("[data-open] form,main form")].find(el => el.checkVisibility() && el.querySelector("textarea,input[name=password],input[name=maximum]")); if (!form) return null;
      const field = [...form.querySelectorAll("textarea,input:not([type=hidden],[type=checkbox])")].at(-1).getBoundingClientRect(), button = [...form.querySelectorAll("button:not([type=button],[aria-label])")].at(-1).getBoundingClientRect(); return [Math.round(field.width-button.width),Math.round(button.bottom-field.top)]; });
    if (["login","register","watches","product","story"].includes(name)) assert.ok(send && Math.abs(send[0]) <= 1 && send[1] <= 220,at+" send button "+send);
    // A finger leaves no color behind on what it touched.
    if (["catalog","security"].includes(name)) { const link = name === "catalog" ? page.locator("[class*=_group_] a").first() : page.getByRole("button",{name:"Hesabı sil"}), tone = () => link.evaluate(el => getComputedStyle(el).color+getComputedStyle(el).backgroundImage), rest = await tone(); await link.hover(); assert.equal(await tone(),rest,at+" keeps the color of what was touched"); }
    // Whatever scrolls past, the strip above Apply shows one color from side to side.
    if (name === "filters") { const apply = await page.getByRole("button",{name:"Uygula"}).boundingBox(); for (const top of [0,60,120,180,240]) {
      await page.locator("dialog[open] form").evaluate((form,top) => { form.scrollTop = top; },top); await frames(page);
      const most = Math.max(...(await pixels(page,{x:apply.x+24,y:apply.y-6,width:apply.width-48,height:4})).map(spread));
      assert.ok(most <= 6,at+" strip above Apply "+top+" "+most); } }
    await ctx.close(); return faults.map(row => at+" "+row);
  });
  assert.equal(screens.length,34); assert.deepEqual(screens.flat(),[],"phone screens "+screens.flat().slice(0,5).join(", "));
  // The English words of the longest menu have other lengths.
  const english = await site.context("premium",{...finger,viewport:{width:320,height:568}}), plan = await english.newPage(); await plan.goto(address("/en/notifications")); await settled(plan);
  assert.deepEqual((await plan.evaluate(phone,{name:"notifications",view:[320,568]})).faults.filter(row => row.startsWith("menu")),[],"the English menu"); assert.equal(await plan.locator("[class*=_side_] a").count(),5); await english.close();
  // A list that does not fit ends in the middle of a row, so it never looks complete. One that fits leaves no spare room. The keyboard brings every hidden row into sight.
  const brands = Array.from({length:24},(_,i) => (i%3 ? "Brand " : "A longer brand ")+(i+1)), widths = [320,390,768,1440], languages = ["tr","en"];
  const lists = await parallel(languages.flatMap(lang => widths.map(width => [lang,width])),4,async ([lang,width]) => {
    const ctx = await site.context("free",{...finger,isMobile:width < 600,viewport:{width,height:width < 600 ? 568 : 900}},(request,url) => { if (url.pathname !== "/api/v1/filters") return; const reply = productReply(url); reply.json.data = {brands,forms:["over-ear"]}; return reply; }), page = await ctx.newPage(), hidden = [];
    await page.goto(address("/"+lang+"/catalog")); await settled(page); await page.getByRole("button",{name:lang === "tr" ? "Filtreler" : "Filters"}).click(); await page.getByLabel(brands.at(-1),{exact:true}).waitFor({state:"attached"});
    const ends = await page.locator("dialog fieldset>div").evaluateAll(list => list.map(box => { const end = box.getBoundingClientRect().bottom, rows = [...box.children].map(el => el.getBoundingClientRect());
      return box.scrollHeight > box.clientHeight ? rows.some(row => row.top < end-12 && row.bottom > end+12) ? "cut" : "looks complete" : Math.abs(end-Math.max(...rows.map(row => row.bottom))) <= 4 ? "whole" : "spare room"; }));
    await page.getByLabel(brands[0],{exact:true}).focus();
    for (const brand of brands) {
      const [value,seen] = await page.evaluate(() => { const el = document.activeElement, row = el.closest("label").getBoundingClientRect(), box = el.closest("fieldset").querySelector("div").getBoundingClientRect(); return [el.value,row.top >= box.top-1 && row.bottom <= box.bottom+1]; });
      if (value !== brand.toLowerCase() || !seen) hidden.push(value); await page.keyboard.press("Tab"); }
    await ctx.close(); return [lang,width,...ends,...hidden].join(" ");
  });
  assert.deepEqual(lists,languages.flatMap(lang => widths.map(width => lang+" "+width+" cut whole whole whole")),"lists of the filters");
  // The button of a video review opens a player, so it is a whole button and not a small one inside a line. It and the facts above it stand apart. The line that is only heard takes no room.
  const clip = {variantId:"one",revision:"r1",market:"TR",videoId:"abcdefghijk",channel:"Review desk",lang:"tr",publishedAt:"2026-12-01T12:00:00Z",checkedAt:"2026-12-20T11:00:00Z",expiresAt:"2026-12-22T12:00:00Z",method:"listening",disclosure:"sample"};
  const film = await site.context("free",{...finger,viewport:{width:320,height:568}},(request,url) => { if (url.pathname !== "/api/v1/products/one") return; const reply = productReply(url,{id:"one",brand:"Studio",model:"Reference 01",form:"over-ear"}); reply.json.data.reviewVideo = clip; return reply; }), review = await film.newPage();
  await review.goto(address("/tr/products/one")); await settled(review);
  const shape = place => place.evaluate(el => { const css = getComputedStyle(el), words = document.createRange(); words.selectNodeContents(el); return [css.borderRadius,Math.round(words.getBoundingClientRect().left-el.getBoundingClientRect().left) >= 12]; });
  assert.deepEqual(await shape(review.getByRole("button",{name:"Videoyu aç"})),[await review.evaluate(() => getComputedStyle(document.querySelector("[class*=_site_]")).getPropertyValue("--corner").trim()),true],"the video button");
  const facts = await review.getByRole("region",{name:"Video incelemesi"}).evaluate(el => { const seen = [...el.children].filter(part => getComputedStyle(part).position !== "absolute"); return seen.slice(1).map((part,i) => Math.round(part.getBoundingClientRect().top-seen[i].getBoundingClientRect().bottom)); }); assert.ok(facts.length === 4 && facts.every(gap => gap >= 8),"the parts of a video review "+facts); await film.close();
  // Small parts of eight screens. Each one hid a choice, a word or an edge, or stood too close to its neighbour.
  const parts = await parallel(["light","dark"].flatMap(theme => [320,360,390,1440].map(width => [theme,width])),4,async ([theme,width]) => {
    const hand = width < 600, ctx = await site.context("premium",{theme,...finger,isMobile:hand,viewport:{width,height:844}},(request,url) => request.method() === "GET" ? rich(url) : url.pathname === "/api/v1/authenticator/setup" ? setup : url.pathname.startsWith("/api/v1/collection") ? {status:503,headers,json:{}} : undefined), page = await ctx.newPage(), faults = [];
    const open = async path => { await page.goto(address(path)); await settled(page); }, button = name => page.getByRole("button",{name,exact:true}), say = (part,ok,seen) => ok || faults.push(part+" "+JSON.stringify(seen));
    const gap = async (a,b) => { const [left,right] = await Promise.all([a,b].map(place => place.boundingBox())); return Math.abs(left.y-right.y) < left.height ? right.x-left.x-left.width : right.y-left.y-left.height; };
    await open("/tr/catalog");
    const edge = await page.locator("[class*=_banner_]").evaluate(el => Math.round(el.getBoundingClientRect().bottom)), line = (await pixels(page,{x:0,y:edge-3,width:Math.round(width*.28),height:6})).flat(2);
    if (theme === "dark") say("the edge of the banner",Math.max(...line) < 70,Math.max(...line));
    const tabs = await page.locator("[class*=_bar_] [class*=_group_]").evaluateAll(list => list.flatMap(row => [...row.children].map(el => { const {left,right} = el.getBoundingClientRect(); return [el.innerText,left >= 0 && right <= innerWidth && row.scrollWidth <= row.clientWidth]; })));
    say("a tab out of sight",tabs.length === 4 && tabs.every(row => row[1]),tabs);
    await button("Filtreler").click(); const stock = page.getByLabel("Yalnız stoktakiler",{exact:true}); await stock.waitFor(); await frames(page);
    say("the stock choice out of sight",await stock.evaluate(el => { const {left,top,height} = el.getBoundingClientRect(); return top >= 0 && document.elementFromPoint(left+8,top+height/2) === el; }),"covered");
    await page.keyboard.press("Escape"); for (const index of [0,1]) await page.locator("article input[type=checkbox]").nth(index).check(); if (hand) await page.locator("[class*=_count_]").click();
    const lead = button("Referans yap Studio Monitor 02"); await lead.waitFor(); say("the words of the reference",await lead.innerText() === "Referans yap",await lead.innerText());
    await open("/tr/collection"); const add = page.getByRole("link",{name:"Katalogdan ekle",exact:true}); await add.waitFor();
    const way = await add.evaluate(el => { const css = getComputedStyle(el); return [getComputedStyle(el,"::before").content.includes("+"),parseFloat(css.borderBottomWidth) > 0,Math.round(el.offsetWidth-el.nextElementSibling.offsetWidth),el.offsetHeight >= 44]; });
    say("the way to the catalog",String(way) === "true,true,0,true",way);
    await open("/tr/security"); await button("Doğrulayıcı kur").click(); await page.locator("[data-enrollment]").waitFor(); const near = await gap(page.locator("[data-enrollment]"),button("Anahtarı kopyala")); say("the key and its button",near >= 8,near);
    await button("Hesabı sil").click(); await button("Kalıcı olarak sil").waitFor(); const last = await gap(button("Kalıcı olarak sil"),button("Vazgeç")); say("the final button and its way out",last >= 15.5,last);
    await open("/tr/assistant"); const shut = await page.locator("[class*=_suggestions_] button").evaluateAll(list => list.map(el => { const css = getComputedStyle(el); return [css.color,css.backgroundColor,Number(css.opacity)]; }));
    say("a shut choice",shut.length > 1 && shut.every(([ink,paper,opacity]) => opacity === 1 && contrast(ink,paper) >= 4.5),shut);
    await open("/tr/products/one"); await page.locator("[class*=_controls_] button[class*=_save_]").click(); const alert = page.getByRole("alert").filter({hasText:"Koleksiyon"}); await alert.waitFor();
    const words = [await gap(page.locator("[class*=_controls_]").first(),alert),await alert.evaluate(el => { const css = getComputedStyle(el); return css.borderInlineStartWidth === css.borderInlineEndWidth && parseFloat(css.borderRadius) >= 8 && parseFloat(css.paddingInlineStart) >= 12; })]; say("a refused bookmark",words[0] >= 8 && words[1],words);
    const apart = await alert.evaluate(el => { const text = document.createRange(), button = el.querySelector("button").getBoundingClientRect(); text.selectNode(el.firstChild); const box = text.getBoundingClientRect(); return button.top >= box.bottom ? button.top-box.bottom : button.left-box.right; }); say("a refusal and its button",apart >= 8,apart);
    const panels = page.locator("details:has(>summary>h2)"); await panels.last().waitFor(); const between = await panels.evaluateAll(all => all.map((el,i) => el.getBoundingClientRect().top-(all[i-1] ?? el.closest("article").querySelector("dl")).getBoundingClientRect().bottom));
    say("the panels under the measures and under each other",between[0] >= 8 && between.slice(1).every(space => Math.abs(space) <= .5),between);
    await page.evaluate(() => sessionStorage.setItem("catalog.compare",JSON.stringify(["two","three","four","five","six"]))); await page.reload(); await settled(page); const full = page.locator("[class*=_controls_] button:disabled"); await full.waitFor();
    const faded = await full.evaluate(el => { const css = getComputedStyle(el), paper = getComputedStyle(el.closest("article")).backgroundColor, read = color => color.match(/[\d.]+/g).slice(0,3).map(Number); return ["rgb("+read(css.color).map((part,i) => Math.round(part*css.opacity+read(paper)[i]*(1-css.opacity)))+")",paper]; }); say("a shut comparison",contrast(...faded) >= 4.5,faded);
    const list = await gap(page.locator("[class*=_controls_]").first(),page.locator("[class*=_specifications_] dl").first()); say("the measures under the buttons",list >= 14,list);
    // The cards of the Premium page start their words on one line when they stand side by side.
    await open("/tr/premium"); const tops = await page.locator("[class*=_plans_] article>:first-child").evaluateAll(list => list.map(el => el.getBoundingClientRect().top)); say("the words of the plan cards",tops.length === 2 && (hand || tops[0] === tops[1]),tops);
    const lines = await page.locator("[class*=_plans_] article").evaluateAll(list => list.map(el => { const css = getComputedStyle(el); return css.borderTopWidth+" "+/, 0\)$/.test(css.borderTopColor); })); say("the line over the Premium card",lines.join() === "2px true,2px false",lines);
    await ctx.close(); return faults.map(fault => theme+" "+width+" "+fault);
  });
  assert.deepEqual(parts.flat(),[],"small parts");
  // The number beside the heading of a collection keeps its own spacing. The tight one of the heading would push its two digits into each other.
  const digits = await parallel([["light",1440],["dark",390]],2,async ([theme,width]) => {
    const ctx = await site.context("premium",{theme,viewport:{width,height:844},deviceScaleFactor:4},(request,url) => url.pathname === "/api/v1/collection" ? {headers,json:Array.from({length:12},(_,i) => ({variantId:"saved-"+i,available:false}))} : undefined), page = await ctx.newPage();
    await page.goto(address("/tr/collection")); await settled(page); const mark = page.locator("h1 > span"); await mark.waitFor(); const {x,y,width:wide,height} = await mark.boundingBox(), seen = await pixels(page,{x:x-1,y,width:wide+2,height});
    const inked = seen[0].map((ground,i) => seen.some(row => row[i].reduce((sum,value,part) => sum+Math.abs(value-ground[part]),0) > 120)), signs = inked.filter((ink,i) => ink && !inked[i-1]).length;
    const text = await mark.innerText(); await ctx.close(); return [theme,width,text,signs].join(" ");
  });
  assert.deepEqual(digits,["light 1440 12 2","dark 390 12 2"],"the digits beside a heading");
  // The tray of chosen models covers a part of the page. It stays low, leaves the end of the page in view and never hides the control that holds the keyboard.
  const trays = await parallel(["tr","en"].flatMap(lang => [390,768,1180,1181,1440].flatMap(width => [3,5].map(count => [lang,width,count]))),4,async ([lang,width,count]) => {
    const ctx = await site.context("guest",{viewport:{width,height:844},reducedMotion:"reduce"}), page = await ctx.newPage(), faults = [], say = (part,ok,seen) => ok || faults.push([lang,width,count,part,JSON.stringify(seen)].join(" "));
    await page.goto(address("/"+lang+"/catalog")); await page.evaluate(ids => sessionStorage.setItem("catalog.compare",JSON.stringify(ids)),["one","two","three","four","five"].slice(0,count)); await page.reload(); await settled(page);
    const tray = page.locator("form[action$='/compare']"); await tray.waitFor();
    // Names as long as the longest ones of the catalog.
    await tray.locator("[id^=tray-pick-]").evaluateAll(names => { for (const name of names) name.textContent = "Audio-Technica ATH-M50xBT2"; }); await frames(page);
    const high = await tray.evaluate(el => [el.offsetHeight,el.scrollHeight-el.clientHeight]); say("rows",high[0] <= (width > 1180 ? 116 : 62) && high[1] === 0,high);
    await page.evaluate(() => scrollTo(0,document.documentElement.scrollHeight)); await frames(page);
    const end = await tray.evaluate(el => Math.round(el.getBoundingClientRect().top-Math.max(...[...document.querySelectorAll("footer *")].map(part => part.getBoundingClientRect().bottom)))); say("the end of the page",end >= 5,end);
    await page.evaluate(() => { scrollTo(0,0); document.activeElement.blur(); }); let stops = 0;
    for (; stops < 80; stops++) {
      await page.keyboard.press("Tab"); await frames(page);
      const seen = await tray.evaluate(el => { const node = document.activeElement; if (el.contains(node) || node === document.body) return null; const a = el.getBoundingClientRect(), b = (node.matches("input[type=checkbox]") ? node.parentElement : node).getBoundingClientRect(); return [node.getAttribute("aria-label") || node.innerText || node.name,b.right > a.left && b.left < a.right && b.bottom+5 > a.top && b.top < a.bottom]; });
      if (!seen) break; say("under the tray",!seen[1],seen[0]);
    }
    say("the walk",stops > 25 && stops < 80,stops); await ctx.close(); return faults;
  });
  assert.deepEqual(trays.flat(),[],"the selection tray");
  // Between a phone and a desk every word of the catalog toolbar stays whole, and the fits share one line.
  const bars = await parallel(["tr","en"].flatMap(lang => [761,768,900,961,1023,1024,1180].map(width => [lang,width])),4,async ([lang,width]) => {
    const ctx = await site.context("guest",{viewport:{width,height:844},reducedMotion:"reduce"}), page = await ctx.newPage(); await page.goto(address("/"+lang+"/catalog")); await settled(page);
    const seen = await page.locator("[class*=_bar_]:has([class*=_group_])").evaluate(bar => { const lines = node => { const text = [...node.childNodes].find(child => child.nodeType === Node.TEXT_NODE), words = document.createRange(); words.selectNodeContents(text ?? node); return new Set([...words.getClientRects()].map(box => Math.round(box.top))).size; };
      const parts = [...bar.querySelectorAll("[class*=_filters_],[class*=_sort_]>span,[class*=_result_],[class*=_group_]>*")], tabs = [...bar.querySelectorAll("[class*=_group_]>*")];
      return [parts.length,parts.filter(part => lines(part) > 1 || part.matches("span") && part.scrollWidth > part.clientWidth+1).map(part => part.innerText),new Set(tabs.map(tab => Math.round(tab.getBoundingClientRect().top))).size,bar.scrollWidth <= bar.clientWidth]; });
    await ctx.close(); return [lang,width,...seen];
  });
  assert.deepEqual(bars,bars.map(([lang,width]) => [lang,width,7,[],1,true]),"the toolbar of the catalog");
  // Edge draws its own eye in a password field once something is typed. The field has one eye, so nothing is painted between the words and it.
  const eyes = await site.context("guest",{theme:"light",viewport:{width:1440,height:900},reducedMotion:"reduce"}), door = await eyes.newPage(); await door.goto(address("/tr/login")); await settled(door);
  const secret = door.locator("input[name=password]"); await secret.click(); await secret.pressSequentially("abc"); await frames(door);
  const blank = async () => { const field = await secret.boundingBox(), own = await door.getByRole("button",{name:"Göster: Parola",exact:true}).boundingBox(); return spread((await pixels(door,{x:field.x+field.width/2,y:field.y+8,width:own.x-4-field.x-field.width/2,height:field.height-16})).flat()); };
  assert.ok(await blank() <= 2,"a second eye in the password field "+await blank()); await eyes.close();
  // A paused watch has two buttons. They stand side by side at the end of the row, and a row with one button keeps its place. On a phone the words have a line of their own.
  const rows = [true,false].map((paused,i) => ({...answers.watchlist[0],id:id(i+1),paused})), desks = [320,390,640,768,1024,1440];
  const ends = await parallel(desks,3,async width => {
    const ctx = await site.context("premium",{...finger,isMobile:width < 600,viewport:{width,height:900}},(request,url) => request.method() === "GET" && url.pathname === "/api/v1/watchlist" ? {headers,json:rows} : undefined), page = await ctx.newPage();
    await page.goto(address("/tr/watches")); await settled(page); await page.getByRole("button",{name:"Devam ettir"}).waitFor();
    const seen = await page.locator("main li:has(button)").evaluateAll(list => list.map(row => { const {right:end,width} = row.getBoundingClientRect(), all = [...row.querySelectorAll("button")].map(el => el.getBoundingClientRect()); return [all.length,Math.round(end-all.at(-1).right),...all.slice(1).flatMap((el,i) => [Math.round(el.left-all[i].right),Math.round(el.top-all[i].top)]),all.length > 1 ? row.querySelector("span").offsetWidth >= width-1 ? "under the words" : "beside the words" : ""].join(" ").trim(); }));
    await ctx.close(); return width+": "+seen.join(", ");
  });
  assert.deepEqual(ends,desks.map(width => width+": 2 0 12 0 "+(width < 600 ? "under" : "beside")+" the words, 1 0"),"the buttons of a paused watch");
  // While the answer to a press is late, the rim of the pressed bookmark is an arc that turns. With reduced motion the arc stands still. The answer brings the ordinary rim back.
  for (const [reducedMotion,turns] of [["no-preference",true],["reduce",false]]) {
    let answer; const wait = new Promise(done => { answer = done; }), ctx = await site.context("free",{viewport:{width:1440,height:900},reducedMotion},async (request,url) => { if (url.pathname === "/api/v1/collection/one") { await wait; return {status:204,headers,body:""}; } }), page = await ctx.newPage();
    await page.goto(address("/tr/catalog")); await settled(page); await page.locator("article [class*=_save_]").first().click(); const mark = page.locator("article [class*=_save_]").first(), look = () => mark.evaluate(el => { const css = getComputedStyle(el); return [css.opacity,css.borderWidth,css.backgroundImage]; });
    await page.locator("article [class*=_save_][aria-busy=true]").first().waitFor(); await frames(page); const early = await look(); await page.waitForTimeout(150); const later = await look();
    assert.deepEqual([early[0],early[1],early[2] !== later[2]],["1","2px",turns],"the bookmark while its press waits "+reducedMotion);
    answer(); await page.locator("article [class*=_save_]:not([aria-busy])").first().waitFor(); await frames(page); const calm = await look(); await page.waitForTimeout(150);
    assert.deepEqual([calm[1],calm[2] === (await look())[2],calm[2] === later[2]],["1px",true,false],"the bookmark after the answer "+reducedMotion); await ctx.close();
  }
  // The loading line stands beside the heading of an account page, so an answer that comes late moves nothing above it.
  let answerNow; const late = new Promise(done => { answerNow = done; });
  const slow = await site.context("premium",{...finger,viewport:{width:320,height:568}},async (request,url) => { if (url.pathname.endsWith("/sessions")) await late; }), waiting = await slow.newPage();
  await waiting.goto(address("/tr/security"));
  const first = waiting.getByRole("heading",{name:"Oturumlar",exact:true}), line = waiting.locator("main").getByText("Yükleniyor",{exact:true}).filter({visible:true});
  await first.waitFor(); await line.waitFor(); const early = await first.boundingBox();
  answerNow(); await waiting.getByText("Bu oturum").waitFor(); await line.waitFor({state:"detached"});
  assert.equal((await first.boundingBox()).y,early.y,"the loading line moves nothing"); await slow.close();
  console.log("phone screens",screens.length);
  assert.deepEqual(site.errors,[]); assert.deepEqual(site.rejected,[]);
} finally { await site.close(); }
