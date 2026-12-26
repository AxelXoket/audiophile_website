// Exercise the production route modules without a renderer process or external requests.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequestHandler } from "react-router";
import * as build from "../build/server/index.js";

const origin = "https://example.invalid";
const url = origin + "/en/products/unit?market=DE&shipTo=FR&currency=EUR";
const product = { variant: { id: "unit", brand: "Example", model: "Unit" }, lowestTotal: null };
const envelope = { publicationVersion: 1, rightsVersion: 1, synthetic: true,
  context: { market: "DE", shipTo: "FR", currency: "EUR", lang: "en" },
  asOf: "2026-12-19T10:00:00Z", displayUntil: "2026-12-19T10:01:00Z" };

test("document links include the stylesheet from the route manifest", async () => {
  const nonce = "x".repeat(32);
  const render = createRequestHandler({ ...build, assets: { ...build.assets, routes: { ...build.assets.routes,
    root: { ...build.assets.routes.root, css: ["/assets/probe.css"] } } } }, "production");
  const response = await render(new Request(origin + "/en", { headers: { "X-Document-Nonce": nonce } }));
  assert.equal(response.status, 200);
  const links = (await response.text()).match(/<link [^>]*>/g) ?? [];
  assert.ok(links.some(link => link.includes('rel="stylesheet"') && link.includes('href="/assets/probe.css"')));
});

// The renderer receives a private document hint, never the visitor's country.
for (const [name, path, hint, expected] of [
  ["fallback", "/", null, "en"],
  ["trusted TR", "/", "tr", "tr"],
  ["other country", "/", "en", "en"],
  ["invalid hint", "/", "tr,tr", "en"],
  ["explicit Turkish", "/tr", "en", "tr"],
  ["explicit English", "/en", "tr", "en"],
  ["login", "/tr/login", "en", "tr"],
  ["registration", "/en/register?verify=google", "tr", "en"],
  ["account return", "/account?verify=google", "tr", "en"],
  ["factor return", "/account?factor=required", "tr", "en"]
]) {
  test("First document language: " + name, async () => {
    const render = createRequestHandler(build, "production");
    const headers = new Headers({ "X-Document-Nonce": "a".repeat(32),
      "X-Client-Country": "TR", "Accept-Language": "tr-TR", "CF-IPCountry": "TR" });
    if (hint) headers.set("X-Document-Language", hint);
    const response = await render(new Request(origin + path, { headers }));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("location"), null);
    assert.equal(response.headers.get("set-cookie"), null);
    assert.match(response.headers.get("cache-control"), /\bprivate\b/);
    assert.match(response.headers.get("cache-control"), /\bno-store\b/);
    const html = (await response.text()).split("</main>")[0];
    assert.equal(html.match(/<html\b[^>]*\blang="([^"]+)"/)?.[1], expected);
    assert.equal(html.match(/<h1\b/g)?.length, 1);
    if (!["/", "/en", "/tr"].includes(path)) return;
    const title = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/)?.[1].replace(/<[^>]+>/g, "").trim();
    const tr = expected === "tr";
    assert.equal(title, tr ? "Sesini bul." : "Find your sound.");
    const forms = html.match(/<form\b[^>]*role="search"[^>]*>[\s\S]*?<\/form>/g) ?? [];
    assert.equal(forms.length, 1);
    const [search] = forms;
    assert.ok(search.includes('action="/' + expected + '/catalog"'));
    assert.ok(search.includes(tr ? 'aria-label="Model ara"' : 'aria-label="Search models"'));
    for (const [key, value] of [["market", "TR"], ["shipTo", "TR"], ["currency", "TRY"]]) {
      const fields = search.match(/<input\b[^>]*>/g).filter(x => x.includes('name="' + key + '"'));
      assert.equal(fields.length, 1);
      assert.ok(fields[0].includes('value="' + value + '"'));
    }
    for (const area of ["account", "collection"]) assert.ok(html.includes('href="/' + expected + '/' + area + '#'));
    assert.ok(html.includes(tr ? 'href="/en"' : 'href="/tr"'));
  });
}

async function load(segment, respond) {
  const previous = process.env.BFF_ORIGIN;
  process.env.BFF_ORIGIN = origin;
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async req => {
      const path = new URL(req.url).pathname.split("/").at(-1);
      if (path === segment) return respond();
      return Response.json({ ...envelope, data: path === "unit" ? product : [] });
    };
    return await build.routes.details.module.loader({
      request: new Request(url), params: { lang: "en", id: "unit" }, context: {}
    });
  } finally {
    globalThis.fetch = original;
    if (previous === undefined) delete process.env.BFF_ORIGIN;
    else process.env.BFF_ORIGIN = previous;
  }
}

function interruptedBody(error, status = 200) {
  let first = true;
  return new Response(new ReadableStream({
    pull(controller) {
      if (first) controller.enqueue(new TextEncoder().encode('{"data":'));
      else controller.error(error);
      first = false;
    }
  }), { status, headers: { "Content-Type": "application/json" } });
}

for (const status of [401, 403, 404, 409, 429, 500, 502, 503, 504]) {
  test("preserve status before a broken error body " + status, async () => {
    const result = await load("offers", () => interruptedBody(new TypeError("Fixture"), status));
    if (status >= 500) {
      assert.equal(result.ok, true);
      assert.equal(result.offers, null);
    } else {
      assert.equal(result.init?.status, status === 404 || status === 409 ? status : 503);
      assert.equal(result.data?.ok, false);
      assert.equal(result.data?.rows, undefined);
    }
  });
}

const sections = { offers: "offers", measurements: "measurements" };
for (const [path, status, lang, title, heading] of [
  ["/", 200, "en", "The Audiophile Catalog", null],
  ["/tr/login", 200, "tr", "Giriş yap \u00b7 The Audiophile Catalog", null],
  ["/en/security", 200, "en", "Security \u00b7 The Audiophile Catalog", null],
  ["/account", 200, "en", "Sign in \u00b7 The Audiophile Catalog", null],
  ["/tr/yok", 404, "tr", "Sayfa bulunamadı \u00b7 The Audiophile Catalog", "Sayfa bulunamadı"],
  ["/en/catalog/extra", 404, "en", "Page not found \u00b7 The Audiophile Catalog", "Page not found"],
  ["/none", 404, "en", "Page not found \u00b7 The Audiophile Catalog", "Page not found"],
  ["/de/login", 404, "en", "Page not found \u00b7 The Audiophile Catalog", "Page not found"],
  ["/account/extra", 404, "en", "Page not found \u00b7 The Audiophile Catalog", "Page not found"]
]) test("Tab title and status: " + path, async () => {
  const render = createRequestHandler(build, "production");
  const response = await render(new Request(origin + path, { headers: { "X-Document-Nonce": "a".repeat(32) } }));
  assert.equal(response.status, status);
  assert.match(response.headers.get("cache-control"), /\bno-store\b/);
  const html = await response.text();
  assert.equal(html.match(/<html\b[^>]*\blang="([^"]+)"/)?.[1], lang);
  assert.deepEqual(html.split("</head>")[0].match(/<title>[^<]*<\/title>/g), ["<title>" + title + "</title>"]);
  if (heading) assert.equal(html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/)?.[1], heading);
});

test("the product never requests or returns price history", async () => {
  let calls = 0;
  const result = await load("price-history", () => { calls++; return Response.json({}); });
  assert.equal(result.ok, true);
  assert.deepEqual(result.offers, []);
  assert.equal(calls, 0);
  assert.equal("prices" in result, false);
});
for (const [segment, key] of Object.entries(sections)) {
  for (const [fault, respond] of Object.entries({
    truncated: () => interruptedBody(new TypeError("Fixture")),
    delayed: () => interruptedBody(new DOMException("Fixture", "TimeoutError")),
    unavailable: () => Response.json({}, { status: 503 }),
    timeout: () => { throw new DOMException("Fixture", "TimeoutError"); },
    network: () => { throw new TypeError("Fixture"); }
  })) test("keep other sections during " + segment + " " + fault, async () => {
    const result = await load(segment, respond);
    assert.equal(result.ok, true);
    assert.deepEqual(result.rows, [product]);
    for (const item of Object.values(sections)) assert.deepEqual(result[item], item === key ? null : []);
  });
}

for (const [fault, status, respond] of [
  ["withdrawn", 404, () => Response.json({}, { status: 404 })],
  ["denied", 503, () => Response.json({}, { status: 403 })],
  ["stale rights", 409, () => Response.json({ ...envelope, rightsVersion: 2, data: [] })],
  ["stale publication", 409, () => Response.json({ ...envelope, publicationVersion: 2, data: [] })],
  ["context", 503, () => Response.json({ ...envelope, context: { ...envelope.context, market: "TR" }, data: [] })],
  ["invalid JSON", 503, () => new Response("{bad", { headers: { "Content-Type": "application/json" } })],
  ["malformed", 503, () => Response.json({ ...envelope, data: [null] })]
]) test("hide the product on " + fault, async () => {
  const error = await load("offers", respond);
  assert.equal(error.init.status, status);
  assert.equal(error.data.ok, false);
  assert.equal(error.data.rows, undefined);
});

test("a failed primary read never exposes partial data", async () => {
  const error = await load("unit", () => Response.json({}, { status: 503 }));
  assert.equal(error.init.status, 503);
  assert.equal(error.data.ok, false);
});

test("a stale first document restarts only its cursor", async () => {
  const previous = process.env.BFF_ORIGIN;
  const original = globalThis.fetch;
  try {
    process.env.BFF_ORIGIN = origin;
    globalThis.fetch = async () => Response.json({}, { status: 409 });
    const error = await build.routes.browse.module.loader({
      request: new Request(origin + "/en/catalog?market=DE&shipTo=FR&currency=EUR&q=test&after=old"),
      params: { lang: "en" }, context: {}
    });
    assert.equal(error.init.status, 409);
    assert.equal(error.data.restart, "/en/catalog?market=DE&shipTo=FR&currency=EUR&q=test");
  } finally {
    globalThis.fetch = original;
    if (previous === undefined) delete process.env.BFF_ORIGIN;
    else process.env.BFF_ORIGIN = previous;
  }
});

for (const lang of ["tr","en"]) {
  for (const area of ["login","register","research","assistant","premium"]) {
    test("Serve a localized public shell without credentials for "+lang+"/"+area, async () => {
      const render = createRequestHandler(build, "production");
      const nonce = "a".repeat(32);
      const response = await render(new Request(origin+"/"+lang+"/"+area, {
        headers:{ "X-Document-Nonce":nonce }
      }));
      assert.equal(response.status,200);
      assert.match(response.headers.get("cache-control"), /no-store/);
      const document = await response.text();
      const end = document.indexOf("</main>");
      const head = document.indexOf("</head>");
      assert.ok(head > 0 && document.indexOf("<main>") > head && end > document.indexOf("<main>"));
      const shell = document.slice(0,end);
      const scripts = [...shell.matchAll(/<script\b[^>]*>[^<]*<\/script>/g)];
      assert.equal(scripts.length,1);
      const [startup] = scripts;
      assert.ok(startup.index + startup[0].length <= head);
      assert.ok(startup[0].startsWith('<script nonce="'+nonce+'">'));
      const html = shell.replace(startup[0],"");
      assert.ok(!/<script\b/i.test(html));
      assert.ok(html.includes('<html lang="'+lang+'"'));
      assert.equal(html.match(/<h1\b/g)?.length,1);
      assert.ok(/<canvas aria-hidden="true"/.test(html));
      assert.ok(!/name="password"|name="__RequestVerificationToken"/.test(html));
      if (area === "research" || area === "assistant") {
        assert.ok(html.includes('data-preview="'+area+'"'));
        assert.ok(/<div [^>]*inert=""[^>]*aria-disabled="true"/.test(html));
        assert.ok(/<fieldset disabled=""/.test(html));
        assert.ok(html.includes(lang==="tr" ? "henüz kullanılamıyor" : "not available yet"));
        assert.ok(!/<form\b/.test(html));
      }
    });
  }
}

test("A product or a compared model that left the catalog is not called an outage", async () => {
  const original = globalThis.fetch;
  const previous = process.env.BFF_ORIGIN;
  process.env.BFF_ORIGIN = origin;
  const render = createRequestHandler(build,"production");
  const context = "?market=DE&shipTo=FR&currency=EUR";
  let here = [], down = [];
  const read = async path => {
    const result = await render(new Request(origin+path,{ headers:{"X-Document-Nonce":"B".repeat(32)} }));
    const html = (await result.text()).split("</main>")[0].replaceAll("<!-- -->","");
    const links = Object.fromEntries([...html.matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>([^<]*)<\/a>/g)].map(([,href,text]) => [text,href.replaceAll("&amp;","&")]));
    return { status:result.status, html, links, again:/<button\b[^>]*>Retry<\/button>/.test(html) };
  };
  try {
    // The comparison itself always answers 404. Each model answers for itself.
    globalThis.fetch = async request => {
      const asked = new URL(request.url), id = asked.pathname.split("/products/")[1];
      if (down.includes(id)) return Response.json({}, {status:503});
      return here.includes(id) ? Response.json({ ...envelope, context:{ ...envelope.context, lang:asked.searchParams.get("lang") }, data:{ variant:{ id, brand:"Example", model:id.toUpperCase() }, lowestTotal:null } }) :
        Response.json({}, {status:404});
    };
    for (const [lang,copy] of [["en","This product is not in the catalog."],["tr","Bu ürün katalogda yok."]]) {
      const page = await read("/"+lang+"/products/unit"+context);
      assert.equal(page.status,404);
      assert.ok(page.html.includes(copy));
      assert.ok(!page.html.includes(lang === "tr" ? "Yeniden dene" : "Retry"));
      // The way back keeps the market of the address.
      const back = new URL(page.links[lang === "tr" ? "Kataloğa dön" : "Back to catalog"],origin);
      assert.deepEqual([back.pathname,back.searchParams.get("market"),back.searchParams.get("shipTo"),back.searchParams.get("currency")],["/"+lang+"/catalog","DE","FR","EUR"]);
      // The other language stays one press away, at the same address.
      assert.equal(page.links[lang === "tr" ? "English" : "Türkçe"],"/"+(lang === "tr" ? "en" : "tr")+"/products/unit"+context);
    }
    here = ["a","c"];
    let page = await read("/en/compare"+context+"&id=a&id=b&id=c");
    assert.equal(page.status,404);
    assert.ok(page.html.includes("At least one chosen model has left the catalog."));
    assert.ok(page.html.includes("Still in the catalog: Example A, Example C<"));
    const rest = new URL(page.links["Compare the rest"],origin);
    assert.equal(rest.pathname,"/en/compare");
    assert.deepEqual([rest.searchParams.getAll("id"),rest.searchParams.get("market"),rest.searchParams.get("shipTo"),rest.searchParams.get("currency")],[["a","c"],"DE","FR","EUR"]);
    assert.ok(!page.again && page.links["Back to catalog"]);
    assert.equal(page.links["Türkçe"],"/tr/compare"+context+"&id=a&id=b&id=c");
    page = await read("/tr/compare"+context+"&id=a&id=b&id=c");
    assert.equal(page.links["English"],"/en/compare"+context+"&id=a&id=b&id=c");
    assert.ok(page.html.includes("Katalogda kalanlar: Example A, Example C<"));
    assert.deepEqual(new URL(page.links["Kalanları karşılaştır"],origin).searchParams.getAll("id"),["a","c"]);

    here = ["b"];
    page = await read("/en/compare"+context+"&id=a&id=b");
    assert.equal(page.status,404);
    assert.ok(page.html.includes("Still in the catalog: Example B<"));
    const one = new URL(page.links["Open the remaining model"],origin);
    assert.deepEqual([one.pathname,one.searchParams.get("market")],["/en/products/b","DE"]);
    assert.ok(!page.again && !("Compare the rest" in page.links));
    page = await read("/tr/compare"+context+"&id=a&id=b");
    assert.equal(new URL(page.links["Kalan modeli aç"],origin).pathname,"/tr/products/b");

    here = [];
    page = await read("/tr/compare"+context+"&id=a&id=b");
    assert.equal(page.status,404);
    assert.ok(page.html.includes("Seçtiğin modellerden en az biri artık katalogda yok."));
    assert.ok(!page.html.includes("Katalogda kalanlar") && !("Kalanları karşılaştır" in page.links) && page.links["Kataloğa dön"]);

    // Every model answers, so the comparison was only late. One model that cannot be asked proves nothing either.
    for (const [present,broken] of [[["a","b"],[]],[["a"],["b"]]]) {
      here = present; down = broken;
      page = await read("/en/compare"+context+"&id=a&id=b");
      assert.equal(page.status,503);
      assert.ok(page.html.includes("Comparison unavailable. Try again.") && page.again);
      assert.ok(!page.html.includes("Still in the catalog"));
    }
  } finally {
    globalThis.fetch = original;
    if (previous === undefined) delete process.env.BFF_ORIGIN;
    else process.env.BFF_ORIGIN = previous;
  }
});

test("Separate invalid comparison selection from a service outage", async () => {
  const original = globalThis.fetch;
  const previous = process.env.BFF_ORIGIN;
  process.env.BFF_ORIGIN = origin;
  const render = createRequestHandler(build,"production");
  try {
    globalThis.fetch = async () => Response.json({}, {status:503});
    for (const [ids,status,copy] of [["&id=a",400,"Choose two to five"],["&id=a&id=b",503,"Comparison unavailable"]]) {
      const result = await render(new Request(origin+"/en/compare?market=DE&shipTo=FR&currency=EUR"+ids,
        { headers:{"X-Document-Nonce":"B".repeat(32)} }));
      assert.equal(result.status,status);
      const body = await result.text();
      assert.ok(body.includes(copy));
    }
  } finally {
    globalThis.fetch = original;
    if (previous === undefined) delete process.env.BFF_ORIGIN;
    else process.env.BFF_ORIGIN = previous;
  }
});

test("A catalog that fails, refuses a filter or holds nothing says which and offers the next step", async () => {
  const original = globalThis.fetch;
  const previous = process.env.BFF_ORIGIN;
  process.env.BFF_ORIGIN = origin;
  const render = createRequestHandler(build,"production");
  const market = "market=DE&shipTo=FR&currency=EUR";
  let down = false;
  const read = async path => {
    const result = await render(new Request(origin+path,{ headers:{"X-Document-Nonce":"B".repeat(32)} }));
    const html = (await result.text()).replaceAll("<!-- -->","");
    const said = pattern => [...html.matchAll(pattern)].map(match => match[1]);
    return { status:result.status, alerts:said(/<p role="alert">([^<]*)<\/p>/g), headings:said(/<h2>([^<]*)<\/h2>/g),
      links:Object.fromEntries([...html.matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>([^<]*)<\/a>/g)].map(([,href,name]) => [name,href.replaceAll("&amp;","&")])) };
  };
  const filters = href => [...new URL(href,origin).searchParams.keys()].sort().join();
  try {
    globalThis.fetch = async request => {
      const asked = new URL(request.url);
      if (down || asked.pathname.endsWith("/filters")) return Response.json({}, {status:503});
      if (asked.searchParams.get("q") === "refused") return Response.json({}, {status:422});
      return Response.json({ ...envelope, context:{ ...envelope.context, lang:asked.searchParams.get("lang") }, data:[] });
    };
    for (const [lang,w] of Object.entries({
      en:{ down:"Catalog unavailable.", again:"Retry", invalid:"This filter is not valid.", clear:"Clear filters",
        none:"No results", all:"All models", empty:"The catalog is empty right now", home:"Back to home" },
      tr:{ down:"Katalog alınamadı.", again:"Yeniden dene", invalid:"Bu filtre geçersiz.", clear:"Filtreleri temizle",
        none:"Eşleşme bulunamadı", all:"Tüm modeller", empty:"Katalog şu an boş", home:"Ana sayfaya dön" } })) {
      const catalog = "/"+lang+"/catalog?"+market, states = page => page.headings.filter(text => [w.none,w.empty].includes(text));
      // An outage offers the same address again, with its filters.
      down = true;
      let page = await read(catalog+"&q=studio");
      assert.deepEqual([page.status,page.alerts,page.links[w.again],w.clear in page.links],[503,[w.down],catalog+"&q=studio",false]);
      down = false;
      // A filter that the address or the catalog refuses is not an outage. Its way out keeps the market, the delivery and the currency.
      for (const filter of ["&q=one&q=two","&q=refused"]) {
        page = await read(catalog+filter);
        assert.deepEqual([page.status,page.alerts,page.links[w.clear],w.again in page.links],[400,[w.invalid],catalog,false],filter);
      }
      // Where one of those three is the refused part, the way out is the catalog of the language.
      page = await read("/"+lang+"/catalog?market=DE&shipTo=FR&currency=EURO");
      const out = new URL(page.links[w.clear],origin);
      assert.deepEqual([page.status,page.alerts,out.pathname,filters(out),/^[A-Z]{3}$/.test(out.searchParams.get("currency"))],
        [400,[w.invalid],"/"+lang+"/catalog","currency,market,shipTo",true]);
      // Nothing matches a search: every model is one link away.
      page = await read(catalog+"&q=none");
      assert.deepEqual([page.status,states(page),filters(page.links[w.all]),w.home in page.links],[200,[w.none],"currency,market,shipTo",false]);
      // The catalog itself holds no model: the page says so, and the home page is the way on.
      page = await read(catalog);
      assert.deepEqual([page.status,states(page),page.links[w.home],w.all in page.links],[200,[w.empty],"/"+lang,false]);
    }
  } finally {
    globalThis.fetch = original;
    if (previous === undefined) delete process.env.BFF_ORIGIN;
    else process.env.BFF_ORIGIN = previous;
  }
});
