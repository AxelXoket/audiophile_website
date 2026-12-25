BEGIN;
SET LOCAL ROLE catalog_migration;

-- Resolve the daily inbox from active evidence permissions, never from directory titles.
-- Keep the public shape of the reviewer queue. No URLs or raw documents cross this boundary.
CREATE OR REPLACE VIEW projection.pending_checks WITH (security_barrier=true) AS
WITH eligible AS MATERIALIZED (
    SELECT c.id,h.version AS hardware_version,g.field,c.manufacturer,c.origin,c.root_key,c.digest
    FROM projection.live_claim c
    JOIN projection.verified v USING(id,variant,mpn)
    JOIN projection.hardware h USING(id,variant)
    JOIN projection.identity_record i USING(id,variant)
    JOIN rights.active_field g ON g.source=c.source AND g.source_version=c.grant_version
        AND g.root_key=c.root_key AND g.host=c.origin
    WHERE g.field IN ('device-plug','headphone-plug','wireless') AND (g.allowed & 225)=225
), ready AS (
    SELECT DISTINCT a.id,a.hardware_version,a.field
    FROM eligible a JOIN eligible b USING(id,hardware_version,field)
    WHERE a.manufacturer AND a.root_key<>b.root_key AND a.origin<>b.origin AND a.digest<>b.digest
)
SELECT c.id,c.hardware_version,c.topic,c.opened,c.decision
FROM projection.catalog_check c JOIN projection.hardware h USING(id)
JOIN projection.identity_record v ON (v.id,v.variant)=(h.id,h.variant)
WHERE c.hardware_version=h.version AND c.decision IN ('open','review')
  AND (c.topic NOT IN ('device-plug','headphone-plug','wireless') OR c.decision='review')
UNION ALL
SELECT r.id,r.hardware_version,r.field,
    coalesce(c.opened,(statement_timestamp() AT TIME ZONE 'UTC')::date),'open'
FROM ready r
LEFT JOIN projection.catalog_check c ON (c.id,c.hardware_version,c.topic)=(r.id,r.hardware_version,r.field)
WHERE (c.decision IS NULL OR c.decision='open')
    AND NOT EXISTS (SELECT FROM projection.current_field f WHERE f.id=r.id AND f.field=r.field);

-- The view calls this pure metadata validator in the reading role.
GRANT EXECUTE ON FUNCTION rights.displayable_connection TO catalog_checks;
COMMIT;
