# PostgreSQL reference

[Design and regeneration](../../ddd.md)

100 relations · 779 columns · Table count 69 · View count 31

Required means the catalog marks a column NOT NULL. A view can return non-null values without this flag.

## accounts

### accounts.challenge

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `ticket` | `bytea` | yes |  |
| `member_id` | `uuid` | yes |  |
| `remember` | `boolean` | yes |  |
| `attempts` | `integer` | yes | `0` |
| `expires_at` | `timestamp with time zone` | yes |  |

* `challenge_attempts_not_null` `NOT NULL attempts`
* `challenge_expires_at_not_null` `NOT NULL expires_at`
* `challenge_member_id_fkey` `FOREIGN KEY (member_id) REFERENCES accounts.member(id) ON DELETE CASCADE`
* `challenge_member_id_not_null` `NOT NULL member_id`
* `challenge_pkey` `PRIMARY KEY (ticket)`
* `challenge_remember_not_null` `NOT NULL remember`
* `challenge_ticket_not_null` `NOT NULL ticket`
* `CREATE INDEX challenge_expiry ON accounts.challenge USING btree (expires_at)`
* `CREATE INDEX challenge_member ON accounts.challenge USING btree (member_id)`
* `CREATE UNIQUE INDEX challenge_pkey ON accounts.challenge USING btree (ticket)`

### accounts.collection

Table · Row security forced

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `account_id` | `uuid` | yes | `(NULLIF(current_setting('app.account_id'::text, true), ''::text))::uuid` |
| `variant_id` | `text` | yes |  |

* `collection_account_id_not_null` `NOT NULL account_id`
* `collection_member` `FOREIGN KEY (account_id) REFERENCES accounts.member(id) ON DELETE CASCADE`
* `collection_pkey` `PRIMARY KEY (account_id, variant_id)`
* `collection_variant_id_not_null` `NOT NULL variant_id`
* `CREATE UNIQUE INDEX collection_pkey ON accounts.collection USING btree (account_id, variant_id)`
* Policy `account_isolation`

### accounts.comment

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `uuid` | yes | `uuidv7()` |
| `variant` | `text` | yes |  |
| `author` | `uuid` | no |  |
| `parent` | `uuid` | no |  |
| `body` | `text` | no |  |
| `created` | `timestamp with time zone` | yes | `clock_timestamp()` |
| `hidden` | `boolean` | yes | `false` |

* `comment_author_fkey` `FOREIGN KEY (author) REFERENCES accounts.pen_name(member_id) ON DELETE CASCADE`
* `comment_body_check` `CHECK ((((char_length(body) >= 1) AND (char_length(body) <= 2000)) AND (btrim(body) <> ''::text)))`
* `comment_created_not_null` `NOT NULL created`
* `comment_hidden_not_null` `NOT NULL hidden`
* `comment_id_not_null` `NOT NULL id`
* `comment_id_variant_key` `UNIQUE (id, variant)`
* `comment_parent_variant_fkey` `FOREIGN KEY (parent, variant) REFERENCES accounts.comment(id, variant) ON DELETE SET NULL (parent)`
* `comment_pkey` `PRIMARY KEY (id)`
* `comment_removed` `CHECK ((((author IS NULL) = (body IS NULL)) AND ((body IS NOT NULL) OR (NOT hidden))))`
* `comment_variant_not_null` `NOT NULL variant`
* `CREATE INDEX comment_by_author ON accounts.comment USING btree (author, id DESC)`
* `CREATE INDEX comment_by_thread ON accounts.comment USING btree (variant, parent, id DESC)`
* `CREATE UNIQUE INDEX comment_id_variant_key ON accounts.comment USING btree (id, variant)`
* `CREATE UNIQUE INDEX comment_pkey ON accounts.comment USING btree (id)`
* `CREATE INDEX comment_rate ON accounts.comment USING btree (author, created DESC)`

### accounts.comment_like

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `uuid` | yes | `uuidv7()` |
| `target` | `uuid` | yes |  |
| `voter` | `uuid` | yes |  |

* `comment_like_id_not_null` `NOT NULL id`
* `comment_like_pkey` `PRIMARY KEY (id)`
* `comment_like_target_fkey` `FOREIGN KEY (target) REFERENCES accounts.comment(id) ON DELETE CASCADE`
* `comment_like_target_not_null` `NOT NULL target`
* `comment_like_target_voter_key` `UNIQUE (target, voter)`
* `comment_like_voter_fkey` `FOREIGN KEY (voter) REFERENCES accounts.member(id) ON DELETE CASCADE`
* `comment_like_voter_not_null` `NOT NULL voter`
* `CREATE UNIQUE INDEX comment_like_pkey ON accounts.comment_like USING btree (id)`
* `CREATE UNIQUE INDEX comment_like_target_voter_key ON accounts.comment_like USING btree (target, voter)`
* `CREATE INDEX likes_by_voter ON accounts.comment_like USING btree (voter, id DESC)`

### accounts.comment_report

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `target` | `uuid` | yes |  |
| `reporter` | `uuid` | yes |  |
| `created` | `timestamp with time zone` | yes | `clock_timestamp()` |

* `comment_report_created_not_null` `NOT NULL created`
* `comment_report_pkey` `PRIMARY KEY (target, reporter)`
* `comment_report_reporter_fkey` `FOREIGN KEY (reporter) REFERENCES accounts.member(id) ON DELETE CASCADE`
* `comment_report_reporter_not_null` `NOT NULL reporter`
* `comment_report_target_fkey` `FOREIGN KEY (target) REFERENCES accounts.comment(id) ON DELETE CASCADE`
* `comment_report_target_not_null` `NOT NULL target`
* `CREATE UNIQUE INDEX comment_report_pkey ON accounts.comment_report USING btree (target, reporter)`

### accounts.member

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `uuid` | yes | `gen_random_uuid()` |
| `google_key` | `bytea` | no |  |
| `premium_until` | `timestamp with time zone` | no |  |
| `login_key` | `bytea` | no |  |
| `mail_key` | `bytea` | no |  |
| `password_hash` | `text` | no |  |
| `factor` | `bytea` | no |  |
| `last_step` | `bigint` | no |  |
| `recovery` | `bytea[]` | yes | `'{}'::bytea[]` |
| `save_chats` | `boolean` | yes | `false` |
| `last_signout` | `bigint` | yes | `0` |

* `credential_kind` `CHECK ((((google_key IS NOT NULL) AND (login_key IS NULL) AND (mail_key IS NULL) AND (password_hash IS NULL)) OR ((google_key IS NULL) AND (login_key IS NOT NULL) AND (mail_key IS NOT NULL) AND (password_hash IS NOT NULL))))`
* `member_google_key_check` `CHECK ((octet_length(google_key) = 32))`
* `member_google_key_key` `UNIQUE (google_key)`
* `member_id_not_null` `NOT NULL id`
* `member_last_signout_not_null` `NOT NULL last_signout`
* `member_login_key_key` `UNIQUE (login_key)`
* `member_mail_key_key` `UNIQUE (mail_key)`
* `member_pkey` `PRIMARY KEY (id)`
* `member_recovery_not_null` `NOT NULL recovery`
* `member_save_chats_not_null` `NOT NULL save_chats`
* `CREATE UNIQUE INDEX member_google_key_key ON accounts.member USING btree (google_key)`
* `CREATE UNIQUE INDEX member_login_key_key ON accounts.member USING btree (login_key)`
* `CREATE UNIQUE INDEX member_mail_key_key ON accounts.member USING btree (mail_key)`
* `CREATE UNIQUE INDEX member_pkey ON accounts.member USING btree (id)`

### accounts.pen_name

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `member_id` | `uuid` | yes |  |
| `label` | `text` | yes |  |

* `pen_name_label_check` `CHECK ((((char_length(label) >= 2) AND (char_length(label) <= 32)) AND (label = btrim(label)) AND (label !~ '[[:cntrl:]@<>]'::text)))`
* `pen_name_label_not_null` `NOT NULL label`
* `pen_name_member_id_fkey` `FOREIGN KEY (member_id) REFERENCES accounts.member(id) ON DELETE CASCADE`
* `pen_name_member_id_not_null` `NOT NULL member_id`
* `pen_name_pkey` `PRIMARY KEY (member_id)`
* `CREATE UNIQUE INDEX pen_name_case ON accounts.pen_name USING btree (lower(label))`
* `CREATE UNIQUE INDEX pen_name_pkey ON accounts.pen_name USING btree (member_id)`

### accounts.registration

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `ticket` | `bytea` | yes |  |
| `login_key` | `bytea` | yes |  |
| `mail_key` | `bytea` | yes |  |
| `password_hash` | `text` | yes |  |
| `code_hash` | `bytea` | yes |  |
| `attempts` | `integer` | yes | `0` |
| `expires_at` | `timestamp with time zone` | yes |  |
| `code_expires_at` | `timestamp with time zone` | yes |  |

* `registration_attempts_not_null` `NOT NULL attempts`
* `registration_code_expires_at_not_null` `NOT NULL code_expires_at`
* `registration_code_hash_not_null` `NOT NULL code_hash`
* `registration_expires_at_not_null` `NOT NULL expires_at`
* `registration_login_key_not_null` `NOT NULL login_key`
* `registration_mail_key_not_null` `NOT NULL mail_key`
* `registration_password_hash_not_null` `NOT NULL password_hash`
* `registration_pkey` `PRIMARY KEY (ticket)`
* `registration_ticket_not_null` `NOT NULL ticket`
* `CREATE INDEX registration_expiry ON accounts.registration USING btree (expires_at)`
* `CREATE INDEX registration_mail ON accounts.registration USING btree (mail_key)`
* `CREATE UNIQUE INDEX registration_pkey ON accounts.registration USING btree (ticket)`

### accounts.reported_comments

View · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `uuid` | no |  |
| `variant` | `text` | no |  |
| `body` | `text` | no |  |
| `reports` | `bigint` | no |  |
| `first_report` | `timestamp with time zone` | no |  |

### accounts.reset

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `ticket` | `bytea` | yes |  |
| `member_id` | `uuid` | no |  |
| `code_hash` | `bytea` | yes |  |
| `attempts` | `integer` | yes | `0` |
| `expires_at` | `timestamp with time zone` | yes |  |

* `reset_attempts_not_null` `NOT NULL attempts`
* `reset_code_hash_not_null` `NOT NULL code_hash`
* `reset_expires_at_not_null` `NOT NULL expires_at`
* `reset_member_id_fkey` `FOREIGN KEY (member_id) REFERENCES accounts.member(id) ON DELETE CASCADE`
* `reset_pkey` `PRIMARY KEY (ticket)`
* `reset_ticket_not_null` `NOT NULL ticket`
* `CREATE INDEX reset_expiry ON accounts.reset USING btree (expires_at)`
* `CREATE INDEX reset_member ON accounts.reset USING btree (member_id)`
* `CREATE UNIQUE INDEX reset_pkey ON accounts.reset USING btree (ticket)`

### accounts.session

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `digest` | `bytea` | yes |  |
| `account_id` | `uuid` | yes |  |
| `expires_at` | `timestamp with time zone` | yes |  |
| `issued_at` | `timestamp with time zone` | no |  |
| `mobile_hint` | `boolean` | no |  |

* `session_account_id_fkey` `FOREIGN KEY (account_id) REFERENCES accounts.member(id) ON DELETE CASCADE`
* `session_account_id_not_null` `NOT NULL account_id`
* `session_digest_check` `CHECK ((octet_length(digest) = 32))`
* `session_digest_not_null` `NOT NULL digest`
* `session_expires_at_not_null` `NOT NULL expires_at`
* `session_pkey` `PRIMARY KEY (digest)`
* `CREATE INDEX session_by_member ON accounts.session USING btree (account_id, expires_at)`
* `CREATE UNIQUE INDEX session_pkey ON accounts.session USING btree (digest)`

### accounts.throttle

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `bucket` | `bytea` | yes |  |
| `hits` | `integer` | yes |  |
| `expires_at` | `timestamp with time zone` | yes |  |

* `throttle_bucket_not_null` `NOT NULL bucket`
* `throttle_expires_at_not_null` `NOT NULL expires_at`
* `throttle_hits_not_null` `NOT NULL hits`
* `throttle_pkey` `PRIMARY KEY (bucket)`
* `CREATE INDEX throttle_expiry ON accounts.throttle USING btree (expires_at)`
* `CREATE UNIQUE INDEX throttle_pkey ON accounts.throttle USING btree (bucket)`

## alerts

### alerts.documents

View · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `text` | no |  |
| `maker` | `text` | no |  |
| `merchant` | `text` | no |  |
| `maker_version` | `bigint` | no |  |
| `merchant_version` | `bigint` | no |  |
| `topic` | `text` | no |  |
| `maker_digest` | `bytea` | no |  |
| `merchant_digest` | `bytea` | no |  |
| `destination` | `jsonb` | no |  |
| `until_at` | `timestamp with time zone` | no |  |

### alerts.notice

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `uuid` | yes | `gen_random_uuid()` |
| `variant_id` | `text` | yes |  |
| `topic` | `text` | yes |  |
| `maker` | `text` | yes |  |
| `merchant` | `text` | yes |  |
| `maker_version` | `bigint` | yes |  |
| `merchant_version` | `bigint` | yes |  |
| `maker_digest` | `bytea` | yes |  |
| `merchant_digest` | `bytea` | yes |  |
| `starts_at` | `timestamp with time zone` | yes |  |
| `ends_at` | `timestamp with time zone` | yes |  |

* `notice_check` `CHECK (((starts_at < ends_at) AND isfinite(starts_at) AND isfinite(ends_at)))`
* `notice_ends_at_not_null` `NOT NULL ends_at`
* `notice_id_not_null` `NOT NULL id`
* `notice_maker_digest_fkey` `FOREIGN KEY (maker_digest) REFERENCES alerts.receipt(digest) ON DELETE CASCADE`
* `notice_maker_digest_not_null` `NOT NULL maker_digest`
* `notice_maker_not_null` `NOT NULL maker`
* `notice_maker_version_not_null` `NOT NULL maker_version`
* `notice_merchant_digest_fkey` `FOREIGN KEY (merchant_digest) REFERENCES alerts.receipt(digest) ON DELETE CASCADE`
* `notice_merchant_digest_not_null` `NOT NULL merchant_digest`
* `notice_merchant_not_null` `NOT NULL merchant`
* `notice_merchant_version_not_null` `NOT NULL merchant_version`
* `notice_pkey` `PRIMARY KEY (id)`
* `notice_starts_at_not_null` `NOT NULL starts_at`
* `notice_topic_check` `CHECK ((topic = ANY (ARRAY['launch'::text, 'update'::text, 'issue'::text, 'firmware'::text, 'promotion-start'::text, 'promotion-end'::text])))`
* `notice_topic_not_null` `NOT NULL topic`
* `notice_variant_id_not_null` `NOT NULL variant_id`
* `notice_variant_id_topic_maker_digest_merchant_digest_starts_key` `UNIQUE (variant_id, topic, maker_digest, merchant_digest, starts_at)`
* `CREATE UNIQUE INDEX notice_pkey ON alerts.notice USING btree (id)`
* `CREATE UNIQUE INDEX notice_variant_id_topic_maker_digest_merchant_digest_starts_key ON alerts.notice USING btree (variant_id, topic, maker_digest, merchant_digest, starts_at)`

### alerts.receipt

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `source` | `text` | yes |  |
| `variant_id` | `text` | yes |  |
| `topic` | `text` | yes |  |
| `grant_version` | `bigint` | yes |  |
| `feed_digest` | `bytea` | yes |  |
| `digest` | `bytea` | yes |  |
| `expires_at` | `timestamp with time zone` | yes |  |

* `receipt_check` `CHECK (((octet_length(digest) = 32) AND (digest <> feed_digest)))`
* `receipt_digest_not_null` `NOT NULL digest`
* `receipt_expires_at_check` `CHECK (isfinite(expires_at))`
* `receipt_expires_at_not_null` `NOT NULL expires_at`
* `receipt_feed_digest_not_null` `NOT NULL feed_digest`
* `receipt_grant_version_not_null` `NOT NULL grant_version`
* `receipt_pkey` `PRIMARY KEY (digest)`
* `receipt_source_fkey` `FOREIGN KEY (source) REFERENCES ingestion.feed(source) ON DELETE CASCADE`
* `receipt_source_not_null` `NOT NULL source`
* `receipt_topic_not_null` `NOT NULL topic`
* `receipt_variant_id_not_null` `NOT NULL variant_id`
* `CREATE UNIQUE INDEX receipt_pkey ON alerts.receipt USING btree (digest)`
* `CREATE INDEX topic_receipts ON alerts.receipt USING btree (variant_id, topic, source)`

### alerts.watch

Table · Row security forced

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `uuid` | yes | `gen_random_uuid()` |
| `member_id` | `uuid` | yes |  |
| `variant_id` | `text` | yes |  |
| `identity_key` | `bytea` | yes |  |
| `destination` | `jsonb` | yes |  |
| `topic` | `text` | yes |  |
| `seller` | `text` | no |  |
| `alternative` | `text` | no |  |
| `maximum` | `numeric` | no |  |
| `next_at` | `timestamp with time zone` | yes | `clock_timestamp()` |
| `active` | `boolean` | no |  |
| `event_id` | `uuid` | no |  |
| `match_key` | `bytea` | no |  |
| `occurred_at` | `timestamp with time zone` | no |  |
| `read_at` | `timestamp with time zone` | no |  |
| `latest_start` | `timestamp with time zone` | no |  |
| `latest_notice` | `uuid` | no |  |

* `watch_check` `CHECK (((topic = 'price'::text) = (maximum IS NOT NULL)))`
* `watch_check1` `CHECK ((((topic = 'alternative'::text) = (alternative IS NOT NULL)) AND (alternative IS DISTINCT FROM variant_id)))`
* `watch_destination_not_null` `NOT NULL destination`
* `watch_event_id_key` `UNIQUE (event_id)`
* `watch_id_not_null` `NOT NULL id`
* `watch_identity_key_not_null` `NOT NULL identity_key`
* `watch_maximum_check` `CHECK (((maximum > (0)::numeric) AND (maximum <= (1000000000)::numeric) AND (scale(maximum) <= 4)))`
* `watch_member_id_fkey` `FOREIGN KEY (member_id) REFERENCES accounts.member(id) ON DELETE CASCADE`
* `watch_member_id_not_null` `NOT NULL member_id`
* `watch_member_id_variant_id_destination_topic_seller_alterna_key` `UNIQUE NULLS NOT DISTINCT (member_id, variant_id, destination, topic, seller, alternative)`
* `watch_next_at_not_null` `NOT NULL next_at`
* `watch_pkey` `PRIMARY KEY (id)`
* `watch_topic_check` `CHECK ((topic = ANY (ARRAY['price'::text, 'restock'::text, 'alternative'::text, 'launch'::text, 'update'::text, 'issue'::text, 'firmware'::text, 'promotion-start'::text, 'promotion-end'::text])))`
* `watch_topic_not_null` `NOT NULL topic`
* `watch_variant_id_not_null` `NOT NULL variant_id`
* `CREATE INDEX export_watch_page ON alerts.watch USING btree (member_id, id)`
* `CREATE INDEX pending_watches ON alerts.watch USING btree (next_at, id)`
* `CREATE UNIQUE INDEX watch_event_id_key ON alerts.watch USING btree (event_id)`
* `CREATE UNIQUE INDEX watch_member_id_variant_id_destination_topic_seller_alterna_key ON alerts.watch USING btree (member_id, variant_id, destination, topic, seller, alternative) NULLS NOT DISTINCT`
* `CREATE UNIQUE INDEX watch_pkey ON alerts.watch USING btree (id)`
* Policy `watch_operations`

## billing

### billing.policy

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `singleton` | `boolean` | yes | `true` |
| `provider` | `text` | yes |  |
| `assistant` | `bigint` | yes |  |
| `research` | `bigint` | yes |  |
| `daily` | `bigint` | yes |  |
| `monthly` | `bigint` | yes |  |
| `concurrency` | `integer` | yes |  |
| `research_providers` | `text[]` | yes | `'{}'::text[]` |

* `policy_assistant_check` `CHECK ((assistant > 0))`
* `policy_assistant_not_null` `NOT NULL assistant`
* `policy_check` `CHECK ((research >= assistant))`
* `policy_check1` `CHECK ((daily >= research))`
* `policy_check2` `CHECK ((monthly >= research))`
* `policy_concurrency_check` `CHECK (((concurrency >= 1) AND (concurrency <= 100)))`
* `policy_concurrency_not_null` `NOT NULL concurrency`
* `policy_daily_not_null` `NOT NULL daily`
* `policy_monthly_not_null` `NOT NULL monthly`
* `policy_pkey` `PRIMARY KEY (singleton)`
* `policy_provider_check` `CHECK ((provider = ANY (ARRAY['local'::text, 'openrouter'::text])))`
* `policy_provider_not_null` `NOT NULL provider`
* `policy_research_not_null` `NOT NULL research`
* `policy_research_providers_check` `CHECK (((cardinality(research_providers) <= 5) AND (COALESCE(array_ndims(research_providers), 1) = 1) AND (research_providers <@ ARRAY['openrouter'::text, 'claude'::text, 'openai'::text, 'gemini'::text, 'deepseek'::text])))`
* `policy_research_providers_not_null` `NOT NULL research_providers`
* `policy_singleton_check` `CHECK (singleton)`
* `policy_singleton_not_null` `NOT NULL singleton`
* `CREATE UNIQUE INDEX policy_pkey ON billing.policy USING btree (singleton)`

### billing.reservation

Table · Row security forced

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `job_id` | `uuid` | yes |  |
| `ceiling` | `bigint` | yes |  |
| `status` | `text` | yes | `'Reserved'::text` |
| `spent` | `bigint` | no |  |
| `observed` | `bigint` | no |  |
| `dispatched_at` | `timestamp with time zone` | no |  |
| `search_attempt` | `bigint` | no |  |
| `removed_attempt` | `bigint` | no |  |

* `reservation_ceiling_check` `CHECK ((ceiling > 0))`
* `reservation_ceiling_not_null` `NOT NULL ceiling`
* `reservation_check` `CHECK (((spent IS NULL) = (status = ANY (ARRAY['Reserved'::text, 'ReconciliationRequired'::text]))))`
* `reservation_check1` `CHECK (((status <> 'Released'::text) OR (spent = 0)))`
* `reservation_check2` `CHECK (((removed_attempt IS NULL) OR ((removed_attempt > 0) AND (dispatched_at IS NOT NULL) AND (search_attempt IS NULL))))`
* `reservation_job_id_not_null` `NOT NULL job_id`
* `reservation_observed_check` `CHECK ((observed >= 0))`
* `reservation_pkey` `PRIMARY KEY (job_id)`
* `reservation_spent_check` `CHECK ((spent >= 0))`
* `reservation_status_check` `CHECK ((status = ANY (ARRAY['Reserved'::text, 'Settled'::text, 'Released'::text, 'PartiallySettled'::text, 'ReconciliationRequired'::text])))`
* `reservation_status_not_null` `NOT NULL status`
* `CREATE UNIQUE INDEX reservation_pkey ON billing.reservation USING btree (job_id)`
* Policy `reservation_operations`

### billing.unresolved

View · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `job_id` | `uuid` | no |  |
| `ceiling` | `bigint` | no |  |
| `observed` | `bigint` | no |  |
| `dispatched_at` | `timestamp with time zone` | no |  |

## ingestion

### ingestion.active_media

View · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `uuid` | no |  |
| `obligation` | `bytea` | no |  |
| `source` | `text` | no |  |
| `grant_version` | `bigint` | no |  |
| `kind` | `text` | no |  |
| `variant` | `text` | no |  |
| `market` | `text` | no |  |
| `reference` | `text` | no |  |
| `endpoint` | `text` | no |  |
| `lease` | `uuid` | no |  |
| `lease_end` | `timestamp with time zone` | no |  |
| `next_at` | `timestamp with time zone` | no |  |
| `checked_at` | `timestamp with time zone` | no |  |
| `observed_at` | `timestamp with time zone` | no |  |
| `failures` | `integer` | no |  |
| `status` | `text` | no |  |

### ingestion.authorized

View · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `source` | `text` | no |  |
| `grant_version` | `bigint` | no |  |
| `endpoint` | `text` | no |  |
| `root_key` | `text` | no |  |
| `evidence_ref` | `text` | no |  |
| `manufacturer` | `boolean` | no |  |
| `brand` | `text` | no |  |
| `market` | `text` | no |  |
| `ship_to` | `text` | no |  |
| `currency` | `text` | no |  |
| `interval_seconds` | `integer` | no |  |
| `next_at` | `timestamp with time zone` | no |  |
| `lease` | `uuid` | no |  |
| `lease_end` | `timestamp with time zone` | no |  |
| `failures` | `integer` | no |  |
| `status` | `text` | no |  |
| `etag` | `text` | no |  |
| `modified` | `timestamp with time zone` | no |  |
| `digest` | `text` | no |  |
| `content_key` | `bytea` | no |  |
| `checked_at` | `timestamp with time zone` | no |  |
| `published` | `bigint` | no |  |
| `allowed` | `integer` | no |  |
| `expires_at` | `timestamp with time zone` | no |  |

### ingestion.candidate

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `source` | `text` | yes |  |
| `external_id` | `text` | yes |  |
| `brand` | `text` | yes |  |
| `model` | `text` | yes |  |
| `kind` | `text` | yes |  |
| `evidence` | `text` | no |  |

* `candidate_brand_not_null` `NOT NULL brand`
* `candidate_external_id_not_null` `NOT NULL external_id`
* `candidate_kind_not_null` `NOT NULL kind`
* `candidate_model_not_null` `NOT NULL model`
* `candidate_pkey` `PRIMARY KEY (source, external_id)`
* `candidate_source_fkey` `FOREIGN KEY (source) REFERENCES ingestion.directory(source) ON DELETE CASCADE`
* `candidate_source_not_null` `NOT NULL source`
* `CREATE INDEX candidate_model ON ingestion.candidate USING btree (lower(brand), lower(model))`
* `CREATE UNIQUE INDEX candidate_pkey ON ingestion.candidate USING btree (source, external_id)`

### ingestion.current_input

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `source` | `text` | yes |  |
| `grant_version` | `bigint` | yes |  |
| `revision` | `bigint` | yes |  |
| `items` | `jsonb` | yes |  |

* `current_input_grant_version_not_null` `NOT NULL grant_version`
* `current_input_items_check` `CHECK (((jsonb_array_length(items) >= 1) AND (jsonb_array_length(items) <= 2000)))`
* `current_input_items_not_null` `NOT NULL items`
* `current_input_pkey` `PRIMARY KEY (source)`
* `current_input_revision_not_null` `NOT NULL revision`
* `current_input_source_fkey` `FOREIGN KEY (source) REFERENCES ingestion.feed(source) ON DELETE CASCADE`
* `current_input_source_not_null` `NOT NULL source`
* `CREATE UNIQUE INDEX current_input_pkey ON ingestion.current_input USING btree (source)`

### ingestion.directory

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `source` | `text` | yes |  |
| `grant_version` | `bigint` | yes |  |
| `lease` | `uuid` | no |  |
| `lease_end` | `timestamp with time zone` | no |  |
| `next_at` | `timestamp with time zone` | yes | `now()` |
| `status` | `text` | yes | `'ready'::text` |
| `checked_at` | `timestamp with time zone` | no |  |
| `etag` | `text` | no |  |
| `digest` | `text` | no |  |
| `items` | `integer` | yes | `0` |

* `directory_grant_version_not_null` `NOT NULL grant_version`
* `directory_items_not_null` `NOT NULL items`
* `directory_next_at_not_null` `NOT NULL next_at`
* `directory_pkey` `PRIMARY KEY (source)`
* `directory_source_check` `CHECK ((source = ANY (ARRAY['phone-path'::text, 'opra'::text])))`
* `directory_source_fkey` `FOREIGN KEY (source) REFERENCES rights.source(source) ON DELETE CASCADE`
* `directory_source_not_null` `NOT NULL source`
* `directory_status_not_null` `NOT NULL status`
* `CREATE UNIQUE INDEX directory_pkey ON ingestion.directory USING btree (source)`

### ingestion.feed

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `source` | `text` | yes |  |
| `grant_version` | `bigint` | yes |  |
| `endpoint` | `text` | yes |  |
| `root_key` | `text` | yes |  |
| `evidence_ref` | `text` | yes |  |
| `manufacturer` | `boolean` | yes |  |
| `brand` | `text` | yes |  |
| `market` | `text` | yes |  |
| `ship_to` | `text` | yes |  |
| `currency` | `text` | yes |  |
| `interval_seconds` | `integer` | yes | `600` |
| `next_at` | `timestamp with time zone` | yes | `now()` |
| `lease` | `uuid` | no |  |
| `lease_end` | `timestamp with time zone` | no |  |
| `failures` | `integer` | yes | `0` |
| `status` | `text` | yes | `'ready'::text` |
| `etag` | `text` | no |  |
| `modified` | `timestamp with time zone` | no |  |
| `digest` | `text` | no |  |
| `content_key` | `bytea` | no |  |
| `checked_at` | `timestamp with time zone` | no |  |
| `published` | `bigint` | yes | `0` |

* `feed_brand_check` `CHECK (((length(TRIM(BOTH FROM brand)) >= 1) AND (length(TRIM(BOTH FROM brand)) <= 128)))`
* `feed_brand_not_null` `NOT NULL brand`
* `feed_currency_check` `CHECK ((currency ~ '^[A-Z]{3}$'::text))`
* `feed_currency_not_null` `NOT NULL currency`
* `feed_endpoint_check` `CHECK ((endpoint ~ '^https://[a-z0-9.-]+/[A-Za-z0-9._/-]*$'::text))`
* `feed_endpoint_key` `UNIQUE (endpoint)`
* `feed_endpoint_not_null` `NOT NULL endpoint`
* `feed_etag_check` `CHECK ((length(etag) <= 256))`
* `feed_evidence_ref_check` `CHECK (((length(TRIM(BOTH FROM evidence_ref)) >= 1) AND (length(TRIM(BOTH FROM evidence_ref)) <= 256)))`
* `feed_evidence_ref_not_null` `NOT NULL evidence_ref`
* `feed_failures_not_null` `NOT NULL failures`
* `feed_grant_version_check` `CHECK ((grant_version > 0))`
* `feed_grant_version_not_null` `NOT NULL grant_version`
* `feed_interval_seconds_check` `CHECK (((interval_seconds >= 60) AND (interval_seconds <= 86400)))`
* `feed_interval_seconds_not_null` `NOT NULL interval_seconds`
* `feed_manufacturer_not_null` `NOT NULL manufacturer`
* `feed_market_check` `CHECK ((market ~ '^[A-Z]{2}$'::text))`
* `feed_market_not_null` `NOT NULL market`
* `feed_next_at_not_null` `NOT NULL next_at`
* `feed_pkey` `PRIMARY KEY (source)`
* `feed_published_not_null` `NOT NULL published`
* `feed_root_key_check` `CHECK ((root_key ~ '^[a-z0-9.-]{1,100}$'::text))`
* `feed_root_key_not_null` `NOT NULL root_key`
* `feed_ship_to_check` `CHECK ((ship_to ~ '^[A-Z]{2}$'::text))`
* `feed_ship_to_not_null` `NOT NULL ship_to`
* `feed_source_fkey` `FOREIGN KEY (source) REFERENCES rights.source(source) ON DELETE CASCADE`
* `feed_source_not_null` `NOT NULL source`
* `feed_status_not_null` `NOT NULL status`
* `CREATE INDEX feed_due ON ingestion.feed USING btree (next_at)`
* `CREATE UNIQUE INDEX feed_endpoint_key ON ingestion.feed USING btree (endpoint)`
* `CREATE UNIQUE INDEX feed_pkey ON ingestion.feed USING btree (source)`

### ingestion.feed_scope

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `source` | `text` | yes |  |
| `id` | `text` | yes |  |
| `variant` | `jsonb` | yes |  |
| `mpn` | `text` | yes |  |
| `page` | `text` | yes |  |
| `offers` | `jsonb` | no |  |
| `merchant_rss` | `boolean` | yes |  |

* `feed_scope_check` `CHECK (((projection.valid_item(jsonb_build_object('Variant', variant, 'Mpn', mpn, 'Quote', NULL::unknown), ''::text) IS TRUE) AND (variant ?& ARRAY['Id'::text, 'Brand'::text, 'Model'::text, 'Form'::text]) AND ((variant ->> 'Id'::text) = id) AND ((variant ->> 'Form'::text) = ANY (ARRAY['over-ear'::text, 'on-ear'::text, 'in-ear'::text, 'wireless-in-ear'::text]))))`
* `feed_scope_id_not_null` `NOT NULL id`
* `feed_scope_merchant_rss_not_null` `NOT NULL merchant_rss`
* `feed_scope_mpn_not_null` `NOT NULL mpn`
* `feed_scope_page_check` `CHECK (((length(page) <= 1024) AND (page ~ '^https://[a-z0-9.-]+/[^?#[:space:][:cntrl:]]+$'::text) AND (strpos(page, chr(92)) = 0)))`
* `feed_scope_page_not_null` `NOT NULL page`
* `feed_scope_pkey` `PRIMARY KEY (source, id)`
* `feed_scope_source_fkey` `FOREIGN KEY (source) REFERENCES ingestion.feed(source) ON DELETE CASCADE`
* `feed_scope_source_not_null` `NOT NULL source`
* `feed_scope_variant_not_null` `NOT NULL variant`
* `CREATE UNIQUE INDEX feed_scope_pkey ON ingestion.feed_scope USING btree (source, id)`
* `CREATE UNIQUE INDEX one_store_variant ON ingestion.feed_scope USING btree (source, page) WHERE (offers IS NOT NULL)`

### ingestion.media_target

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `uuid` | yes | `gen_random_uuid()` |
| `obligation` | `bytea` | yes |  |
| `source` | `text` | yes |  |
| `grant_version` | `bigint` | yes |  |
| `kind` | `text` | yes |  |
| `variant` | `text` | yes |  |
| `market` | `text` | yes |  |
| `reference` | `text` | yes |  |
| `endpoint` | `text` | yes |  |
| `lease` | `uuid` | no |  |
| `lease_end` | `timestamp with time zone` | no |  |
| `next_at` | `timestamp with time zone` | yes | `now()` |
| `checked_at` | `timestamp with time zone` | no |  |
| `observed_at` | `timestamp with time zone` | no |  |
| `failures` | `integer` | yes | `0` |
| `status` | `text` | yes | `'ready'::text` |

* `media_target_endpoint_check` `CHECK (((length(endpoint) <= 2048) AND (endpoint ~ '^https://[a-z0-9.-]+/[A-Za-z0-9._/-]+$'::text)))`
* `media_target_endpoint_key` `UNIQUE (endpoint)`
* `media_target_endpoint_not_null` `NOT NULL endpoint`
* `media_target_failures_not_null` `NOT NULL failures`
* `media_target_grant_version_check` `CHECK ((grant_version > 0))`
* `media_target_grant_version_not_null` `NOT NULL grant_version`
* `media_target_id_not_null` `NOT NULL id`
* `media_target_kind_check` `CHECK ((kind = ANY (ARRAY['photo'::text, 'video'::text, 'product'::text])))`
* `media_target_kind_not_null` `NOT NULL kind`
* `media_target_market_check` `CHECK ((market ~ '^[A-Z]{2}$'::text))`
* `media_target_market_not_null` `NOT NULL market`
* `media_target_next_at_not_null` `NOT NULL next_at`
* `media_target_obligation_check` `CHECK ((octet_length(obligation) = 32))`
* `media_target_obligation_not_null` `NOT NULL obligation`
* `media_target_pkey` `PRIMARY KEY (id)`
* `media_target_reference_check` `CHECK ((reference ~ '^[a-zA-Z0-9_.-]{1,128}$'::text))`
* `media_target_reference_not_null` `NOT NULL reference`
* `media_target_source_fkey` `FOREIGN KEY (source) REFERENCES rights.source(source) ON DELETE CASCADE`
* `media_target_source_kind_variant_market_reference_key` `UNIQUE (source, kind, variant, market, reference)`
* `media_target_source_not_null` `NOT NULL source`
* `media_target_status_not_null` `NOT NULL status`
* `media_target_variant_check` `CHECK (((length(variant) >= 1) AND (length(variant) <= 128)))`
* `media_target_variant_not_null` `NOT NULL variant`
* `CREATE INDEX media_due ON ingestion.media_target USING btree (next_at, id)`
* `CREATE UNIQUE INDEX media_target_endpoint_key ON ingestion.media_target USING btree (endpoint)`
* `CREATE UNIQUE INDEX media_target_pkey ON ingestion.media_target USING btree (id)`
* `CREATE UNIQUE INDEX media_target_source_kind_variant_market_reference_key ON ingestion.media_target USING btree (source, kind, variant, market, reference)`

### ingestion.outbox

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `source` | `text` | yes |  |
| `event_id` | `uuid` | yes | `gen_random_uuid()` |
| `occurred_at` | `timestamp with time zone` | yes | `clock_timestamp()` |
| `schema_version` | `integer` | yes | `1` |
| `revision` | `bigint` | yes |  |
| `grant_version` | `bigint` | yes |  |
| `etag` | `text` | no |  |
| `document` | `jsonb` | yes |  |
| `event_type` | `text` | yes | `'feed.snapshot'::text` |
| `correlation_id` | `uuid` | yes | `gen_random_uuid()` |

* `outbox_correlation_id_not_null` `NOT NULL correlation_id`
* `outbox_document_not_null` `NOT NULL document`
* `outbox_event_id_key` `UNIQUE (event_id)`
* `outbox_event_id_not_null` `NOT NULL event_id`
* `outbox_event_type_check` `CHECK ((event_type = 'feed.snapshot'::text))`
* `outbox_event_type_not_null` `NOT NULL event_type`
* `outbox_grant_version_not_null` `NOT NULL grant_version`
* `outbox_occurred_at_not_null` `NOT NULL occurred_at`
* `outbox_pkey` `PRIMARY KEY (source)`
* `outbox_revision_not_null` `NOT NULL revision`
* `outbox_schema_version_not_null` `NOT NULL schema_version`
* `outbox_source_fkey` `FOREIGN KEY (source) REFERENCES ingestion.feed(source) ON DELETE CASCADE`
* `outbox_source_not_null` `NOT NULL source`
* `CREATE UNIQUE INDEX outbox_event_id_key ON ingestion.outbox USING btree (event_id)`
* `CREATE UNIQUE INDEX outbox_pkey ON ingestion.outbox USING btree (source)`

### ingestion.rebuild_sources

View · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `source` | `text` | no |  |
| `grant_version` | `bigint` | no |  |
| `published` | `bigint` | no |  |
| `content_key` | `bytea` | no |  |
| `checked_at` | `timestamp with time zone` | no |  |
| `expires_at` | `timestamp with time zone` | no |  |

### ingestion.review

View · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `source` | `text` | no |  |
| `external_id` | `text` | no |  |
| `brand` | `text` | no |  |
| `model` | `text` | no |  |
| `kind` | `text` | no |  |
| `evidence` | `text` | no |  |
| `grant_version` | `bigint` | no |  |
| `checked_at` | `timestamp with time zone` | no |  |
| `digest` | `text` | no |  |

### ingestion.route_pin

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `source_key` | `bytea` | yes |  |
| `variant_key` | `bytea` | yes |  |
| `contract` | `bytea` | yes |  |

* `route_pin_contract_not_null` `NOT NULL contract`
* `route_pin_pkey` `PRIMARY KEY (source_key, variant_key)`
* `route_pin_source_key_not_null` `NOT NULL source_key`
* `route_pin_variant_key_not_null` `NOT NULL variant_key`
* `CREATE UNIQUE INDEX route_pin_pkey ON ingestion.route_pin USING btree (source_key, variant_key)`

## membership

### membership.receipt

Table · Row security forced

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `event_id` | `uuid` | yes |  |
| `reference` | `uuid` | yes |  |
| `revision` | `bigint` | yes |  |
| `digest` | `bytea` | yes |  |

* `receipt_digest_check` `CHECK ((octet_length(digest) = 32))`
* `receipt_digest_not_null` `NOT NULL digest`
* `receipt_event_id_not_null` `NOT NULL event_id`
* `receipt_pkey` `PRIMARY KEY (event_id)`
* `receipt_reference_fkey` `FOREIGN KEY (reference) REFERENCES membership.subscription(reference) ON DELETE CASCADE`
* `receipt_reference_not_null` `NOT NULL reference`
* `receipt_reference_revision_key` `UNIQUE (reference, revision)`
* `receipt_revision_check` `CHECK ((revision > 0))`
* `receipt_revision_not_null` `NOT NULL revision`
* `CREATE UNIQUE INDEX receipt_pkey ON membership.receipt USING btree (event_id)`
* `CREATE UNIQUE INDEX receipt_reference_revision_key ON membership.receipt USING btree (reference, revision)`
* Policy `receipt_operations`

### membership.subscription

Table · Row security forced

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `member_id` | `uuid` | yes |  |
| `reference` | `uuid` | yes | `gen_random_uuid()` |
| `revision` | `bigint` | yes | `0` |
| `state` | `text` | yes | `'pending'::text` |
| `cadence` | `text` | no |  |
| `paid_until` | `timestamp with time zone` | no |  |

* `subscription_cadence_check` `CHECK ((cadence = ANY (ARRAY['monthly'::text, 'yearly'::text])))`
* `subscription_check` `CHECK (((paid_until IS NULL) = (cadence IS NULL)))`
* `subscription_check1` `CHECK (((state = ANY (ARRAY['pending'::text, 'revoked'::text])) = (paid_until IS NULL)))`
* `subscription_member_id_fkey` `FOREIGN KEY (member_id) REFERENCES accounts.member(id) ON DELETE CASCADE`
* `subscription_member_id_not_null` `NOT NULL member_id`
* `subscription_pkey` `PRIMARY KEY (member_id)`
* `subscription_reference_key` `UNIQUE (reference)`
* `subscription_reference_not_null` `NOT NULL reference`
* `subscription_revision_check` `CHECK ((revision >= 0))`
* `subscription_revision_not_null` `NOT NULL revision`
* `subscription_state_check` `CHECK ((state = ANY (ARRAY['pending'::text, 'paid'::text, 'ending'::text, 'past_due'::text, 'revoked'::text])))`
* `subscription_state_not_null` `NOT NULL state`
* `CREATE UNIQUE INDEX subscription_pkey ON membership.subscription USING btree (member_id)`
* `CREATE UNIQUE INDEX subscription_reference_key ON membership.subscription USING btree (reference)`
* Policy `subscription_operations`

## operations

### operations.refresh_state

View · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `kind` | `text` | no |  |
| `key` | `bytea` | no |  |
| `source` | `text` | no |  |
| `next_at` | `timestamp with time zone` | no |  |
| `checked_at` | `timestamp with time zone` | no |  |
| `failing` | `boolean` | no |  |
| `missing_receipt` | `boolean` | no |  |
| `state` | `text` | no |  |
| `due` | `boolean` | no |  |

### operations.refresh_target

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `kind` | `text` | yes |  |
| `key` | `bytea` | yes |  |

* `refresh_target_key_check` `CHECK ((octet_length(key) = 32))`
* `refresh_target_key_not_null` `NOT NULL key`
* `refresh_target_kind_check` `CHECK ((kind = ANY (ARRAY['feed'::text, 'directory'::text, 'media'::text])))`
* `refresh_target_kind_not_null` `NOT NULL kind`
* `refresh_target_pkey` `PRIMARY KEY (kind, key)`
* `CREATE UNIQUE INDEX refresh_target_pkey ON operations.refresh_target USING btree (kind, key)`

## payments

### payments.binding

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `uuid` | yes | `gen_random_uuid()` |
| `reference` | `uuid` | no |  |
| `provider` | `uuid` | yes |  |
| `customer` | `uuid` | yes |  |
| `subscription` | `uuid` | yes |  |
| `generation` | `bigint` | yes | `0` |

* `binding_customer_not_null` `NOT NULL customer`
* `binding_generation_check` `CHECK ((generation >= 0))`
* `binding_generation_not_null` `NOT NULL generation`
* `binding_id_not_null` `NOT NULL id`
* `binding_id_provider_key` `UNIQUE (id, provider)`
* `binding_pkey` `PRIMARY KEY (id)`
* `binding_provider_customer_key` `UNIQUE (provider, customer)`
* `binding_provider_not_null` `NOT NULL provider`
* `binding_provider_subscription_key` `UNIQUE (provider, subscription)`
* `binding_reference_fkey` `FOREIGN KEY (reference) REFERENCES membership.subscription(reference) ON DELETE SET NULL`
* `binding_reference_key` `UNIQUE (reference)`
* `binding_subscription_not_null` `NOT NULL subscription`
* `CREATE UNIQUE INDEX binding_id_provider_key ON payments.binding USING btree (id, provider)`
* `CREATE UNIQUE INDEX binding_pkey ON payments.binding USING btree (id)`
* `CREATE UNIQUE INDEX binding_provider_customer_key ON payments.binding USING btree (provider, customer)`
* `CREATE UNIQUE INDEX binding_provider_subscription_key ON payments.binding USING btree (provider, subscription)`
* `CREATE UNIQUE INDEX binding_reference_key ON payments.binding USING btree (reference)`

### payments.current_dispute

View · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `provider` | `uuid` | no |  |
| `case_id` | `uuid` | no |  |
| `revision` | `bigint` | no |  |
| `stage` | `text` | no |  |
| `minor` | `bigint` | no |  |
| `currency` | `text` | no |  |
| `purchase_id` | `uuid` | no |  |

### payments.delivery

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `provider` | `uuid` | yes |  |
| `event_id` | `uuid` | yes |  |
| `purchase_id` | `uuid` | yes |  |
| `kind` | `text` | yes |  |
| `digest` | `bytea` | yes |  |
| `received_at` | `timestamp with time zone` | yes | `clock_timestamp()` |

* `delivery_digest_check` `CHECK ((octet_length(digest) = 32))`
* `delivery_digest_not_null` `NOT NULL digest`
* `delivery_event_id_not_null` `NOT NULL event_id`
* `delivery_kind_check` `CHECK ((kind = ANY (ARRAY['failed'::text, 'captured'::text, 'refund'::text, 'dispute'::text])))`
* `delivery_kind_not_null` `NOT NULL kind`
* `delivery_pkey` `PRIMARY KEY (provider, event_id)`
* `delivery_provider_not_null` `NOT NULL provider`
* `delivery_purchase_id_not_null` `NOT NULL purchase_id`
* `delivery_purchase_id_provider_fkey` `FOREIGN KEY (purchase_id, provider) REFERENCES payments.purchase(id, provider)`
* `delivery_received_at_not_null` `NOT NULL received_at`
* `CREATE UNIQUE INDEX delivery_pkey ON payments.delivery USING btree (provider, event_id)`

### payments.discrepancy

View · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `snapshot_id` | `uuid` | no |  |
| `purchase_id` | `uuid` | no |  |
| `expected_minor` | `bigint` | no |  |
| `observed_minor` | `bigint` | no |  |
| `expected_currency` | `text` | no |  |
| `observed_currency` | `text` | no |  |
| `reason` | `text` | no |  |
| `recorded_at` | `timestamp with time zone` | no |  |

### payments.dispute

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `provider` | `uuid` | yes |  |
| `case_id` | `uuid` | yes |  |
| `purchase_id` | `uuid` | yes |  |

* `dispute_case_id_not_null` `NOT NULL case_id`
* `dispute_pkey` `PRIMARY KEY (provider, case_id)`
* `dispute_provider_not_null` `NOT NULL provider`
* `dispute_purchase_id_not_null` `NOT NULL purchase_id`
* `dispute_purchase_id_provider_fkey` `FOREIGN KEY (purchase_id, provider) REFERENCES payments.purchase(id, provider)`
* `CREATE UNIQUE INDEX dispute_pkey ON payments.dispute USING btree (provider, case_id)`

### payments.dispute_revision

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `provider` | `uuid` | yes |  |
| `case_id` | `uuid` | yes |  |
| `revision` | `bigint` | yes |  |
| `stage` | `text` | yes |  |
| `minor` | `bigint` | yes |  |
| `currency` | `text` | yes |  |

* `dispute_revision_case_id_not_null` `NOT NULL case_id`
* `dispute_revision_currency_check` `CHECK ((currency ~ '^[A-Z]{3}$'::text))`
* `dispute_revision_currency_not_null` `NOT NULL currency`
* `dispute_revision_minor_check` `CHECK ((minor > 0))`
* `dispute_revision_minor_not_null` `NOT NULL minor`
* `dispute_revision_pkey` `PRIMARY KEY (provider, case_id, revision)`
* `dispute_revision_provider_case_id_fkey` `FOREIGN KEY (provider, case_id) REFERENCES payments.dispute(provider, case_id)`
* `dispute_revision_provider_not_null` `NOT NULL provider`
* `dispute_revision_revision_check` `CHECK ((revision > 0))`
* `dispute_revision_revision_not_null` `NOT NULL revision`
* `dispute_revision_stage_check` `CHECK ((stage = ANY (ARRAY['warning'::text, 'open'::text, 'won'::text, 'lost'::text, 'withdrawn'::text, 'reversed'::text])))`
* `dispute_revision_stage_not_null` `NOT NULL stage`
* `CREATE UNIQUE INDEX dispute_revision_pkey ON payments.dispute_revision USING btree (provider, case_id, revision)`

### payments.plan

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `uuid` | yes |  |
| `cadence` | `text` | yes |  |

* `plan_cadence_check` `CHECK ((cadence = ANY (ARRAY['monthly'::text, 'yearly'::text])))`
* `plan_cadence_key` `UNIQUE (cadence)`
* `plan_cadence_not_null` `NOT NULL cadence`
* `plan_id_not_null` `NOT NULL id`
* `plan_pkey` `PRIMARY KEY (id)`
* `CREATE UNIQUE INDEX plan_cadence_key ON payments.plan USING btree (cadence)`
* `CREATE UNIQUE INDEX plan_pkey ON payments.plan USING btree (id)`

### payments.price

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `uuid` | yes |  |
| `plan_id` | `uuid` | yes |  |
| `provider` | `uuid` | yes |  |
| `market` | `text` | yes |  |
| `currency` | `text` | yes |  |
| `minor` | `bigint` | yes |  |
| `version` | `integer` | yes |  |

* `price_currency_check` `CHECK ((currency ~ '^[A-Z]{3}$'::text))`
* `price_currency_not_null` `NOT NULL currency`
* `price_id_not_null` `NOT NULL id`
* `price_id_provider_key` `UNIQUE (id, provider)`
* `price_market_check` `CHECK ((market ~ '^[A-Z]{2}$'::text))`
* `price_market_not_null` `NOT NULL market`
* `price_minor_check` `CHECK ((minor > 0))`
* `price_minor_not_null` `NOT NULL minor`
* `price_pkey` `PRIMARY KEY (id)`
* `price_plan_id_fkey` `FOREIGN KEY (plan_id) REFERENCES payments.plan(id)`
* `price_plan_id_not_null` `NOT NULL plan_id`
* `price_plan_id_provider_market_version_key` `UNIQUE (plan_id, provider, market, version)`
* `price_provider_not_null` `NOT NULL provider`
* `price_version_check` `CHECK ((version > 0))`
* `price_version_not_null` `NOT NULL version`
* `CREATE UNIQUE INDEX price_id_provider_key ON payments.price USING btree (id, provider)`
* `CREATE UNIQUE INDEX price_pkey ON payments.price USING btree (id)`
* `CREATE UNIQUE INDEX price_plan_id_provider_market_version_key ON payments.price USING btree (plan_id, provider, market, version)`

### payments.purchase

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `uuid` | yes |  |
| `binding_id` | `uuid` | yes |  |
| `generation` | `bigint` | yes |  |
| `provider` | `uuid` | yes |  |
| `price_id` | `uuid` | yes |  |
| `transaction_id` | `uuid` | no |  |
| `state` | `text` | yes | `'pending'::text` |
| `refunded` | `bigint` | yes | `0` |
| `granted_revision` | `bigint` | no |  |
| `created_at` | `timestamp with time zone` | yes | `clock_timestamp()` |

* `purchase_binding_id_not_null` `NOT NULL binding_id`
* `purchase_binding_id_provider_fkey` `FOREIGN KEY (binding_id, provider) REFERENCES payments.binding(id, provider)`
* `purchase_created_at_not_null` `NOT NULL created_at`
* `purchase_generation_check` `CHECK ((generation >= 0))`
* `purchase_generation_not_null` `NOT NULL generation`
* `purchase_granted_revision_check` `CHECK ((granted_revision > 0))`
* `purchase_id_not_null` `NOT NULL id`
* `purchase_id_provider_key` `UNIQUE (id, provider)`
* `purchase_pkey` `PRIMARY KEY (id)`
* `purchase_price_id_not_null` `NOT NULL price_id`
* `purchase_price_id_provider_fkey` `FOREIGN KEY (price_id, provider) REFERENCES payments.price(id, provider)`
* `purchase_provider_not_null` `NOT NULL provider`
* `purchase_provider_transaction_id_key` `UNIQUE (provider, transaction_id)`
* `purchase_refunded_check` `CHECK ((refunded >= 0))`
* `purchase_refunded_not_null` `NOT NULL refunded`
* `purchase_state_check` `CHECK ((state = ANY (ARRAY['pending'::text, 'failed'::text, 'captured'::text])))`
* `purchase_state_not_null` `NOT NULL state`
* `CREATE UNIQUE INDEX purchase_id_provider_key ON payments.purchase USING btree (id, provider)`
* `CREATE UNIQUE INDEX purchase_pkey ON payments.purchase USING btree (id)`
* `CREATE UNIQUE INDEX purchase_provider_transaction_id_key ON payments.purchase USING btree (provider, transaction_id)`

### payments.reconciliation

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `snapshot_id` | `uuid` | yes |  |
| `purchase_id` | `uuid` | yes |  |
| `provider` | `uuid` | yes |  |
| `digest` | `bytea` | yes |  |
| `expected_minor` | `bigint` | yes |  |
| `observed_minor` | `bigint` | yes |  |
| `expected_currency` | `text` | yes |  |
| `observed_currency` | `text` | yes |  |
| `reason` | `text` | no | `GENERATED STORED  CASE     WHEN (expected_currency <> observed_currency) THEN 'currency'::text     WHEN (expected_minor <> observed_minor) THEN 'amount'::text     ELSE NULL::text END` |
| `recorded_at` | `timestamp with time zone` | yes | `clock_timestamp()` |

* `reconciliation_digest_check` `CHECK ((octet_length(digest) = 32))`
* `reconciliation_digest_not_null` `NOT NULL digest`
* `reconciliation_expected_currency_not_null` `NOT NULL expected_currency`
* `reconciliation_expected_minor_not_null` `NOT NULL expected_minor`
* `reconciliation_observed_currency_not_null` `NOT NULL observed_currency`
* `reconciliation_observed_minor_not_null` `NOT NULL observed_minor`
* `reconciliation_pkey` `PRIMARY KEY (snapshot_id)`
* `reconciliation_provider_not_null` `NOT NULL provider`
* `reconciliation_purchase_id_not_null` `NOT NULL purchase_id`
* `reconciliation_purchase_id_provider_fkey` `FOREIGN KEY (purchase_id, provider) REFERENCES payments.purchase(id, provider)`
* `reconciliation_recorded_at_not_null` `NOT NULL recorded_at`
* `reconciliation_snapshot_id_not_null` `NOT NULL snapshot_id`
* `CREATE UNIQUE INDEX reconciliation_pkey ON payments.reconciliation USING btree (snapshot_id)`

### payments.refund

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `provider` | `uuid` | yes |  |
| `refund_id` | `uuid` | yes |  |
| `purchase_id` | `uuid` | yes |  |
| `minor` | `bigint` | yes |  |

* `refund_minor_check` `CHECK ((minor > 0))`
* `refund_minor_not_null` `NOT NULL minor`
* `refund_pkey` `PRIMARY KEY (provider, refund_id)`
* `refund_provider_not_null` `NOT NULL provider`
* `refund_purchase_id_not_null` `NOT NULL purchase_id`
* `refund_purchase_id_provider_fkey` `FOREIGN KEY (purchase_id, provider) REFERENCES payments.purchase(id, provider)`
* `refund_refund_id_not_null` `NOT NULL refund_id`
* `CREATE UNIQUE INDEX refund_pkey ON payments.refund USING btree (provider, refund_id)`

### payments.sale

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `price_id` | `uuid` | yes |  |

* `sale_pkey` `PRIMARY KEY (price_id)`
* `sale_price_id_fkey` `FOREIGN KEY (price_id) REFERENCES payments.price(id)`
* `sale_price_id_not_null` `NOT NULL price_id`
* `CREATE UNIQUE INDEX sale_pkey ON payments.sale USING btree (price_id)`

## projection

### projection.catalog_check

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `text` | yes |  |
| `hardware_version` | `bigint` | yes |  |
| `topic` | `text` | yes |  |
| `opened` | `date` | yes | `((statement_timestamp() AT TIME ZONE 'UTC'::text))::date` |
| `decision` | `text` | yes |  |
| `attempt` | `bigint` | yes | `1` |

* `catalog_check_attempt_not_null` `NOT NULL attempt`
* `catalog_check_decision_check` `CHECK ((decision = ANY (ARRAY['open'::text, 'review'::text, 'published'::text, 'dismissed'::text, 'withdrawn'::text])))`
* `catalog_check_decision_not_null` `NOT NULL decision`
* `catalog_check_hardware_version_not_null` `NOT NULL hardware_version`
* `catalog_check_id_not_null` `NOT NULL id`
* `catalog_check_opened_not_null` `NOT NULL opened`
* `catalog_check_pkey` `PRIMARY KEY (id, hardware_version, topic)`
* `catalog_check_topic_check` `CHECK ((topic = ANY (ARRAY['weight'::text, 'driver'::text, 'enclosure'::text, 'impedance'::text, 'sensitivity'::text, 'firmware'::text, 'price'::text, 'revision'::text, 'safety'::text, 'issue'::text, 'device-plug'::text, 'headphone-plug'::text, 'wireless'::text])))`
* `catalog_check_topic_not_null` `NOT NULL topic`
* `CREATE UNIQUE INDEX catalog_check_pkey ON projection.catalog_check USING btree (id, hardware_version, topic)`
* `CREATE INDEX check_inbox ON projection.catalog_check USING btree (opened, id, topic) WHERE (decision = ANY (ARRAY['open'::text, 'review'::text]))`

### projection.check_history

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `text` | yes |  |
| `hardware_version` | `bigint` | yes |  |
| `topic` | `text` | yes |  |
| `decision` | `text` | yes |  |
| `decided_at` | `timestamp with time zone` | yes | `clock_timestamp()` |
| `attempt` | `bigint` | yes | `1` |

* `check_history_attempt_not_null` `NOT NULL attempt`
* `check_history_decided_at_not_null` `NOT NULL decided_at`
* `check_history_decision_not_null` `NOT NULL decision`
* `check_history_hardware_version_not_null` `NOT NULL hardware_version`
* `check_history_id_not_null` `NOT NULL id`
* `check_history_pkey` `PRIMARY KEY (id, hardware_version, topic, decision, attempt)`
* `check_history_topic_not_null` `NOT NULL topic`
* `CREATE UNIQUE INDEX check_history_pkey ON projection.check_history USING btree (id, hardware_version, topic, decision, attempt)`

### projection.check_proof

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `text` | yes |  |
| `hardware_version` | `bigint` | yes |  |
| `field` | `text` | yes |  |
| `source` | `text` | yes |  |
| `sequence` | `bigint` | yes |  |

* `check_proof_field_not_null` `NOT NULL field`
* `check_proof_hardware_version_not_null` `NOT NULL hardware_version`
* `check_proof_id_field_source_sequence_fkey` `FOREIGN KEY (id, field, source, sequence) REFERENCES projection.evidence(id, field, source, sequence) ON DELETE CASCADE`
* `check_proof_id_hardware_version_field_fkey` `FOREIGN KEY (id, hardware_version, field) REFERENCES projection.catalog_check(id, hardware_version, topic)`
* `check_proof_id_not_null` `NOT NULL id`
* `check_proof_pkey` `PRIMARY KEY (id, hardware_version, field, source)`
* `check_proof_sequence_not_null` `NOT NULL sequence`
* `check_proof_source_not_null` `NOT NULL source`
* `CREATE UNIQUE INDEX check_proof_pkey ON projection.check_proof USING btree (id, hardware_version, field, source)`

### projection.checkpoint

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `singleton` | `boolean` | yes | `true` |
| `publication` | `bigint` | yes | `0` |
| `rights` | `bigint` | yes | `0` |
| `published_rights` | `bigint` | yes | `0` |
| `fingerprint` | `bytea` | no |  |
| `refresh_version` | `bigint` | yes | `0` |

* `checkpoint_pkey` `PRIMARY KEY (singleton)`
* `checkpoint_publication_not_null` `NOT NULL publication`
* `checkpoint_published_rights_not_null` `NOT NULL published_rights`
* `checkpoint_refresh_version_not_null` `NOT NULL refresh_version`
* `checkpoint_rights_not_null` `NOT NULL rights`
* `checkpoint_singleton_check` `CHECK (singleton)`
* `checkpoint_singleton_not_null` `NOT NULL singleton`
* `CREATE UNIQUE INDEX checkpoint_pkey ON projection.checkpoint USING btree (singleton)`

### projection.claim

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `source` | `text` | yes |  |
| `id` | `text` | yes |  |
| `variant` | `jsonb` | yes |  |
| `mpn` | `text` | yes |  |
| `quote` | `jsonb` | no |  |
| `product_url` | `text` | no |  |
| `state_key` | `text` | yes | `GENERATED STORED COALESCE((quote ->> 'Condition'::text), 'unknown'::text)` |

* `claim_id_check` `CHECK ((id ~ '^gtin-[0-9]{14}$'::text))`
* `claim_id_not_null` `NOT NULL id`
* `claim_mpn_not_null` `NOT NULL mpn`
* `claim_pkey` `PRIMARY KEY (source, id, state_key)`
* `claim_source_fkey` `FOREIGN KEY (source) REFERENCES ingestion.feed(source) ON DELETE CASCADE`
* `claim_source_not_null` `NOT NULL source`
* `claim_state_key_not_null` `NOT NULL state_key`
* `claim_variant_not_null` `NOT NULL variant`
* `CREATE UNIQUE INDEX claim_pkey ON projection.claim USING btree (source, id, state_key)`
* `CREATE INDEX claim_variant ON projection.claim USING btree (id)`
* `CREATE INDEX delivery_claims ON projection.claim USING btree (((quote -> 'Destination'::text))) WHERE (quote IS NOT NULL)`

### projection.claim_decision

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `number` | `bigint` | yes | `IDENTITY ALWAYS` |
| `id` | `text` | yes |  |
| `topic` | `text` | yes |  |
| `kind` | `text` | yes |  |
| `state` | `text` | yes |  |
| `hardware` | `bigint` | no |  |
| `source` | `text` | no |  |
| `evidence_no` | `bigint` | no |  |
| `ticket` | `uuid` | no |  |
| `locale` | `text` | no |  |
| `decided_at` | `timestamp with time zone` | yes | `clock_timestamp()` |
| `publication` | `bigint` | no |  |
| `policy` | `bigint` | no |  |
| `pending` | `xid8` | no |  |

* `claim_decision_decided_at_not_null` `NOT NULL decided_at`
* `claim_decision_id_not_null` `NOT NULL id`
* `claim_decision_kind_not_null` `NOT NULL kind`
* `claim_decision_number_not_null` `NOT NULL number`
* `claim_decision_pkey` `PRIMARY KEY (number)`
* `claim_decision_state_not_null` `NOT NULL state`
* `claim_decision_topic_not_null` `NOT NULL topic`
* `decision_hardware` `CHECK (((hardware IS NOT NULL) OR (kind = 'notice'::text)))`
* `CREATE UNIQUE INDEX claim_decision_pkey ON projection.claim_decision USING btree (number)`
* `CREATE INDEX claim_timeline ON projection.claim_decision USING btree (id, number DESC)`
* `CREATE INDEX decision_document ON projection.claim_decision USING btree (id, topic, source, evidence_no, number DESC) WHERE (evidence_no IS NOT NULL)`
* `CREATE INDEX decision_ticket ON projection.claim_decision USING btree (ticket) WHERE (ticket IS NOT NULL)`
* `CREATE INDEX pending_decisions ON projection.claim_decision USING btree (pending) WHERE (pending IS NOT NULL)`

### projection.compatibility

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `key` | `uuid` | yes | `gen_random_uuid()` |
| `stream` | `bytea` | yes |  |
| `sequence` | `bigint` | yes |  |
| `id` | `text` | yes |  |
| `hardware_version` | `bigint` | yes |  |
| `source` | `text` | yes |  |
| `field` | `text` | yes |  |
| `field_version` | `bigint` | yes |  |
| `setup` | `jsonb` | yes |  |
| `supported` | `boolean` | yes |  |
| `digest` | `text` | yes |  |
| `url` | `text` | yes |  |
| `observed_at` | `timestamp with time zone` | yes |  |
| `approved` | `boolean` | yes | `false` |

* `compatibility_approved_not_null` `NOT NULL approved`
* `compatibility_digest_check` `CHECK ((digest ~ '^[a-f0-9]{64}$'::text))`
* `compatibility_digest_not_null` `NOT NULL digest`
* `compatibility_field_check` `CHECK ((field ~~ 'compat-%'::text))`
* `compatibility_field_not_null` `NOT NULL field`
* `compatibility_field_version_not_null` `NOT NULL field_version`
* `compatibility_hardware_version_not_null` `NOT NULL hardware_version`
* `compatibility_id_not_null` `NOT NULL id`
* `compatibility_key_not_null` `NOT NULL key`
* `compatibility_observed_at_not_null` `NOT NULL observed_at`
* `compatibility_pkey` `PRIMARY KEY (key)`
* `compatibility_sequence_not_null` `NOT NULL sequence`
* `compatibility_setup_not_null` `NOT NULL setup`
* `compatibility_source_field_fkey` `FOREIGN KEY (source, field) REFERENCES rights.field_grant(source, field)`
* `compatibility_source_not_null` `NOT NULL source`
* `compatibility_stream_approved_key` `UNIQUE (stream, approved)`
* `compatibility_stream_fkey` `FOREIGN KEY (stream) REFERENCES projection.compatibility_cursor(stream)`
* `compatibility_stream_not_null` `NOT NULL stream`
* `compatibility_supported_not_null` `NOT NULL supported`
* `compatibility_url_check` `CHECK (((url ~ '^https://[a-z0-9.-]+/[a-zA-Z0-9_~%-]+(/[a-zA-Z0-9_.~%-]+)*$'::text) AND (length(url) <= 1000)))`
* `compatibility_url_not_null` `NOT NULL url`
* `CREATE INDEX compatibility_expiry ON projection.compatibility USING btree (observed_at)`
* `CREATE INDEX compatibility_grant ON projection.compatibility USING btree (source, field)`
* `CREATE UNIQUE INDEX compatibility_pkey ON projection.compatibility USING btree (key)`
* `CREATE INDEX compatibility_product ON projection.compatibility USING btree (id, hardware_version, field, setup) WHERE approved`
* `CREATE UNIQUE INDEX compatibility_stream_approved_key ON projection.compatibility USING btree (stream, approved)`

### projection.compatibility_cursor

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `stream` | `bytea` | yes |  |
| `sequence` | `bigint` | yes |  |
| `observed_at` | `timestamp with time zone` | yes |  |

* `compatibility_cursor_observed_at_not_null` `NOT NULL observed_at`
* `compatibility_cursor_pkey` `PRIMARY KEY (stream)`
* `compatibility_cursor_sequence_check` `CHECK ((sequence > 0))`
* `compatibility_cursor_sequence_not_null` `NOT NULL sequence`
* `compatibility_cursor_stream_not_null` `NOT NULL stream`
* `CREATE UNIQUE INDEX compatibility_cursor_pkey ON projection.compatibility_cursor USING btree (stream)`

### projection.current_compatibility

View · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `key` | `uuid` | no |  |
| `stream` | `bytea` | no |  |
| `sequence` | `bigint` | no |  |
| `id` | `text` | no |  |
| `hardware_version` | `bigint` | no |  |
| `source` | `text` | no |  |
| `field` | `text` | no |  |
| `field_version` | `bigint` | no |  |
| `setup` | `jsonb` | no |  |
| `supported` | `boolean` | no |  |
| `digest` | `text` | no |  |
| `url` | `text` | no |  |
| `observed_at` | `timestamp with time zone` | no |  |
| `approved` | `boolean` | no |  |
| `revision` | `text` | no |  |
| `allowed` | `integer` | no |  |
| `root_key` | `text` | no |  |
| `host` | `text` | no |  |
| `source_version` | `bigint` | no |  |
| `license` | `text` | no |  |
| `expires_at` | `timestamp with time zone` | no |  |

### projection.current_field

View · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `source` | `text` | no |  |
| `id` | `text` | no |  |
| `field` | `text` | no |  |
| `sequence` | `bigint` | no |  |
| `field_version` | `bigint` | no |  |
| `hardware_version` | `bigint` | no |  |
| `digest` | `text` | no |  |
| `url` | `text` | no |  |
| `observed_at` | `timestamp with time zone` | no |  |
| `body` | `jsonb` | no |  |
| `variant` | `jsonb` | no |  |
| `root_key` | `text` | no |  |
| `host` | `text` | no |  |
| `license` | `text` | no |  |
| `source_version` | `bigint` | no |  |
| `allowed` | `integer` | no |  |
| `expires_at` | `timestamp with time zone` | no |  |
| `accepted` | `boolean` | no |  |

### projection.current_opinion

View · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `key` | `uuid` | no |  |
| `id` | `text` | no |  |
| `hardware_version` | `bigint` | no |  |
| `source` | `text` | no |  |
| `field` | `text` | no |  |
| `field_version` | `bigint` | no |  |
| `digest` | `text` | no |  |
| `url` | `text` | no |  |
| `topic` | `text` | no |  |
| `setting` | `text` | no |  |
| `position` | `text` | no |  |
| `observed_at` | `timestamp with time zone` | no |  |
| `contributor` | `uuid` | no |  |
| `original` | `uuid` | no |  |
| `reviewed_at` | `timestamp with time zone` | no |  |
| `source_version` | `bigint` | no |  |
| `expires_at` | `timestamp with time zone` | no |  |
| `allowed` | `integer` | no |  |
| `license` | `text` | no |  |
| `root_key` | `text` | no |  |
| `revision` | `text` | no |  |
| `summary_en` | `text` | no |  |
| `summary_tr` | `text` | no |  |
| `posted` | `date` | no |  |

### projection.current_text

View · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `text` | no |  |
| `hardware_version` | `bigint` | no |  |
| `lang` | `text` | no |  |
| `field` | `text` | no |  |
| `source` | `text` | no |  |
| `field_version` | `bigint` | no |  |
| `url` | `text` | no |  |
| `body` | `text` | no |  |
| `digest` | `text` | no |  |
| `ticket` | `uuid` | no |  |
| `reviewed_at` | `timestamp with time zone` | no |  |
| `searchable` | `boolean` | no |  |
| `terms` | `tsvector` | no |  |
| `allowed` | `integer` | no |  |
| `expires_at` | `timestamp with time zone` | no |  |
| `license` | `text` | no |  |
| `revision` | `text` | no |  |

### projection.editorial

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `text` | yes |  |
| `hardware_version` | `bigint` | yes |  |
| `lang` | `text` | yes |  |
| `field` | `text` | yes |  |
| `source` | `text` | yes |  |
| `field_version` | `bigint` | yes |  |
| `url` | `text` | yes |  |
| `body` | `text` | yes |  |
| `digest` | `text` | yes |  |
| `ticket` | `uuid` | yes | `gen_random_uuid()` |
| `reviewed_at` | `timestamp with time zone` | yes | `clock_timestamp()` |
| `searchable` | `boolean` | yes |  |
| `terms` | `tsvector` | no | `GENERATED STORED  CASE     WHEN searchable THEN to_tsvector(projection.dictionary(lang), projection.words(lang, body))     ELSE NULL::tsvector END` |

* `editorial_body_not_null` `NOT NULL body`
* `editorial_check` `CHECK ((((length(body) >= 1) AND (length(body) <= CASE     WHEN (field = 'description'::text) THEN 1400     ELSE 256 END)) AND (body IS NFC NORMALIZED) AND (body ~ '[^[:space:]]'::text) AND (body !~ '[[:cntrl:]<>]'::text)))`
* `editorial_check1` `CHECK ((digest = encode(sha256(convert_to(body, 'UTF8'::name)), 'hex'::text)))`
* `editorial_digest_not_null` `NOT NULL digest`
* `editorial_field_check` `CHECK ((field = ANY (ARRAY['description'::text, 'keywords'::text, 'review-excerpt'::text])))`
* `editorial_field_not_null` `NOT NULL field`
* `editorial_field_version_not_null` `NOT NULL field_version`
* `editorial_hardware_version_not_null` `NOT NULL hardware_version`
* `editorial_id_fkey` `FOREIGN KEY (id) REFERENCES projection.hardware(id)`
* `editorial_id_not_null` `NOT NULL id`
* `editorial_lang_check` `CHECK ((lang = ANY (ARRAY['en'::text, 'tr'::text])))`
* `editorial_lang_not_null` `NOT NULL lang`
* `editorial_pkey` `PRIMARY KEY (id, lang, field)`
* `editorial_reviewed_at_not_null` `NOT NULL reviewed_at`
* `editorial_searchable_not_null` `NOT NULL searchable`
* `editorial_source_field_fkey` `FOREIGN KEY (source, field) REFERENCES rights.field_grant(source, field)`
* `editorial_source_not_null` `NOT NULL source`
* `editorial_ticket_not_null` `NOT NULL ticket`
* `editorial_url_check` `CHECK (((length(url) <= 512) AND (url ~ '^https://[a-z0-9.-]+/[a-zA-Z0-9_~./-]+$'::text)))`
* `editorial_url_not_null` `NOT NULL url`
* `CREATE INDEX editorial_origin ON projection.editorial USING btree (source, field)`
* `CREATE UNIQUE INDEX editorial_pkey ON projection.editorial USING btree (id, lang, field)`
* `CREATE INDEX editorial_search ON projection.editorial USING gin (terms)`

### projection.evidence

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `source` | `text` | yes |  |
| `id` | `text` | yes |  |
| `field` | `text` | yes |  |
| `sequence` | `bigint` | yes |  |
| `field_version` | `bigint` | yes |  |
| `hardware_version` | `bigint` | yes |  |
| `digest` | `text` | yes |  |
| `url` | `text` | yes |  |
| `observed_at` | `timestamp with time zone` | yes |  |
| `body` | `jsonb` | yes |  |

* `evidence_body_check` `CHECK ((pg_column_size(body) <= 524288))`
* `evidence_body_not_null` `NOT NULL body`
* `evidence_digest_check` `CHECK ((digest ~ '^[a-f0-9]{64}$'::text))`
* `evidence_digest_not_null` `NOT NULL digest`
* `evidence_field_not_null` `NOT NULL field`
* `evidence_field_version_not_null` `NOT NULL field_version`
* `evidence_hardware_version_not_null` `NOT NULL hardware_version`
* `evidence_id_not_null` `NOT NULL id`
* `evidence_observed_at_not_null` `NOT NULL observed_at`
* `evidence_pkey` `PRIMARY KEY (id, field, source, sequence)`
* `evidence_sequence_check` `CHECK ((sequence > 0))`
* `evidence_sequence_not_null` `NOT NULL sequence`
* `evidence_source_field_fkey` `FOREIGN KEY (source, field) REFERENCES rights.field_grant(source, field)`
* `evidence_source_not_null` `NOT NULL source`
* `evidence_url_check` `CHECK (((url ~ '^https://[a-z0-9.-]+/[a-zA-Z0-9._~/%+-]*$'::text) AND (length(url) <= 1000)))`
* `evidence_url_not_null` `NOT NULL url`
* `CREATE INDEX evidence_by_source ON projection.evidence USING btree (source, field, field_version)`
* `CREATE UNIQUE INDEX evidence_pkey ON projection.evidence USING btree (id, field, source, sequence)`

### projection.evidence_head

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `text` | yes |  |
| `field` | `text` | yes |  |
| `source` | `text` | yes |  |
| `sequence` | `bigint` | yes |  |

* `evidence_head_field_not_null` `NOT NULL field`
* `evidence_head_id_field_source_sequence_fkey` `FOREIGN KEY (id, field, source, sequence) REFERENCES projection.evidence(id, field, source, sequence) ON DELETE CASCADE`
* `evidence_head_id_not_null` `NOT NULL id`
* `evidence_head_pkey` `PRIMARY KEY (id, field, source)`
* `evidence_head_sequence_not_null` `NOT NULL sequence`
* `evidence_head_source_not_null` `NOT NULL source`
* `CREATE UNIQUE INDEX evidence_head_pkey ON projection.evidence_head USING btree (id, field, source)`

### projection.feed_health

View · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `pending` | `bigint` | no |  |
| `blocked` | `bigint` | no |  |
| `overdue` | `bigint` | no |  |
| `invalid_pending` | `bigint` | no |  |
| `oldest` | `interval` | no |  |
| `published` | `bigint` | no |  |
| `rejected` | `bigint` | no |  |
| `samples` | `bigint` | no |  |
| `invalid_samples` | `bigint` | no |  |
| `queue_p95` | `interval` | no |  |
| `receipt_p95` | `interval` | no |  |

### projection.feed_receipt

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `source` | `text` | yes |  |
| `grant_version` | `bigint` | yes |  |
| `revision` | `bigint` | yes |  |
| `event_id` | `uuid` | yes |  |
| `publication` | `bigint` | yes |  |
| `policy` | `bigint` | yes |  |
| `decided_at` | `timestamp with time zone` | yes | `clock_timestamp()` |

* `feed_receipt_decided_at_not_null` `NOT NULL decided_at`
* `feed_receipt_event_id_key` `UNIQUE (event_id)`
* `feed_receipt_event_id_not_null` `NOT NULL event_id`
* `feed_receipt_grant_version_not_null` `NOT NULL grant_version`
* `feed_receipt_pkey` `PRIMARY KEY (source, grant_version, revision)`
* `feed_receipt_policy_not_null` `NOT NULL policy`
* `feed_receipt_publication_not_null` `NOT NULL publication`
* `feed_receipt_revision_not_null` `NOT NULL revision`
* `feed_receipt_source_fkey` `FOREIGN KEY (source) REFERENCES ingestion.feed(source) ON DELETE CASCADE`
* `feed_receipt_source_not_null` `NOT NULL source`
* `CREATE UNIQUE INDEX feed_receipt_event_id_key ON projection.feed_receipt USING btree (event_id)`
* `CREATE UNIQUE INDEX feed_receipt_pkey ON projection.feed_receipt USING btree (source, grant_version, revision)`

### projection.feed_sample

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `slot` | `smallint` | yes | `nextval('projection.feed_slot'::regclass)` |
| `accepted` | `boolean` | yes |  |
| `queue_time` | `interval` | no |  |
| `receipt_time` | `interval` | no |  |

* `feed_sample_accepted_not_null` `NOT NULL accepted`
* `feed_sample_pkey` `PRIMARY KEY (slot)`
* `feed_sample_slot_not_null` `NOT NULL slot`
* `CREATE UNIQUE INDEX feed_sample_pkey ON projection.feed_sample USING btree (slot)`

### projection.field_cursor

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `text` | yes |  |
| `field` | `text` | yes |  |
| `source` | `text` | yes |  |
| `sequence` | `bigint` | yes |  |
| `retired_through` | `bigint` | yes | `0` |

* `field_cursor_check` `CHECK (((retired_through >= 0) AND (retired_through <= sequence)))`
* `field_cursor_field_not_null` `NOT NULL field`
* `field_cursor_id_not_null` `NOT NULL id`
* `field_cursor_pkey` `PRIMARY KEY (id, field, source)`
* `field_cursor_retired_through_not_null` `NOT NULL retired_through`
* `field_cursor_sequence_not_null` `NOT NULL sequence`
* `field_cursor_source_not_null` `NOT NULL source`
* `CREATE UNIQUE INDEX field_cursor_pkey ON projection.field_cursor USING btree (id, field, source)`

### projection.hardware

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `text` | yes |  |
| `variant` | `jsonb` | yes |  |
| `version` | `bigint` | yes |  |
| `revision` | `text` | yes |  |
| `part_key` | `bytea` | no |  |

* `hardware_id_not_null` `NOT NULL id`
* `hardware_pkey` `PRIMARY KEY (id)`
* `hardware_revision_check` `CHECK ((revision ~ '^[a-zA-Z0-9_.-]{1,96}$'::text))`
* `hardware_revision_not_null` `NOT NULL revision`
* `hardware_variant_not_null` `NOT NULL variant`
* `hardware_version_check` `CHECK ((version > 0))`
* `hardware_version_not_null` `NOT NULL version`
* `CREATE UNIQUE INDEX hardware_pkey ON projection.hardware USING btree (id)`

### projection.identity_record

View · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `text` | no |  |
| `variant` | `jsonb` | no |  |

### projection.last_quote

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `source` | `text` | yes |  |
| `id` | `text` | yes |  |
| `observed_at` | `timestamp with time zone` | yes |  |
| `digest` | `bytea` | yes |  |
| `state_key` | `text` | yes | `'unknown'::text` |

* `last_quote_digest_not_null` `NOT NULL digest`
* `last_quote_id_not_null` `NOT NULL id`
* `last_quote_observed_at_not_null` `NOT NULL observed_at`
* `last_quote_pkey` `PRIMARY KEY (source, id, state_key)`
* `last_quote_source_fkey` `FOREIGN KEY (source) REFERENCES ingestion.feed(source) ON DELETE CASCADE`
* `last_quote_source_not_null` `NOT NULL source`
* `last_quote_state_key_not_null` `NOT NULL state_key`
* `CREATE UNIQUE INDEX last_quote_pkey ON projection.last_quote USING btree (source, id, state_key)`

### projection.list_price

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `text` | yes |  |
| `country` | `text` | yes |  |
| `currency` | `text` | no |  |
| `amount` | `numeric` | no |  |
| `tax_included` | `boolean` | no |  |
| `seller` | `text` | yes |  |
| `url` | `text` | yes |  |
| `seen` | `date` | yes |  |
| `status` | `text` | no |  |

* `list_price_amount_check` `CHECK (((amount > (0)::numeric) AND (amount < ('10000000000'::bigint)::numeric) AND (scale(amount) <= 2)))`
* `list_price_check` `CHECK ( CASE     WHEN (amount IS NULL) THEN ((currency IS NULL) AND (tax_included IS NULL) AND (COALESCE(status, ''::text) = ANY (ARRAY['discontinued'::text, 'unpublished'::text])))     ELSE ((currency IS NOT NULL) AND (status IS DISTINCT FROM 'unpublished'::text)) END)`
* `list_price_country_check` `CHECK ((country ~ '^[A-Z]{2}$'::text))`
* `list_price_country_not_null` `NOT NULL country`
* `list_price_currency_check` `CHECK ((currency ~ '^[A-Z]{3}$'::text))`
* `list_price_id_fkey` `FOREIGN KEY (id) REFERENCES projection.hardware(id)`
* `list_price_id_not_null` `NOT NULL id`
* `list_price_pkey` `PRIMARY KEY (id, country)`
* `list_price_seen_not_null` `NOT NULL seen`
* `list_price_seller_check` `CHECK ((((length(seller) >= 1) AND (length(seller) <= 100)) AND (seller ~ '[^[:space:]]'::text) AND (seller !~ '[[:cntrl:]<>]'::text)))`
* `list_price_seller_not_null` `NOT NULL seller`
* `list_price_status_check` `CHECK ((status = ANY (ARRAY['available'::text, 'out-of-stock'::text, 'discontinued'::text, 'unpublished'::text])))`
* `list_price_url_check` `CHECK (((length(url) <= 512) AND (url ~ '^https://[a-z0-9.-]+/[^[:space:][:cntrl:]<>"]*$'::text)))`
* `list_price_url_not_null` `NOT NULL url`
* `CREATE UNIQUE INDEX list_price_pkey ON projection.list_price USING btree (id, country)`

### projection.listing

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `source` | `text` | yes |  |
| `grant_version` | `bigint` | yes |  |
| `variant_id` | `text` | yes |  |
| `destination` | `jsonb` | yes |  |
| `observed_at` | `timestamp with time zone` | yes |  |
| `history` | `boolean` | yes |  |
| `body` | `jsonb` | yes |  |
| `state_key` | `text` | yes | `GENERATED STORED COALESCE((body #>> '{Quote,Condition}'::text[]), 'unknown'::text)` |

* `current_listings_only` `CHECK ((NOT history))`
* `listing_body_not_null` `NOT NULL body`
* `listing_destination_not_null` `NOT NULL destination`
* `listing_grant_version_not_null` `NOT NULL grant_version`
* `listing_history_not_null` `NOT NULL history`
* `listing_observed_at_not_null` `NOT NULL observed_at`
* `listing_pkey` `PRIMARY KEY (source, variant_id, destination, history, observed_at, state_key)`
* `listing_source_fkey` `FOREIGN KEY (source) REFERENCES rights.source(source)`
* `listing_source_not_null` `NOT NULL source`
* `listing_state_key_not_null` `NOT NULL state_key`
* `listing_variant_id_fkey` `FOREIGN KEY (variant_id) REFERENCES projection.variant(id)`
* `listing_variant_id_not_null` `NOT NULL variant_id`
* `CREATE INDEX active_prices ON projection.listing USING btree (destination, observed_at) WHERE (NOT history)`
* `CREATE INDEX curated_by_variant ON projection.listing USING btree (variant_id, destination, history)`
* `CREATE INDEX curated_current ON projection.listing USING btree (destination, variant_id) WHERE (NOT history)`
* `CREATE UNIQUE INDEX listing_pkey ON projection.listing USING btree (source, variant_id, destination, history, observed_at, state_key)`
* `CREATE UNIQUE INDEX one_current_condition ON projection.listing USING btree (source, variant_id, destination, state_key) WHERE (NOT history)`

### projection.live_claim

View · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `source` | `text` | no |  |
| `id` | `text` | no |  |
| `variant` | `jsonb` | no |  |
| `mpn` | `text` | no |  |
| `quote` | `jsonb` | no |  |
| `root_key` | `text` | no |  |
| `origin` | `text` | no |  |
| `manufacturer` | `boolean` | no |  |
| `digest` | `bytea` | no |  |
| `grant_version` | `bigint` | no |  |
| `allowed` | `integer` | no |  |

### projection.model_identity

View · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `text` | no |  |
| `variant` | `jsonb` | no |  |
| `part_key` | `bytea` | no |  |

### projection.opinion

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `key` | `uuid` | yes | `gen_random_uuid()` |
| `id` | `text` | yes |  |
| `hardware_version` | `bigint` | yes |  |
| `source` | `text` | yes |  |
| `field` | `text` | yes |  |
| `field_version` | `bigint` | yes |  |
| `digest` | `text` | yes |  |
| `url` | `text` | yes |  |
| `topic` | `text` | yes |  |
| `setting` | `text` | yes |  |
| `position` | `text` | yes |  |
| `observed_at` | `timestamp with time zone` | yes |  |
| `contributor` | `uuid` | no |  |
| `original` | `uuid` | no |  |
| `reviewed_at` | `timestamp with time zone` | no |  |
| `summary_en` | `text` | no |  |
| `summary_tr` | `text` | no |  |
| `posted` | `date` | no |  |

* `opinion_check` `CHECK ((((contributor IS NULL) = (original IS NULL)) AND ((original IS NULL) = (reviewed_at IS NULL))))`
* `opinion_digest_check` `CHECK ((digest ~ '^[a-f0-9]{64}$'::text))`
* `opinion_digest_not_null` `NOT NULL digest`
* `opinion_field_check` `CHECK ((field = ANY (ARRAY['expert'::text, 'community'::text])))`
* `opinion_field_not_null` `NOT NULL field`
* `opinion_field_version_not_null` `NOT NULL field_version`
* `opinion_hardware_version_not_null` `NOT NULL hardware_version`
* `opinion_id_hardware_version_source_field_digest_topic_setti_key` `UNIQUE (id, hardware_version, source, field, digest, topic, setting)`
* `opinion_id_not_null` `NOT NULL id`
* `opinion_key_not_null` `NOT NULL key`
* `opinion_observed_at_not_null` `NOT NULL observed_at`
* `opinion_pkey` `PRIMARY KEY (key)`
* `opinion_position_check` `CHECK (("position" = ANY (ARRAY['positive'::text, 'negative'::text, 'mixed'::text])))`
* `opinion_position_not_null` `NOT NULL "position"`
* `opinion_posted` `CHECK ((posted <= ((observed_at AT TIME ZONE 'UTC'::text))::date))`
* `opinion_setting_check` `CHECK ((setting = ANY (ARRAY['unspecified'::text, 'commute'::text, 'studio'::text, 'office'::text, 'home'::text, 'exercise'::text, 'glasses'::text, 'foam-tips'::text, 'silicone-tips'::text, 'stock-pads'::text, 'replacement-pads'::text, 'long-term'::text])))`
* `opinion_setting_not_null` `NOT NULL setting`
* `opinion_source_field_fkey` `FOREIGN KEY (source, field) REFERENCES rights.field_grant(source, field)`
* `opinion_source_not_null` `NOT NULL source`
* `opinion_summary` `CHECK ((((summary_en IS NULL) = (summary_tr IS NULL)) AND ((summary_en IS NULL) OR (reviewed_at IS NOT NULL))))`
* `opinion_summary_en_check` `CHECK ((((char_length(summary_en) >= 1) AND (char_length(summary_en) <= 256)) AND (summary_en = btrim(summary_en)) AND (summary_en !~ '[[:cntrl:]]'::text) AND (summary_en ~ '[A-Za-z]'::text)))`
* `opinion_summary_tr_check` `CHECK ((((char_length(summary_tr) >= 1) AND (char_length(summary_tr) <= 256)) AND (summary_tr = btrim(summary_tr)) AND (summary_tr !~ '[[:cntrl:]]'::text) AND (summary_tr ~ '[A-Za-z]'::text)))`
* `opinion_topic_check` `CHECK ((topic = ANY (ARRAY['bass'::text, 'vocals'::text, 'treble'::text, 'soundstage'::text, 'comfort'::text, 'isolation'::text, 'leakage'::text, 'durability'::text, 'firmware'::text, 'fit'::text, 'issue'::text, 'tone'::text])))`
* `opinion_topic_not_null` `NOT NULL topic`
* `opinion_url_check` `CHECK ((url ~ '^https://((?!([a-z0-9-]+\.)*reddit\.com/)[a-z0-9.-]+/(reviews|posts|threads)/[1-9][0-9]{0,18}|www\.reddit\.com/r/(?![uU]_)[A-Za-z0-9_]{2,21}/comments/[a-z0-9]{4,10}|forum\.headphones\.com/p/[1-9][0-9]{0,18}|www\.audiosciencereview\.com/forum/index\.php\?posts/[1-9][0-9]{0,18}/|www\.computerbase\.de/forum/posts/[1-9][0-9]{0,18}/|www\.ozbargain\.com\.au/node/[1-9][0-9]{0,18}#comment-[1-9][0-9]{0,18}|forum\.mp3store\.pl/topic/[1-9][0-9]{0,9}-[a-z0-9-]{1,80}/\?do=findComment&comment=[1-9][0-9]{0,18})$'::text))`
* `opinion_url_not_null` `NOT NULL url`
* `CREATE UNIQUE INDEX opinion_id_hardware_version_source_field_digest_topic_setti_key ON projection.opinion USING btree (id, hardware_version, source, field, digest, topic, setting)`
* `CREATE UNIQUE INDEX opinion_pkey ON projection.opinion USING btree (key)`
* `CREATE INDEX opinion_recent ON projection.opinion USING btree (id, hardware_version, observed_at DESC, key) WHERE (reviewed_at IS NOT NULL)`
* `CREATE INDEX opinion_retention ON projection.opinion USING btree (observed_at)`
* `CREATE INDEX opinion_rights ON projection.opinion USING btree (source, field)`

### projection.pending_checks

View · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `text` | no |  |
| `hardware_version` | `bigint` | no |  |
| `topic` | `text` | no |  |
| `opened` | `date` | no |  |
| `decision` | `text` | no |  |

### projection.price_path_conflict

View · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `source` | `text` | no |  |
| `variant_id` | `text` | no |  |
| `destination` | `jsonb` | no |  |
| `state_key` | `text` | no |  |

### projection.price_sample

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `source` | `text` | yes |  |
| `id` | `text` | yes |  |
| `variant` | `jsonb` | yes |  |
| `mpn` | `text` | yes |  |
| `observed_at` | `timestamp with time zone` | yes |  |
| `quote` | `jsonb` | yes |  |
| `state_key` | `text` | yes | `GENERATED STORED COALESCE((quote ->> 'Condition'::text), 'unknown'::text)` |

* `price_history_disabled` `CHECK (false)`
* `price_sample_id_not_null` `NOT NULL id`
* `price_sample_mpn_not_null` `NOT NULL mpn`
* `price_sample_observed_at_not_null` `NOT NULL observed_at`
* `price_sample_pkey` `PRIMARY KEY (source, id, observed_at, state_key)`
* `price_sample_quote_not_null` `NOT NULL quote`
* `price_sample_source_fkey` `FOREIGN KEY (source) REFERENCES ingestion.feed(source) ON DELETE CASCADE`
* `price_sample_source_not_null` `NOT NULL source`
* `price_sample_state_key_not_null` `NOT NULL state_key`
* `price_sample_variant_not_null` `NOT NULL variant`
* `CREATE INDEX history_by_variant ON projection.price_sample USING btree (id, source, observed_at)`
* `CREATE UNIQUE INDEX price_sample_pkey ON projection.price_sample USING btree (source, id, observed_at, state_key)`

### projection.rate

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `base_code` | `text` | yes |  |
| `target_code` | `text` | yes |  |
| `published_at` | `timestamp with time zone` | yes |  |
| `valid_until` | `timestamp with time zone` | yes |  |
| `multiplier` | `numeric` | yes |  |
| `digest` | `text` | yes |  |

* `rate_base_code_not_null` `NOT NULL base_code`
* `rate_base_code_target_code_fkey` `FOREIGN KEY (base_code, target_code) REFERENCES rights.rate_pair(base_code, target_code) ON DELETE CASCADE`
* `rate_digest_check` `CHECK ((digest ~ '^[a-f0-9]{64}$'::text))`
* `rate_digest_not_null` `NOT NULL digest`
* `rate_multiplier_not_null` `NOT NULL multiplier`
* `rate_pkey` `PRIMARY KEY (base_code, target_code, published_at)`
* `rate_published_at_not_null` `NOT NULL published_at`
* `rate_target_code_not_null` `NOT NULL target_code`
* `rate_valid_until_not_null` `NOT NULL valid_until`
* `CREATE UNIQUE INDEX rate_pkey ON projection.rate USING btree (base_code, target_code, published_at)`

### projection.review

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `text` | yes |  |
| `field` | `text` | yes |  |
| `source` | `text` | yes |  |
| `sequence` | `bigint` | yes |  |
| `accepted` | `boolean` | yes |  |
| `decided_at` | `timestamp with time zone` | yes | `clock_timestamp()` |

* `review_accepted_not_null` `NOT NULL accepted`
* `review_decided_at_not_null` `NOT NULL decided_at`
* `review_field_not_null` `NOT NULL field`
* `review_id_field_source_sequence_fkey` `FOREIGN KEY (id, field, source, sequence) REFERENCES projection.evidence(id, field, source, sequence) ON DELETE CASCADE`
* `review_id_not_null` `NOT NULL id`
* `review_pkey` `PRIMARY KEY (id, field, source, sequence)`
* `review_sequence_not_null` `NOT NULL sequence`
* `review_source_not_null` `NOT NULL source`
* `CREATE UNIQUE INDEX review_pkey ON projection.review USING btree (id, field, source, sequence)`

### projection.review_video

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `text` | yes |  |
| `market` | `text` | yes |  |
| `hardware` | `bigint` | yes |  |
| `source` | `text` | yes |  |
| `grant_version` | `bigint` | yes |  |
| `video` | `text` | yes |  |
| `channel` | `text` | yes |  |
| `lang` | `text` | yes |  |
| `published_at` | `timestamp with time zone` | yes |  |
| `checked_at` | `timestamp with time zone` | yes |  |
| `valid_until` | `timestamp with time zone` | yes |  |
| `method` | `text` | yes |  |
| `disclosure` | `text` | yes |  |
| `withdrawn_at` | `timestamp with time zone` | no |  |

* `review_video_channel_check` `CHECK ((((length(btrim(channel)) >= 1) AND (length(btrim(channel)) <= 100)) AND (channel !~ '[[:cntrl:]<>]'::text)))`
* `review_video_channel_not_null` `NOT NULL channel`
* `review_video_check` `CHECK ((((published_at >= '2005-01-01 02:00:00+02'::timestamp with time zone) AND (published_at <= checked_at)) AND (checked_at < valid_until) AND (valid_until <= (checked_at + '7 days'::interval))))`
* `review_video_checked_at_not_null` `NOT NULL checked_at`
* `review_video_disclosure_check` `CHECK ((disclosure = ANY (ARRAY['independent'::text, 'sample'::text, 'affiliate'::text, 'sponsored'::text, 'unknown'::text])))`
* `review_video_disclosure_not_null` `NOT NULL disclosure`
* `review_video_grant_version_not_null` `NOT NULL grant_version`
* `review_video_hardware_not_null` `NOT NULL hardware`
* `review_video_id_fkey` `FOREIGN KEY (id) REFERENCES projection.hardware(id) ON DELETE CASCADE`
* `review_video_id_not_null` `NOT NULL id`
* `review_video_lang_check` `CHECK ((lang ~ '^[a-z]{2}$'::text))`
* `review_video_lang_not_null` `NOT NULL lang`
* `review_video_market_check` `CHECK ((market ~ '^[A-Z]{2}$'::text))`
* `review_video_market_not_null` `NOT NULL market`
* `review_video_method_check` `CHECK ((method = ANY (ARRAY['listening'::text, 'measurement'::text, 'comparison'::text])))`
* `review_video_method_not_null` `NOT NULL method`
* `review_video_pkey` `PRIMARY KEY (id, market)`
* `review_video_published_at_not_null` `NOT NULL published_at`
* `review_video_source_fkey` `FOREIGN KEY (source) REFERENCES rights.source(source) ON DELETE CASCADE`
* `review_video_source_not_null` `NOT NULL source`
* `review_video_valid_until_not_null` `NOT NULL valid_until`
* `review_video_video_check` `CHECK ((video ~ '^[a-zA-Z0-9_-]{11}$'::text))`
* `review_video_video_not_null` `NOT NULL video`
* `CREATE UNIQUE INDEX review_video_pkey ON projection.review_video USING btree (id, market)`

### projection.search_lead

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `text` | yes |  |
| `topic` | `text` | yes |  |
| `source` | `text` | yes |  |
| `second_source` | `text` | yes |  |
| `scope_key` | `text` | yes |  |
| `urls` | `text[]` | yes |  |
| `expires_at` | `timestamp with time zone` | yes |  |
| `ticket` | `uuid` | no | `gen_random_uuid()` |
| `reviewed` | `text[]` | yes | `'{}'::text[]` |

* `search_lead_check` `CHECK (((ticket IS NULL) = (cardinality(urls) = 0)))`
* `search_lead_check1` `CHECK (((cardinality(reviewed) + cardinality(urls)) <= 64))`
* `search_lead_expires_at_not_null` `NOT NULL expires_at`
* `search_lead_id_not_null` `NOT NULL id`
* `search_lead_pkey` `PRIMARY KEY (id, topic)`
* `search_lead_reviewed_not_null` `NOT NULL reviewed`
* `search_lead_scope_key_not_null` `NOT NULL scope_key`
* `search_lead_second_source_not_null` `NOT NULL second_source`
* `search_lead_source_not_null` `NOT NULL source`
* `search_lead_ticket_key` `UNIQUE (ticket)`
* `search_lead_topic_not_null` `NOT NULL topic`
* `search_lead_urls_not_null` `NOT NULL urls`
* `CREATE INDEX lead_expiry ON projection.search_lead USING btree (expires_at)`
* `CREATE INDEX lead_first ON projection.search_lead USING btree (source, topic)`
* `CREATE INDEX lead_second ON projection.search_lead USING btree (second_source, topic)`
* `CREATE UNIQUE INDEX search_lead_pkey ON projection.search_lead USING btree (id, topic)`
* `CREATE UNIQUE INDEX search_lead_ticket_key ON projection.search_lead USING btree (ticket)`

### projection.search_terms

View · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `text` | no |  |
| `variant` | `jsonb` | no |  |
| `brand_key` | `text` | no |  |
| `model_key` | `text` | no |  |
| `form_key` | `text` | no |  |
| `id_key` | `text` | no |  |
| `numbers` | `text` | no |  |

### projection.variant

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `text` | yes |  |
| `body` | `jsonb` | yes |  |
| `brand_key` | `text` | no | `GENERATED STORED projection.fold((body ->> 'Brand'::text))` |
| `model_key` | `text` | no | `GENERATED STORED projection.fold((body ->> 'Model'::text))` |
| `form_key` | `text` | no | `GENERATED STORED projection.fold((body ->> 'Form'::text))` |
| `id_key` | `text` | no | `GENERATED STORED projection.fold(id)` |
| `digits` | `text` | no | `GENERATED STORED regexp_replace((body ->> 'Model'::text), '[^0-9]'::text, ''::text, 'g'::text)` |

* `variant_body_check` `CHECK ((body ?& ARRAY['Id'::text, 'Brand'::text, 'Model'::text, 'Form'::text]))`
* `variant_body_not_null` `NOT NULL body`
* `variant_id_not_null` `NOT NULL id`
* `variant_pkey` `PRIMARY KEY (id)`
* `CREATE INDEX brand_search ON projection.variant USING gin (brand_key catalog_text.gin_trgm_ops)`
* `CREATE INDEX form_search ON projection.variant USING btree (form_key)`
* `CREATE INDEX identifier_search ON projection.variant USING btree (id_key)`
* `CREATE INDEX model_search ON projection.variant USING gin (model_key catalog_text.gin_trgm_ops)`
* `CREATE INDEX product_search ON projection.variant USING gin (((brand_key || model_key)) catalog_text.gin_trgm_ops)`
* `CREATE UNIQUE INDEX variant_pkey ON projection.variant USING btree (id)`

### projection.verified

View · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `text` | no |  |
| `variant` | `jsonb` | no |  |
| `mpn` | `text` | no |  |

## read_model

### read_model.catalog

View · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `payload` | `jsonb` | no |  |

### read_model.curated

View · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `payload` | `jsonb` | no |  |

### read_model.variant_ids

View · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `text` | no |  |

## research

### research.event

Table · Row security forced

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `job_id` | `uuid` | yes |  |
| `sequence` | `bigint` | yes |  |
| `state` | `text` | yes |  |
| `occurred_at` | `timestamp with time zone` | yes | `clock_timestamp()` |

* `event_job_id_fkey` `FOREIGN KEY (job_id) REFERENCES research.job(id) ON DELETE CASCADE`
* `event_job_id_not_null` `NOT NULL job_id`
* `event_occurred_at_not_null` `NOT NULL occurred_at`
* `event_pkey` `PRIMARY KEY (job_id, sequence)`
* `event_sequence_not_null` `NOT NULL sequence`
* `event_state_not_null` `NOT NULL state`
* `CREATE UNIQUE INDEX event_pkey ON research.event USING btree (job_id, sequence)`
* Policy `event_operations`

### research.job

Table · Row security forced

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `uuid` | yes | `gen_random_uuid()` |
| `member_id` | `uuid` | yes |  |
| `operation` | `text` | yes |  |
| `request_key` | `bytea` | yes |  |
| `fingerprint` | `bytea` | yes |  |
| `intent` | `jsonb` | yes |  |
| `provider` | `text` | yes |  |
| `created_at` | `timestamp with time zone` | yes | `clock_timestamp()` |
| `state` | `text` | yes | `'Queued'::text` |
| `generation` | `bigint` | yes | `0` |
| `lease_end` | `timestamp with time zone` | no |  |
| `sequence` | `bigint` | yes | `3` |
| `report` | `jsonb` | no |  |
| `rights_version` | `bigint` | no |  |
| `publication_version` | `bigint` | no |  |
| `evidence_key` | `text` | no |  |
| `refresh_of` | `uuid` | no |  |
| `search_key` | `text` | no |  |
| `temporary_until` | `timestamp with time zone` | no |  |

* `deep_operation` `CHECK (((NOT (intent ? 'deep'::text)) OR ((operation = 'research'::text) AND ((intent -> 'deep'::text) = 'true'::jsonb))))`
* `job_check` `CHECK (((state = 'Running'::text) = (lease_end IS NOT NULL)))`
* `job_check1` `CHECK (((state = 'Completed'::text) = (report IS NOT NULL)))`
* `job_check2` `CHECK (((temporary_until IS NULL) OR ((operation = 'assistant'::text) AND isfinite(temporary_until))))`
* `job_created_at_not_null` `NOT NULL created_at`
* `job_fingerprint_check` `CHECK ((octet_length(fingerprint) = 32))`
* `job_fingerprint_not_null` `NOT NULL fingerprint`
* `job_generation_not_null` `NOT NULL generation`
* `job_id_not_null` `NOT NULL id`
* `job_intent_check` `CHECK (((jsonb_typeof(intent) = 'object'::text) AND (pg_column_size(intent) <= 16384)))`
* `job_intent_not_null` `NOT NULL intent`
* `job_member_id_fkey` `FOREIGN KEY (member_id) REFERENCES accounts.member(id) ON DELETE CASCADE`
* `job_member_id_not_null` `NOT NULL member_id`
* `job_member_id_operation_request_key_key` `UNIQUE (member_id, operation, request_key)`
* `job_operation_check` `CHECK ((operation = ANY (ARRAY['assistant'::text, 'research'::text])))`
* `job_operation_not_null` `NOT NULL operation`
* `job_pkey` `PRIMARY KEY (id)`
* `job_provider_not_null` `NOT NULL provider`
* `job_refresh_of_fkey` `FOREIGN KEY (refresh_of) REFERENCES research.job(id) ON DELETE SET NULL`
* `job_report_check` `CHECK (((jsonb_typeof(report) = 'object'::text) AND (pg_column_size(report) <= 65536)))`
* `job_request_key_check` `CHECK ((octet_length(request_key) = 32))`
* `job_request_key_not_null` `NOT NULL request_key`
* `job_sequence_not_null` `NOT NULL sequence`
* `job_state_check` `CHECK ((state = ANY (ARRAY['Queued'::text, 'Running'::text, 'Completed'::text, 'Failed'::text, 'Interrupted'::text, 'Cancelled'::text])))`
* `job_state_not_null` `NOT NULL state`
* `private_ranking` `CHECK (((NOT (intent ? 'preferences'::text)) OR ((provider = 'local'::text) AND (jsonb_typeof((intent -> 'preferences'::text)) = 'array'::text) AND ((jsonb_array_length((intent -> 'preferences'::text)) >= 1) AND (jsonb_array_length((intent -> 'preferences'::text)) <= 12)))))`
* `research_refresh_source` `CHECK (((refresh_of IS NULL) OR ((operation = 'research'::text) AND (refresh_of <> id))))`
* `CREATE INDEX export_job_page ON research.job USING btree (member_id, created_at, id)`
* `CREATE UNIQUE INDEX job_member_id_operation_request_key_key ON research.job USING btree (member_id, operation, request_key)`
* `CREATE UNIQUE INDEX job_pkey ON research.job USING btree (id)`
* `CREATE INDEX job_ready ON research.job USING btree (provider, created_at, id) WHERE (state = 'Queued'::text)`
* `CREATE INDEX job_timeout ON research.job USING btree (lease_end) WHERE (state = 'Running'::text)`
* `CREATE INDEX member_job_time ON research.job USING btree (member_id, created_at)`
* `CREATE INDEX research_library ON research.job USING btree (member_id, created_at DESC, id DESC) WHERE (operation = 'research'::text)`
* `CREATE INDEX research_refresh_origin ON research.job USING btree (refresh_of) WHERE (refresh_of IS NOT NULL)`
* `CREATE INDEX temporary_chat_deadline ON research.job USING btree (temporary_until, id) WHERE (temporary_until IS NOT NULL)`
* Policy `job_operations`

### research.removed

Table · Row security forced

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `member_id` | `uuid` | yes |  |
| `key_hash` | `bytea` | yes |  |
| `charge_id` | `uuid` | no |  |
| `charged_at` | `timestamp with time zone` | no |  |

* `removed_charge_id_fkey` `FOREIGN KEY (charge_id) REFERENCES billing.reservation(job_id)`
* `removed_check` `CHECK (((charge_id IS NULL) = (charged_at IS NULL)))`
* `removed_key_hash_check` `CHECK ((octet_length(key_hash) = 32))`
* `removed_key_hash_not_null` `NOT NULL key_hash`
* `removed_member_id_fkey` `FOREIGN KEY (member_id) REFERENCES accounts.member(id) ON DELETE CASCADE`
* `removed_member_id_not_null` `NOT NULL member_id`
* `removed_pkey` `PRIMARY KEY (member_id, key_hash)`
* `CREATE INDEX removed_charges ON research.removed USING btree (member_id, charged_at) WHERE (charge_id IS NOT NULL)`
* `CREATE INDEX removed_month ON research.removed USING btree (charged_at, member_id) WHERE (charge_id IS NOT NULL)`
* `CREATE UNIQUE INDEX removed_pkey ON research.removed USING btree (member_id, key_hash)`
* Policy `removed_operations`

## rights

### rights.active_field

View · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `source` | `text` | no |  |
| `field` | `text` | no |  |
| `source_version` | `bigint` | no |  |
| `version` | `bigint` | no |  |
| `root_key` | `text` | no |  |
| `host` | `text` | no |  |
| `license` | `text` | no |  |
| `allowed` | `integer` | no |  |
| `expires_at` | `timestamp with time zone` | no |  |

### rights.active_rates

View · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `base_code` | `text` | no |  |
| `target_code` | `text` | no |  |
| `source` | `text` | no |  |
| `grant_version` | `bigint` | no |  |
| `digits` | `smallint` | no |  |
| `reference_url` | `text` | no |  |
| `expires_at` | `timestamp with time zone` | no |  |

### rights.compatibility_checks

View · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `key` | `uuid` | no |  |
| `id` | `text` | no |  |
| `hardware_version` | `bigint` | no |  |
| `revision` | `text` | no |  |
| `source` | `text` | no |  |
| `field` | `text` | no |  |
| `sequence` | `bigint` | no |  |
| `setup` | `jsonb` | no |  |
| `supported` | `boolean` | no |  |
| `digest` | `text` | no |  |
| `url` | `text` | no |  |
| `observed_at` | `timestamp with time zone` | no |  |
| `approved` | `boolean` | no |  |

### rights.field_grant

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `source` | `text` | yes |  |
| `field` | `text` | yes |  |
| `source_version` | `bigint` | yes |  |
| `version` | `bigint` | yes |  |
| `allowed` | `integer` | yes |  |
| `root_key` | `text` | yes |  |
| `host` | `text` | yes |  |
| `license` | `text` | yes |  |
| `expires_at` | `timestamp with time zone` | yes |  |

* `connection_grant_metadata` `CHECK (((allowed = 0) OR rights.displayable_connection(field, source_version, version, license))) NOT VALID`
* `field_grant_allowed_check` `CHECK (((allowed >= 0) AND (allowed <= 2047)))`
* `field_grant_allowed_not_null` `NOT NULL allowed`
* `field_grant_expires_at_not_null` `NOT NULL expires_at`
* `field_grant_field_check` `CHECK ((field = ANY (ARRAY['weight'::text, 'impedance'::text, 'sensitivity'::text, 'driver'::text, 'enclosure'::text, 'frequency-response'::text, 'isolation'::text, 'distortion'::text, 'community'::text, 'expert'::text, 'compat-audio-sharing'::text, 'compat-anc'::text, 'compat-transparency'::text, 'compat-head-tracking'::text, 'compat-spatial-audio'::text, 'compat-multipoint'::text, 'compat-aac'::text, 'compat-ldac'::text, 'compat-aptx'::text, 'compat-equalizer'::text, 'compat-microphone'::text, 'description'::text, 'keywords'::text, 'review-excerpt'::text, 'device-plug'::text, 'headphone-plug'::text, 'wireless'::text, 'driver-size'::text, 'frequency-range'::text, 'cable'::text, 'bluetooth'::text, 'codecs'::text, 'battery'::text])))`
* `field_grant_field_not_null` `NOT NULL field`
* `field_grant_host_check` `CHECK ((host ~ '^[a-z0-9][a-z0-9.-]{0,251}[a-z0-9]$'::text))`
* `field_grant_host_not_null` `NOT NULL host`
* `field_grant_license_check` `CHECK (((length(license) >= 1) AND (length(license) <= 96)))`
* `field_grant_license_not_null` `NOT NULL license`
* `field_grant_pkey` `PRIMARY KEY (source, field)`
* `field_grant_root_key_check` `CHECK ((root_key ~ '^[a-z0-9_-]{1,80}$'::text))`
* `field_grant_root_key_not_null` `NOT NULL root_key`
* `field_grant_source_fkey` `FOREIGN KEY (source) REFERENCES rights.source(source)`
* `field_grant_source_not_null` `NOT NULL source`
* `field_grant_source_version_not_null` `NOT NULL source_version`
* `field_grant_version_check` `CHECK ((version > 0))`
* `field_grant_version_not_null` `NOT NULL version`
* `CREATE INDEX expiring_fields ON rights.field_grant USING btree (expires_at)`
* `CREATE UNIQUE INDEX field_grant_pkey ON rights.field_grant USING btree (source, field)`

### rights.pending_field

View · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `text` | no |  |
| `field` | `text` | no |  |
| `source` | `text` | no |  |
| `sequence` | `bigint` | no |  |
| `digest` | `text` | no |  |
| `url` | `text` | no |  |
| `body` | `jsonb` | no |  |

### rights.pending_opinion

View · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `key` | `uuid` | no |  |
| `id` | `text` | no |  |
| `hardware_version` | `bigint` | no |  |
| `source` | `text` | no |  |
| `field` | `text` | no |  |
| `digest` | `text` | no |  |
| `url` | `text` | no |  |
| `topic` | `text` | no |  |
| `setting` | `text` | no |  |
| `position` | `text` | no |  |
| `observed_at` | `timestamp with time zone` | no |  |
| `posted` | `date` | no |  |

### rights.rate_pair

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `base_code` | `text` | yes |  |
| `target_code` | `text` | yes |  |
| `source` | `text` | yes |  |
| `grant_version` | `bigint` | yes |  |
| `digits` | `smallint` | yes |  |
| `reference_url` | `text` | yes |  |

* `rate_pair_base_code_check` `CHECK ((base_code ~ '^[A-Z]{3}$'::text))`
* `rate_pair_base_code_not_null` `NOT NULL base_code`
* `rate_pair_check` `CHECK (((target_code ~ '^[A-Z]{3}$'::text) AND (target_code <> base_code)))`
* `rate_pair_digits_check` `CHECK (((digits >= 0) AND (digits <= 4)))`
* `rate_pair_digits_not_null` `NOT NULL digits`
* `rate_pair_grant_version_not_null` `NOT NULL grant_version`
* `rate_pair_pkey` `PRIMARY KEY (base_code, target_code)`
* `rate_pair_reference_url_check` `CHECK (((reference_url ~ '^https://[a-z0-9.-]+/[A-Za-z0-9_./-]*$'::text) AND (length(reference_url) <= 1024)))`
* `rate_pair_reference_url_not_null` `NOT NULL reference_url`
* `rate_pair_source_fkey` `FOREIGN KEY (source) REFERENCES rights.source(source)`
* `rate_pair_source_not_null` `NOT NULL source`
* `rate_pair_target_code_not_null` `NOT NULL target_code`
* `CREATE UNIQUE INDEX rate_pair_pkey ON rights.rate_pair USING btree (base_code, target_code)`
* `CREATE INDEX rate_source ON rights.rate_pair USING btree (source)`

### rights.source

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `source` | `text` | yes |  |
| `version` | `bigint` | yes |  |
| `allowed` | `integer` | yes |  |
| `expires_at` | `timestamp with time zone` | yes |  |

* `source_allowed_check` `CHECK ((((allowed >= 0) AND (allowed <= 2047)) OR ((source ~ '^photo:[0-9a-f]{64}$'::text) AND ((allowed >= 2048) AND (allowed <= 4095)))))`
* `source_allowed_not_null` `NOT NULL allowed`
* `source_expires_at_not_null` `NOT NULL expires_at`
* `source_pkey` `PRIMARY KEY (source)`
* `source_source_check` `CHECK (((length(source) >= 1) AND (length(source) <= 128)))`
* `source_source_not_null` `NOT NULL source`
* `source_version_check` `CHECK ((version > 0))`
* `source_version_not_null` `NOT NULL version`
* `visible_source_name` `CHECK (((allowed = 0) OR rights.has_text(source))) NOT VALID`
* `CREATE INDEX expiring_sources ON rights.source USING btree (expires_at)`
* `CREATE UNIQUE INDEX source_pkey ON rights.source USING btree (source)`

### rights.text_revision

Table · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `id` | `text` | yes |  |
| `lang` | `text` | yes |  |
| `field` | `text` | yes |  |
| `ticket` | `uuid` | yes |  |
| `prior` | `uuid` | no |  |
| `withdrawn` | `boolean` | yes |  |

* `text_revision_field_not_null` `NOT NULL field`
* `text_revision_id_not_null` `NOT NULL id`
* `text_revision_lang_not_null` `NOT NULL lang`
* `text_revision_pkey` `PRIMARY KEY (id, lang, field)`
* `text_revision_ticket_not_null` `NOT NULL ticket`
* `text_revision_withdrawn_not_null` `NOT NULL withdrawn`
* `CREATE UNIQUE INDEX text_revision_pkey ON rights.text_revision USING btree (id, lang, field)`

### rights.visible_source

View · Row security off

| Column | Type | Required | Default or expression |
| --- | --- | --- | --- |
| `source` | `text` | no |  |
| `version` | `bigint` | no |  |
| `allowed` | `integer` | no |  |
| `expires_at` | `timestamp with time zone` | no |  |
