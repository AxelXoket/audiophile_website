<p align="center">
  <h1 align="center">The Audiophile Catalog</h1>
  <p align="center">
    <strong>An independent headphone catalog that links every model, opinion and review to its source</strong>
  </p>
  <p align="center">
    <img src="https://img.shields.io/badge/models-337-4d93a9?style=flat-square" alt="337 models">
    <img src="https://img.shields.io/badge/forum_opinions-290_linked-4d93a9?style=flat-square" alt="290 linked forum opinions">
    <img src="https://img.shields.io/badge/languages-Turkish_%7C_English-a88f5f?style=flat-square" alt="Turkish and English">
    <a href="https://audiophilecatalog.com"><img src="https://img.shields.io/badge/live-audiophilecatalog.com-a88f5f?style=flat-square" alt="Live at audiophilecatalog.com"></a>
  </p>
  <p align="center">
    <img src="https://img.shields.io/badge/.NET-10.0-512BD4?style=flat-square&logo=dotnet&logoColor=white" alt=".NET 10">
    <img src="https://img.shields.io/badge/PostgreSQL-18.7-4169E1?style=flat-square&logo=postgresql&logoColor=white" alt="PostgreSQL 18.7">
    <img src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React 19">
    <img src="https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript 5.9">
    <img src="https://img.shields.io/badge/Node.js-24.24-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js 24.24">
    <img src="https://img.shields.io/badge/OpenAPI-3.1-6BA539?style=flat-square&logo=openapiinitiative&logoColor=white" alt="OpenAPI 3.1">
  </p>
  <p align="center">
    <img src="https://img.shields.io/badge/database_tests-2370_passed-success?style=flat-square" alt="2370 database tests passed">
    <img src="https://img.shields.io/badge/web_tests-369_passed-success?style=flat-square" alt="369 web tests passed">
  </p>
  <p align="center">
    <img src="assets/banner.webp" alt="The Audiophile Catalog. Headphones, checked at the source." width="820">
  </p>
</p>

---

The Audiophile Catalog helps a listener identify an exact headphone, compare it with others and see where each claim comes from. It opens with 337 models from eleven brands. Each has an illustration and specifications that link to the page they come from. 48 of them have a description in Turkish and English, 45 have forum opinions that link to the original post, and 28 have a credited video review. The catalog sells nothing.

The site is live at [audiophilecatalog.com](https://audiophilecatalog.com). It runs on one Windows computer today, with a database that stays. Prices and stock stay empty until a store feed is connected.

## What's New

29 December 2026:

- **Page numbers.** The catalog leads back and on by number, and a row of the wide list opens its model from any empty place.
- **Quiet pages.** An open page asks every 15 seconds whether its content still holds and redraws only what has changed. A look at another tab leaves everything in place.
- **Video in place.** A review plays in the card, in the quick view and on the page of the product, one at a time and only after a press.
- **Quick view on the home page.** A press on a drawing opens its window there, with a button that shows the model in the catalog. The buttons of a quick view stand right under the name.
- **Filters that count.** Each choice says how many models would stay, and every brand and fit of the market stays in view.
- **One press, one wait.** A bookmark, a comment and each button of the account page wait for their own request alone.

27 December 2026:

- **A larger catalog.** 337 models with an illustration and 3,334 specifications, each with its source and the day it was read.
- **Reviewed content.** 96 texts, 290 opinions from five communities, each with the day it was written, 28 videos and the list prices of the makers, loaded from [approved files](services/ingestion/README.md#descriptions-opinions-and-videos).
- **One computer.** A [launcher](docs/deployment.md#on-one-computer) builds the site, opens an account, starts it and backs it up.
- **Save anywhere.** Save a model from its card or its product page. A guest signs in and returns to the same model.
- **Password reset.** A mailed code sets a new password, and a new registration code can be requested after a minute.
- **Phone layout.** Phones from 320 px have [a layout of their own](DESIGN.md#phone).
- **Deep research.** The page is in the menu, says that it is closed and that it will require Premium.

## Features

**Catalog**

- [Browse, search and filter](services/public-api/README.md#paging-and-filters) by brand, form, connection, driver, enclosure, weight, stock and delivered price.
- Open a card to read its specifications without leaving the list. Its description, opinions, video and comments wait in panels, and several cards stay open side by side.
- Compare two to five models side by side, with one of them as the reference.
- Turn the spiral of 24 illustrated headphones on the home page and open a model from it.
- Use every page in Turkish or English, in a light or a dark theme, on a desktop or a phone.

**Evidence**

- Read [forum opinions](services/publication/README.md#review-documents) as positive, mixed and negative counts per topic, each with its post. There is no combined score.
- Watch a [video review](services/ingestion/README.md#review-playback) that names its channel, its date and its ties to the maker. Listing a product sends no request to the video host.
- See [verified specifications](services/intelligence/README.md#catalog-evidence) with their source dates. A missing value stays empty.
- Prefer native Full HD photos, credit each source and label any approved enhancement. A model without a [product photo](services/ingestion/README.md#product-photos) shows a drawing that is labeled as an AI illustration.
- Read offers by seller market, shipping destination and currency once a feed is connected. Offers disappear from current results when they expire.

**Account**

- Sign in with a username or email and password, or with Google when it is configured. Add an authenticator app and one-time recovery codes.
- Keep a personal collection, and [comment](services/accounts/README.md#product-comments), reply and like. Guests read comments without author names.
- Review sessions, [export private data](services/accounts/README.md#private-account-export) and delete the account.

**Built, closed for now**

- New accounts stay closed until the [account service](services/accounts/README.md) is told to open them.
- The web app previews chat and [research](services/intelligence/README.md) without accepting requests. The account API can still process Premium requests when enabled. The local worker uses catalog data only.
- [Premium watches](services/accounts/README.md#watches-and-notifications) cover delivered prices, restocks, cheaper alternatives and reviewed updates. A budget is checked against delivered prices, and a matching wireless product already in the collection is identified at read time.
- [Two live directories](worker/README.md#directory-discovery) feed a private review list. Directory matches alone cannot publish products or prices.

## Architecture

```mermaid
flowchart LR
  visitor([Visitor]) -->|HTTPS| accounts[Account service]
  accounts --> renderer[Page renderer]
  accounts --> reader[Catalog reader]
  renderer --> reader
  reader --> database[(PostgreSQL)]
  accounts --> database
  approved[Approved content file] --> content[Content process] --> database
  lists[Approved product lists] --> intake[Collection and validation] --> publication[Publication] --> database
  directories[Headphone directories] --> review[Private review list]
  accounts -. Premium requests .-> jobs[Job queue] -.-> research[Research worker]
```

The account service is the only public entry. The renderer, the reader and PostgreSQL listen on loopback. The [catalog worker](worker/README.md) runs separate discovery, collection, publication and read processes, and publication checks source rights and product evidence before it updates the catalog. The [account service](services/accounts/README.md) reads published variant IDs and keeps personal collections apart from the public catalog.

| Guide | Covers |
| --- | --- |
| [Product scope](docs/product.md) | What the catalog does and for whom |
| [Brand](BRAND.md) and [screens](DESIGN.md) | Colors, type, layout and motion |
| [Architecture](docs/architecture.md) | Request and service boundaries |
| [Database design](ddd.md) | Tables, roles and retention |
| [Content permissions](docs/content.md) | What a source allows. Read it before changing a route or source |
| [Deployment](docs/deployment.md) | One computer, a domain or a server |

## Privacy and Security

- **Separate data.** The public API serves catalog data and handles no account session. Each process has its own restricted database login.
- **Accounts.** The account service uses HTTPS and does not store Google email addresses, profile photos or access tokens. Local registration sends a verification code through a configured mail provider. Risky requests require a verified challenge.
- **Responses.** Both APIs send `Cache-Control: private, no-store`, disable MIME sniffing and omit the referrer. Their content security policy blocks embedded pages, resource loading, base URL changes and form submissions. The [web gateway](services/web/README.md#privacy-and-security) applies its document policy only to rendered HTML.
- **Errors.** Unexpected errors return a generic 500 problem before the first byte. An interrupted stream closes without a second response body.
- **Demo.** The local demo listens on loopback and uses test data.

See the [account service limits](services/accounts/README.md#deployment-limits) for deployment requirements.

## Quick Start

### Run the site

Prepare these on Windows:

- .NET SDK 10.0.405
- Node.js 24.24.0 and npm 12.2.3, placed as the [web guide](services/web/README.md#quick-start) describes
- A folder with the `bin`, `lib` and `share` parts of PostgreSQL 18.7 for Windows

Run the commands in PowerShell from the repository root. The account command asks twice for a password of at least 15 characters.

```powershell
Push-Location services/web; .\.runtime\node.exe web.mjs ci; Pop-Location
dotnet run --project local -- update --postgres <folder>
dotnet run --project local -- account <username> <email>
dotnet run --project local -- start
```

The first update ends with these lines:

```text
337 models, 96 texts, 290 opinions, 28 videos, 84 list prices, 3334 specifications, 506 changes
Ready. Run start.
```

Open `https://localhost/en` or `https://localhost/tr`. The browser warns about the certificate until you trust it. The [deployment guide](docs/deployment.md#on-one-computer) covers that step, updates, backups and a [domain that leads to this computer](docs/deployment.md#under-a-domain-from-this-computer).

### Try the synthetic demo

The demo serves the catalog API with synthetic listings and needs no web client. Choose the PostgreSQL demo or the in-memory demo before running the commands. For PostgreSQL, start Docker with Linux containers. For the in-memory demo, skip `docker pull` and replace `--postgres` with `--demo` in the launch command.

```powershell
dotnet --version
docker pull postgres:18.7
dotnet restore demo/Demo.csproj --locked-mode -m:1
dotnet build demo/Demo.csproj --no-restore -m:1 -p:UseSharedCompilation=false
dotnet demo/bin/Debug/net10.0/Demo.dll --postgres
```

Open a second PowerShell window and check one listing with two delivery destinations.

```powershell
$url = 'http://127.0.0.1:5080/api/v1/products/ananda-stealth/offers?lang=en&market=DE&currency=EUR'
(Invoke-RestMethod "$url&shipTo=FR").data
(Invoke-RestMethod "$url&shipTo=TR").data
```

France returns a total of 515 EUR. The total for Turkey is empty because shipping and stock are unconfirmed. Stop the server with Ctrl+C.

## Stack

| Part | Built with |
| --- | --- |
| Services | C#, .NET 10, ASP.NET Core, Npgsql and Entity Framework Core |
| Database | PostgreSQL 18.7 with `pg_trgm` |
| Web | React 19, React Router 8 with server rendering, TypeScript 5.9, Vite and ECharts |
| Contracts | OpenAPI 3.1, one for the public API and one for accounts |
| Checks | xUnit, the Node test runner, Playwright and Python |

Source Link is disabled because the GitHub provider in SDK 10.0.405 rejects 64-character Git revisions. The repository uses SHA-256.

## Repository Layout

| Directory | Purpose |
| --- | --- |
| [assets](assets/) | The banner of this page |
| [contracts](contracts/Catalog.cs) | Shared types and [API contracts](contracts/) |
| [database](database/) | Schemas, roles, publication, and catalog reads. See [migration order](worker/README.md#processes) |
| [demo](demo/Program.cs) | Local catalog entry point for synthetic data |
| [docs](docs/) | Guides for the product, its architecture, deployment and [metrics](docs/metrics.md) |
| [local](local/Program.cs) | Runs the site on one computer with a [database that stays](docs/deployment.md#on-one-computer) |
| [ingestion](services/ingestion/README.md) | Approved content, sample observations and review of original photos |
| [publication](services/publication/README.md) | Variant, price, sequence, and source-rights checks |
| [public-api](services/public-api/README.md) | Catalog, offers, and comparisons |
| [accounts](services/accounts/README.md) | Sessions, personal collections, and membership access |
| [web](services/web/README.md) | Server-rendered product comparisons, account controls, research and alerts on one origin |
| [intelligence](services/intelligence/README.md) | Research jobs, status events, reservations, and settlement |
| [worker](worker/README.md) | Discovery, collection, publication, and public API processes |
| [tests](tests/Program.cs) | Service behavior checks and integration tests |

## API Endpoints

| Public route | Returns |
| --- | --- |
| `GET /api/v1/products` | A catalog page |
| `GET /api/v1/products/{id}` | One model with its evidence |
| `GET /api/v1/products/{id}/offers` | Current offers for a market, destination and currency |
| `GET /api/v1/products/{id}/measurements` | Published measurements |
| `GET /api/v1/search` | Matching models |
| `GET /api/v1/filters` | Filter options |
| `POST /api/v1/comparisons` | Two to five models together |
| `GET /media/products/{id}/{hash}.jpg` | An authorized photo |

The [catalog API guide](services/public-api/README.md) covers filters, search, product details, offers, and comparisons. See the [public contract](contracts/public-api.yaml) and [account contract](contracts/accounts-api.yaml) for request and response schemas. Both processes report [request and database metrics](docs/metrics.md).

## Verification

The full run on 29 December 2026 used isolated copies, a temporary PostgreSQL 18.7 and synthetic identity, mail and research providers.

| Suite | Result |
| --- | --- |
| Database and service tests | 2,370 passed |
| Catalog checks | No failures |
| Web unit tests | 369 passed |
| Content tests | 45 passed |
| Browser checks | 18 separate checks passed |
| Complete site over HTTPS | 2 passed |

Run the catalog checks and PostgreSQL integration tests from the root. The PostgreSQL tests use the [original photo files](services/ingestion/README.md#product-photos) locally and do not download them.

```powershell
dotnet restore tests/Checks.csproj --locked-mode -m:1
dotnet restore tests/postgres/PostgresTests.csproj --locked-mode -m:1
dotnet build tests/Checks.csproj --no-restore -m:1 -p:UseSharedCompilation=false
dotnet build tests/postgres/PostgresTests.csproj --no-restore -m:1 -p:UseSharedCompilation=false
dotnet tests/bin/Debug/net10.0/Checks.dll --photos
dotnet tests/postgres/bin/Debug/net10.0/PostgresTests.dll -noColor -reporter verbose
```

The [web guide](services/web/README.md#verification) lists the unit, document and browser checks.

## Known Limitations

- No model carries a store price, stock or measurement, because no store feed is connected yet. Five models show why their maker lists no price.
- 289 models have no description, opinions or video yet. A value that neither the maker nor two other pages state is left out.
- The illustrations were not compared with photos of the makers.
- Email codes, Google sign-in and challenges need outside accounts, so they are off on one computer.
- Playing a video needs a connection to YouTube.
- PostgreSQL selects [catalog pages and filter options](services/public-api/README.md#database-reads). Broad searches can still scan many candidates. See [operation summaries](worker/README.md#operation-summaries) for queue and source health.
- The browser client covers the initial catalog and account flows. A live directory entry does not establish store availability, a price, or permission to display a product photo.
- The demo contains no live feed configuration. Its prices, stock, and dates are synthetic. Do not use them to make purchase decisions. The demo has no login, persistent account, or payment flow. The temporary database uses local connections without TLS. Keep the demo off the public internet.

## Troubleshooting

- A command refuses to run beside a running site. Stop it with Ctrl+C first.
- If `dotnet` finds no SDK 10.0.405, call the one that has it by its full path.
- If current offers disappear, restart the demo. Offers expire 30 minutes after observation, and the fixtures start one minute old.
- Each PostgreSQL demo run creates a temporary container with a random port and separate role passwords. A normal shutdown removes its data. If a forced shutdown leaves a container running, stop only the container whose ID matches the startup log.
- The demo reports PostgreSQL errors in PostgreSQL mode. Use `--demo` to request in-memory data explicitly.
