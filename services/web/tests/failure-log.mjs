// What the production renderer writes about a page that failed: one line with the kind of page and the names of the error, nothing that a visitor
// sent. It starts start.mjs on a free port of this computer, and the catalog it is told to read does not exist.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { report } from "../app/report.server.ts";

const freePort = async () => {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  await once(server, "close");
  return port;
};

// Node writes such words to the other stream of the renderer. Only the name of the error may pass.
const aside = `process.argv[1]?.includes("react-router") && console.error("private-words https://example.invalid/?q=EPRIVATE { code: 'ERR_KNOWN_KIND' }")`;

test("a catalog that is gone names the page and the network error alone", async () => {
  const port = await freePort(), closed = await freePort();
  const site = spawn(process.execPath, ["start.mjs"], { stdio: ["ignore", "pipe", "pipe", "ipc"], windowsHide: true,
    env: { ...process.env, NODE_OPTIONS: "--import=data:text/javascript," + encodeURIComponent(aside), NODE_ENV: "production", PORT: String(port), BFF_ORIGIN: "https://example.invalid", CATALOG_ORIGIN: "http://127.0.0.1:" + closed } });
  let said = "";
  for (const stream of [site.stdout, site.stderr]) stream.on("data", data => { said += data; });
  const until = async text => { for (const end = Date.now() + 15000; !said.includes(text);) { assert.ok(Date.now() < end, text); await new Promise(done => setTimeout(done, 20)); } };
  try {
    await until("Renderer listening");
    for (const path of ["/tr/catalog?q=private-words&market=DE&shipTo=FR&currency=EUR", "/en/products/private-id?market=DE&shipTo=FR&currency=EUR"]) {
      const page = await fetch("http://127.0.0.1:" + port + path, { headers: { "X-Document-Nonce": "a".repeat(32) } });
      assert.equal(page.status, 503);
      await page.text();
    }
    await until("Page failed: products");
    assert.deepEqual(said.split(/\r?\n/).filter(Boolean).sort(), ["Page failed: catalog Error 503 TypeError Error ECONNREFUSED",
      "Page failed: products Error 503 TypeError Error ECONNREFUSED", "Renderer diagnostic suppressed. ERR_KNOWN_KIND", "Renderer listening on 127.0.0.1:" + port]);
  } finally {
    site.disconnect();
    await once(site, "exit");
  }
});

test("an error is told once, a visitor who left and private words never", () => {
  const lines = [], log = console.log, left = new AbortController();
  left.abort();
  const page = (path, signal) => new Request("https://example.invalid" + path, { signal });
  console.log = line => lines.push(line);
  try {
    const fault = new RangeError("private words");
    report(fault, page("/tr/catalog?q=private"));
    report(fault, page("/tr/catalog?q=private"));
    report(new Error("private"), page("/tr/catalog", left.signal));
    report(Object.assign(new Error("private"), { name: "private words", status: 502, cause: { name: "Error", code: "private code" } }), page("/tr/private-page"));
    report("private", page("/tr"));
  } finally { console.log = log; }
  assert.deepEqual(lines, ["Page failed: catalog RangeError", "Page failed: other Error 502 Error"]);
});
