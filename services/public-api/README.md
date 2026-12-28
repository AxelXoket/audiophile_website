# Catalog API

Pass the language, seller market, shipping destination, and currency separately as defined in the [OpenAPI contract](../../contracts/public-api.yaml). For example, use `lang=en&market=DE&shipTo=FR&currency=EUR`. The API validates the format of country and currency codes. It returns an empty list when no offers match.

Each successful JSON response includes `asOf` and `displayUntil`. Stop displaying the result at the earlier of a withdrawal and this exclusive deadline. It covers the page window, photo grants, supporting evidence and current quote freshness. A deadline does not guarantee that a grant will remain active.

## Photo delivery

A JPEG URL accepts no query or exactly `?purpose=frame`. Any extra pair, unknown purpose or repeated parameter produces a bad request. The [delivery policy](../../docs/architecture.md) covers the different permissions, busy response and removal behavior.

## Reference prices

On offers, add `sourceCurrency=EUR` to `lang=en&market=DE&shipTo=FR&currency=TRY` to see EUR quotes with an informational TRY estimate. Without a distinct source currency the response retains its original shape. An estimate never changes the seller's quote, total, delivery section or stock. Converted results cannot trigger price alerts or change catalog ordering.

Use the [approved direct rate](../publication/README.md#reference-rates) available at the time of the request. The source must still permit display. The estimate includes its source, publication time, factor and validity window. Missing rates leave `estimate.price`, `estimate.total` and `estimate.rate` null. Missing charges or unconfirmed delivery leave the total unknown. The price and complete native total each round once to the configured target precision, with ties going to the even digit. These are reference amounts. Sellers and payment providers set the actual charge.

- `GET /api/v1/products` and `GET /api/v1/filters` combine choices within a field and intersect choices across fields.
- `GET /api/v1/search?q=HE1K+Stealth&lang=en&market=DE&shipTo=FR&currency=EUR` resolves a model abbreviation. When a query of at least five characters has no exact match, the API tries a single-letter correction. Digits are preserved. Search results hide prices for sources that have no search permission. Model names come from the verified catalog.
- `GET /api/v1/products/{id}` returns a variant. Its subpaths are `offers`, `price-history`, and `measurements`. The demo has no measurements. Each offer is classified as domestic, confirmed import, or another market.
- `POST /api/v1/comparisons` accepts two to five distinct IDs in order, for example `{"ids":["s12-pro","he1000se"]}`. The API does not save the selection.

Every JSON answer has an `ETag`. An open page sends it back in `If-None-Match` and learns with 304, or with 412 on a comparison, that the content still holds. The tag covers the data, both versions and a deadline that evidence sets, once it is more than 15 seconds nearer than the usual five minutes. The times of the read and `nextCursor` are no part of it. The short answer never moves `displayUntil`, so read the whole answer again before that time.

Shared caching is disabled for all responses. The deprecated price-history route returns an empty list for existing products, including sources that granted history rights. Alerts use the current offer. The [HTTP checks](tests/ApiChecks.cs) start a real server on a temporary local port. See [Verification](../../README.md#verification).

## Product sources and offers

Migrations 043 and 044 carry the declared item condition and the references supporting a model. Each entry in `identitySources` identifies a current feed and its check time. A matching seller can include a product link. A missing manufacturer link stays absent. Feed endpoints stay private. Curated records without references have no external attribution.

Read `lowestOffer` together with `lowestTotal`. The source, condition, observation time and optional link refer to the same in-stock offer with a known delivered total. Unknown condition never implies a new item. The minimum spans all eligible conditions for the requested destination. It is not a new-only price.

Product details may include up to eight extra photos in `gallery`. Each angle has its own approval, source and license. A comparison frame requires a reviewed mask and a fresh JPEG read with `?purpose=frame`. Losing editing rights hides the mask and closes that read. The separately licensed original may remain available.

## Catalog text

With [migration 031](../../database/031_catalog_text.sql), PostgreSQL search prefers matching names and model codes that pass the filters. If none qualify and the query contains no digits, all terms left after stemming and stop word removal must match a single approved description, keyword list or review excerpt in the requested language. For example, `GET /api/v1/search?q=bass+comfort&lang=en&market=DE&shipTo=FR&currency=EUR` can match an approved English description. Model searches keep decimal digits in their original script and require the complete number sequence. Search ignores operators and does not translate between languages. The in-memory demo only searches catalog identifiers and names.

Detail and comparison responses may include `editorial` with up to three [reviewed entries](../publication/README.md#reviewed-catalog-text). Render each body as plain text with its source link and license. Never display an expired entry. Lists and search results omit the text. When a search cursor expires or the catalog changes, restart from the first page after HTTP 409.

Product lists, searches, details, and comparisons include a `photo` field. When present, `photo.url` points to the selected JPEG on the same server. Use its `width` and `height` for layout and preserve the aspect ratio. For resolution labels, use `photo.original.width` and `photo.original.height`. `photo.original.sha256` identifies the source. Show an “Enhanced” label and disclose the processing when `kind` is `enhanced`. For `original`, `processing` is null. Keep the [license and source](../ingestion/README.md#product-photos) visible with the photo.

Use `GET /media/products/{id}/{hash}.jpg` from the server root. A 200 response includes both links in the `Link` header. A missing or withdrawn photo returns 404. An enhanced JPEG requires an approved original and current edit rights. Both 404 and 503 return `application/problem+json` without photo links. Do not cache these responses.

Direct downloads check the current grant and model before reading the file. The reader verifies the digest and checks access again before writing the response. A later withdrawal cannot retract bytes already sent. Missing or withdrawn content returns 404. An unavailable catalog view returns 503.

Each server accepts four concurrent photo downloads through the response write. At capacity, every matching photo route returns 503 before looking up the key. With a 16 MiB file limit, up to 64 MiB of JPEG bytes can be in active responses. This excludes transport buffers, other requests and memory awaiting collection.

## Paging and Filters

Use `limit` from 1 to 50 on product and search pages. The default is 24. `total` counts the matching models on all pages. A row names the driver, the enclosure, the weight and the connections of a model, and the page of the model names every value. Name a page with `page`, from 1 on. It opens the list as it is now, so a change of the list does not end it. A page after the last one returns no model and the same `total`. To read all pages of one version of the list, pass the returned `nextCursor` as `after` with the same query until the server returns null. `page` and `after` together return 422. A changed request returns 422. An expired page, an unknown position or a changed publication or rights version returns 409. Start again from page one on 409.

Repeated values of `brand`, `form`, `driver` or `enclosure` are alternatives. Combine different filters to narrow the results. `maxWeight` uses grams. Field filters require a [published value](../publication/README.md#evidence-and-revisions) and search permission. `maxTotal` requires a confirmed, in-stock offer with all delivered costs in the requested currency. `inStock=true` requires positive stock. `sort=price-asc` places unknown totals last. Filter options come from the entire matching set.

## Device Support

After [019](../../database/019_compatibility.sql), product detail and comparison can include `compatibility`. Each result describes one [reviewed setup](../publication/README.md#device-compatibility). The API returns up to 24 results per product, ordered by the older timestamp in the most recent independent pair. The `truncated` flag indicates additional results. A null value means no confirmed results are shown. Lists and search always return null.

Check the hardware revision, device model, platform, OS version, firmware, test region, companion app and version, transport and feature setting together. The test region is independent of the delivery country. Version codes are exact. A result for `14.1` says nothing about `14.10`. No listener device data is collected. Two approved sources with different roots, hosts and document digests must agree. A conflicting approved observation hides that result until reviewed. A missing result means unknown. Only an explicit negative pair yields `supported: false`.

## Database Reads

After [015](../../database/015_opinions.sql), detail and comparison responses include `reviews` with approved expert and community links, dates, hardware revision and license. The API selects distinct URLs from up to 120 recent eligible observations per product. A source needs display permission. Browse returns an empty list. These are individual links. [Private research](../intelligence/README.md#review-evidence) applies additional permissions and groups observations.

After [065](../../database/065_opinion_groups.sql), the same responses may include `opinions`. Each group names one topic and one setting with separate positive, mixed and negative counts. A person, a document and a digest count once per group. So does a review site. A forum does not, from [070](../../database/070_forum_voices.sql) on: each of its writers counts. Every counted document keeps its link, date and license. It may carry an approved `summary` in the requested language. A document does not carry its own position, although a group of one or a unanimous group reveals it. The counts cover the 120 most recent reviewed records. A reader of the earlier contract can ignore the field. When one document of a group expires, the group stays closed until the next read counts it again. From contract 1.22.0 a link may also be a post address of `forum.headphones.com` or `www.audiosciencereview.com`, as [066](../../database/066_opinion_post_addresses.sql) allows. From contract 1.23.0 a group may count the topic `tone`, and a link may name one post of `www.computerbase.de`, `www.ozbargain.com.au` or `forum.mp3store.pl`, as [069](../../database/069_opinion_tone_and_forums.sql) allows. From contract 1.26.0 a document may name in `posted` the day it was written, which [075](../../database/075_opinion_day.sql) stores. `observedAt` stays the last look at it. Apply the migration before the reader.

After [072](../../database/072_list_prices.sql), every product carries `listPrice`: the price that its manufacturer lists for the requested market, else for the whole euro area, else the first one in euros, else in dollars, else of another country. A record without an amount only says why there is none, so it comes last. The API never converts a price and shows its country and day. It ends 90 days after that day at midnight UTC, which can shorten `displayUntil`. Offers, `lowestTotal`, sorting and filters ignore it. Apply the migration before the reader: a reader without it answers null.

[053](../../database/053_connections.sql) publishes three independent categories in `fields`. Use `device-plug` for the device end, `headphone-plug` for the headphone end and `wireless` for radio or infrared links. A model can support both cable and wireless audio. Missing fields mean unknown. A connector alone says nothing about feature compatibility or charging.

Record each complete set on the current hardware binding. For example, `3.5mm+4.4mm` is one device-end claim. Use one to six distinct codes in ascending ASCII order. One reviewed document, or two approved sources with distinct roots, hosts and document digests, must name the full set. Never combine partial lists. Browse and search also require search permission. Withdrawing one field does not revoke the others. Apply the migration and update readers before recording these categories.

[054](../../database/054_connections.sql) adds connector families listed in [the public contract](../../contracts/public-api.yaml). Keep headphone sockets separate from amplifier plugs. Use the generic mini XLR code when the pin count is unknown. A recessed two-pin socket does not imply compatibility with every flat cable. Never infer a connector from an adapter. Each display grant needs a nonblank license and both versions in 1..9007199254740991. Older invalid grants are hidden. Withdrawal remains possible.

[read_model.detail](../../database/010_evidence.sql) adds approved fields to the same snapshot for detail, measurements and comparisons. Each field includes the hardware revision, units, sources, license versions and dates. A curve preserves zero values. Missing evidence yields an empty array. Only overlay curves of the same kind when neither lists the other variant in `incompatibleWith`. Check [measurement limits](tests/EvidenceChecks.cs) before rendering a comparison.

The HTTP service uses [read_model.browse](../../database/011_browse.sql) to select a page or filter options. PostgreSQL computes search keys on publication. Trigrams narrow the possible spellings before a single edit is checked. The order ends with the unique variant ID. [read_model.slice](../../database/008_catalog_reads.sql) reads selected variants and destination-specific offers at the same statement timestamp. The full catalog view remains available for snapshot checks. From [076](../../database/076_list_speed.sql) on, a document is compared only with the others about the same value, and a list reads only the values that its cards or filters use. [077](../../database/077_page_numbers.sql) reads `page`. Apply the migration before the reader: without it, every number opens the first page.

Apply [026](../../database/026_page_grants.sql) and the subsequent migrations through [040](../../database/040_photo_editing.sql) before starting this reader. Older readers omit photos after the migration. The first query returns grants for the selected offers. When a reviewed original matches a product, one additional query resolves photo permissions for the page and rechecks every selected variant. A change to the publication or rights version, or loss of a selected variant, returns 503 without product data. Photo permission alone can expire without a version change. In that case the product remains visible, its former JPEG returns 404 and the next eligible image can take its place. A new grant version requires fresh approval, even for a return to the original. Search also requires permission to show the photo in search results.
