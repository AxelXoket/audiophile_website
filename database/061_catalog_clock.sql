BEGIN;
SET LOCAL ROLE catalog_migration;

-- Each outer call appends proof or rate timestamps after the inner slice returns.
ALTER FUNCTION read_model.browse(jsonb,jsonb) SET timezone TO 'UTC';
ALTER FUNCTION read_model.detail(text[],jsonb) SET timezone TO 'UTC';

-- Validate the selected rate after ranking. A bad deadline cannot revive an older rate.
CREATE OR REPLACE FUNCTION read_model.priced_product(product text, target jsonb, history boolean, display text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
SET timezone TO 'UTC' AS $$
WITH page AS MATERIALIZED (
    SELECT read_model.slice(ARRAY[product],target,history) AS payload,
           CASE WHEN history THEN 'History' ELSE 'Listings' END AS field
    WHERE product IS NOT NULL AND history IS NOT NULL AND display ~ '^[A-Z]{3}$'
), offers AS (
    -- Floor sub-microsecond ticks before casting so a future rate cannot win by rounding.
    SELECT item,position_no,CASE WHEN history THEN regexp_replace(item#>>'{Quote,ObservedAt}',
        '([.][0-9]{6})[0-9]+','\1')::timestamptz
        ELSE statement_timestamp() END AS at_time
    FROM page CROSS JOIN LATERAL jsonb_array_elements(payload->field) WITH ORDINALITY o(item,position_no)
), priced AS (
    SELECT position_no, CASE WHEN r.valid_until>at_time
        AND r.valid_until < timestamptz '10000-01-01 00:00:00+00'
        AND r.published_at >= timestamptz '0001-01-01 00:00:00+00' THEN item || jsonb_build_object('Reference',
        jsonb_build_object('FromCurrency',p.base_code,'ToCurrency',p.target_code,
            'Source',p.source,'GrantVersion',p.grant_version,'Url',p.reference_url,
            'Digits',p.digits,'ExpiresAt',p.expires_at,'ValidUntil',r.valid_until,
            'PublishedAt',r.published_at,'Multiplier',r.multiplier,'Digest',r.digest))
        ELSE item END AS body
    FROM offers LEFT JOIN rights.active_rates p
        ON p.base_code=target->>'Currency' AND p.target_code=display
    LEFT JOIN LATERAL (
        SELECT published_at,valid_until,multiplier,digest FROM projection.rate r
        WHERE r.base_code=p.base_code AND r.target_code=p.target_code
            AND r.published_at<=offers.at_time AND r.published_at<=statement_timestamp()
        ORDER BY r.published_at DESC LIMIT 1
    ) r ON true
)
SELECT jsonb_set(payload,ARRAY[field],coalesce(
    (SELECT jsonb_agg(body ORDER BY position_no) FROM priced),'[]')) FROM page
$$;

-- A hidden source still requires review until the video is explicitly withdrawn.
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
            LEFT JOIN rights.visible_source r USING(source) JOIN projection.hardware d USING(id)
            WHERE v.withdrawn_at IS NULL AND (r.source IS NULL OR v.hardware<>d.version OR r.version<>v.grant_version
                OR (r.allowed & 609)<>609 OR v.checked_at<=statement_timestamp()-interval '24 hours'
                OR v.checked_at>statement_timestamp() OR least(v.valid_until,r.expires_at)<=statement_timestamp())),
        'photoGrantsDue',(SELECT count(*) FROM rights.source r WHERE r.source ~ '^photo:[0-9a-f]{64}$'
            AND r.version BETWEEN 1 AND 9007199254740991
            AND ((r.allowed & 241)<>241 OR r.expires_at >= timestamptz '10000-01-01 00:00:00+00'
                OR r.expires_at<=statement_timestamp()+interval '24 hours')))
    FROM summary s CROSS JOIN projection.feed_health h CROSS JOIN media m
$$;

COMMIT;
