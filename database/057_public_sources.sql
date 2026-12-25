BEGIN;
SET LOCAL ROLE catalog_migration;

-- Review views run their predicates with the caller's function permissions.
-- The connection write check and the underlying tables stay private.
GRANT EXECUTE ON FUNCTION rights.has_text(text) TO catalog_rights;

-- All public field proofs use the same name, terms and integer limits.
-- Keep non-displayable historical grants available for withdrawal.
CREATE OR REPLACE VIEW rights.active_field AS
SELECT f.source,f.field,f.source_version,f.version,f.root_key,f.host,f.license,
    f.allowed & s.allowed AS allowed,least(f.expires_at,s.expires_at) AS expires_at
FROM rights.field_grant f JOIN rights.source s USING(source)
WHERE f.source_version=s.version AND least(f.expires_at,s.expires_at)>statement_timestamp()
    AND rights.has_text(f.source) AND rights.has_text(f.license)
    AND f.source_version BETWEEN 1 AND 9007199254740991
    AND f.version BETWEEN 1 AND 9007199254740991;

-- Discard unlabeled quotes before ranking, filtering and matching alerts.
CREATE OR REPLACE FUNCTION projection.priced_quotes(target jsonb, mask integer, ids text[] DEFAULT NULL)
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
    FROM rows WHERE rights.has_text(source)
$$;

-- Apply the same rule to the offer body and its independent identity citations.
CREATE OR REPLACE FUNCTION read_model.slice(ids text[], target jsonb, want_history boolean)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
WITH active AS NOT MATERIALIZED (
    SELECT * FROM rights.source WHERE rights.has_text(source) AND (allowed & 1)=1 AND expires_at>statement_timestamp()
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
    WHERE NOT want_history AND rights.has_text(c.source) AND c.quote->'Destination'=target
    UNION ALL
    SELECT h.source,h.id,h.observed_at,
        jsonb_build_object('Source',h.source,'GrantVersion',c.grant_version,'Quote',h.quote)
    FROM projection.price_sample h JOIN approved USING(id,variant,mpn)
    JOIN ingestion.authorized c USING(source)
    WHERE want_history AND rights.has_text(h.source) AND h.id=ANY(ids) AND h.quote->'Destination'=target AND (c.allowed & 2)=2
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
            WHERE NOT want_history AND rights.has_text(p.source) AND target IS NOT NULL AND (f.allowed & 5)=5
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

COMMIT;
