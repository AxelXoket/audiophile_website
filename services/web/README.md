# The Audiophile Catalog web client

React Router serves catalog documents behind the HTTPS account service.

---

The account service accepts browser requests. Only public catalog queries and document requests reach the two loopback services. Both upstream settings are optional as a pair. Leaving both unset preserves the standalone account API.

## Features

- Start with Türkiye and TRY. Model references, delivered totals and supporting links travel with their respective data. A sales link opens the listed product.
- Show the condition and seller link for quoted prices, alternatives and recommendations. See [offer identity](../accounts/README.md#offer-identity).
- Open the [embedded review](../ingestion/README.md#review-playback) from product details. Listing a product sends no request to the video host.
- Read [product comments](../accounts/README.md#product-comments) as a guest. Sign in to see display names, reply and like. Likes preserve the draft in the current thread. Leaving the page, hiding the tab or changing accounts clears it. Run `node --require ./tests/offline.cjs tests/discussion-browser.mjs` with `WEB_TEST_BROWSER` set to the local browser executable to check delayed polls.
- A [reviewed photo](../ingestion/README.md#product-photos) can use a 2048 by 2048 comparison frame. Center the longest side at 1720 pixels and preserve the aspect ratio. Match the system background preference. Show the original dimensions and credit beside each picture. Run `node --require ./tests/offline.cjs tests/frame-browser.mjs` with `WEB_TEST_BROWSER` set to the local browser executable to check both backgrounds against synthetic pixels.

- Browse and filter the catalog by language, market, delivery country and currency. Each cursor belongs to one query. Open a product for source links, measurements, offers and price history. Compare two to five variants with an explicit replacement at capacity.
- Register by email or sign in with Google when configured. Handle a verification challenge, confirm an authenticator, view recovery codes, inspect sessions and sign out of one or all sessions.
- Maintain a collection with either membership plan, choose whether to save new chats, delete a request or account and download one validated export page at a time.
- Choose an enabled [research provider](../intelligence/README.md#provider-selection) or keep the default. Confirm the effective provider and spending ceiling before sending. A changed offer needs a new confirmation. An uncertain submission keeps the original body and key for a manual retry. A confirmed [reservation refusal](../intelligence/README.md#provider-selection) releases the account controls. Only the worker receives credentials.
- Inspect Premium allowances and existing research. Submit, cancel or renew a request, check its cost separately, review choices and missing evidence, manage watches and acknowledge notifications.

## Architecture

The [account contract](../../contracts/accounts-api.yaml) and [catalog contract](../../contracts/public-api.yaml) supply the generated types. Document loaders use a fixed HTTPS origin. The browser reads private data after hydration. Identity, export and research streams stay on the account service. The account panel requires a valid session tag from `GET /api/v1/me` before requesting any other private section. Deploy the matching account service first. The same job validator checks a direct read and the saved snapshot used for stream recovery. Missing API paths never return a document.

Catalog, product and comparison documents include a server snapshot. The browser keeps it hidden until a fresh read succeeds. It clears the results on page hide, checks again on return and polls visible pages every 15 seconds. A withdrawal can take until the next read completes to appear. Known [display deadlines](../public-api/README.md) hide the results even when a poll is pending. A failed recheck clears the affected data. Product details remain available during temporary outages of offers, price history or measurements. Missing products, conflicting versions and invalid responses prevent display.

## Quick Start

Use Node.js 24.24.0 and npm 12.2.3. On Windows place the verified Node executable at `.runtime/node.exe` and the unpacked npm distribution at `.runtime/package` inside this directory. The launcher selects the sibling npm distribution and keeps the runtime, cache and dependencies local. Run these commands from this directory.

```powershell
.\.runtime\node.exe web.mjs ci
.\.runtime\node.exe web.mjs build
.\.runtime\node.exe web.mjs test
.\.runtime\node.exe --require ./tests/offline.cjs --test --test-isolation=none tests/documents.mjs
```

Serve the production build from this directory. Replace the sample origin with the exact HTTPS origin of the [account service](../accounts/README.md). Its certificate must be trusted by the browser and Node. For a local CA, supply only the public CA file through `NODE_EXTRA_CA_CERTS`.

```powershell
$env:BFF_ORIGIN = "https://127.0.0.1:7443"
$env:PORT = "3100"
.\.runtime\node.exe web.mjs start
```

In the account service process set `ACCOUNT_ORIGIN` to the same HTTPS origin, `WEB_RENDERER` to `http://127.0.0.1:3100` and `WEB_CATALOG` to the separate [catalog reader](../../worker/README.md) HTTP origin on 127.0.0.1. Keep both internal listeners private. Restart the account process after configuration changes.

Open `/account`, `/en`, `/tr` or `/en/catalog?market=DE&shipTo=FR&currency=EUR` on the HTTPS origin. Add `&q=ananda` for model search. A new context requires a fresh cursor. Try `/en/products/ananda-stealth?market=DE&shipTo=FR&currency=EUR` or `/en/compare?market=DE&shipTo=FR&currency=EUR&id=ananda-stealth&id=s12-pro` with the demo.

## Privacy and Security

The gateway discards incoming identity headers on public reads and accepts only known routes. It disables upstream redirects and cookie storage. HTML uses a new script nonce on each request. The renderer links compiled stylesheets through the route manifest. The gateway accepts same-origin CSS assets only with a successful `text/css` response. Private responses and catalog documents use `private, no-store`. No credentials are written to browser storage. The account service issues the session cookie. A 30-day session never saves the password. A challenge pauses sign-in. The web form requests the verification widget only on demand and leaves that document before loading private content. See the [account flow](../accounts/README.md#request-flow) for the Google return paths and session binding.

Only public comparison IDs and a random tab identifier use session storage. A hidden account page clears its displayed data and aborts private reads. A pending paid request can survive this reset in page memory. The client offers a manual retry with the same payload and key only after checking the same session and Premium access. A reload loses the pending request. Check the library before submitting again. The event reader resumes by event ID, retries interrupted reads with bounded backoff and requests a snapshot after HTTP 410. Reconnecting never submits paid work.

## Repository Layout

- `app/` contains document routes, request validation and session handling.
- `tests/` contains local transport cases and the optional production-build integration test.
- [WebGateway.cs](../accounts/WebGateway.cs) connects the web and catalog services to the account origin.

## Verification

Deploy the catalog API with `displayUntil` before updating the renderer. Catalog pages require JavaScript for live permission checks. Build and run the web tests first. For the optional test use the repository's [PostgreSQL test prerequisites](../../README.md#verification), the [reviewed original JPEG](../ingestion/README.md#product-photos), a compatible local Chromium executable and the project runtime. From the repository root on Windows run the following commands. The web test build includes an extra xUnit case. Build without that property for the standard suite.

```powershell
$env:WEB_TEST_BROWSER = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
dotnet build tests/postgres/PostgresTests.csproj -p:WebIntegration=true
dotnet exec tests/postgres/bin/Debug/net10.0/PostgresTests.dll -class Catalog.Tests.WebGatewayTests
dotnet exec tests/postgres/bin/Debug/net10.0/PostgresTests.dll -method Catalog.Tests.CatalogTests.ProductionWebUsesTheSameHttpsOrigin -showLiveOutput
```

The test starts its own HTTPS origin and internal listeners, uses temporary browser data, pins an ephemeral certificate and simulates identity, mail and research providers. The browser uses a local challenge response. Checks include two visible pages, a Google callback interrupted by a reload, a 30-day cookie, session changes, six export types, product and comparison documents, JPEG bytes and attribution, watch delivery, history removal and account deletion. A simulated visibility change occurs between a lost receipt and a manual retry. The test checks the repeated request key, response statuses and database reservation count. The output lists request methods, route templates and statuses without private identifiers.

## Known Limitations

The controls exercise the connections without visual styling. Google, email and human verification use local substitutes in tests. Live provider configuration needs separate verification. Sales remain closed. The web client exposes report summaries and raw measurement values. Charts and visual layout are outside this build. Use a trusted local environment for the integration test.
