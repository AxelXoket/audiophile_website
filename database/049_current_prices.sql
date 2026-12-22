BEGIN;
SET LOCAL ROLE catalog_migration;

-- Serialize the change with both publication paths and invalidate older cursors.
SELECT 1 FROM projection.checkpoint FOR UPDATE;
UPDATE projection.checkpoint SET refresh_version = refresh_version + 1
WHERE EXISTS (SELECT FROM projection.price_sample) OR EXISTS (SELECT FROM projection.listing WHERE history);
DELETE FROM projection.price_sample;
DELETE FROM projection.listing WHERE history;
ALTER TABLE projection.price_sample ADD CONSTRAINT price_history_disabled CHECK (false);
ALTER TABLE projection.listing ADD CONSTRAINT current_listings_only CHECK (NOT history);

-- The publication checkpoint serializes feed, curated and repair writes.
-- Changing paths requires withdrawing the former offer first.
CREATE VIEW projection.price_path_conflict AS
SELECT l.source, l.variant_id, l.destination, l.state_key
FROM projection.listing l JOIN projection.claim c
  ON (l.source,l.variant_id,l.state_key) = (c.source,c.id,c.state_key)
 AND l.destination = c.quote->'Destination'
WHERE NOT l.history;
REVOKE ALL ON projection.price_path_conflict FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT FROM projection.price_path_conflict) THEN
        RAISE EXCEPTION 'Resolve duplicate price sources before upgrading' USING ERRCODE = '23514';
    END IF;
END $$;

CREATE FUNCTION projection.check_price_path() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE product text; target jsonb;
BEGIN
    IF TG_TABLE_NAME = 'listing' THEN
        product := NEW.variant_id;
        target := NEW.destination;
    ELSE
        product := NEW.id;
        target := NEW.quote->'Destination';
    END IF;
    IF EXISTS (SELECT FROM projection.price_path_conflict p
        WHERE (p.source,p.variant_id,p.destination,p.state_key) =
              (NEW.source,product,target,NEW.state_key)) THEN
        RAISE EXCEPTION 'Conflicting price sources' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION projection.check_price_path() FROM PUBLIC;
CREATE TRIGGER unique_price_path AFTER INSERT OR UPDATE ON projection.listing
FOR EACH ROW EXECUTE FUNCTION projection.check_price_path();
CREATE TRIGGER unique_price_path AFTER INSERT OR UPDATE ON projection.claim
FOR EACH ROW WHEN (NEW.quote IS NOT NULL) EXECUTE FUNCTION projection.check_price_path();

-- Retain the current source document and the existing replay barrier, never old quotes.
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

COMMIT;
