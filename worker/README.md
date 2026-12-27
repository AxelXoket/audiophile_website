# Automatic Catalog Refresh

The worker discovers candidates in two public directories and separately processes approved HTTPS product lists. A manufacturer and independent source must corroborate the same product before it enters the catalog. The product connector expects complete documents. General web search, retailer HTML, and pagination are outside its scope. Automatic downloads require explicit source grants.

## Field Retention

Use the publication connection with `catalog_projection` membership and migration [010](../database/010_evidence.sql). Run `dotnet run --project worker --no-restore -- expire` to remove expired observations in batches of at most 256. Add `--once` for a single pass. Output is `expired` or `idle`. Reads enforce expiry even when the process is offline. The database handles grant revisions synchronously.

## Review Intake

Apply [015](../database/015_opinions.sql) and set `CATALOG_DATABASE` to the publication connection. Pipe one UTF-8 JSON [OpinionEvent](../contracts/Evidence.cs) to `dotnet run --project worker --no-restore -- opinion`. Use the exact property names and an observation timestamp with a UTC offset. Input is limited to 16 KiB and 15 seconds. The worker accepts a classified record from a trusted collector. It never fetches the link. A successful insert prints `pending`. A duplicate, invalid record or expired grant cannot publish a document. Follow the [review procedure](../services/publication/README.md#review-documents) with a separate rights connection. The existing expiry process also handles review documents.

## Device Intake

Set `CATALOG_DATABASE` to the publication connection. Pipe one UTF-8 [CompatibilityEvent](../contracts/Evidence.cs) to `dotnet run --project worker --no-restore -- compatibility`. The process accepts up to 16 KiB within 15 seconds. Use the exact property names, a UTC observation time, a lowercase SHA-256 document digest and an approved HTTPS URL. The process never retrieves the URL. A successful submission prints `pending`. Follow the [review procedure](../services/publication/README.md#device-compatibility).

Use the [public contract](../contracts/public-api.yaml) for feature and platform codes. In the example setup below, `Feature` is `anc`. The `Setting` names that exact feature followed by `-enabled` or `-disabled`. A disabled setting cannot confirm support. Only codec and microphone checks use `not-applicable`. For audio sharing, positive evidence requires `le-audio` and `audio-sharing-enabled`. Use `none` for both app fields only when tested without a companion app. Leave unverifiable configurations out.

```json
{
  "Platform": "android", "OsVersion": "14.1", "Device": "test-phone",
  "Firmware": "A12", "Region": "DE", "App": "test-app", "AppVersion": "3.1",
  "Transport": "le-audio", "Setting": "anc-enabled"
}
```

## Approved Content

`content` loads the models of [approved-content.json](../services/ingestion/approved-content.json) with their descriptions, opinions, videos and list prices from [content-review.json](../services/ingestion/content-review.json), and the models of [approved-models.json](../services/ingestion/approved-models.json) with their specifications. A model of both lists has one identity. Name the folder that holds the three files.

```powershell
dotnet run --project worker --no-restore -- content services/ingestion
dotnet run --project worker --no-restore -- content services/ingestion --watch
```

| Variable | Login |
| --- | --- |
| `CATALOG_READER_DATABASE` | `catalog_reader`. Reads what a visitor would read. |
| `CATALOG_DATABASE` | `catalog_projection`. Publishes the models and submits the opinions. |
| `CATALOG_RIGHTS_DATABASE` | `catalog_rights`. Approves the texts, the opinions, the videos and the specifications, and writes the list prices. |

The files are the whole set. Whatever lost its approval leaves the catalog, and a record that changed after its approval stops the run before anything is written. The run prints one line, for example `337 models, 96 texts, 290 opinions, 28 videos, 84 list prices, 3334 specifications, 0 changes`. It exits with 0 when the pages show the set as approved, with 1 when something of it is not shown or the files are refused, and with 2 without the three connections. Each missing source or video is named. A second run changes nothing, and a run after an interruption finishes the rest.

A video approval stands for seven days at most. The command asks YouTube about each video that was not checked in the last 12 hours and renews its approval. A removed, private or blocked video, or one with another channel name, leaves the page. Without a clear answer the last approval stands until it ends, and the run says so. The same holds when YouTube refuses every video of a run, because it answers a blocked server that way. `--watch` repeats the run every 24 hours, and five minutes after a run that broke off. See [how the set is stored](../services/publication/README.md#approved-content).

## Local Verification

Run the [root verification commands](../README.md#verification). The [refresh tests](../tests/postgres/RefreshTests.cs) simulate a manufacturer and shop with local responses. The [worker command tests](../tests/postgres/WorkerTests.cs) run separate processes with temporary PostgreSQL. The expected totals are 515 EUR and 505 EUR, in that order. The server stops at the end of the test.

## Processes

Use PostgreSQL 18.7 and take a separate backup. The setup role needs permission to create roles and assume `catalog_migration`. Apply each migration once in numerical order in a single database. Resume at the first missing migration. Stop earlier service versions before upgrading. In particular, 005 removes application access to the previous direct sign-in function.

| Migration | Change |
| --- | --- |
| [001](../database/001_catalog.sql), [002](../database/002_accounts.sql) | Cluster roles, catalog, accounts, and private collections |
| [003](../database/003_refresh.sql), [004](../database/004_verified_catalog.sql) | Refresh jobs, evidence checks, and transactional replacement of the public view |
| [005](../database/005_access.sql) | Local credentials, verification, throttling, authenticators, and sessions |
| [006](../database/006_feed_validator.sql) | Keep the latest ETag even when a 200 response has the same body |
| [007](../database/007_directories.sql) | Directory grants, leases, and private review records |
| [008](../database/008_catalog_reads.sql) | Indexes and [targeted reads](../services/public-api/README.md#database-reads) |
| [009](../database/009_research.sql) | [Premium jobs](../services/intelligence/README.md), event history, and cost reservations |
| [010](../database/010_evidence.sql) | [Field evidence](../services/publication/README.md#evidence-and-revisions), review decisions and current hardware revisions |
| [011](../database/011_browse.sql) | [Catalog paging](../services/public-api/README.md#paging-and-filters) and indexed search keys. The migration creates the bundled PostgreSQL `pg_trgm` extension in a dedicated schema. |
| [012](../database/012_alerts.sql) | [Watches and in-app notifications](../services/accounts/README.md#watches-and-notifications) |
| [013](../database/013_advice.sql) | [Research evidence and budget checks](../services/intelligence/README.md#catalog-evidence) |
| [014](../database/014_catalog_checks.sql) | [Catalog checks from completed conversations](../services/publication/README.md#catalog-checks) |
| [015](../database/015_opinions.sql) | [Reviewed source documents](../services/publication/README.md#review-documents) |
| [016](../database/016_library.sql) | [Research history and refresh](../services/intelligence/README.md#history-and-refresh) |
| [017](../database/017_decision.sql) | [Decision evidence and measurements](../services/intelligence/README.md#decision-evidence) |
| [018](../database/018_preferences.sql) | [Private listening preferences](../services/intelligence/README.md#listening-preferences) |
| [019](../database/019_compatibility.sql) | [Reviewed device support](../services/publication/README.md#device-compatibility) |
| [020](../database/020_discovery.sql) | [Research document discovery](../services/intelligence/README.md#document-discovery) |
| [021](../database/021_membership.sql) | [Membership status and verified changes](../services/accounts/README.md#membership-status) |
| [022](../database/022_export.sql) | [Private account export](../services/accounts/README.md#private-account-export) |
| [023](../database/023_history.sql) | [Remove one history item](../services/accounts/README.md#remove-a-history-item) |
| [024](../database/024_chat_history.sql) | [Chat retention and cleanup](../services/accounts/README.md#chat-history) |
| [025](../database/025_sessions.sql) | [Active sessions and sign-out](../services/accounts/README.md#active-sessions) |
| [026](../database/026_page_grants.sql) | [Page and photo permissions](../services/public-api/README.md#database-reads) |
| [027](../database/027_photo_import.sql) | [Original photo import](#original-photo-import) |
| [028](../database/028_feed_health.sql) | [Feed timing](#feed-timing) |
| [029](../database/029_projection_rebuild.sql) | [Rebuild the catalog](../services/publication/README.md#rebuild-a-catalog) |
| [030](../database/030_reference_rates.sql) | [Reference rates](../services/publication/README.md#reference-rates) |
| [031](../database/031_catalog_text.sql) | [Reviewed catalog text](../services/publication/README.md#reviewed-catalog-text) |
| [032](../database/032_claims.sql) | [Publication decisions](../services/publication/README.md#publication-decisions) |
| [033](../database/033_hardware_identity.sql) | [Hardware identity](../services/publication/README.md#hardware-identity) |
| [034](../database/034_context_claims.sql) | [Opinions and notices](../services/publication/README.md#publication-decisions) |
| [035](../database/035_reassessment.sql) | [Updated research evidence](../services/intelligence/README.md#history-and-refresh) |
| [036](../database/036_operations.sql) | [Operation summaries](#operation-summaries) |
| [037](../database/037_payments.sql) | [Payment records and closed sales](../services/accounts/README.md#payment-records) |
| [038](../database/038_payment_summary.sql) | [Payment summary](#operation-summaries) |
| [039](../database/039_feed_replay.sql) | [Repeated feed events](#refresh-and-recovery) |
| [040](../database/040_photo_editing.sql) | [Optional photo processing](#original-photo-import) |
| [041](../database/041_research_providers.sql) | [Premium research provider selection](../services/intelligence/README.md#provider-selection) |
| [042](../database/042_discussion.sql) | [Product discussions and moderation](../services/accounts/README.md#product-comments) |
| [043](../database/043_offer_condition.sql) | [Separate listings by condition](#supported-product-list) |
| [044](../database/044_identity_sources.sql) | [Product sources and review playback](../services/ingestion/README.md#review-playback) |
| [045](../database/045_offer_context.sql) | [Preserve listing identity across alerts and recommendations](../services/accounts/README.md#offer-identity) |
| [046](../database/046_daily_coverage.sql) | [Daily source and media checks](#daily-coverage-and-continuous-intake) |
| [047](../database/047_regional_routes.sql) | [Regional references and feed bindings](#regional-references) |
| [048](../database/048_market_order.sql) | Extend the market order for directory matches and feeds with equal deadlines |
| [049](../database/049_current_prices.sql) | [Keep only current prices](../services/publication/README.md#current-prices) |
| [050](../database/050_model_suffixes.sql) | Preserve product suffixes and prioritize exact model codes |
| [051](../database/051_on_ear.sql) | Retain existing feed bindings and add on-ear routes before importing on-ear products |
| [052](../database/052_research_codes.sql) | Accept dotted model identifiers for research |
| [053](../database/053_connections.sql) | Read each connection field with its own proof |
| [054](../database/054_connections.sql) | [Submit connection evidence](../services/publication/README.md#catalog-checks) after daily intake |
| [055](../database/055_connection_queue.sql) | Find missing licensed pairs in the checks inbox |

Give each process its own login role and `CATALOG_DATABASE`. Keep credentials out of source files. Use `SSL Mode=VerifyFull` for remote connections. Use separate accounts for collection, publication, and reads. Service accounts must have no permission to administer the database, modify schemas, or grant source rights.

| Command | Database role | Operation |
| --- | --- | --- |
| `preview phone-path` or `preview opra` | None | Fetch one live public document and print its status, count, and digest |
| `discover` | `catalog_ingestion` | Refresh approved directory candidates for private review |
| `photos <variant>` | `catalog_ingestion` | Install one approved original into a managed photo directory |
| `enhance <variant> [--search]` | `catalog_ingestion` | Prepare a local JPEG for review |
| `collect` | `catalog_ingestion` | Fetch a due source and queue its validated contents |
| `publish` | `catalog_projection` | Check the source version and rights again, then update the projection |
| `expire` | `catalog_projection` | Remove expired field evidence |
| `notify` | `catalog_alerts` | Evaluate one due Premium watch per transaction |
| `verify` | `catalog_checks` | Check one pair of licensed field observations from standard input |
| `serve` | `catalog_reader` | Serve the read-only catalog on loopback |

Build from the repository root. Run the last three commands in separate processes, each with its role's connection string.

```powershell
dotnet restore worker/CatalogWorker.csproj --locked-mode
dotnet build worker/CatalogWorker.csproj --no-restore
dotnet worker/bin/Debug/net10.0/CatalogWorker.dll collect
dotnet worker/bin/Debug/net10.0/CatalogWorker.dll publish
dotnet worker/bin/Debug/net10.0/CatalogWorker.dll serve
```

`collect --once` and `publish --once` process at most one job. They return `idle` if no job is available. The continuous worker waits one second when idle and five seconds after a database error. Stop a worker with Ctrl+C. Pending jobs survive a restart when the database persists.

`serve` listens on `127.0.0.1:5080` by default. Set `CATALOG_PORT=0` to select a free port. The first output line gives the listening address. Point `CATALOG_PHOTOS` to the directory containing [reviewed originals](../services/ingestion/README.md#product-photos). Feed images require separate review. The public catalog API does not handle account sessions.

Before opening a listener, `serve` checks a single PostgreSQL target with an explicit database and login. Set `SSL Mode=VerifyFull` for every host except the literal addresses `127.0.0.1` and `::1`. This includes `localhost`.

Give the login only direct, inherited membership in `catalog_reader` without delegation. Keep other application schemas private. The check requires access to all five public read functions and rejects administrative roles, schema creation and table or column write grants in application schemas. Reader connections default to read-only transactions and keep their query plans from one request to the next. Two of them stay ready after a quiet time, each for up to an hour. Invalid configuration exits with code 2. A failed database check exits with code 1. Neither prints a listening address.

This startup check does not monitor subsequent permission changes or data freshness. Keep database permissions restricted and restart the reader after changing its login or role grants.

## Daily coverage and continuous intake

Run these commands as independent, supervised services. Start them on boot and restart on failure. Use a separate environment for each role. Never put a connection string in the command line. The examples assume a build from the repository root.

| Command after `dotnet worker/bin/Debug/net10.0/CatalogWorker.dll` | Login | Work |
| --- | --- | --- |
| `intake` | `catalog_ingestion` | Independent loops for approved feeds, discovery directories and resource status |
| `project` | `catalog_projection` | Independent publication and expiry loops |
| `notify` | `catalog_alerts` | Evaluate alerts against the published snapshot |
| `coverage --watch` | `catalog_observer` | Emit a summary at startup and every five minutes |

Use `CATALOG_DATABASE` for each processing role and only `CATALOG_OBSERVER_DATABASE` for coverage. Keep single-stage commands for maintenance. Use either the grouped commands or the equivalent single-stage commands. The database retains leases, pending changes, backoff and the next check across process restarts. The commands do not install a service, grant access, or enable a provider.

Choose the allowed cadence for each source. The default product interval is ten minutes. A directory is due every 24 hours. A successful source check does not change the original observation time of a price. See [refresh and recovery](#refresh-and-recovery) for response limits and retry handling. Each endpoint must deliver a complete snapshot within the documented bounds. Assign independent, non-overlapping partitions to stable source IDs with the same root for the same provider. Never send partial pages as successive complete snapshots.

### Reading the daily summary

Run `coverage` once to check availability. It returns 0 for a current snapshot with active product feeds, public products, a priced in-stock offer for Türkiye with a known delivered total, and no reported exceptions. Exit 3 includes diagnostic counts. Exit 1 indicates a failed read and 2 indicates a configuration error. Monitor both output streams of the continuous command. Page on a missing heartbeat or an attention message. A due task or a recently queued publication alone does not raise an alarm. Consumer timeouts and retry policy still apply.

- The expected set starts with existing and newly registered feeds and directories. Keys are digests. Withdrawn sources stay missing even when collection deletes the feed. An operator can inspect `operations.refresh_state` under the migration role. Retire only a reviewed key from `operations.refresh_target` after decommissioning the source. No summary can discover sources deleted before migration 046.
- `fresh`, `late`, `invalid`, `unchecked` and `missing` partition that set. Check age uses 24 elapsed hours. Public evidence retains its own expiration rules. Check `failing`, `blocked`, `overdue`, `invalidPending` and `missingReceipts` separately. An idle worker cannot certify freshness.
- `publicVariants` includes curated variants. `verifiedVariants` counts corroborated feed variants. `turkeyOffers` counts distinct variants with current stock and delivered totals in TRY for the TR market and destination. `expiredOffers` counts current authorized rows aged out at 30 minutes. No summary certifies complete photo or video coverage. The [review list](../services/ingestion/README.md) is separate from active feeds.

### Resource status documents

Enroll only an authorized HTTPS status endpoint in `ingestion.media_target` with the migration role. Bind its source, exact grant version, variant, market, reference and kind (`product`, `photo` or `video`). The source must allow reading, storage, commercial display and the relevant media or embed operation. A product or player page cannot substitute for a status endpoint. Each HTTP 200 response must have media type `application/json`, at most 4096 bytes and exactly these fields.

```json
{"Kind":"video","Product":"unit","Market":"TR","Reference":"clip","ObservedAt":"2026-12-20T00:00:00Z","Available":true}
```

Use a fresh UTC observation within the last day. The collector rejects mismatched identities, future, stale and out-of-order observations. A successful check is due again 24 hours after observation. On failure, backoff starts at five minutes, grows to six hours and respects longer Retry-After delays. A 200 response with `no-store` removes the registration. A 429 or 503 response schedules a retry without retaining the error body, even when that body carries `no-store`.

After a withdrawal, rotate the approval before an operator registers the same resource again. A new task ID clears the missing status only for an exact match on source, kind, variant, market, reference and endpoint. A replacement starts without a successful check. For a changed URL or reference, obtain fresh approval and review the prior obligation separately. Save the previous `obligation` digest before decommissioning. Retire only that reviewed digest with kind `media` from `operations.refresh_target`. Do not retire temporarily unavailable resources.

Continuous feed, directory and media workers check the grant and lease after acquisition and again when recording a response. They release database locks before HTTP. A withdrawal during transmission cannot undo a request already sent. Its response cannot renew coverage.

Inspect `mediaExpected`, `mediaMissing`, `mediaDue` and `mediaFailed` for registered resources. Zero enrolled targets means no status checks are active. Check `videoChecksDue` for playback reviews and `photoGrantsDue` for permissions that need attention within 24 hours. An availability observation never authorizes playback, changes an image, renews a license or publishes a claim. Review country restrictions and every source decision separately.

See the [coverage tests](../tests/postgres/CoverageTests.cs) for expired offers, grant loss, delivery retries and interruption recovery.

## In-App Notifications

Set `CATALOG_DATABASE` to the separate `catalog_alerts` connection. Run `dotnet run --project worker --no-restore -- notify` for continuous processing or append `--once` for a single watch. A pass returns `idle`, `evaluated` or `notified`. The next check for that watch is due after one minute. The worker cannot read account tables or deliver external messages.

Current offers require read, storage, commercial display and notification rights. The inbox checks eligibility again before returning any notification. The synthetic demo grant excludes notifications.

Launch, product updates, recurring issues, firmware and promotion dates require a separate review. A publisher registers the SHA-256 digest of each topic document with `projection.record_receipt` for that source and variant. A reviewer with `catalog_rights` checks both documents and their effective dates outside the service, then calls `rights.approve_notice` with both digests. A feed alone cannot approve a topic. Changes to either feed, grant, evidence expiry or product identity can suppress a notification. There is no automated claim that a document supports the topic based only on its hash.

## Original Photo Import

Review the [original and its license](../services/ingestion/README.md#product-photos) before recording a grant. For an approved variant and lowercase SHA-256 digest, the source key is `photo:` followed by the lowercase SHA-256 of the UTF-8 bytes of `variant:digest`. The current grant version must match the approval. Require read, storage, display, media and commercial rights. Search requires separate permission.

Use the ingestion connection and a pre-existing, trusted `CATALOG_PHOTOS` directory. Only import and optional preparation need write access. Set `CATALOG_CONTACT_SITE` to a public HTTPS project origin that provides a contact page, without a path, trailing slash or credentials. The origin appears in the outgoing HTTP header. Follow the [source identification policy](https://foundation.wikimedia.org/wiki/Policy:Wikimedia_Foundation_User-Agent_Policy).

Run this command only after authorizing the source. It can contact the approved server.

```powershell
dotnet worker/bin/Debug/net10.0/CatalogWorker.dll photos airpods-pro-3
```

The command accepts an exact variant ID. It tries approved sources in [review order](../services/ingestion/README.md#product-photos), skipping denied or unavailable sources. When a variant has several sources, it also resolves the best search-eligible file. Both routes can share the same original. It uses the embedded original URL, rejects redirects and checks dimensions and content digest. It releases the database connection during HTTP and rechecks the grant before staging and installing the file. The target is never overwritten. `stored` and `unchanged` return exit code 0. Review a `conflict` separately. An unavailable source or missing permission returns 1. Missing settings return 2. There is no automatic retry.

For an eligible lower-resolution original, grant `EditMedia` (2048) in addition to the original permissions and set `CATALOG_FFMPEG` to a trusted absolute FFmpeg executable path. Run `dotnet worker/bin/Debug/net10.0/CatalogWorker.dll enhance <variant>` with the same database and directory. Add `--search` to prepare the best eligible search source when its grant differs. The optional command accepts local bytes only. It checks the output by decoding it again before installation. The `soft-luma-v1` recipe applies mild denoising, proportional Lanczos scaling, a small contrast adjustment and luma sharpening. It limits enlargement to twice each dimension and the long edge to 4096 pixels. Larger sources stay unchanged. The worker releases grant locks during encoding and checks rights again before writing a separate file. No edit rights are inferred from display rights.

`original` leaves the original intact. `review` prints the two digests, dimensions and recipe. Both exit with 0. No output becomes visible until [visual review and approval](../services/ingestion/README.md#product-photos). A conflict, failed verification or permission loss returns 1. Missing configuration returns 2.

The running `serve` process picks up installed files on the next [photo scan](../services/ingestion/README.md#product-photos). Changing the embedded approval record requires a new build and restart. New requests still require a current grant. The import command leaves existing files in place. Apply the source retention policy to the directory and backups independently, including any staging file left after a process crash.

## Directory Discovery

After building the worker, run either preview from the repository root. Previews access the internet without a database. They print a count of source records. Two sources can contain the same model.

```powershell
dotnet worker/bin/Debug/net10.0/CatalogWorker.dll preview phone-path
dotnet worker/bin/Debug/net10.0/CatalogWorker.dll preview opra
```

| Source | File and license | Maximum response |
| --- | --- | --- |
| `phone-path` | [The Phone Path](https://thephonepath.com/data/), [headphones.json](https://thephonepath.com/data/headphones.json), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 2 MiB |
| `opra` | [OPRA](https://github.com/opra-project/OPRA), [database_v1.jsonl](https://raw.githubusercontent.com/opra-project/OPRA/main/dist/database_v1.jsonl), [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) | 24 MiB |

Review current terms before granting read, storage, and commercial use. Keep attribution, modification notices, and any share-alike requirements with the source. The directory adapter extracts source IDs, brands, models, types, and optional evidence links. It discards EQ settings, images, prices, and raw bodies. These candidates never enter the public API through discovery.

For an authorized temporary database only, use `catalog_rights` for the grant and review query. Choose a higher grant version for an existing source. Changing the version clears its candidates.

```sql
SELECT rights.change_grant('phone-path', 1, 224, now() + interval '1 hour');
SELECT rights.change_grant('opra', 1, 224, now() + interval '1 hour');
```

Use the ingestion connection for these commands. Run the first command once per due source, or run the second continuously.

```powershell
dotnet worker/bin/Debug/net10.0/CatalogWorker.dll discover --once
dotnet worker/bin/Debug/net10.0/CatalogWorker.dll discover
```

Check the result with `SELECT source, count(*) FROM ingestion.review GROUP BY source`. A successful import returns `imported`. The next refresh is due in 24 hours. An unchanged response renews confirmation. With no due source the worker returns `idle` or waits 60 seconds in continuous mode. Requests time out after 45 seconds. Leases expire after 90 seconds. Candidates disappear from review when rights expire or confirmation reaches 48 hours.

The worker refuses empty input, over 20,000 items, duplicate IDs, more than a 20% drop in count, or any missing prior OPRA ID. Review legitimate removals before granting a new version. See [directory tests](../tests/postgres/DirectoryTests.cs).

## Source Approval

Verify access, storage, public display, search, and commercial use permissions separately. This connector requires all five. Alerts need additional permission. A history grant never enables storage of past prices. Record the grant, source root, and shipping terms. Assign the same root ID to mirrors from the same supplier. Each feed covers one brand, market, delivery country, and currency. Use separate endpoints and grants for different markets.

The following example is for a test database. The reserved `.example` address has no live feed. A valid document alone confers no rights. Register the grant before the source in an authorized migration session.

```sql
BEGIN;
SET LOCAL ROLE catalog_migration;
SELECT rights.change_grant('maker', 1, 1 | 4 | 32 | 64 | 128, now() + interval '1 hour');
INSERT INTO ingestion.feed
    (source, grant_version, endpoint, root_key, evidence_ref, manufacturer, brand,
     market, ship_to, currency, interval_seconds)
VALUES
    ('maker', 1, 'https://maker.example/catalog', 'factory', 'test-permission-1',
     true, 'Sample', 'DE', 'FR', 'EUR', 600);
COMMIT;
```

[Usage](../contracts/Catalog.cs) defines the flag values. The commercial-use permission applies regardless of revenue. For a removed offer, only the latest observation time and digest remain to prevent stale offers from returning. To reuse a source for a new organization or purpose, revoke the existing grant and register a higher version.

### Regional references

Use [the source review](../services/ingestion/README.md#store-and-review-candidates) to prepare a UTF-8 JSON array. Pass that array as parameter `$1` below under `catalog_rights`. Run the query after each directory refresh. It reads the current private review view, including the original directory ID, timestamp and digest. Expired or revoked material drops out. Brand and model matches are leads only. Confirm the exact revision and option before using any link. Keep the directory attribution and license from [Directory Discovery](#directory-discovery) with the result.

```sql
SELECT reference, directory, external_id, checked_at, digest
FROM ingestion.directory_matches($1::jsonb);
```

Keep all sales routes inactive until the permissions above and two real structured feed endpoints are documented. A product page, PDF, link credit or successful GET supplies no grant. Never use a page as the feed endpoint. Each approved feed must have the same host as its product links. Group complete snapshots by brand and feed. An unpriced manufacturer record can corroborate several markets. Each seller feed has a separate market, destination and currency. The default local destination in a reference is a proposed scope. Confirm actual shipping separately.

In the same migration transaction that registers the two feeds, bind every reviewed row before commit. Use bound parameters for the manufacturer source ID, independent seller source ID and one JSON object from the array. A failed binding must roll back registration. Do not register these feeds through the unscoped example alone. Registration rejects more than 2,000 rows per feed. Count each manufacturer product, each single sales page or each separately linked condition as one row. Split large catalogs into complete, disjoint feeds before registration. Keep one source root per supplier across partitions.

```sql
SELECT ingestion.bind_route($1, $2, $3::jsonb);
```

- For JSON-LD, both feeds must include the exact product URL, variant ID, brand, model, form and part number for each binding. A manufacturer document can describe several variants. A seller page must identify just one. Send the seller page as both product and offer URL for a single listing. An absent condition stays unknown.
- For several conditions of one product, add an approved `offers` object to the reviewed row before binding. For example, `{"new":"https://shop.example/new","used":"https://shop.example/used"}` maps exact conditions to distinct links on the same host. Keep the common seller product URL. Each link belongs to one variant. Unapproved links, missing variants, missing conditions, repeated conditions and unexpected products reject the entire replacement. A single unqualified sales page accepts one offer only. They never refresh the age of the last offer.
- The worker still uses `intake` and `project`. Only due feeds compete. TR has a 60-second head start. At equal adjusted times older jobs win. Equal deadlines follow TR, DE, GB, NL, ES, IT, SG, ZA, US, BR, CA, AU, then other markets. Directory matches use the same priority. A domestic currency is a routing hint. Stock and cross-border delivery require separate seller evidence.
- After a grant rotates, re-register its feed and repeat all bindings in one transaction. Reference fingerprints prevent a partially rebound feed from running. The unchanged partner retains its current grant and publication. Use new source IDs for a different snapshot scope. Retire old obligations only after a deliberate review.

### Merchant RSS

Use [MerchantRss](../services/ingestion/MerchantRss.cs) for an approved, complete seller snapshot. The manufacturer feed still uses JSON-LD. A store must authorize access and reuse of the exact endpoint. Keep credentials, personal links, XML exports and samples out of public references. This connector has no login flow. Never register a signed URL, a data feed key in a path or an affiliate redirect.

1. Confirm that the store follows the [RSS 2.0 product format](https://support.google.com/merchants/answer/14987622) and the observation rules below. Verify brand, destination, currency and the rights record. Set the permitted refresh interval. A daily check alone cannot keep prices current throughout the day.
2. Add `"sellerFormat":"merchant-rss"` and the exact `offers` map to every seller row before calling `ingestion.bind_route`. For example, a store with just one new listing can use `"offers":{"new":"https://shop.example/item"}`. Each condition has a unique link. Never infer condition from an empty field. Keep one format per feed and register the complete set atomically. An unbound JSON-LD source cannot switch to XML by changing a response header.
3. Use `intake` and `project` as above. Verify both grants, each source receipt, the visible variant, seller URL and observation time. Check the final delivered cost separately. A successful coverage summary alone does not establish the origin of a listing.

The supported subset uses RSS 2.0, namespace `http://base.google.com/ns/1.0` and a single channel. Use `application/rss+xml`, `application/xml` or `text/xml`. Each item must include a unique `g:id`, exact `g:brand` and `g:mpn`, valid `g:gtin`, direct `g:link` or `link`, `g:price` with currency, `g:condition` (new, used or refurbished) and `g:availability` (in stock or out of stock). The reviewed binding supplies the exact model, form and product page. Report an unavailable item explicitly. Never replace the snapshot with a partial page. Bundles, multipacks and promotional prices need separate review.

The seller must supply a channel `lastBuildDate` and attest that each item `pubDate` records the actual price observation. Use RFC 1123 GMT dates. An upload timestamp alone is insufficient. The worker rejects future observations, observations later than the build, and observations at least 30 minutes old. HTTP 304 does not change the original observation time. The optional single `g:shipping` group contains a destination `g:country` and a `g:price` in the same currency. Out of stock records zero units. In stock provides no unit count. Tax and delivery confirmation remain unknown, so this format alone cannot establish a delivered total or trigger a price alert that requires one. See [merchant tests](../tests/postgres/MerchantTests.cs).

## Supported Product List

This [ItemList](https://schema.org/ItemList) profile expects a complete list in one response. The example uses [Product](https://schema.org/Product) and its optional [Offer](https://schema.org/Offer). The feed contract includes `shipping`, `tax`, `deliveryConfirmed`, and UTC update timestamps. Delivery and costs stay unknown when the seller cannot supply the required information.

```json
{
  "@context": "https://schema.org",
  "@type": "ItemList",
  "dateModified": "2026-01-01T12:00:00Z",
  "numberOfItems": 1,
  "itemListElement": [{
    "@type": "Product",
    "gtin": "4006381333931",
    "mpn": "A1",
    "brand": { "name": "Sample" },
    "model": "Aurora 1",
    "category": "Over-Ear Headphones",
    "offers": {
      "@type": "Offer",
      "dateModified": "2026-01-01T11:59:00Z",
      "url": "https://shop.example/item",
      "priceCurrency": "EUR",
      "price": 500,
      "shipping": 15,
      "tax": 0,
      "inventoryLevel": { "value": 3 },
      "deliveryConfirmed": true
    }
  }]
}
```

- This example represents a shop. A manufacturer can omit `offers` when confirming the product only. The product URL domain must match the source domain. The connector does not open product URLs.
- Use a product-level `url` for the exact model page and a separate `url` on each offer. A single product can contain one offer or an array of up to four. Multiple offers require distinct conditions and distinct sales links. See [store review](../services/ingestion/README.md#store-and-review-candidates).
- A GTIN is a string with 8, 12, 13, or 14 digits and a valid check digit. Short forms are padded to 14 digits. All supplied values in `gtin`, `gtin8`, `gtin12`, `gtin13`, and `gtin14` must agree after normalization. The check digit verifies the number format. Manufacturer code, brand, model, and form must also agree. Supported categories are `Over-Ear Headphones`, `In-Ear Headphones`, and `True Wireless Earbuds`. Other categories need review.
- Empty, partial, duplicated, or invalid documents cannot replace the last snapshot. The same applies above 2 MiB or 2,000 products. A product omitted from a new list loses that source's current evidence. Register complete lists without mixed categories.
- Corroboration requires a manufacturer and a second document with a different source root, domain, and normalized content digest. Changing titles or order is insufficient. Identical lists count as a single piece of evidence even if they come from independent sources. A conflict excludes the product from the public catalog. Personal collection records remain.

## Refresh and Recovery

Normal collection queues the next revision. A restored delivery can occupy the source's only queue slot. After migration 039, each pass runs normal publication first, then releases at most one unlocked slot for a repeated delivery. The source, grant version, revision and event ID must match an existing receipt. The receipt contains no document digest. It requires a current grant and a supported schema. A revision gap or an unproven event stays queued. Cleanup keeps the normal result, including `idle`, and adds no publication or timing sample. A later collection can submit the next revision.

The collector connects directly to the approved HTTPS address. The connector disables cookies and proxies. It rejects redirects, private network destinations, and query parameters. This version requires a public IPv4 address. Product timestamps come from the source's UTC observation. A 304 confirms the same content and preserves the price timestamp. Offers leave current results after 30 minutes. Evidence expires after two days without confirmation.

The collector allows one download per source at a time. Downloads have a 15-second timeout and jobs have a 45-second lease. Another worker may take a job after the lease expires. The expired worker's result is rejected. For 429 and 503, the scheduler uses the longest delay from Retry-After, the source interval, and backoff. A gap in one source does not stall others. Publication, replacement of current prices and queue acknowledgment use one transaction.

A grant version change removes the affected feed record, claims, queued document, and samples. Expired rights disappear immediately from reads. The next collection cycle performs physical cleanup. A 200 or 304 response with `Cache-Control: no-store` removes the feed record. Reactivation needs renewed approval.

Use an authorized session to monitor jobs without printing prices or credentials.

```sql
SELECT source, status, failures, published, checked_at, next_at, lease_end
FROM ingestion.feed ORDER BY next_at;
SELECT source, revision, occurred_at FROM ingestion.outbox ORDER BY occurred_at;
SELECT c.id, count(*) AS claims FROM projection.live_claim c
WHERE NOT EXISTS (SELECT FROM projection.verified v WHERE v.id = c.id) GROUP BY c.id;
```

`invalid` means a format or scope error. `conflict` means different content at the same timestamp. `older` means the document timestamp regressed. `rejected` means a validation failure before publication. The worker does not persist invalid content or log document bodies or credentials. The scheduler retries after the source issue is corrected.

## Feed Timing

Run `SELECT * FROM projection.feed_health` with the publication connection. Each queued snapshot has an event ID, a correlation ID, the type `feed.snapshot`, a source, a revision, a schema version, a grant version and a queue timestamp. Migration 028 supplies the type and correlation ID for existing events. Apply it while the workers are stopped. Adding the default can rewrite the queue.

- `pending` counts all queued events. `blocked` includes grant, revision and schema mismatches. Waits for row locks contribute to `oldest` and `overdue` even if an event is eligible. The overdue threshold is 15 seconds.
- `queue_p95` measures time from queue insertion until the publisher holds the required locks. `receipt_p95` includes processing through removal of the event. Both exclude commit and delivery to an HTTP client. A separate end-to-end check must match the expected product and price in a response.
- The database keeps 1,024 rotating slots with durations and an acceptance flag. A rollback can skip a slot. `published` and `rejected` count the occupied slots, including invalid timings. A committed rejection counts separately from the next attempt. An unchanged document, a rolled back transaction or a withdrawn grant adds no sample.
- `samples` counts valid timings. Empty percentiles are null. Inspect `invalid_pending` and `invalid_samples` for clock anomalies. An event with a finite future time can still publish after validation, with its confirmation time capped at the start of processing. A nonfinite timestamp is rejected. Investigate overdue or blocked work even when completed samples are fast.

## Operation Summaries

Migration 036 creates a non-login role called `catalog_observer`. Migration 038 adds a payment summary to the two existing functions. Use a separate, unprivileged login with inherited membership in that role alone. Set `CATALOG_OBSERVER_DATABASE` with an explicit host, database and username. Use `SSL Mode=VerifyFull` outside loopback. Keep the connection string out of command history. The commands ignore `CATALOG_DATABASE`.

Each command checks the login before reading the summary. Direct or inherited privileges on application tables, views or individual columns stop the command with exit code 1 and empty standard output. The check covers the named application schemas and new schemas managed by the migration role. It does not continuously monitor grants after the check.

| Command | One JSON document |
| --- | --- |
| `dotnet run --project worker --no-restore -- stats` | Queued jobs, running jobs including expired leases, expired chats awaiting cleanup, due watches for active members, authorized feed checks and [publication timing](#feed-timing). `feeds.pending` counts authorized feeds with an event under their current grant. `publication.pending` includes the entire backlog, even events that have lost permission. |
| `dotnet run --project worker --no-restore -- costs` | Counts and whole millionths of a US dollar across all retained reservations, including charges after account removal |
| `dotnet run --project worker --no-restore -- payments` | Purchase counts, oldest valid pending age, reconciliation differences, refund mismatches and current dispute counts |

Expired chats are excluded from queued and running counts. Oldest age uses valid times only. A missing age or percentile is null. A feed with no check, an invalid check time, or a check at least two days old has a separate count. Failing feeds can overlap those counts.

Run `costs` on demand. It scans the reservation ledger. `spentMicros` combines settled and partially settled charges. `reservedMicros` holds reserved ceilings. `observedMicros` sums reported amounts still awaiting reconciliation and is null when none are known. Check `unknownAmounts` for missing amounts. Do not add these figures together as a bill.

Run `payments` on demand with restricted access. It scans retained payment records, including those detached from an account. A refunded purchase still counts as captured. Future and infinite pending timestamps increase `invalidPendingTimes`. Without a valid pending timestamp, `oldestPendingSeconds` is null.

Each distinct reconciliation receipt counts once. A currency difference takes precedence over an amount difference. These historical counts can remain after reconciliation. `refundMismatches` counts purchases whose recorded refund differs from the sum of their refund entries. Disputes count once per provider and case at the highest revision. The command reports no amounts or identifiers and changes no balances or access.

Exit 0 prints one validated summary. Exit 2 indicates a configuration error. Exit 1 indicates an unavailable summary. An error produces no summary. See [command and access tests](../tests/postgres/OperationsTests.cs).

The `Catalog.Worker` meter emits `catalog.worker.runs` and `catalog.worker.duration` in seconds for refresh, publication, discovery, expiry and notification attempts. The only labels are operation and outcome. `notified` means an inbox transition was recorded. `evaluated` means a check completed without a new notification. Process counters reset on restart. Attach a [metrics listener](https://learn.microsoft.com/en-us/dotnet/core/diagnostics/metrics-instrumentation) to consume them. No remote exporter is configured.

Duration buckets include 0.25, 0.30 and 0.35 seconds. Collectors may override [instrument advice](https://learn.microsoft.com/en-us/dotnet/api/system.diagnostics.metrics.instrumentadvice-1.histogrambucketboundaries). Use raw request durations for acceptance percentiles. Worker time is separate from API latency.

## Limits

Free text, forum comments, sound descriptions, measurements, and images require separate usage rights and verification. List and search reads still scale with the eligible catalog size. Large catalogs, high traffic, and uninterrupted production operation have no measured target. Before public deployment, test load, restoration, and network egress controls separately.
