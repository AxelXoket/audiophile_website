// What the HTTPS browser scripts share: the renderer, the browser, the origin rule and the lines to the test host.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { chromium } from "playwright";

export const origin = process.env.BFF_ORIGIN;
/** The lines that the test host writes. */
export const input = createInterface({ input: process.stdin });

/** The next line from the test host. */
export const hostLine = async () => (await once(input, "line"))[0];

/** Asks the test host for what only it knows, one word a line, and returns its answer. */
export async function exchange(request) {
  const reply = hostLine();
  process.stdout.write(request + "\n");
  return reply;
}

export function passed(name) { console.log("PASS " + name); }

/** Starts the renderer behind the origin. `ready` waits until it listens and `stop` ends it. */
export function startRenderer() {
  const renderer = spawn(process.execPath, ["start.mjs"], { stdio: ["ignore", "pipe", "pipe", "ipc"], windowsHide: true });
  const stopped = once(renderer, "exit");
  return {
    async ready() {
      const line = await Promise.race([once(createInterface({ input: renderer.stdout }), "line"), stopped]);
      assert.equal(line[0], "Renderer listening on 127.0.0.1:" + process.env.PORT);
    },
    async stop() {
      if (renderer.connected) renderer.disconnect();
      await stopped;
    }
  };
}

/** A browser that resolves no name, sends what is not 127.0.0.1 to a closed proxy and trusts the test key alone. */
export const launch = () => chromium.launch({ executablePath: process.env.WEB_TEST_BROWSER, headless: true,
  args: ["--headless=new","--disable-gpu","--no-first-run","--disable-background-networking",
    "--disable-component-update","--disable-sync","--proxy-server=http://127.0.0.1:1",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    "--ignore-certificate-errors-spki-list=" + process.env.BFF_PIN] });

/** Passes a request to the origin on. Any other request is refused and counted. */
export function sameOrigin(route, rejected) {
  if (new URL(route.request().url()).origin === origin) return route.continue();
  rejected.push(true);
  return route.abort();
}

/** One line about a failure: the stage, the kind of error and its line in `file`. The message stays out, because
 * it can carry what a page showed or what was typed. */
export function failureLine(file, stage, error, failures) {
  const frame = error.stack?.match(new RegExp(file.replace(".", "\\.") + ":(\\d+):"));
  return "stage=" + stage + " type=" + error.name + " line=" + frame?.[1] +
    " cause=" + (error.cause?.code ?? "none") + (Number.isInteger(error.actual) ? " actual=" + error.actual : "") +
    (failures.length ? " failures=" + failures.join(",") : "");
}
