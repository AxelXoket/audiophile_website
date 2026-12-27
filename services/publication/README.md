# Catalog Publication

[CatalogPublisher.Apply](CatalogPublisher.cs) processes the ordered sample feed with one writer. The checkpoint waits for a missing sequence number. If an observation already stored comes back with different content under the same sequence number, it returns a conflict. It excludes replays of sequence numbers previously rejected or removed after source rights were revoked.

A conflicting offer for the same source, variant, market, destination, currency, and observation time removes the current offer. Replays at that time are blocked until a newer observation arrives. Source accuracy requires separate evidence.

## Current prices

Migration [049](../../database/049_current_prices.sql) permanently removes stored price samples and historical listings from the active catalog. An accepted complete document replaces the previous document and current offers in one transaction. Each seller, variant, market, delivery country, currency and condition has its own price. A failed refresh cannot replace a valid price. Old observations cannot restore a previous offer. Only a timestamp and digest are needed for replay checks.

Pause publishers during upgrade. Check for overlapping manual and feed quotes and resolve each conflict at the source. Use one publication path per offer. To switch paths, withdraw the former listing before activating the replacement. If the last curated input contained history, publish a new authorized revision with an empty History array and current rights before a full rebuild. Reusing the earlier revision with different content fails its fingerprint check.

A database restore must apply this policy before serving requests. Backups and write-ahead logs have their own retention periods. Subscription payments, watch thresholds and reference exchange rates are separate from store prices.

When rights change, the publisher removes records from older grant versions. Every new read checks expiry again. Previously returned copies keep the data they contained when read. The in-memory publisher supports one writer and has no persistent storage.

The [publication checks](tests/PublicationChecks.cs) cover sequence gaps, replays, invalid prices, accessories, conflicts, expiry, and revocation. See [Verification](../../README.md#verification).

## Publication decisions

Apply [032](../../database/032_claims.sql) after 031. Use the rights role for a single product. For example, inspect the current evidence and the first page of decisions in the same snapshot.

```sql
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT * FROM rights.current_claims('s12-pro', '{"Market":"DE","ShipTo":"FR","Currency":"EUR"}');
SELECT * FROM rights.claim_history('s12-pro');
COMMIT;
```

Omit the destination to exclude prices. A result includes the observation time when known, the unit where applicable, the current publication and rights versions, and the evidence still permitted for use. A live result expires no later than its earliest identity proof. Always recheck rights when reading. A review, rejection or correction can take effect sooner. Offer totals stay unknown when shipping cannot be confirmed.

Feed receipts identify a published revision. Recorded field observations alone do not prove a specification. An automatic check identifies its publication only while both original proofs still qualify. Corrections can keep the value visible with different proof. Curated models have no feed receipts. Risk labels describe the type of review, and do not grant publication rights.

The history lists up to 50 decisions, newest number first. Pass the last number as the second argument to fetch older rows. It retains decision metadata for fields, checks, text and approved device documents. It stores no document body, URL or model response. Cleanup can record a withdrawal after reads have already stopped. Earlier check decisions retain their original time and have unknown publication and rights versions. Existing feeds gain a receipt on their next published revision.

Apply [034](../../database/034_context_claims.sql) after 033 to include reviewed opinions and current notices. The local summary considers up to 120 recent observations and filters copies before grouping. It omits private contributor and original-document identifiers. A notice needs both current receipts, its exact destination and an active delivery period. A notice approval has its own ticket and does not advance the public catalog version. It has no hardware number or catalog publication number in history. Consent to receive a notice is checked separately during delivery.

## Hardware identity

Apply [033](../../database/033_hardware_identity.sql) before resuming the workers. Recheck live part numbers and call `rights.bind_hardware` with a higher revision for existing live bindings. Their original manufacturer part number was never recorded. Until then, hardware evidence and research that depends on the binding are unavailable. Existing curated bindings remain usable. A later change of part number requires a new review even if the public name and GTIN match. A price update with the same part number preserves the binding.

See the [migration test](../../tests/postgres/ClaimMigrationTests.cs) and [decision tests](../../tests/postgres/ClaimTests.cs).

## Reviewed catalog text

Apply [031](../../database/031_catalog_text.sql) after the earlier migrations. Only the rights role can publish approved plain text. Review the wording, source license, exact citation and hardware revision first. Keep personal details and private conversations out of the text. An excerpt reflects its source's view. It cannot certify a specification or change a price.

1. Bind the exact variant with `rights.bind_hardware`. Register the source and a separate field grant for each of `description`, `keywords` and `review-excerpt`. Both grants must permit reading, storage, display and commercial use. Give search permission separately at both levels to index the words.
2. Read the current ticket for the variant, language and field from `rights.text_revision`. Use null only for a slot that has never been written. Call `rights.publish_text` with the variant ID, hardware version, language, field, source, source version, field version, HTTPS citation, NFC text, lowercase SHA-256 of its UTF-8 bytes and the previous ticket. The citation host must match the field grant. The call returns the new ticket.
3. Use `rights.remove_text` with the ID, language, field and exact ticket to withdraw the entry. A withdrawn slot retains its revision and preceding ticket without a copy of the text. Recheck the latest revision after a conflict. Do not retry an old approval against a fresh ticket.

Changes to a source, field or hardware version withdraw affected entries. Natural expiry blocks new reads immediately. The expiry worker shares its 256-row cleanup budget across fields. See [search behavior](../public-api/README.md#catalog-text) and [approval tests](../../tests/postgres/CatalogTextTests.cs).

## Approved content

[CuratedContent](CuratedContent.cs) loads the approved set for the [worker command](../../worker/README.md#approved-content). It compares the pages with the files and writes only the sources that differ. A source that differs gets a new grant, which withdraws all its texts, opinions and specifications, and then all of them again. The version of a grant or a hardware binding is the millisecond of its writing.

- The command owns the curated models and their sources. It replaces the curated list as a whole, so do not publish other curated models or offers next to it.
- Take something down by removing its approval from the file and running the command again. A removal through the rights role alone lasts until the next run.
- A forum that leaves the list of the loader keeps its posts until they end. Withdraw its grant with the same change.
- A curated model keeps its identity to itself. A shop feed that confirms the same barcode adds no offer to it, and any confirmed feed model makes each run publish the list again. Settle both before the first feed starts.
- A description names the brand as its source, the host of the maker's page as its license and that page as its address. A source has one host. A brand with a site per region has a source per region. Any other host stands under its own name.
- A specification names the page that states it. The page of its model gives its host the name of the brand, and another host stands under its own name. A site loses its grant when its last value leaves a model that stays.
- A model of the list alone has a page with its form and its specifications. A lost list stops the run, so it takes no model down.
- An opinion names its forum and the day it was written. A set that was loaded before 075 gets these days with the next run. Each approved post counts as the voice of its own writer, because the record names no writer. Approve one post per writer, model and topic. A post that covers several topics shows its approved sentences one after another.
- A model has one video, the first approved one, in each market of its record.
- A list price names a page of the maker, the day it was seen and an amount in euros or the money of its country. `EU` stands for all countries of the euro. A maker that lists no amount is recorded without one, as `unpublished` or `discontinued`. A model has three records at most and one per country. The list `makers` in the approval file names the sites of each maker, and a price from any other site refuses the whole set. The address may carry one key, `country` or `variant`, and no other query. The rights role alone writes prices with `rights.set_list_prices`. It is no offer, so no total, order, filter, notice or budget uses it. Never record a sale price.
- Grants end after ten years. An opinion leaves 364 days after it was seen, and the run names it. A list price leaves after 90 days in the same way. See them again to keep them.

See the [tests](../../tests/postgres/CuratedContentTests.cs).

## Reference rates

[Migration 030](../../database/030_reference_rates.sql) accepts one approved source per ordered currency pair. After source review, the rights role calls `rights.allow_rates` with its exact grant revision, base currency, display currency, number of decimal places and attribution URL. Read, storage, display, history and commercial use must all be permitted.

The projection role records the direct multiplier, publication instant, exclusive validity end and SHA-256 document digest with `projection.record_rate`. A factor means display units per base unit. An exact replay returns `duplicate`. A different fact at the same instant returns `conflict` and leaves the original unchanged. There is no network rate provider configured. Do not infer a reciprocal rate, fill a market closure or extend an expired publication.

A grant revision removes the pair and its series. Natural expiry hides the rates immediately. The expiry worker deletes stored observations within its shared batch limit. Rate changes never modify current store prices. See [API behavior](../public-api/README.md#reference-prices) and [database tests](../../tests/postgres/ExchangeTests.cs).

## Rebuild a catalog

[Migration 029](../../database/029_projection_rebuild.sql) keeps the latest normalized items for each published feed. An accepted revision replaces the previous input in the publication transaction. A rejected or queued revision cannot replace it. A withdrawal or a no-store response removes the input with the feed. Authorization excludes expired grants at read time. The existing feed cleanup removes expired rows. Earlier installations seed the input from still-authorized claims. The rebuild checks the ordered content key and the last quote digest and time before using that input.

Run [RebuildCatalogAsync](PostgresPublisher.cs) with a dedicated publication connection in a fresh transaction. Supply the rights and publication versions from the same current catalog read. For a full rebuild pass the original curated snapshot and `liveOnly: false`. Use a null snapshot for a catalog that never had a curated publication. The stored fingerprint must match the original package. A combined API response includes live offers and cannot substitute for that package. If a curated source can no longer be used, pass a null package and `liveOnly: true` to repair feed claims and field heads while leaving all curated rows untouched. Use a newly authorized publication to replace withdrawn curated offers.

The function stages separate temporary tables. It locks the checkpoint, checks both versions and the curated publication identity again, and rechecks the feed set, observation times and grants. Readers continue to use the previous committed state during the swap. Commit after success. A changed projection advances the public version once. An unchanged projection returns false. Use one call per transaction. Roll back on any failure.

| SQL state | Next step |
|---|---|
| P1002 | Read a fresh checkpoint and check the package again. |
| P1003 | Locate the exact original package and its fingerprint. |
| P1004 | Check input, quote and field records against authorized source data. |
| P1005 | Verify current rights. Do not retry with an expired grant. |

[Rebuild tests](../../tests/postgres/RebuildTests.cs) cover rollback, concurrent publication, two simultaneous repairs, expiring grants, read isolation and delivery destinations. A projection rebuild does not replace a backup. It cannot recover lost timestamps for removed offers, erased evidence or lost decisions. Restore those sources from a verified backup and replay withdrawals and erasures before serving the result.

## Evidence and revisions

The [field migration](../../database/010_evidence.sql) keeps the reviewed hardware revision and source terms separate from the document supplied by the publisher. The rights role binds the exact variant with `rights.bind_hardware` and grants use of each property with `rights.set_field`. The existing source grant must also remain current. A display grant alone cannot authorize storage, indexing, summaries, embeddings or external transfer.

`PostgresPublisher.RecordFieldAsync` takes one [field event](../../contracts/Evidence.cs) at a time. Sequences start at one per product, field and source. A duplicate has no effect. Gaps, conflicting replays and older observations cannot replace the current row. A technical attribute without a review needs two agreeing documents from distinct hosts and independent roots. After [073](../../database/073_reviewed_fields.sql) one document is enough once `rights.decide_field` approved its exact sequence and digest. Measurement curves always require that review. `rights.publish_field` records and approves a document that the rights desk has read, at the next place in the stream of its source. A conflicting observation blocks display until resolved. The [integration tests](../../tests/postgres/EvidenceTests.cs) use synthetic evidence.

Each source or field grant revision removes the corresponding observations and reviews in the same transaction. Only sequence numbers survive to reject duplicate delivery. Expired observations disappear from reads immediately. Run the [expiry worker](../../worker/README.md#field-retention) to remove their stored content. Rebuilding current pointers requires matching rights and publication versions. Reads check the current grants and hardware. Do not load documents without a retention agreement.

Measurements from different setups remain distinct. Conflicting values under the same setup require a decision. Comparisons look for a matching setup across all published curves for each selected variant.

[PostgresPublisher](PostgresPublisher.cs) stores source rights and the catalog projection through separate database roles. Concurrent publications lock the same checkpoint. Invalid publications leave the previous projection in place. Revoked source rows may remain in the tables until the next publication. The [public view](../../database/001_catalog.sql) excludes them immediately from new requests.

## Review Documents

Apply [015](../../database/015_opinions.sql) after 014. Use a separate field grant for `expert` or `community`. Both the source and field must allow reading, storage and commercial use. A trusted collector checks the document, hashes its bytes and passes one [OpinionEvent](../../contracts/Evidence.cs) to the [worker](../../worker/README.md#review-intake). The publication role can submit a record but cannot approve it. The database checks the hardware, grant revisions, observation time, category and URL. Only canonical HTTPS paths of the form `/posts/123`, `/threads/123` or `/reviews/123` on the registered host qualify. [065](../../database/065_opinion_groups.sql) adds `https://www.reddit.com/r/<community>/comments/<code>` and no other Reddit address. A community of the form `u_<name>` belongs to one person and is refused. Profile links, query strings and quoted text are excluded. [066](../../database/066_opinion_post_addresses.sql) adds two post forms on fixed hosts: `https://forum.headphones.com/p/<number>` and `https://www.audiosciencereview.com/forum/index.php?posts/<number>/`. No other host may use them, and no other query is accepted. [069](../../database/069_opinion_tone_and_forums.sql) adds the topic `tone` and three more fixed forms: `https://www.computerbase.de/forum/posts/<number>/`, `https://www.ozbargain.com.au/node/<number>#comment-<number>` and `https://forum.mp3store.pl/topic/<number>-<title>/?do=findComment&comment=<number>`. Each names one post. The change checks every stored address once. It goes one way: after a row uses a new form, the rule of 065 cannot return while that row exists. [075](../../database/075_opinion_day.sql) adds `Posted`, the UTC day the document was written. It cannot lie after the observation. A record without it is accepted, and the page then names the last look alone. Apply 075 before the loader and the reader.

With the rights connection, inspect `rights.pending_opinion`. Confirm the source, digest, usage terms, hardware, day of writing, observation date and classification against the document. Call `rights.review_opinion(key, digest, contributor_group, document_group)` using the exact pending key and digest. Use opaque UUIDs for related contributors and original documents across sources. Do not derive these from names or mail addresses. Keep uncertain matches pending or remove them with `rights.remove_opinion(key, digest)`. The same removal works after approval. The review step relies on this independent verification. A submitted digest alone cannot establish authorship or accuracy.

A review can also approve one short summary of the document with `rights.review_opinion(key, digest, contributor_group, document_group, english, turkish)`. Write both languages in original words with at most 256 characters each. Never copy a sentence from the document. All topics of one document carry the same summary. To change the words, remove the records and submit and review the document again. The summary leaves with its document.

Public [references](../public-api/README.md#database-reads) and [private reports](../intelligence/README.md#review-evidence) recheck rights. A change to the source or field grant version removes its observations. Natural expiry hides documents before the [retention worker](../../worker/README.md#field-retention) removes them. The maximum observation age is 365 days. A shorter grant wins.

## Document Review

With [020](../../database/020_discovery.sql), the `catalog_checks` role can inspect up to 100 pending entries in expiry order. Each ticket covers one variant and one specification. Review the documents separately under the applicable licenses. Only approved HTTPS hosts with a numeric document ID under `/support/` or `/manuals/` qualify. The [search worker](../intelligence/README.md#document-discovery) does not fetch documents.

```sql
SELECT ticket, id, topic, urls, expires_at FROM projection.search_inbox();
SELECT projection.close_search($1);
```

Bind the reviewed ticket UUID to `$1`. A false result means the ticket is no longer open or has changed. Read the queue again. Closing a ticket never publishes a fact. Use the separate [evidence process](#evidence-and-revisions) to submit and verify observations.

Each ticket shows the first pending link per source in arrival order. A later link for the same source waits behind it. Closing removes only the visible links, keeps their digests to suppress repeats and issues the next ticket in the same transaction. No new search is needed. A repeated response leaves the visible ticket unchanged.

A scope can hold up to 64 reviewed and pending documents combined. The queue accepts new links in order until the remaining slots fill. A changed scope starts a new set. Permission or document changes hide stale entries, including waiting links. Grant revisions remove affected entries immediately. Expired records share the [cleanup limit](../../worker/README.md#field-retention).

## Device Compatibility

Apply [019](../../database/019_compatibility.sql) and bind the exact product and hardware revision as in [field verification](#evidence-and-revisions). Use `rights.set_field` for each licensed feature, for example `compat-anc`. Both the source and feature grants must allow reading, storage and commercial use. Public evidence also requires display rights. A grant for a technical specification or review does not cover device checks.

The [compatibility command](../../worker/README.md#device-intake) accepts observations from a trusted collector. Inspect `rights.compatibility_checks` with the separate rights connection. Compare the digest against the original document bytes. Verify the source, root, revision, URL, time, feature, outcome and every [test condition](../public-api/README.md#device-support). Reject entries with missing prerequisites, copied observations or conditional behavior the setup cannot represent.

- Use `rights.decide_compatibility(key, digest, true)` to approve one observation. An approved update to the same setup replaces that source's prior result. A pending observation cannot displace an approved result.
- When a corrected setup replaces a mistaken observation for the same product, hardware, feature and source, pass the previous key and digest as the fourth and fifth arguments. Both changes commit together. Resolve newer pending edits and existing destination results first. A separate test on another device or software version needs no replacement arguments.
- Use `rights.decide_compatibility(key, digest, false)` to discard a proposal or withdraw a published observation. Withdraw affected entries separately if a correction changes the product or feature. Check the returned boolean for every decision.

Sequence and observation time must both advance per source, variant, hardware version, feature and setup. Grant revisions remove affected records. The replay check keeps only a stream hash, sequence and observation time. Reads stop at the earlier of grant expiry and 365 days from observation. The [expiry worker](../../worker/README.md#field-retention) removes expired records in the shared cleanup batch.

## Catalog Checks

Apply [014](../../database/014_catalog_checks.sql) and use a separate login with only `catalog_checks` membership. Read pending topics through `projection.pending_checks`. The queue contains a product ID, hardware version, topic, UTC date and decision. Repeated messages cannot add votes or supply evidence.

Apply [055](../../database/055_connection_queue.sql) to include eligible missing connections in the daily inbox. Select open entries from `projection.pending_checks` using the checks login after intake and publication. For a missing connection with no prior check, the date identifies the current UTC scan day. The inbox reads live feeds, independent roots, the current hardware binding and both field grants. Scanning cannot publish a value. A licensed collector must supply the two observations. This does not configure an external feed or run a scheduler.

After [054](../../database/054_connections.sql), the trusted daily collector can submit a missing device plug, headphone plug or wireless field without a conversation. After both feeds publish and the hardware binding matches, run the same command below once per licensed pair. A directory entry alone cannot open a check. The checks login cannot grant rights. A failed pair leaves no new decision. Replaying the same pair does not advance the stream. Review conflicting data separately. Dismissal is final. After withdrawal, the rights role may use the latest withdrawn check number from `rights.claim_history` to call `rights.reopen_connection(product, hardware_version, topic, withdrawal_number)`. Inspect current grants first. This opens an empty attempt on the same hardware. Supply two new observations at the next source sequences. The old pair stays withdrawn and the old receipt cannot reopen a later attempt. Observation time ordering still follows the retained journal for each source.

For a connection or an open topic, provide two independently collected [FieldEvent](../../contracts/Evidence.cs) objects as one JSON array, manufacturer first. Use the property names in the contract. Pipe the array to `dotnet run --project worker --no-restore -- verify` with the checks connection in `CATALOG_DATABASE`. Input is limited to 16 KiB. No web requests or model calls are made. Only trusted collectors should have this connection. They must compute document digests from the source bytes and verify licensing before submitting the observations.

Both active feeds must identify the same variant and manufacturer code. Documents must come from independent hosts and roots, have distinct digests, be at most two days old and agree on the hardware and value. Only a missing scalar or category can be filled. A conflicting value or existing field goes to review. Neither a single document nor a failed second write publishes anything.

The command returns `published` or `review` on success. Invalid, unknown, dismissed, withdrawn and conflicting submissions return a nonzero exit. The rights role can call `rights.close_check(product, hardware_version, topic)` to dismiss a check or withdraw its exact observations. Later observations remain independent. Grant changes remove affected documents. [Database and worker tests](../../tests/postgres/CatalogReviewTests.cs) cover publication, replay, provenance, withdrawal and access.

When a grant expires, public reads hide the affected value and repeat verification returns `withdrawn` immediately. The stored decision remains unchanged until the [expiry worker](../../worker/README.md#field-retention) removes the expired observation. That transaction records one withdrawal. Later cleanup passes cannot repeat it.
