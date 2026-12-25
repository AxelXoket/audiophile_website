BEGIN;
SET LOCAL ROLE catalog_migration;

-- Check the wire representation before counting independent sources or issuing work.
-- Keep the ledger intact for revocation and expiry. Callers still check flags and time.
-- Use built-ins here so readers of nested views need no rights on private helpers.
CREATE VIEW rights.visible_source AS
SELECT source,version,allowed,expires_at FROM rights.source
WHERE version BETWEEN 1 AND 9007199254740991
    AND btrim(source,U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')<>'';

CREATE OR REPLACE VIEW ingestion.authorized AS
SELECT f.*, r.allowed, r.expires_at
FROM ingestion.feed f JOIN rights.visible_source r USING (source)
WHERE f.grant_version = r.version AND (r.allowed & 229) = 229 AND r.expires_at > statement_timestamp();

CREATE OR REPLACE VIEW read_model.curated WITH (security_barrier = true) AS
WITH active AS (
    SELECT * FROM rights.visible_source WHERE (allowed & 1) = 1 AND expires_at > statement_timestamp()
), visible AS (
    SELECT l.* FROM projection.listing l JOIN active a USING (source)
    WHERE a.version = l.grant_version AND (NOT l.history OR (a.allowed & 2) = 2)
)
SELECT jsonb_build_object(
    'PublicationVersion', c.publication, 'RightsVersion', c.rights,
    'Variants', coalesce((SELECT jsonb_agg(body ORDER BY id) FROM projection.variant), '[]'),
    'Grants', coalesce((SELECT jsonb_object_agg(source, jsonb_build_object(
        'Version', version, 'Allowed', allowed, 'ExpiresAt', expires_at)) FROM active), '{}'),
    'Listings', coalesce((SELECT jsonb_agg(body ORDER BY source, variant_id) FROM visible WHERE NOT history), '[]'),
    'History', coalesce((SELECT jsonb_agg(body ORDER BY observed_at) FROM visible WHERE history), '[]')
) AS payload FROM projection.checkpoint c WHERE c.fingerprint IS NOT NULL;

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
        'Version', version, 'Allowed', allowed, 'ExpiresAt', expires_at)) FROM rights.visible_source
        WHERE (allowed & 1) = 1 AND expires_at > statement_timestamp()), '{}'),
    'Listings', coalesce(m.payload->'Listings','[]') ||
        coalesce((SELECT jsonb_agg(data) FROM listings WHERE NOT history),'[]'),
    'History', coalesce(m.payload->'History','[]') ||
        coalesce((SELECT jsonb_agg(data) FROM listings WHERE history),'[]')
) AS payload FROM projection.checkpoint s LEFT JOIN read_model.curated m ON true
WHERE s.fingerprint IS NOT NULL OR s.refresh_version > 0;

CREATE OR REPLACE VIEW rights.active_field AS
SELECT f.source,f.field,f.source_version,f.version,f.root_key,f.host,f.license,
    f.allowed & s.allowed AS allowed,least(f.expires_at,s.expires_at) AS expires_at
FROM rights.field_grant f JOIN rights.visible_source s USING(source)
WHERE f.source_version=s.version AND least(f.expires_at,s.expires_at)>statement_timestamp()
    AND rights.has_text(f.license)
    AND f.version BETWEEN 1 AND 9007199254740991;

CREATE OR REPLACE FUNCTION projection.priced_quotes(target jsonb, mask integer, ids text[] DEFAULT NULL)
RETURNS TABLE(id text,source text,seen timestamptz,expires timestamptz,stock integer,total numeric,quote jsonb)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
    WITH rows AS (
        SELECT l.variant_id AS id,l.source,l.observed_at AS seen,a.expires_at AS expires,l.body->'Quote' AS q
        FROM projection.listing l JOIN rights.visible_source a USING(source)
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

CREATE OR REPLACE FUNCTION read_model.slice(ids text[], target jsonb, want_history boolean)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
WITH active AS NOT MATERIALIZED (
    SELECT * FROM rights.visible_source WHERE (allowed & 1)=1 AND expires_at>statement_timestamp()
), approved AS MATERIALIZED (
    SELECT * FROM projection.verified WHERE ids IS NULL OR id=ANY(ids)
), variants AS (
    SELECT id,body AS variant FROM projection.variant WHERE ids IS NULL OR id=ANY(ids)
    UNION ALL SELECT id,variant FROM approved
), offers AS MATERIALIZED (
    SELECT l.source,l.variant_id AS id,l.observed_at,l.body
    FROM projection.listing l JOIN active a USING(source)
    WHERE l.grant_version=a.version AND l.history=want_history AND l.destination=target
      AND (NOT want_history OR (a.allowed & 2)=2) AND (ids IS NULL OR l.variant_id=ANY(ids))
    UNION ALL
    SELECT c.source,c.id,NULL::timestamptz,
        jsonb_build_object('Source',c.source,'GrantVersion',c.grant_version,'Quote',c.quote)
    FROM projection.live_claim c JOIN approved USING(id)
    WHERE NOT want_history AND c.quote->'Destination'=target
    UNION ALL
    SELECT h.source,h.id,h.observed_at,
        jsonb_build_object('Source',h.source,'GrantVersion',c.grant_version,'Quote',h.quote)
    FROM projection.price_sample h JOIN approved USING(id,variant,mpn)
    JOIN ingestion.authorized c USING(source)
    WHERE want_history AND h.id=ANY(ids) AND h.quote->'Destination'=target AND (c.allowed & 2)=2
      AND EXISTS (SELECT FROM projection.live_claim l WHERE l.source=h.source AND l.id=h.id)
)
SELECT jsonb_build_object(
    'PublicationVersion',s.publication+s.refresh_version,'RightsVersion',s.rights,
    'ReviewVideos',coalesce((SELECT jsonb_agg(jsonb_build_object(
        'VariantId',v.id,'Revision',h.revision,'Market',v.market,'VideoId',v.video,'Channel',v.channel,
        'Lang',v.lang,'PublishedAt',v.published_at,'CheckedAt',v.checked_at,
        'ExpiresAt',least(v.valid_until,a.expires_at),'Method',v.method,'Disclosure',v.disclosure))
        FROM projection.review_video v JOIN active a USING(source)
        JOIN projection.hardware h ON h.id=v.id AND h.version=v.hardware
        JOIN projection.identity_record i ON i.id=h.id AND i.variant=h.variant
        WHERE NOT want_history AND cardinality(ids)=1 AND v.id=ids[1] AND v.market=target->>'Market'
          AND a.version=v.grant_version AND (a.allowed & 609)=609 AND v.withdrawn_at IS NULL
          AND v.checked_at<=statement_timestamp() AND v.valid_until>statement_timestamp()),'[]'),
    'Variants',coalesce((SELECT jsonb_agg(variant ORDER BY id) FROM variants),'[]'),
    -- Publish source labels and matching sales pages. A feed endpoint is never a public citation.
    'IdentitySources',coalesce((SELECT jsonb_agg(jsonb_build_object(
        'VariantId',c.id,'Source',c.source,'Manufacturer',c.manufacturer,
        'Url',coalesce(c.product_url,CASE WHEN c.quote->'Destination'=target THEN c.quote->>'Url' END),
        'CheckedAt',a.checked_at,'ExpiresAt',least(a.expires_at,a.checked_at+interval '2 days'))
        ORDER BY c.id,c.manufacturer DESC,c.source)
        FROM (
            SELECT DISTINCT ON (p.id,p.source) p.id,p.source,p.quote,p.product_url,f.manufacturer
            FROM projection.claim p JOIN approved USING(id,variant,mpn) JOIN ingestion.authorized f USING(source)
            WHERE NOT want_history AND target IS NOT NULL AND (f.allowed & 5)=5
                AND f.checked_at>statement_timestamp()-interval '2 days'
            ORDER BY p.id,p.source,p.state_key
        ) c JOIN ingestion.authorized a USING(source)),'[]'),
    'Grants',coalesce((SELECT jsonb_object_agg(source,jsonb_build_object(
        'Version',version,'Allowed',allowed,'ExpiresAt',expires_at)) FROM active
        WHERE source IN (SELECT source FROM offers)),'{}'),
    'Listings',CASE WHEN want_history OR target IS NULL THEN '[]'::jsonb
        ELSE coalesce((SELECT jsonb_agg(body ORDER BY source,id,body#>>'{Quote,Condition}') FROM offers),'[]') END,
    'History',CASE WHEN want_history THEN coalesce(
        (SELECT jsonb_agg(body ORDER BY observed_at,source,body#>>'{Quote,Condition}') FROM offers),'[]') ELSE '[]'::jsonb END
) FROM projection.checkpoint s WHERE s.fingerprint IS NOT NULL OR s.refresh_version>0
$$;

CREATE OR REPLACE VIEW rights.active_rates AS
    SELECT p.*,s.expires_at FROM rights.rate_pair p JOIN rights.visible_source s USING(source)
    WHERE s.version=p.grant_version AND (s.allowed & 227)=227
        AND s.expires_at>statement_timestamp() AND s.expires_at<'10000-01-01 00:00:00+00';

CREATE OR REPLACE FUNCTION rights.allow_rates(origin text, revision bigint, native text, display text,
    places integer, attribution text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    UPDATE projection.checkpoint SET rights=rights+1;
    INSERT INTO rights.rate_pair(base_code,target_code,source,grant_version,digits,reference_url)
    SELECT native,display,source,version,places,attribution FROM rights.visible_source
    WHERE source=origin AND version=revision AND (allowed & 227)=227
        AND expires_at>clock_timestamp() AND expires_at<'10000-01-01 00:00:00+00';
    IF NOT FOUND THEN RAISE EXCEPTION 'Missing exchange license' USING ERRCODE='P1005'; END IF;
END $$;

CREATE OR REPLACE FUNCTION read_model.photo_grants(publication_id bigint, rights_id bigint, photos jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
WITH input AS (
    SELECT CASE WHEN jsonb_typeof(photos)='array' THEN photos END AS entries
), requested AS MATERIALIZED (
    SELECT p->'Variant' AS variant, p#>>'{Variant,Id}' AS id,
        'photo:'||encode(sha256(convert_to((p#>>'{Variant,Id}')||':'||(p->>'Sha256'),'UTF8')),'hex') AS source
    FROM input, jsonb_array_elements(CASE WHEN jsonb_array_length(entries) BETWEEN 1 AND 50 THEN entries END) p
    WHERE p->'Sha256'='null'::jsonb OR
        (jsonb_typeof(p->'Sha256')='string' AND p->>'Sha256' ~ '^[0-9a-f]{64}$')
), current_variants AS (
    SELECT id,body AS variant FROM projection.variant WHERE id IN (SELECT id FROM requested)
    UNION ALL
    SELECT id,variant FROM projection.verified WHERE id IN (SELECT id FROM requested)
)
SELECT coalesce((SELECT jsonb_object_agg(r.source,jsonb_build_object(
        'Version',r.version,'Allowed',r.allowed,'ExpiresAt',r.expires_at))
    FROM requested q JOIN rights.visible_source r USING(source)
    -- Read, Store, Display, Media and Commercial. Search is additionally checked on the search route.
    WHERE (r.allowed & 241)=241 AND r.expires_at>statement_timestamp()),'{}'::jsonb)
FROM projection.checkpoint s
WHERE s.publication+s.refresh_version=publication_id AND s.rights=rights_id
    AND EXISTS (SELECT FROM requested WHERE source IS NOT NULL)
    AND (SELECT count(DISTINCT id) FROM requested)=(SELECT jsonb_array_length(entries) FROM input)
    AND NOT EXISTS (SELECT FROM requested q WHERE NOT EXISTS (
        SELECT FROM current_variants v WHERE v.id=q.id AND v.variant=q.variant))
$$;

CREATE OR REPLACE FUNCTION ingestion.hold_photo_use(origin text, revision bigint, extra integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE expiry timestamptz;
BEGIN
    IF origin IS NULL OR origin !~ '^photo:[0-9a-f]{64}$' OR
        extra IS NULL OR extra NOT IN (0,4,2048,2052) THEN RETURN false; END IF;
    SELECT expires_at INTO expiry FROM rights.visible_source
        WHERE source=origin AND version=revision AND (allowed & 241)=241 AND (allowed & extra)=extra
        FOR SHARE;
    RETURN FOUND AND expiry < timestamptz '10000-01-01 00:00:00+00' AND expiry>clock_timestamp();
END $$;

CREATE OR REPLACE FUNCTION ingestion.next_directory() RETURNS TABLE (directory_id text, tag text, token uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
    DELETE FROM ingestion.directory d USING rights.source r
    WHERE d.source=r.source AND r.expires_at<=statement_timestamp();
    RETURN QUERY WITH job AS (
        SELECT d.source FROM ingestion.directory d JOIN rights.visible_source r USING(source)
        WHERE d.grant_version=r.version AND r.expires_at>statement_timestamp() AND (r.allowed & 224)=224
          AND d.next_at<=statement_timestamp() AND (d.lease_end IS NULL OR d.lease_end<=statement_timestamp())
        ORDER BY d.next_at,d.source LIMIT 1 FOR UPDATE OF d SKIP LOCKED
    )
    UPDATE ingestion.directory d SET lease=gen_random_uuid(),lease_end=clock_timestamp()+interval '90 seconds'
    FROM job WHERE d.source=job.source RETURNING d.source,d.etag,d.lease;
END $$;

CREATE OR REPLACE VIEW ingestion.review WITH (security_barrier=true) AS
SELECT c.*,d.grant_version,d.checked_at,d.digest FROM ingestion.candidate c
JOIN ingestion.directory d USING(source) JOIN rights.visible_source r USING(source)
WHERE d.grant_version=r.version AND (r.allowed & 224)=224 AND r.expires_at>statement_timestamp()
    AND d.checked_at>statement_timestamp()-interval '48 hours';

CREATE OR REPLACE FUNCTION ingestion.dispatch_allowed(origin text, token uuid, target text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE expiry timestamptz; deadline timestamptz; revision bigint;
BEGIN
    IF token IS NULL THEN RETURN false; END IF;
    SELECT r.expires_at,r.version INTO expiry,revision FROM rights.visible_source r
    WHERE r.source=origin AND (r.allowed & 224)=224 AND (target IS NULL OR (r.allowed & 5)=5)
    FOR SHARE OF r;
    IF NOT FOUND OR NOT isfinite(expiry) THEN RETURN false; END IF;
    IF target IS NULL THEN
        SELECT d.lease_end INTO deadline FROM ingestion.directory d
        WHERE d.source=origin AND d.lease=token AND d.grant_version=revision FOR UPDATE;
    ELSE
        SELECT f.lease_end INTO deadline FROM ingestion.feed f
        WHERE f.source=origin AND f.lease=token AND f.grant_version=revision AND f.endpoint=target FOR UPDATE;
    END IF;
    RETURN FOUND AND deadline IS NOT NULL AND least(expiry,deadline)>clock_timestamp();
END $$;

CREATE OR REPLACE VIEW ingestion.active_media AS
SELECT t.* FROM ingestion.media_target t JOIN rights.visible_source r USING(source)
WHERE r.version=t.grant_version AND isfinite(r.expires_at) AND r.expires_at>statement_timestamp()
    AND (r.allowed & 224)=224
    AND CASE t.kind WHEN 'photo' THEN (r.allowed & 17)=17 WHEN 'video' THEN (r.allowed & 513)=513
        ELSE (r.allowed & 1)=1 END;

CREATE OR REPLACE FUNCTION ingestion.media_allowed(task uuid, token uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE expiry timestamptz; deadline timestamptz;
BEGIN
    SELECT r.expires_at INTO expiry FROM rights.visible_source r JOIN ingestion.media_target t USING(source)
        WHERE t.id=task AND t.lease=token AND t.grant_version=r.version AND (r.allowed & 224)=224
        AND CASE t.kind WHEN 'photo' THEN (r.allowed & 17)=17 WHEN 'video' THEN (r.allowed & 513)=513
            ELSE (r.allowed & 1)=1 END FOR SHARE OF r;
    IF NOT FOUND OR NOT isfinite(expiry) THEN RETURN false; END IF;
    SELECT lease_end INTO deadline FROM ingestion.media_target WHERE id=task AND lease=token FOR UPDATE;
    RETURN FOUND AND deadline IS NOT NULL AND least(expiry,deadline)>clock_timestamp();
END $$;

CREATE OR REPLACE VIEW operations.refresh_state AS
WITH live AS (
    SELECT 'feed' AS kind, f.source, f.checked_at, f.next_at,
        f.failures>0 AS failing, f.lease_end, f.published>0 AND r.event_id IS NULL AS missing_receipt
    FROM ingestion.authorized f LEFT JOIN projection.feed_receipt r
        ON (r.source,r.grant_version,r.revision)=(f.source,f.grant_version,f.published)
    UNION ALL
    SELECT 'directory',d.source,d.checked_at,d.next_at,
        d.status NOT IN ('ready','imported','unchanged'),d.lease_end,false
    FROM ingestion.directory d JOIN rights.visible_source s USING(source)
    WHERE d.grant_version=s.version AND (s.allowed & 224)=224 AND s.expires_at>statement_timestamp()
)
SELECT t.kind,t.key,l.source,l.next_at,l.checked_at,l.failing,l.missing_receipt,
    CASE WHEN l.source IS NULL THEN 'missing'
         WHEN l.checked_at IS NULL THEN 'unchecked'
         WHEN NOT isfinite(l.checked_at) OR l.checked_at>statement_timestamp() THEN 'invalid'
         WHEN l.checked_at<=statement_timestamp()-interval '24 hours' THEN 'late'
         ELSE 'fresh' END AS state,
    l.next_at<=statement_timestamp() AND (l.lease_end IS NULL OR l.lease_end<=statement_timestamp()) AS due
FROM operations.refresh_target t LEFT JOIN live l
    ON (t.kind,t.key)=(l.kind,sha256(convert_to(l.source,'UTF8')))
WHERE t.kind<>'media';

CREATE OR REPLACE FUNCTION operations.coverage() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
    WITH summary AS (
        SELECT count(*) FILTER(WHERE kind='feed') AS feeds,
            count(*) FILTER(WHERE kind='directory') AS directories,
            count(*) FILTER(WHERE state='fresh') AS fresh,
            count(*) FILTER(WHERE state='late') AS late,
            count(*) FILTER(WHERE state='unchecked') AS unchecked,
            count(*) FILTER(WHERE state='invalid') AS invalid,
            count(*) FILTER(WHERE state='missing') AS missing,
            count(*) FILTER(WHERE failing) AS failing,
            count(*) FILTER(WHERE missing_receipt) AS receipts,
            count(*) FILTER(WHERE due) AS due
        FROM operations.refresh_state
    ), media AS (
        SELECT count(*) AS expected,count(*) FILTER(WHERE m.id IS NULL) AS missing,
            count(*) FILTER(WHERE m.failures>0) AS failed,
            count(*) FILTER(WHERE m.id IS NOT NULL AND (m.observed_at IS NULL OR
                m.observed_at<=statement_timestamp()-interval '24 hours' OR m.observed_at>statement_timestamp())) AS due
        FROM operations.refresh_target t LEFT JOIN ingestion.active_media m ON m.obligation=t.key
        WHERE t.kind='media'
    ), verified AS MATERIALIZED (
        SELECT id,variant,mpn FROM projection.verified
    ), prices AS (
        SELECT l.observed_at AS seen FROM projection.listing l JOIN rights.visible_source r USING(source)
        WHERE NOT l.history AND l.grant_version=r.version AND (r.allowed & 1)=1
            AND r.expires_at>statement_timestamp()
        UNION ALL
        SELECT (c.quote->>'ObservedAt')::timestamptz
        FROM projection.claim c JOIN verified v USING(id,variant,mpn)
        JOIN ingestion.authorized a USING(source) WHERE c.quote IS NOT NULL
            AND a.checked_at>statement_timestamp()-interval '2 days'
    )
    SELECT jsonb_build_object(
        'feeds',s.feeds,'directories',s.directories,'fresh',s.fresh,'late',s.late,
        'unchecked',s.unchecked,'invalid',s.invalid,'missing',s.missing,'due',s.due,
        'failing',s.failing,'missingReceipts',s.receipts,'pending',h.pending,'blocked',h.blocked,
        'overdue',h.overdue,'invalidPending',h.invalid_pending,
        'mediaExpected',m.expected,'mediaMissing',m.missing,'mediaFailed',m.failed,'mediaDue',m.due,
        'publicVariants',(SELECT count(*) FROM projection.variant)+(SELECT count(*) FROM verified),
        'verifiedVariants',(SELECT count(*) FROM verified),
        'turkeyOffers',(SELECT count(DISTINCT id) FROM projection.priced_quotes(
            '{"Market":"TR","ShipTo":"TR","Currency":"TRY"}',1) WHERE stock>0 AND total IS NOT NULL),
        'expiredOffers',(SELECT count(*) FROM prices WHERE seen<=statement_timestamp()-interval '30 minutes'),
        'videoChecksDue',(SELECT count(*) FROM projection.review_video v
            JOIN rights.visible_source r USING(source) JOIN projection.hardware d USING(id)
            WHERE v.withdrawn_at IS NULL AND (v.hardware<>d.version OR r.version<>v.grant_version
                OR (r.allowed & 609)<>609 OR v.checked_at<=statement_timestamp()-interval '24 hours'
                OR v.checked_at>statement_timestamp() OR least(v.valid_until,r.expires_at)<=statement_timestamp())),
        'photoGrantsDue',(SELECT count(*) FROM rights.visible_source r WHERE r.source ~ '^photo:[0-9a-f]{64}$'
            AND ((r.allowed & 241)<>241 OR NOT isfinite(r.expires_at)
                OR r.expires_at<=statement_timestamp()+interval '24 hours')))
    FROM summary s CROSS JOIN projection.feed_health h CROSS JOIN media m
$$;

COMMIT;
