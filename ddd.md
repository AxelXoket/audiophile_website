# Database design document

PostgreSQL 18.7 is the local reference. [Inventory](docs/database/relations.md) records columns, types, nullability, defaults, identities, primary and foreign keys, checks, indexes and row security for the installed relations. [SQL migrations](database) define behavior. Database functions, role grants and triggers remain authoritative in those migrations.

## Data flow and relationships

| Area | Identity and relationship | Consistency rule |
| --- | --- | --- |
| Source rights | `rights.source` and its version bind content to scope and expiry | Check at read time even when expiry jobs are stopped |
| Ingestion | `ingestion.feed` identifies a source. The outbox binds a revision and grant version. | Lease a source, validate a complete revision and publish in order |
| Catalog | `projection.variant` keeps the physical selling variant. `model_identity` and `hardware` carry distinct evidence. | Preserve model suffixes. A model name, manufacturer number and GTIN are separate facts. |
| Prices | `projection.listing` carries variant, source, destination, observed time, state and document | Keep new and used quotes distinct. A current quote replaces the previous quote for its context. |
| Checkpoint | `projection.checkpoint` holds publication and rights versions | Read catalog and grants for the same snapshot |
| Public reads | `read_model.catalog` and `read_model.variant_ids` expose approved projections | No access to private member rows |
| Photos | A source key binds the variant and digest. Files live outside the relational schema. | Revalidate source, time, variant and use. Editing and search need their own rights. |
| Accounts | `accounts.member` links to sessions, collections and challenges | Logout invalidates the appropriate sessions. Losing Premium preserves the free collection. |
| Discussion | A comment names a variant, author and optional parent. A removed comment with replies has no author or text. Likes join a member and comment. | Enforce the parent variant and one like per member. Hide the public author identity from visitors. |
| Research | `research.job` binds member, operation and request key. Events follow its sequence. | Retries use the original job. Keep a single reservation per job. |
| Billing | `billing.reservation` distinguishes ceiling, observed amount and settlement | A cancelled report can still incur an observed cost |
| Membership | `membership.subscription` has a revision, cadence and end. Payment records use independent event and transaction keys. | Reject invalid dates and duplicate effects. A financial discrepancy grants no access. |
| Alerts | Watches drive evaluations, notices and receipts | Recheck offer, condition, evidence and access before sending |
| Operations | Refresh state and targets summarize progress | Restrict counters to the observer role |

Logical relationships in this map include links checked by functions. Use the inventory to distinguish these from SQL foreign keys.

## Lifetimes and upgrades

1. Apply numbered migrations once in ascending order to an isolated database. Do not edit an applied file. Add the next migration for a schema change. Review constraints, data backfill, read compatibility and rollback consequences separately.
2. For [024](database/024_chat_history.sql), the save preference affects future assistant messages. Unsaved chat uses a 24-hour deadline. Visibility expires independently of physical cleanup. Schedule cleanup and verify the backlog. Do not promise that backup media disappears at that instant.
3. For [033](database/033_hardware_identity.sql), rebind evidence to the current hardware revision after upgrading. Check manual and feed sources with changed and unchanged manufacturer numbers.
4. Apply [049](database/049_current_prices.sql) only after the [current price preflight](services/publication/README.md#current-prices). It removes historical catalog values. Pause publishers and resolve overlapping paths. No automatic downgrade can reconstruct removed prices. Watch thresholds, payments, backups and WAL are separate scopes.
5. Test [050](database/050_model_suffixes.sql) with ATH-CKS30TW and ATH-CKS30TW+. Test [051](database/051_on_ear.sql) without treating on-ear as over-ear. Do not publish a variant based on a spelling match.
6. Apply [054](database/054_connections.sql), [055](database/055_connection_queue.sql), [056](database/056_connection_rebuild.sql), [057](database/057_public_sources.sql), [058](database/058_visible_sources.sql), [059](database/059_grant_time.sql), [060](database/060_source_deadlines.sql), [061](database/061_catalog_clock.sql), [062](database/062_observation_window.sql) and [063](database/063_field_recovery.sql) before enabling connection reviews. Field observations start at midnight UTC on 1 January 0001. Earlier instants are rejected on write. A historical observation outside UTC years 1 through 9999 stays in the journal and keeps its sequence, but cannot establish or contradict a public field. After such a row, submit the next sequence with a valid observation at or after the last supported time in the same field grant. Without a usable earlier time, the sequence and all normal validation rules still apply. A reopened pair leaves its last sequence on each surviving field cursor. Both index rebuilds filter the selected maximum against that floor. An older document cannot replace a retired one. Check the [worker regression](tests/postgres/CatalogReviewTests.cs) for fresh pairs and the [upgrade checks](tests/postgres/EvidenceTests.cs) for previously blank source names. The [UTC checks](tests/postgres/MediaTests.cs) cover photo grants, full snapshots and offer slices in a UTC+03 session. The [outer reads](tests/postgres/GrantTimeTests.cs) also cover search, comparison, device evidence and conversions. Preserve UTC on all five reader functions when replacing them. If the most recent rate has an invalid deadline, show only the original offer. A deadline outside the supported upper bound excludes a source from collection and publication. Its original grant stays available for withdrawal. The media review count includes infinite and out-of-range photo deadlines. A video without a visible source remains due until its authorization returns or it is withdrawn.
   The private view `rights.visible_source` excludes blank origins and revisions outside the safe integer range before identity checks, quote ranking, rate conversion and lease validation. It preserves the original grant for expiry and withdrawal. Keep permission flags and time checks on each use. A missing conversion retains the [original offer](tests/postgres/ExchangeTests.cs).
7. [064](database/064_removed_comments.sql) keeps the place of a removed comment while visible replies remain. Text, author, likes and reports are deleted with the comment. The empty place leaves with its last visible reply. Update both comment readers before applying it, because `text` and `name` can then be null. [065](database/065_opinion_groups.sql) publishes opinion counts and approved summaries. It replaces `rights.review_opinion` with a version that also accepts the two summary texts. [066](database/066_opinion_post_addresses.sql) lets an opinion name a post on two fixed forum hosts. It only widens the address check, so it needs no reader update. [067](database/067_factor_state.sql) adds `accounts.factor_enabled`, which tells the member of an entered session whether two-step sign-in is on. Apply it before starting the account service, because the opening check requires the function. [068](database/068_password_reset.sql) adds `accounts.reset` for password reset codes and a code deadline to pending registrations. A pending registration now belongs to one browser, so an address can have several, also an address that already has an account. It replaces `accounts.reserve_registration` and makes password sign-ins use a new form of `accounts.start_session`, so drain the account service, apply it, and start the new version. [069](database/069_opinion_tone_and_forums.sql) adds the opinion topic `tone` and one post form for each of three more forums. It only widens two checks.
8. If an earlier installation allowed reopening before 056, inspect checks with `attempt > 1` against archived decision evidence before resuming writes. Deleted proof links cannot be inferred safely from an unrelated field cursor. The migration does not guess old links.
9. On restore, reconcile deletions and revocations to a known source position before opening access. If that position is missing, keep the restored service closed. Verify an unrelated account and a still-authorized photo as controls.

## Configuration, storage and fixtures

Use separate connections for migration, publication, reading, ingestion, accounts, research and observation. See the [worker configuration](worker/README.md) and [account service](services/accounts/README.md) for variable names and role grants. Keep credentials outside the repository. Never place secrets in a URI example.

Production capacity is unmeasured. Keep the database volume, WAL archive, verified media and temporary test clusters separate. Budget them independently. Measure database size, relation sizes, growth and WAL retention with the intended workload. A clean schema is not a forecast of the full suite. Do not keep disposable volumes or copy originals into the repository.

Use synthetic data and separate throwaway databases. Reuse the demo fixture and integration factories for known grants, two accounts, duplicate deliveries and boundary times. Seed a new database for repeatability. Do not clear an existing member database. A clean install, an upgrade from the previous revision and a replay after partial failure are three distinct checks.

## Reproducing the dictionary

Run [inventory.sql](docs/database/inventory.sql) as a read-only transaction on the fully migrated local instance. Compare relation names and counts against PostgreSQL. [The renderer](docs/database/render.py) reads its JSON result from standard input. Use a preconfigured disposable PostgreSQL connection and a UTF-8 shell. This Windows example uses the local Python installation.

```cmd
psql -X -qAt -v ON_ERROR_STOP=1 -f docs/database/inventory.sql > inventory.json
C:/Python314/python.exe -I -B docs/database/render.py < inventory.json > relations.md
```

Run the [renderer checks](docs/database/test_render.py) and review the generated difference before replacing the inventory. No application row, credential, service hostname or production volume is needed.
