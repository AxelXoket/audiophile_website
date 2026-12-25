# The Audiophile Catalog web client

React Router serves catalog documents behind the HTTPS account service.

Cards, quick view, product pages and comparisons label [each verified connection](../public-api/README.md) with its own sources. The client rejects mixed hardware revisions and copied evidence without independent confirmation. Open the connection row on a card to inspect the exact plugs and credits. Quick view, product pages and comparisons keep them expanded. A missing cable end stays blank. Detail and comparison views check each measurement against the connector revision of that product. If a refresh removes the focused reference, focus returns to the same product heading or card link. Neither product images nor device compatibility reports supply connection data.

---

The account service accepts browser requests. Only public catalog queries and document requests reach the two loopback services. Both upstream settings are optional as a pair. Leaving both unset preserves the standalone account API.

## Features

- Start at `/`, `/tr` or `/en`. Each language has separate pages for account, collection, premium, research, assistant, watches, notifications, history, privacy and security. The existing `/account` entry still accepts authentication callbacks.
- Pass only public selections and delivery context in the browser fragment. Invalid selections block submission. A changed fragment resets the form. Always review the effective provider and ceiling before submitting. If a receipt is missing, retry from the same tab. After a full reload, inspect the library before submitting again. The browser does not persist private questions.
- The home illustration depicts the Meze Audio 109 PRO for orientation. It is an original synthetic rendering based on the [product reference](https://mezeaudio.com/pages/109-pro), not a product photo. It grants no gallery rights. Static asset SHA-256 `ce97bc1c6c908d4331ff2c2e77ff99017e96568c479ae3bb899c9ee24ee63a17`.


- Open `/tr/catalog?market=TR&shipTo=TR&currency=TRY` for the Turkish catalog. Switch between grid and list, search by manufacturer or model, and compare up to five products. A sixth selection requires a replacement.
- Open a card for verified driver and enclosure data, impedance, sensitivity, weight and source links. The detail page also plots published measurements. Use the arrow keys to switch models, Escape to return, or swipe through licensed views.
- Save a model to the signed-in collection. The catalog reads only session and collection data. A temporary filter outage leaves validated rows visible. A mismatched filter response closes the list. A change to the market, language, destination, currency, publication or rights removes the old quick view before replacement details arrive.

- Start with Türkiye and TRY. Model references, delivered totals and supporting links travel with their respective data. A sales link opens the listed product.
- Show the condition and seller link for quoted prices, alternatives and recommendations. See [offer identity](../accounts/README.md#offer-identity).
- Open the [embedded review](../ingestion/README.md#review-playback) from product details. Listing a product sends no request to the video host.
- Read [product comments](../accounts/README.md#product-comments) as a guest. Sign in to see display names, reply and like. Likes preserve the draft in the current thread. Leaving the page, hiding the tab or changing accounts clears it. Run `node --require ./tests/offline.cjs tests/discussion-browser.mjs` with `WEB_TEST_BROWSER` set to the local browser executable to check delayed polls.
- A [reviewed photo](../ingestion/README.md#product-photos) can use a 2048 by 2048 comparison frame. Center the longest side at 1720 pixels and preserve the aspect ratio. Match the system background preference. Show the original dimensions and credit beside each picture. Run `node --require ./tests/offline.cjs tests/frame-browser.mjs` with `WEB_TEST_BROWSER` set to the local browser executable to check both backgrounds against synthetic pixels.

- Browse and filter the catalog by language, market, delivery country and currency. Each cursor belongs to one query. Open a product for source links, measurements and current offers. Compare two to five variants with an explicit replacement at capacity.
- Create an account at `/{lang}/register` with an email, username and matching passwords. Confirm the email code, then sign in at `/{lang}/login` with either identifier. The optional 30-day session starts after any required second factor. A configured Google account can use either form. Registration returns to sign-in without issuing a session.
- Confirm an authenticator, view recovery codes, inspect sessions and sign out of one or all sessions.
- Maintain a collection with either membership plan, choose whether to save new chats, delete a request or account and download one validated export page at a time.
- Open research or the assistant to preview the conversation layout. The preview explains the pause outside an inert region. Guests and both membership levels can inspect the layout. It has no submission handler. Prior reports remain available through history. Selected model titles come from public catalog reads under the normal display window. An unavailable model falls back to its catalog code.
- Inspect Premium allowances and existing research, cancel queued work, check costs, review choices and missing evidence, manage watches and acknowledge notifications.

## Page layout

The home search keeps market and destination settings in the public catalog query. Account sections share navigation, language controls and session status. A single comparison heading introduces individual model headings. Each model lists fit and verified fields before its gallery. Use [studio.module.css](app/studio.module.css) for the page layouts and the existing catalog variables for both themes. [Pending](app/Pending.tsx) reuses the catalog signal during reads, form submissions and departures. It follows the operation lifetime and respects reduced motion.

## Catalog artwork

The catalog uses three versioned static files in [app/assets](app/assets/). They are part of the site source. The build serves them from the same origin.

| File | Use and source | SHA-256 |
| --- | --- | --- |
| [space.ttf](app/assets/space.ttf) | Headings, [Space Grotesk 2.000](https://raw.githubusercontent.com/google/fonts/main/ofl/spacegrotesk/SpaceGrotesk%5Bwght%5D.ttf), [SIL OFL 1.1](app/assets/space-OFL.txt) | `acad6de1fc93436f5c0f1f4137751ef04f1aea3063e7036535970ffcfbd79f72` |
| [plex.ttf](app/assets/plex.ttf) | Body text, [IBM Plex Sans 3.201](https://raw.githubusercontent.com/google/fonts/main/ofl/ibmplexsans/IBMPlexSans%5Bwdth,wght%5D.ttf), [SIL OFL 1.1](app/assets/plex-OFL.txt) | `3b031aa4216174205bd8471f88a49b91f093169e9e87bd5262242bc5967fe2e3` |
| [hero.png](app/assets/hero.png) | Original decorative banner created for the catalog. Exclude it from product and comparison photos. | `5094bfb1a332cc5c2543dafad558c9912aa0511002b7c8b4d97ef1f2f9e4ae98` |

Keep both copyright notices and license texts with the font files. Use the same frame size for missing, loading and visible photographs. Show the source, credit, license, original dimensions and any processing only after the image loads or the current mask has been drawn. Remove the previous attribution when access ends.

## Architecture

The [account contract](../../contracts/accounts-api.yaml) and [catalog contract](../../contracts/public-api.yaml) supply the generated types. Document loaders use a fixed HTTPS origin. The browser reads private data after hydration. Identity, export and research streams stay on the account service. The account panel requires a valid session tag from `GET /api/v1/me` before requesting any other private section. Deploy the matching account service first. The same job validator checks a direct read and the saved snapshot used for stream recovery. Missing API paths never return a document.

Catalog, product and comparison documents include a server snapshot. The browser keeps it hidden until a fresh read succeeds. It clears the results on page hide, checks again on return and polls visible pages every 15 seconds. A withdrawal can take until the next read completes to appear. Known [display deadlines](../public-api/README.md) hide the results even when a poll is pending. A failed recheck clears the affected data. Product details remain available during temporary outages of offers or measurements. Missing products, conflicting versions and invalid responses prevent display.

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

Session storage holds public comparison IDs, the list layout, a random tab identifier and a short-lived Google sign-in selection. The selection contains a known section, language, market, delivery country, currency, public product IDs and a timestamp. It expires after five minutes and is consumed once. A separate timestamp keeps an explicit 30-day choice within the same tab during Google verification for up to five minutes. Registration never opts in. An account change clears the choice. The return path is rebuilt locally. Neither a destination URL nor a question, credential or payment instruction is saved. Unavailable storage leaves the default account destination.

A completed result is checked by a free GET while visible. Each report or reassessment requires one standard GMT HTTP Date. A missing or malformed date hides evidence and prices until a valid read. Status and cost stay visible. The later of the client time and the upper bound of the server second limits display time. The display stops at the earliest offer or proof expiry, with another check after 15 seconds and a maximum display window of 30 seconds per read. A hidden tab clears the result. The same session can reopen it after validation. A new response replaces the whole ranking or evidence set. A temporary error hides evidence and leaves only the job status and charge. An unavailable record removes both. The web interface cannot start, retry or renew paid work.

After a production build, set WEB_TEST_BROWSER to a local Chromium executable. Run `node --require ./tests/offline.cjs tests/research-clock.mjs` with NODE_ENV set to production. This renders the history page locally with six intercepted GET responses and checks expiry, disappearance and recovery.

A hidden account page clears its displayed data and aborts private reads. The event reader resumes by event ID, retries interrupted reads with bounded backoff and requests a snapshot after HTTP 410. Reconnecting never submits paid work.

## Repository Layout

- `app/` contains document routes, request validation and session handling.
- `tests/` contains local transport cases and the optional production-build integration test.
- [WebGateway.cs](../accounts/WebGateway.cs) connects the web and catalog services to the account origin.

## Verification

After building, set `NODE_ENV=production`, `WEB_TEST_BROWSER` to the installed Edge executable, and `WEB_TEMP` and `WEB_CAPTURE` to separate empty temporary and evidence folders. Run `node --require ./tests/offline.cjs tests/studio-browser.mjs`. This loads production documents with synthetic responses, records both themes and verifies the inactive chat. Use `WEB_SMOKE=1` for a short six-route run. The HTTPS integration below also exercises the gateway. For the additional route matrix, set `WEB_GATEWAY_MATRIX=1` and `WEB_CAPTURE` to an empty folder. This adds a separate synthetic session and extends the browser deadline only for the matrix. Local screenshots include both themes, touch and wheel checks, keyboard focus and 200% CSS zoom.

Deploy the catalog API with `displayUntil` before updating the renderer. Catalog pages require JavaScript for live permission checks. Build and run the web tests first. For the optional test use the repository's [PostgreSQL test prerequisites](../../README.md#verification), the [reviewed original JPEG](../ingestion/README.md#product-photos), a compatible local Chromium executable and the project runtime. From the repository root on Windows run the following commands. The web test build includes an extra xUnit case. Build without that property for the standard suite.

```powershell
$env:WEB_TEST_BROWSER = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
dotnet build tests/postgres/PostgresTests.csproj -p:WebIntegration=true
dotnet exec tests/postgres/bin/Debug/net10.0/PostgresTests.dll -class Catalog.Tests.WebGatewayTests
dotnet exec tests/postgres/bin/Debug/net10.0/PostgresTests.dll -method Catalog.Tests.CatalogTests.ProductionWebUsesTheSameHttpsOrigin -showLiveOutput
```

The test starts its own HTTPS origin and internal listeners, uses temporary browser data, pins an ephemeral certificate and simulates identity, mail and research providers. The browser uses a local challenge response. Checks include two visible pages, a Google callback interrupted by a reload, a 30-day cookie, session changes, six export types, product and comparison documents, JPEG bytes and attribution, watch delivery, history removal and account deletion. The test checks the reservation count before and after the preview interactions. The output lists request methods, route templates and statuses without private identifiers.

## Known Limitations

The research and assistant screens are read-only previews. Google, email and human verification use local substitutes in tests. Live provider configuration needs separate verification. Sales remain closed. The model research list is separate from the published catalog. Some variants have fewer than three licensed images. Use a trusted local environment for the integration test.
