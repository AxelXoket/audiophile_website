BEGIN;
SET LOCAL ROLE catalog_migration;

-- A grant that cannot cross the JSON boundary cannot support a listing or a second source.
CREATE OR REPLACE VIEW rights.visible_source AS
SELECT source,version,allowed,expires_at FROM rights.source
WHERE version BETWEEN 1 AND 9007199254740991
    AND expires_at < timestamptz '10000-01-01 00:00:00+00'
    AND btrim(source,U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')<>'';

-- Keep malformed photo deadlines in the review count, outside the public source set.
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
        'photoGrantsDue',(SELECT count(*) FROM rights.source r WHERE r.source ~ '^photo:[0-9a-f]{64}$'
            AND r.version BETWEEN 1 AND 9007199254740991
            AND ((r.allowed & 241)<>241 OR r.expires_at >= timestamptz '10000-01-01 00:00:00+00'
                OR r.expires_at<=statement_timestamp()+interval '24 hours')))
    FROM summary s CROSS JOIN projection.feed_health h CROSS JOIN media m
$$;

COMMIT;
