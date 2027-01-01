import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";

const { BFF_ORIGIN, CATALOG_ORIGIN, PORT } = process.env;
if (!BFF_ORIGIN || new URL(BFF_ORIGIN).origin !== BFF_ORIGIN || !BFF_ORIGIN.startsWith("https://") ||
    !/^[1-9][0-9]{0,4}$/.test(PORT ?? "") || Number(PORT) > 65535)
  throw new Error("Set BFF_ORIGIN to an HTTPS origin and PORT to the local renderer port.");
if (CATALOG_ORIGIN && !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(CATALOG_ORIGIN))
  throw new Error("Set CATALOG_ORIGIN to the catalog reader on 127.0.0.1, or leave it out.");

const child = spawn(process.execPath, ["node_modules/@react-router/serve/bin.cjs", "./build/server/index.js"], {
  env: { ...process.env, NODE_ENV: "production", HOST: "127.0.0.1" },
  stdio: ["ignore", "pipe", "pipe"], windowsHide: true
});
const exit = once(child, "exit");
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
process.on("disconnect", () => child.kill());
// Never log request URLs, loader parameters or component exception details. app/report.server.ts names a page and an error, and Node an error code.
const lines = createInterface({ input: child.stdout });
lines.on("line", line => {
  if (line.startsWith("[react-router-serve]")) console.log("Renderer listening on 127.0.0.1:" + PORT);
  else if (/^Page failed: [a-z-]+( \w{1,40}){1,9}$/.test(line)) console.log(line);
});
child.stderr.on("data", data => console.error(["Renderer diagnostic suppressed.", /\bcode: '(E[A-Z_]{3,40})'/.exec(data)?.[1]].filter(Boolean).join(" ")));
const [code] = await exit;
process.exitCode = code ?? 1;
