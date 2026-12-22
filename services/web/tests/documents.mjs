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
