BEGIN;
SET LOCAL ROLE catalog_migration;

-- Preserve the last representable UTC day even for readers east of Greenwich.
ALTER FUNCTION read_model.photo_grants(bigint,bigint,jsonb) SET timezone TO 'UTC';
ALTER FUNCTION read_model.slice(text[],jsonb,boolean) SET timezone TO 'UTC';

-- Views execute in the caller's time zone. Keep the original grant in the ledger.
CREATE OR REPLACE VIEW read_model.curated WITH (security_barrier = true) AS
WITH active AS (
    SELECT * FROM rights.visible_source WHERE (allowed & 1) = 1 AND expires_at > statement_timestamp()
        AND expires_at < timestamptz '10000-01-01 00:00:00+00'
), visible AS (
    SELECT l.* FROM projection.listing l JOIN active a USING (source)
    WHERE a.version = l.grant_version AND (NOT l.history OR (a.allowed & 2) = 2)
)
SELECT jsonb_build_object(
    'PublicationVersion', c.publication, 'RightsVersion', c.rights,
    'Variants', coalesce((SELECT jsonb_agg(body ORDER BY id) FROM projection.variant), '[]'),
    'Grants', coalesce((SELECT jsonb_object_agg(source, jsonb_build_object(
        'Version', version, 'Allowed', allowed, 'ExpiresAt',
        to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))) FROM active), '{}'),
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
        'Version', version, 'Allowed', allowed, 'ExpiresAt',
        to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))) FROM rights.visible_source
        WHERE (allowed & 1) = 1 AND expires_at > statement_timestamp()
        AND expires_at < timestamptz '10000-01-01 00:00:00+00'), '{}'),
    'Listings', coalesce(m.payload->'Listings','[]') ||
        coalesce((SELECT jsonb_agg(data) FROM listings WHERE NOT history),'[]'),
    'History', coalesce(m.payload->'History','[]') ||
        coalesce((SELECT jsonb_agg(data) FROM listings WHERE history),'[]')
) AS payload FROM projection.checkpoint s LEFT JOIN read_model.curated m ON true
WHERE s.fingerprint IS NOT NULL OR s.refresh_version > 0;

COMMIT;
