import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const runtime = dirname(process.execPath);
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const tool = join(runtime, "package");
if (process.versions.node !== manifest.engines.node ||
    JSON.parse(readFileSync(join(tool, "package.json"), "utf8")).version !== manifest.engines.npm)
  throw new Error("Use the local Node and npm versions in package.json.");

const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (/^(?:npm_config_|node_options$|node_path$|account_|research_|google_|turnstile_|resend_|risk_networks$)/i.test(key))
    delete env[key];
}
Object.assign(env, {
  PATH: runtime + (process.platform === "win32" ? ";" : ":") + process.env.PATH,
  NPM_CONFIG_USERCONFIG: join(runtime, "empty.npmrc"),
  NPM_CONFIG_GLOBALCONFIG: join(runtime, "site.npmrc"),
  NPM_CONFIG_UPDATE_NOTIFIER: "false",
  NPM_CONFIG_CACHE: process.env.WEB_PACKAGE_CACHE || join(root, ".cache", "npm"),
  PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1",
  REACT_ROUTER_TELEMETRY_DISABLED: "1"
});
function npm(...args) {
  const result = spawnSync(process.execPath, [join(tool, "bin", "npm-cli.js"), ...args],
    { cwd: root, env, stdio: "inherit", windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

switch (process.argv[2]) {
  case "ci":
    npm("ci", "--ignore-scripts", "--no-fund", "--no-audit", "--engine-strict",
      ...(process.argv[3] === "--offline" ? ["--offline"] : []));
    break;
  case "build":
    npm("run", "generate");
    npm("run", "typecheck");
    npm("run", "build");
    break;
  case "test":
    npm("test");
    break;
  case "start":
    npm("start");
    break;
  default:
    throw new Error("Choose ci, build, test or start.");
}
