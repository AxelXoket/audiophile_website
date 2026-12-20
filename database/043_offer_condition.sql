BEGIN;
SET LOCAL ROLE catalog_migration;

-- Publication accepts the typed projection, never arbitrary supplier attributes.
CREATE OR REPLACE FUNCTION projection.valid_item(item jsonb, endpoint text)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
DECLARE v jsonb := item->'Variant'; q jsonb := item->'Quote'; code text := v->>'Id';
BEGIN
    IF jsonb_typeof(item) IS DISTINCT FROM 'object' OR item - ARRAY['Variant','Mpn','Quote','ProductUrl'] <> '{}'
       OR (item ? 'ProductUrl' AND (jsonb_typeof(item->'ProductUrl') <> 'string'
           OR NOT starts_with(item->>'ProductUrl','https://' || split_part(endpoint,'/',3) || '/')
           OR item->>'ProductUrl'=endpoint OR length(item->>'ProductUrl')>1024
           OR item->>'ProductUrl' ~ '[?#[:cntrl:]]'))
       OR NOT (item ?& ARRAY['Variant','Mpn','Quote']) OR jsonb_typeof(v) <> 'object'
       OR v - ARRAY['Id','Brand','Model','Form'] <> '{}'
       OR EXISTS (SELECT FROM jsonb_each(v) WHERE jsonb_typeof(value) <> 'string'
                    OR length(btrim(value #>> '{}')) NOT BETWEEN 1 AND 128)
       OR jsonb_typeof(item->'Mpn') <> 'string' OR item->>'Mpn' !~ '^[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$'
       OR code !~ '^gtin-[0-9]{14}$' OR code = 'gtin-00000000000000'
       OR (SELECT sum(substr(code,i+5,1)::int * CASE WHEN i%2=1 THEN 3 ELSE 1 END)
           FROM generate_series(1,14) i) % 10 <> 0
    THEN RETURN false; END IF;
    IF q = 'null' THEN RETURN true; END IF;
    RETURN jsonb_typeof(q) = 'object'
       AND q ?& ARRAY['Price','Shipping','Tax','Stock','DeliveryConfirmed','ObservedAt','Url']
       AND q - ARRAY['VariantId','Condition','Destination','Price','Shipping','Tax','Stock','DeliveryConfirmed','ObservedAt','Url'] = '{}'
       AND (NOT (q ? 'Condition') OR (jsonb_typeof(q->'Condition')='string' AND
            q->>'Condition' IN ('new','used','refurbished','damaged')))
       AND jsonb_typeof(q->'Price') = 'number'
       AND NOT EXISTS (SELECT FROM jsonb_each(q) WHERE key IN ('Price','Shipping','Tax')
           AND value <> 'null' AND (jsonb_typeof(value) <> 'number'
                OR (value #>> '{}')::numeric NOT BETWEEN 0 AND 1000000000
                OR scale((value #>> '{}')::numeric) > 4))
       AND (q->'Stock' = 'null' OR (jsonb_typeof(q->'Stock') = 'number' AND (q->>'Stock')::int >= 0))
       AND jsonb_typeof(q->'DeliveryConfirmed') = 'boolean'
       AND (q->>'ObservedAt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]([.][0-9]{1,7})?(Z|[+]00:00)$'
       AND (q->>'ObservedAt')::timestamptz >= '2000-01-01T00:00:00Z'
       AND starts_with(q->>'Url', 'https://' || split_part(endpoint,'/',3) || '/')
       AND length(q->>'Url') <= 1024 AND q->>'Url' !~ '[?#[:cntrl:]]';
END $$;

-- Rows written before condition support remain a time barrier for all new states.
ALTER TABLE projection.claim ADD COLUMN product_url text,
    ADD COLUMN state_key text GENERATED ALWAYS AS (coalesce(quote->>'Condition','unknown')) STORED,
    DROP CONSTRAINT claim_pkey, ADD PRIMARY KEY(source,id,state_key);
ALTER TABLE projection.last_quote ADD COLUMN state_key text NOT NULL DEFAULT 'unknown',
    DROP CONSTRAINT last_quote_pkey, ADD PRIMARY KEY(source,id,state_key);
ALTER TABLE projection.price_sample
    ADD COLUMN state_key text GENERATED ALWAYS AS (coalesce(quote->>'Condition','unknown')) STORED,
    DROP CONSTRAINT price_sample_pkey, ADD PRIMARY KEY(source,id,observed_at,state_key);

-- Keep replay cleanup in apply_next. These two paths use the same state and digest order.
CREATE OR REPLACE FUNCTION projection.apply_pending()
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE event ingestion.outbox%ROWTYPE; job ingestion.authorized%ROWTYPE;
    started timestamptz; finished timestamptz; published_ok boolean := true;
    measured boolean;
BEGIN
    SELECT e.* INTO event FROM ingestion.outbox e JOIN ingestion.authorized f USING (source)
    WHERE e.revision = f.published + 1 AND e.grant_version = f.grant_version AND e.schema_version = 1
    ORDER BY e.occurred_at, e.source LIMIT 1;
    IF NOT FOUND THEN RETURN 'idle'; END IF;
    -- Grant changes and publication take the same lock, never during a download.
    PERFORM 1 FROM projection.checkpoint FOR UPDATE;
    SELECT a.* INTO job FROM ingestion.authorized a JOIN ingestion.outbox e USING (source)
    JOIN ingestion.feed f USING (source)
    WHERE e.event_id = event.event_id AND e.revision = a.published + 1
      AND e.grant_version = a.grant_version FOR UPDATE OF f;
    started := clock_timestamp();
    IF NOT FOUND OR job.expires_at <= started THEN RETURN 'stale'; END IF;

    BEGIN
        IF NOT isfinite(event.occurred_at) OR EXISTS (
            SELECT FROM jsonb_array_elements(event.document->'Items') item
            GROUP BY item#>>'{Variant,Id}' HAVING count(*)>1 AND (
                count(DISTINCT item->'Variant')<>1 OR count(DISTINCT item->>'Mpn')<>1 OR
                count(DISTINCT coalesce(item->>'ProductUrl',''))<>1 OR
                count(DISTINCT item#>>'{Quote,Condition}')<>count(*) OR
                count(DISTINCT item#>>'{Quote,Url}')<>count(*))
        ) OR EXISTS (
            SELECT FROM jsonb_array_elements(event.document->'Items') item
            LEFT JOIN projection.last_quote prior ON prior.source = event.source AND prior.id = item#>>'{Variant,Id}'
               AND (item#>>'{Quote,Condition}' IS NULL OR prior.state_key IN ('unknown',item#>>'{Quote,Condition}'))
            WHERE projection.valid_item(item, job.endpoint) IS NOT TRUE
               OR NOT (item->'Variant' ?& ARRAY['Id','Brand','Model','Form'])
               OR item#>>'{Variant,Brand}' IS DISTINCT FROM job.brand
               OR item#>>'{Variant,Form}' NOT IN ('in-ear','over-ear','wireless-in-ear')
               OR item->'Quote' <> 'null' AND (
                   item#>>'{Quote,VariantId}' IS DISTINCT FROM item#>>'{Variant,Id}'
                   OR item#>'{Quote,Destination}' IS DISTINCT FROM jsonb_build_object(
                       'Market', job.market, 'ShipTo', job.ship_to, 'Currency', job.currency)
                   OR (item#>>'{Quote,ObservedAt}')::timestamptz > (event.document->>'Modified')::timestamptz
                   OR (item#>>'{Quote,Price}')::numeric <= 0
                   OR (item#>>'{Quote,ObservedAt}')::timestamptz < prior.observed_at
                   OR ((item#>>'{Quote,ObservedAt}')::timestamptz = prior.observed_at
                       AND sha256(convert_to((item->'Quote')::text,'UTF8')) <> prior.digest)
               )
        ) THEN RAISE EXCEPTION 'Invalid item' USING ERRCODE = 'P1004'; END IF;

        DELETE FROM projection.claim WHERE source = event.source;
        INSERT INTO projection.claim(source,id,variant,mpn,quote,product_url)
        SELECT event.source, item#>>'{Variant,Id}', item->'Variant', item->>'Mpn', nullif(item->'Quote', 'null'), item->>'ProductUrl'
        FROM jsonb_array_elements(event.document->'Items') item;

        INSERT INTO projection.last_quote(source,id,state_key,observed_at,digest)
        SELECT source, id, state_key, (quote->>'ObservedAt')::timestamptz, sha256(convert_to(quote::text,'UTF8'))
        FROM projection.claim WHERE source = event.source AND quote IS NOT NULL
        ON CONFLICT (source,id,state_key) DO UPDATE SET observed_at = excluded.observed_at, digest = excluded.digest;

        -- Normalize order and discard volatile timestamps and untrusted page metadata.
        UPDATE ingestion.feed SET digest = event.document->>'Digest', etag = event.etag,
            content_key = (SELECT sha256(convert_to(
                jsonb_agg(item #- '{Quote,ObservedAt}' ORDER BY item#>>'{Variant,Id}',item#>>'{Quote,Condition}')::text, 'UTF8'))
                FROM jsonb_array_elements(event.document->'Items') item),
            modified = (event.document->>'Modified')::timestamptz, checked_at = least(event.occurred_at, started),
            published = event.revision, status = 'published'
        WHERE source = event.source;
        INSERT INTO projection.price_sample(source,id,variant,mpn,observed_at,quote)
        SELECT c.source, c.id, c.variant, c.mpn, (c.quote->>'ObservedAt')::timestamptz, c.quote
        FROM projection.live_claim c JOIN projection.verified v USING (id)
        WHERE c.quote IS NOT NULL AND (c.allowed & 2) = 2
          AND EXISTS (SELECT FROM projection.claim other WHERE other.id = c.id AND other.source = event.source)
        ON CONFLICT DO NOTHING;
        UPDATE projection.checkpoint SET refresh_version = refresh_version + 1;
    EXCEPTION WHEN integrity_constraint_violation OR data_exception OR SQLSTATE 'P1004' THEN
        UPDATE ingestion.feed SET status = 'rejected', failures = failures + 1 WHERE source = event.source;
        published_ok := false;
    END;
    DELETE FROM ingestion.outbox WHERE event_id = event.event_id;
    finished := clock_timestamp();
    measured := isfinite(event.occurred_at) AND event.occurred_at<=started AND finished>=started;
    INSERT INTO projection.feed_sample(accepted,queue_time,receipt_time)
    VALUES (published_ok, CASE WHEN measured THEN started-event.occurred_at END,
        CASE WHEN measured THEN finished-event.occurred_at END)
    ON CONFLICT (slot) DO UPDATE SET accepted=excluded.accepted,
        queue_time=excluded.queue_time, receipt_time=excluded.receipt_time;
    RETURN CASE WHEN published_ok THEN 'published' ELSE 'rejected' END;
END $$;

CREATE OR REPLACE FUNCTION projection.rebuild_catalog(expected_rights bigint, expected_publication bigint, batch jsonb,
    live_only boolean DEFAULT false)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
    state projection.checkpoint%ROWTYPE;
    changed boolean;
BEGIN
    SELECT * INTO STRICT state FROM projection.checkpoint;
    IF expected_rights IS DISTINCT FROM state.rights OR
       expected_publication IS DISTINCT FROM state.publication+state.refresh_version THEN
        RAISE EXCEPTION 'Stale catalog version' USING ERRCODE='P1002';
    END IF;
    IF live_only IS NULL OR (live_only AND batch IS NOT NULL) OR
       (NOT live_only AND (sha256(convert_to(batch::text,'UTF8')) IS DISTINCT FROM state.fingerprint
        OR (batch IS NULL AND (state.publication<>0 OR EXISTS (SELECT FROM projection.variant))))) THEN
        RAISE EXCEPTION 'Different curated input' USING ERRCODE='P1003';
    END IF;

    CREATE TEMP TABLE variant_input ON COMMIT DROP AS
        SELECT v->>'Id' AS id, v AS body FROM jsonb_array_elements(batch->'Variants') v;
    CREATE TEMP TABLE listing_input ON COMMIT DROP AS
        SELECT item->>'Source' AS source, (item->>'GrantVersion')::bigint AS grant_version,
               item#>>'{Quote,VariantId}' AS variant_id, item#>'{Quote,Destination}' AS destination,
               (item#>>'{Quote,ObservedAt}')::timestamptz AS observed_at, history,item AS body
        FROM (
            SELECT false AS history, jsonb_array_elements(batch->'Listings') AS item
            UNION ALL
            SELECT true, jsonb_array_elements(batch->'History')
        ) rows;

    CREATE TEMP TABLE feed_input ON COMMIT DROP AS TABLE ingestion.rebuild_sources;
    CREATE TEMP TABLE claim_input ON COMMIT DROP AS
        SELECT f.source, v#>>'{Variant,Id}' AS id, v->'Variant' AS variant, v->>'Mpn' AS mpn,
               nullif(v->'Quote','null') AS quote, v AS item, v->>'ProductUrl' AS product_url,
               coalesce(v#>>'{Quote,Condition}','unknown') AS state_key
        FROM pg_temp.feed_input f JOIN ingestion.current_input i ON
            (i.source,i.grant_version,i.revision)=(f.source,f.grant_version,f.published)
        CROSS JOIN LATERAL jsonb_array_elements(i.items) v;
    CREATE UNIQUE INDEX ON pg_temp.claim_input (source,id,state_key);
    IF EXISTS (
        SELECT FROM pg_temp.feed_input f LEFT JOIN (
            SELECT source, sha256(convert_to(
                jsonb_agg(item #- '{Quote,ObservedAt}' ORDER BY id,item#>>'{Quote,Condition}')::text,'UTF8')) AS digest
            FROM pg_temp.claim_input GROUP BY source
        ) c USING(source) WHERE c.digest IS NULL OR c.digest IS DISTINCT FROM f.content_key
    ) OR EXISTS (
        SELECT FROM pg_temp.claim_input c LEFT JOIN projection.last_quote q USING(source,id,state_key)
        WHERE c.quote IS NOT NULL AND (
            q.digest IS DISTINCT FROM sha256(convert_to(c.quote::text,'UTF8'))
            OR q.observed_at IS DISTINCT FROM (c.quote->>'ObservedAt')::timestamptz)
    ) THEN RAISE EXCEPTION 'Unverified feed input' USING ERRCODE='P1004'; END IF;

    -- The cursor is independent of the display index. Never fall back to an older approval.
    CREATE TEMP TABLE head_input ON COMMIT DROP AS
        SELECT e.id,e.field,e.source,max(e.sequence) AS sequence,a.expires_at
        FROM projection.evidence e JOIN rights.active_field a USING(source,field)
        WHERE e.field_version=a.version AND (a.allowed & 192)=192
        GROUP BY e.id,e.field,e.source,a.expires_at;
    IF EXISTS (
        SELECT FROM pg_temp.head_input h LEFT JOIN projection.field_cursor k USING(id,field,source)
        WHERE h.sequence IS DISTINCT FROM k.sequence
    ) THEN RAISE EXCEPTION 'Missing or inconsistent field cursor' USING ERRCODE='P1004'; END IF;

    PERFORM 1 FROM projection.checkpoint WHERE rights=expected_rights AND
        publication+refresh_version=expected_publication AND published_rights=state.published_rights
        AND fingerprint IS NOT DISTINCT FROM state.fingerprint FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Stale rebuild' USING ERRCODE='P1002'; END IF;
    -- A no-store removal or an unchanged document can move independently of the checkpoint.
    PERFORM 1 FROM ingestion.feed WHERE published>0 ORDER BY source FOR SHARE;
    IF EXISTS (
        (TABLE pg_temp.feed_input EXCEPT TABLE ingestion.rebuild_sources)
        UNION ALL
        (TABLE ingestion.rebuild_sources EXCEPT TABLE pg_temp.feed_input)
    ) THEN RAISE EXCEPTION 'Feed changed during rebuild' USING ERRCODE='P1002'; END IF;

    MERGE INTO projection.claim c USING pg_temp.claim_input i
        ON c.source=i.source AND c.id=i.id AND c.state_key=i.state_key
        WHEN MATCHED AND (c.variant,c.mpn,c.quote,c.product_url) IS DISTINCT FROM (i.variant,i.mpn,i.quote,i.product_url)
            THEN UPDATE SET variant=i.variant,mpn=i.mpn,quote=i.quote,product_url=i.product_url
        WHEN NOT MATCHED THEN INSERT (source,id,variant,mpn,quote,product_url)
            VALUES(i.source,i.id,i.variant,i.mpn,i.quote,i.product_url)
        WHEN NOT MATCHED BY SOURCE THEN DELETE;
    changed:=FOUND;

    IF batch IS NOT NULL THEN
        DELETE FROM projection.listing l WHERE NOT EXISTS (
            SELECT FROM pg_temp.listing_input i WHERE i.source=l.source AND i.variant_id=l.variant_id
                AND i.destination=l.destination AND i.observed_at=l.observed_at AND i.history=l.history
                AND i.grant_version=l.grant_version AND i.body=l.body);
        changed:=changed OR FOUND;
        MERGE INTO projection.variant v USING pg_temp.variant_input i ON v.id=i.id
            WHEN MATCHED AND v.body<>i.body THEN UPDATE SET body=i.body
            WHEN NOT MATCHED THEN INSERT(id,body) VALUES(i.id,i.body)
            WHEN NOT MATCHED BY SOURCE THEN DELETE;
        changed:=changed OR FOUND;
        INSERT INTO projection.listing TABLE pg_temp.listing_input ON CONFLICT DO NOTHING;
        changed:=changed OR FOUND;
    END IF;

    MERGE INTO projection.evidence_head h USING pg_temp.head_input i
        ON h.id=i.id AND h.field=i.field AND h.source=i.source
        WHEN MATCHED AND h.sequence<>i.sequence THEN UPDATE SET sequence=i.sequence
        WHEN NOT MATCHED THEN INSERT VALUES(i.id,i.field,i.source,i.sequence)
        WHEN NOT MATCHED BY SOURCE THEN DELETE;
    changed:=changed OR FOUND;

    IF EXISTS (SELECT FROM pg_temp.listing_input i LEFT JOIN rights.source s USING(source)
           WHERE i.grant_version IS DISTINCT FROM s.version OR (s.allowed & 1)=0
               OR (i.history AND (s.allowed & 2)=0) OR s.expires_at<=clock_timestamp())
        OR EXISTS (SELECT FROM pg_temp.feed_input WHERE expires_at<=clock_timestamp())
        OR EXISTS (SELECT FROM pg_temp.head_input WHERE expires_at<=clock_timestamp())
    THEN RAISE EXCEPTION 'Expired rebuild grant' USING ERRCODE='P1005'; END IF;
    IF changed THEN
        UPDATE projection.checkpoint SET refresh_version=refresh_version+1;
    END IF;
    RETURN changed;
END $$;

-- A curated quote has no verified store host. Keep its existing URL restriction.
ALTER TABLE projection.listing
    ADD COLUMN state_key text GENERATED ALWAYS AS (coalesce(body#>>'{Quote,Condition}','unknown')) STORED,
    DROP CONSTRAINT listing_pkey,
    ADD PRIMARY KEY(source,variant_id,destination,history,observed_at,state_key);
CREATE UNIQUE INDEX one_current_condition ON projection.listing(source,variant_id,destination,state_key)
    WHERE NOT history;
DROP INDEX projection.one_current_price;

CREATE OR REPLACE FUNCTION projection.publish(batch jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
    state projection.checkpoint%ROWTYPE;
    revision bigint := (batch->>'PublicationVersion')::bigint;
    policy bigint := (batch->>'RightsVersion')::bigint;
    digest bytea := sha256(convert_to(batch::text, 'UTF8'));
BEGIN
    SELECT * INTO STRICT state FROM projection.checkpoint FOR UPDATE;
    IF policy IS DISTINCT FROM state.rights OR revision IS NULL OR revision < state.publication THEN
        RAISE EXCEPTION 'Stale snapshot' USING ERRCODE = 'P1002';
    END IF;
    IF revision = state.publication AND policy = state.published_rights AND state.fingerprint IS NOT NULL THEN
        IF digest = state.fingerprint THEN RETURN false; END IF;
        RAISE EXCEPTION 'Conflicting snapshot' USING ERRCODE = 'P1003';
    END IF;
    IF jsonb_typeof(batch->'Variants') IS DISTINCT FROM 'array'
       OR jsonb_typeof(batch->'Listings') IS DISTINCT FROM 'array'
       OR jsonb_typeof(batch->'History') IS DISTINCT FROM 'array'
       OR jsonb_array_length(batch->'Variants') = 0 THEN
        RAISE EXCEPTION 'Incomplete snapshot' USING ERRCODE = 'P1004';
    END IF;
    IF EXISTS (
        SELECT FROM jsonb_array_elements(batch->'Variants') AS v
        WHERE jsonb_typeof(v) <> 'object' OR NOT (v ?& ARRAY['Id','Brand','Model','Form'])
           OR v - ARRAY['Id','Brand','Model','Form'] <> '{}'
           OR EXISTS (SELECT FROM jsonb_each(v) WHERE jsonb_typeof(value) <> 'string'
                      OR length(trim(value #>> '{}')) NOT BETWEEN 1 AND 128)
    ) THEN RAISE EXCEPTION 'Invalid variant' USING ERRCODE = 'P1004'; END IF;

    IF EXISTS (
        SELECT FROM jsonb_array_elements((batch->'Listings') || (batch->'History')) AS item
        CROSS JOIN LATERAL (SELECT item->'Quote' AS q, item#>'{Quote,Destination}' AS d) fields
        WHERE item - ARRAY['Source','GrantVersion','Quote'] <> '{}'
           OR jsonb_typeof(item->'Source') IS DISTINCT FROM 'string'
           OR jsonb_typeof(item->'GrantVersion') IS DISTINCT FROM 'number'
           OR jsonb_typeof(q) IS DISTINCT FROM 'object'
           OR q - ARRAY['VariantId','Destination','Price','Shipping','Tax','Stock','DeliveryConfirmed','ObservedAt','Condition'] <> '{}'
           OR (q ? 'Condition' AND (jsonb_typeof(q->'Condition')<>'string' OR
               q->>'Condition' NOT IN ('new','used','refurbished','damaged')))
           OR jsonb_typeof(q->'VariantId') IS DISTINCT FROM 'string'
           OR jsonb_typeof(q->'DeliveryConfirmed') IS DISTINCT FROM 'boolean'
           OR jsonb_typeof(q->'Price') IS DISTINCT FROM 'number'
           OR (q->>'Price')::numeric <= 0
           OR EXISTS (SELECT FROM jsonb_each(q) WHERE key IN ('Price','Shipping','Tax','Stock')
                      AND (jsonb_typeof(value) NOT IN ('null','number')
                           OR (value #>> '{}')::numeric NOT BETWEEN 0 AND 1000000000)
                      AND value <> 'null'::jsonb)
           OR (q->>'Stock') !~ '^[0-9]+$'
           OR (q->>'ObservedAt') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T.*(Z|[+]00:00)$'
           OR jsonb_typeof(d) IS DISTINCT FROM 'object'
           OR NOT (d ?& ARRAY['Market','ShipTo','Currency'])
           OR d - ARRAY['Market','ShipTo','Currency'] <> '{}'
           OR NOT coalesce((d->>'Market') ~ '^[A-Z]{2}$' AND (d->>'ShipTo') ~ '^[A-Z]{2}$'
                       AND (d->>'Currency') ~ '^[A-Z]{3}$', false)
    ) THEN RAISE EXCEPTION 'Invalid listing' USING ERRCODE = 'P1004'; END IF;

    DELETE FROM projection.listing;
    DELETE FROM projection.variant;
    INSERT INTO projection.variant SELECT v->>'Id', v FROM jsonb_array_elements(batch->'Variants') v;
    INSERT INTO projection.listing
    SELECT item->>'Source', (item->>'GrantVersion')::bigint, item#>>'{Quote,VariantId}',
           item#>'{Quote,Destination}', (item#>>'{Quote,ObservedAt}')::timestamptz, history, item
    FROM (
        SELECT false AS history, jsonb_array_elements(batch->'Listings') AS item
        UNION ALL
        SELECT true, jsonb_array_elements(batch->'History')
    ) rows;

    IF EXISTS (
        SELECT FROM projection.listing l JOIN rights.source s USING (source)
        WHERE l.grant_version <> s.version OR s.expires_at <= clock_timestamp()
           OR (s.allowed & 1) = 0 OR (l.history AND (s.allowed & 2) = 0)
    ) THEN RAISE EXCEPTION 'Invalid grant' USING ERRCODE = 'P1005'; END IF;
    UPDATE projection.checkpoint SET publication = revision, published_rights = policy, fingerprint = digest;
    RETURN true;
END $$;

-- Materialize price and stock together with the original quote. A source can offer
-- several conditions for the same model at the same timestamp.
CREATE FUNCTION projection.priced_quotes(target jsonb, mask integer, ids text[] DEFAULT NULL)
RETURNS TABLE(id text,source text,seen timestamptz,expires timestamptz,stock integer,total numeric,quote jsonb)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
    WITH rows AS (
        SELECT l.variant_id AS id,l.source,l.observed_at AS seen,a.expires_at AS expires,l.body->'Quote' AS q
        FROM projection.listing l JOIN rights.source a USING(source)
        WHERE NOT history AND l.destination=target AND l.grant_version=a.version
            AND (ids IS NULL OR l.variant_id=ANY(ids))
            AND (a.allowed & mask)=mask AND a.expires_at>statement_timestamp()
            AND l.observed_at>statement_timestamp()-interval '30 minutes'
        UNION ALL
        SELECT c.id,c.source,(c.quote->>'ObservedAt')::timestamptz,a.expires_at,c.quote
        FROM projection.claim c JOIN projection.verified v USING(id,variant,mpn)
        JOIN ingestion.authorized a USING(source)
        WHERE c.quote->'Destination'=target AND (a.allowed & mask)=mask
            AND (ids IS NULL OR c.id=ANY(ids))
            AND a.checked_at>statement_timestamp()-interval '2 days'
            AND (c.quote->>'ObservedAt')::timestamptz>statement_timestamp()-interval '30 minutes'
    )
    SELECT id,source,seen,expires,(q->>'Stock')::integer,
        CASE WHEN (q->>'DeliveryConfirmed')::boolean THEN
            (q->>'Price')::numeric+(q->>'Shipping')::numeric+(q->>'Tax')::numeric END, q
    FROM rows
$$;
REVOKE EXECUTE ON FUNCTION projection.priced_quotes FROM PUBLIC;

CREATE OR REPLACE FUNCTION projection.current_prices(target jsonb, mask integer, ids text[] DEFAULT NULL)
RETURNS TABLE(id text,source text,seen timestamptz,expires timestamptz,stock integer,total numeric)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
    SELECT id,source,seen,expires,stock,total FROM projection.priced_quotes(target,mask,ids)
$$;

CREATE OR REPLACE FUNCTION rights.product_claims(product text, target jsonb DEFAULT NULL)
RETURNS TABLE(variant_id text, topic text, value jsonb, unit text, evidence jsonb, risk text,
    observed_at timestamptz,valid_until timestamptz,publication bigint,policy bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
WITH feed AS MATERIALIZED (
    SELECT DISTINCT ON (c.source) c.source,c.variant,a.checked_at,a.grant_version,a.allowed,
        least(a.expires_at,a.checked_at+interval '2 days') AS expiry,
        jsonb_build_object('Source',c.source,'SourceVersion',c.grant_version,'Root',c.root_key,
            'Host',c.origin,'Allowed',c.allowed,'Event',r.event_id,'Revision',a.published,
            'Publication',r.publication,'Policy',r.policy,'CheckedAt',a.checked_at,
            'ExpiresAt',least(a.expires_at,a.checked_at+interval '2 days')) AS proof
    FROM projection.live_claim c JOIN projection.verified v USING(id,variant,mpn)
    JOIN ingestion.authorized a USING(source,grant_version)
    LEFT JOIN projection.feed_receipt r ON (r.source,r.grant_version,r.revision)=(a.source,a.grant_version,a.published)
    WHERE c.id=product ORDER BY c.source
), checked AS MATERIALIZED (
    -- One remaining proof cannot carry the decision for an obsolete pair.
    SELECT p.id,p.field,p.hardware_version,e.body,d.publication
    FROM projection.check_proof p
    JOIN projection.current_field e USING(id,field,source,sequence,hardware_version)
    JOIN projection.catalog_check k ON (k.id,k.topic,k.hardware_version)=(p.id,p.field,p.hardware_version)
    JOIN projection.claim_decision d ON (d.id,d.topic,d.hardware)=(p.id,p.field,p.hardware_version)
    WHERE p.id=product AND k.decision='published' AND d.kind='check' AND d.state='published'
        AND e.accepted IS DISTINCT FROM false AND (e.allowed & 225)=225
    GROUP BY p.id,p.field,p.hardware_version,e.body,d.publication HAVING count(*)=2
), entries AS (
    SELECT 'identity' AS topic,f.variant AS value,NULL::text AS unit,
        jsonb_agg(f.proof ORDER BY f.source) AS evidence,'high' AS risk,
        min(f.checked_at) AS observed_at,min(f.expiry) AS valid_until
    FROM feed f GROUP BY f.variant
    UNION ALL
    SELECT 'identity',v.body,NULL,'[]'::jsonb,'curated',NULL,NULL
    FROM projection.variant v WHERE v.id=product
    UNION ALL
    SELECT 'offer',jsonb_build_object('Price',p.quote->'Price','Condition',p.quote->'Condition','Destination',target,'Stock',p.stock,'Total',p.total),
        target->>'Currency',jsonb_build_array(coalesce(f.proof,jsonb_build_object('Source',s.source,
            'SourceVersion',s.version,'Allowed',s.allowed,'ExpiresAt',s.expires_at))),
        'low',p.seen,least(p.expires,p.seen+interval '30 minutes',f.expiry)
    FROM projection.priced_quotes(target,1,ARRAY[product]) p JOIN rights.source s USING(source)
    LEFT JOIN feed f USING(source)
    UNION ALL
    SELECT doc->'Value'->>'Kind',doc->'Value',doc->'Value'->>'Unit',details.proofs,'high',details.seen,details.expiry
    FROM projection.verified_fields(ARRAY[product],33) doc
    CROSS JOIN LATERAL (
        SELECT jsonb_agg(proof||jsonb_build_object('Sequence',e.sequence,'Root',e.root_key,
            'Allowed',e.allowed,'Decision',d.number,'Publication',d.publication,
            'CheckPublication',verified.publication,'ReviewedAt',r.decided_at) ORDER BY e.source) AS proofs,
            min(e.observed_at) AS seen,min(e.expires_at) AS expiry
        FROM jsonb_array_elements(doc->'Proofs') proof
        JOIN projection.current_field e ON e.id=product AND e.field=doc->'Value'->>'Kind'
            AND e.source=proof->>'Source' AND e.digest=proof->>'Digest' AND e.body=doc->'Value'
        LEFT JOIN projection.review r USING(id,field,source,sequence)
        LEFT JOIN projection.check_proof p USING(id,field,source,sequence,hardware_version)
        LEFT JOIN checked verified ON (verified.id,verified.field,verified.hardware_version,verified.body)
            =(p.id,p.field,p.hardware_version,e.body)
        LEFT JOIN LATERAL (
            SELECT b.number,b.publication FROM projection.claim_decision b
            WHERE (b.id,b.topic,b.source,b.evidence_no)=(e.id,e.field,e.source,e.sequence)
                AND b.hardware=e.hardware_version AND b.kind IN ('field','review') AND b.pending IS NULL
            ORDER BY b.number DESC LIMIT 1
        ) d ON true
    ) details
    WHERE jsonb_array_length(details.proofs)=jsonb_array_length(doc->'Proofs')
    UNION ALL
    SELECT e.field,jsonb_build_object('Text',e.body,'Lang',e.lang),NULL,
        jsonb_build_array(jsonb_build_object('Source',e.source,'SourceVersion',a.source_version,
            'FieldVersion',e.field_version,'Ticket',e.ticket,'Digest',e.digest,'Url',e.url,
            'Root',a.root_key,'License',a.license,'Allowed',a.allowed,'Publication',d.publication,
            'ReviewedAt',e.reviewed_at,'ExpiresAt',e.expires_at)), 'editorial',NULL,e.expires_at
    FROM projection.current_text e JOIN rights.active_field a USING(source,field)
    LEFT JOIN projection.claim_decision d ON d.ticket=e.ticket AND d.kind='editorial'
        AND d.source=e.source AND d.topic=e.field AND d.locale=e.lang
        AND d.state='accepted' AND d.id=e.id AND d.hardware=e.hardware_version AND d.pending IS NULL
    WHERE e.id=product
    UNION ALL
    SELECT 'compat-'||(item->>'Feature'),item-'Proofs',NULL,pair.proofs,'high',pair.seen,pair.expiry
    FROM jsonb_array_elements(projection.device_support(ARRAY[product])) device,
        LATERAL jsonb_array_elements(device->'Results') item
    CROSS JOIN LATERAL (
        SELECT jsonb_agg(proof||jsonb_build_object('Ticket',e.key,'Sequence',e.sequence,
            'Root',e.root_key,'Allowed',e.allowed,'Publication',d.publication) ORDER BY e.source) AS proofs,
            min(e.observed_at) AS seen,min(e.expires_at) AS expiry
        FROM jsonb_array_elements(item->'Proofs') proof
        JOIN projection.current_compatibility e ON e.id=product AND e.source=proof->>'Source'
            AND e.field='compat-'||(item->>'Feature') AND e.digest=proof->>'Digest' AND e.approved
            AND e.setup=item->'Setup' AND e.supported=(item->>'Supported')::boolean
        LEFT JOIN projection.claim_decision d ON d.ticket=e.key AND d.kind='compatibility'
            AND d.source=e.source AND d.topic=e.field
            AND d.state='accepted' AND d.hardware=e.hardware_version AND d.id=e.id AND d.pending IS NULL
    ) pair WHERE jsonb_array_length(pair.proofs)=2
)
SELECT product,e.topic,e.value,e.unit,e.evidence,e.risk,e.observed_at,
    least(e.valid_until,(SELECT min(expiry) FROM feed)),s.publication+s.refresh_version,s.rights
FROM entries e CROSS JOIN projection.checkpoint s ORDER BY e.topic,e.evidence->0->>'Source',e.value->>'Condition'
$$;

CREATE OR REPLACE VIEW read_model.catalog WITH (security_barrier = true) AS
WITH approved AS MATERIALIZED (SELECT * FROM projection.verified),
offers AS (
    SELECT c.source, c.grant_version, c.quote, false AS history
    FROM projection.live_claim c JOIN approved USING (id)
    WHERE c.quote IS NOT NULL
    UNION ALL
    SELECT h.source, c.grant_version, h.quote, true
    FROM projection.price_sample h JOIN approved USING (id, variant, mpn)
    JOIN ingestion.authorized c USING (source)
    WHERE (c.allowed & 2) = 2
        AND EXISTS (SELECT FROM projection.live_claim l WHERE l.source=h.source AND l.id=h.id)
), listings AS (
    SELECT jsonb_build_object('Source', source, 'GrantVersion', grant_version, 'Quote', quote) AS data, history
    FROM offers ORDER BY source, quote->>'VariantId', quote->>'ObservedAt', quote->>'Condition'
)
SELECT jsonb_build_object(
    'PublicationVersion', s.publication + s.refresh_version, 'RightsVersion', s.rights,
    'Variants', coalesce(m.payload->'Variants','[]') ||
        coalesce((SELECT jsonb_agg(variant ORDER BY id) FROM approved),'[]'),
    'Grants', coalesce((SELECT jsonb_object_agg(source, jsonb_build_object(
        'Version', version, 'Allowed', allowed, 'ExpiresAt', expires_at)) FROM rights.source
        WHERE (allowed & 1) = 1 AND expires_at > statement_timestamp()), '{}'),
    'Listings', coalesce(m.payload->'Listings','[]') ||
        coalesce((SELECT jsonb_agg(data) FROM listings WHERE NOT history),'[]'),
    'History', coalesce(m.payload->'History','[]') ||
        coalesce((SELECT jsonb_agg(data) FROM listings WHERE history),'[]')
) AS payload FROM projection.checkpoint s LEFT JOIN read_model.curated m ON true
WHERE s.fingerprint IS NOT NULL OR s.refresh_version > 0;

COMMIT;
