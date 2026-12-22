# How a catalog request reaches its evidence

## Service map

```text
Browser
  HTTPS -> Accounts / WebGateway
              private routes -> account session -> restricted SQL functions
              document routes -> loopback React Router renderer
              public JSON and JPEG -> loopback catalog API -> published snapshot
Sources -> ingestion -> revisioned outbox -> publication -> projection and grants
Member -> research request -> reservation -> worker -> private report and events
```

The [web client](../services/web/README.md) has one browser origin. Both loopback upstreams must be configured together. Leave both unset for the standalone account service. Send no account credentials to the public catalog or product sources. Avoid arbitrary proxy destinations.

| Boundary | Owns | Handoff |
| --- | --- | --- |
| [Web](../services/web/app/routes.ts) | Routes, rendering, local selection, focus | Typed API responses, per-session private state |
| [Gateway](../services/accounts/WebGateway.cs) | Allowed route, method, body, upstream status and media type | Configured loopback destinations only |
| [Shared HTTP](../services/http/PhotoRequest.cs) | Wire syntax shared by both ingress paths | A literal photo purpose or no query |
| [Catalog endpoints](../services/public-api/CatalogEndpoints.cs) | Route selection, error mapping and operation dispatch | Typed operation and cancellation |
| [Request parsing](../services/public-api/CatalogRequest.cs) | Query, body, destination, evidence and photo scope | CatalogRead request |
| [Data access](../services/public-api/PostgresCatalog.cs) | Database reads with a consistent version pair | Published snapshot |
| [Presentation](../services/public-api/CatalogView.cs) | Language, currency, facts and visible source metadata | [Public contract](../contracts/public-api.yaml) |
| [Photo selection](../services/public-api/PhotoSelection.cs) | Cover, detail order, search fallback and authorization | One variant at one instant |
| [Photo delivery](../services/public-api/PhotoDelivery.cs) | Concurrency, file read, revalidation and response headers | JPEG only after authorization |
| [Accounts](../services/accounts/README.md) | Authentication, collection, discussion, history, membership, export | [Account contract](../contracts/accounts-api.yaml) |
| [Ingestion](../services/ingestion/README.md) | Source records, variant, market, lease and validation | Grant-bound revision |
| [Publication](../services/publication/README.md) | Conflict checks, current quotes, rights and checkpoint | Public read model |
| [Research](../services/intelligence/README.md) | Provider selection, evidence and budget | Private, revocable results |
| [Operations](../worker/README.md) | Role-specific entry points, refresh and expiry | Limited counters without payloads |

## Two concrete paths

**Catalog.** A browser opens `/tr/catalog?market=TR&shipTo=TR&currency=TRY`. The renderer requests public data. CatalogQuery validates context. BrowseRequest parses filters and cursor. The reader fetches the page and, where needed, the matching photo grants. A version mismatch must not mix rows. Use the same context and publication and rights versions throughout a view. Change any one and clear earlier detail state before drawing the next frame. Search may use a different photo from normal browsing. Search eligibility has its own check.

**JPEG.** Resolve `/media/products/{id}/{hash}.jpg` at the origin root. A missing query selects the ordinary path. The exact string `?purpose=frame` requires framing rights. Both ingress paths reject other parameters, duplicates and extra pairs. Under load the catalog can first reject with 503 before identifying any file. Hold one of four download slots until completion and release it even on cancellation.

1. Find the requested hash in this variant's approved originals and presentations.
2. Select a current cover. Allow at most eight authorized detail views and only with a cover. A detail view is not a search result.
3. Check current variant, digest, applicable grant, time and editing permission. Read the file with request cancellation.
4. Read the rights again. For a frame, processed image or detail, also reject a replaced photo set. A changed or expired authorization prevents delivery. Only then attach the license and source links.

| Result | API behavior | Client behavior |
| --- | --- | --- |
| 200 | JPEG and license and source links | Render and credit the matching view |
| 400 | Invalid query, problem response | Correct the URL without retrying as an original |
| 404 | Unknown, missing or rejected, no JPEG or source Link | Clear the stale image |
| 409 | Incompatible catalog cursor | Start that list again |
| 502 | Gateway rejects a failed or invalid upstream response | Keep private data out of diagnostics |
| 503 | Capacity, storage or snapshot unavailable | Show temporary failure. Do not invent an empty collection. |

The direct catalog and gateway can encode problems differently. Never infer permission from a cached URL or a visible credit. Bytes already delivered cannot be recalled.

## Trust, failures and operations

* Recheck member identity and CSRF on state changes. Scope asynchronous writes to the original session. Never send a success notice into a replacement account. Limit export freshness and keep private responses out of shared caches.
* Check the paid right again before dispatch and settlement. Reserve the approved ceiling once. Reconcile observed costs independently of report visibility. Leave sales closed without a selected price and provider. A source outage cannot unlock paid access.
* Retain a last valid quote only while fresh and authorized. An out-of-order feed cannot overwrite a newer revision. Treat an absent price and a zero price separately. See [retention](../ddd.md).
* Distinguish process startup, database access and request readiness. Verify effective role privileges before serving. Use one configured database destination and VerifyFull for non-loopback connections as required by the service. Secrets stay outside docs and logs.
* Keep metrics bounded by operation and terminal state. An aborted connection before headers is not a successful 200. Never export raw provider diagnostics, database host names, user identifiers, cookies or query text.
* Preserve provider, publication and UI behavior separately in tests. A loopback failure cannot validate a real provider. A successful response proves neither a license nor a merchant relationship.

## Verification and release

Run the [repository checks](../README.md#verification) against isolated test data. Exercise the exact route through both ingress points. Use [photo cases](../services/ingestion/tests/PhotoChoiceChecks.cs) for grant loss, ninth view, cover loss, malformed queries and expiry. Use [gateway cases](../tests/postgres/WebGatewayTests.cs) to verify that an invalid request never reaches the upstream. Compare wire examples with OpenAPI. Regenerate clients, review changed schemas, verify role boundaries and rehearse data changes on a separate instance.

Ship a compatible reader before enabling new writes. A previous reader is eligible for rollback only if it blocks revoked assets and still serves a valid control. The schema inventory is a clean-install check. It cannot certify upgrades, recovery or a complete integration run.
