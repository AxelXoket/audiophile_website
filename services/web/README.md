# The Audiophile Catalog web client

React Router serves catalog documents behind the HTTPS account service.

---

The account service accepts browser requests. Only public catalog queries and document requests reach the two loopback services. Both upstream settings are optional as a pair. Leaving both unset preserves the standalone account API.

## Features

- Browse or search by language, market, delivery country and currency. Keep the next cursor tied to its original query.
- Register with an email code. Sign in with a username or email address, an optional persistent session and a second factor when required.
- Read membership and sales availability, update a collection, change chat retention and download one verified account export page at a time.
- Use the typed catalog client for detail, measurement, offer, price history and comparison requests. The research reader resumes a single existing job by event ID and retrieves the current status on HTTP 410.

## Architecture

The [account contract](../../contracts/accounts-api.yaml) and [catalog contract](../../contracts/public-api.yaml) supply the generated types. Document loaders use a fixed HTTPS origin. The browser reads private data after hydration. Identity, export and research streams stay on the account service. Missing API paths never return a document.

## Quick Start

Use Node.js 24.24.0 and npm 12.2.3. On Windows place the verified Node executable at `.runtime/node.exe` and the unpacked npm distribution at `.runtime/package` inside this directory. The launcher selects the sibling npm distribution and keeps the runtime, cache and dependencies local. Run these commands from this directory.

```powershell
.\.runtime\node.exe web.mjs ci
.\.runtime\node.exe web.mjs build
.\.runtime\node.exe web.mjs test
```

Serve the production build from this directory. Replace the sample origin with the exact HTTPS origin of the [account service](../accounts/README.md). Its certificate must be trusted by the browser and Node. For a local CA, supply only the public CA file through `NODE_EXTRA_CA_CERTS`.

```powershell
$env:BFF_ORIGIN = "https://127.0.0.1:7443"
$env:PORT = "3100"
.\.runtime\node.exe web.mjs start
```

In the account service process set `ACCOUNT_ORIGIN` to the same HTTPS origin, `WEB_RENDERER` to `http://127.0.0.1:3100` and `WEB_CATALOG` to the separate [catalog reader](../../worker/README.md) HTTP origin on 127.0.0.1. Keep both internal listeners private. Restart the account process after configuration changes.

Open `/account`, `/en`, `/tr` or `/en/catalog?market=DE&shipTo=FR&currency=EUR` on the HTTPS origin. Add `&q=ananda` for model search. A new context requires a fresh cursor.

## Privacy and Security

The gateway discards incoming identity headers on public reads and accepts only known routes. It disables upstream redirects and cookie storage. HTML uses a new script nonce on each request. Private responses and catalog documents use `private, no-store`. No credentials are written to browser storage. The account service issues the session cookie. A 30-day session never saves the password. A challenge pauses sign-in. No verification service or checkout runs in the test fixture.

## Repository Layout

- `app/` contains document routes, request validation and session handling.
- `tests/` contains local transport cases and the optional production-build integration test.
- [WebGateway.cs](../accounts/WebGateway.cs) connects the web and catalog services to the account origin.

## Verification

Build and run the web tests first. For the optional test use the repository's [PostgreSQL test prerequisites](../../README.md#verification), a compatible local Chromium executable and the project runtime. From the repository root on Windows run the following commands. The web test build includes an extra xUnit case. Build without that property for the standard suite.

```powershell
$env:WEB_TEST_BROWSER = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
dotnet build tests/postgres/PostgresTests.csproj -p:WebIntegration=true
dotnet exec tests/postgres/bin/Debug/net10.0/PostgresTests.dll -class Catalog.Tests.WebGatewayTests
dotnet exec tests/postgres/bin/Debug/net10.0/PostgresTests.dll -method Catalog.Tests.CatalogTests.ProductionWebUsesTheSameHttpsOrigin -showLiveOutput
```

The test starts its own HTTPS origin and internal listeners, uses temporary browser data, pins an ephemeral certificate and simulates identity, mail and research providers. It checks export files, session separation, a 30-day cookie and the read-only recovery path for a stale research event.

## Known Limitations

The controls exercise the connections without visual styling. The live Google redirect, interactive CAPTCHA, checkout, report views and charts are outside this build. The catalog and event clients expose more operations than the document routes currently display. Use a trusted local environment for the integration test.
