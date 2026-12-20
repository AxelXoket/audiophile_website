BEGIN;
SET LOCAL ROLE catalog_migration;

-- Keep the expected set after a withdrawal without retaining URLs or content.
CREATE TABLE operations.refresh_target (
    kind text CHECK (kind IN ('feed','directory','media')),
    key bytea CHECK (octet_length(key)=32),
    PRIMARY KEY (kind,key)
);

CREATE FUNCTION operations.expect_refresh() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    INSERT INTO operations.refresh_target VALUES (TG_TABLE_NAME,sha256(convert_to(NEW.source,'UTF8')))
        ON CONFLICT DO NOTHING;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION operations.expect_refresh() FROM PUBLIC;
CREATE TRIGGER expect_feed AFTER INSERT OR UPDATE OF source ON ingestion.feed
    FOR EACH ROW EXECUTE FUNCTION operations.expect_refresh();
CREATE TRIGGER expect_directory AFTER INSERT OR UPDATE OF source ON ingestion.directory
    FOR EACH ROW EXECUTE FUNCTION operations.expect_refresh();
INSERT INTO operations.refresh_target
    SELECT 'feed',sha256(convert_to(source,'UTF8')) FROM ingestion.feed
    UNION ALL SELECT 'directory',sha256(convert_to(source,'UTF8')) FROM ingestion.directory
    ON CONFLICT DO NOTHING;

-- Recheck after acquiring the job and again after any wait on the grant or the job.
-- Directory URLs are fixed in code. Product feeds must match the leased URL exactly.
CREATE FUNCTION ingestion.dispatch_allowed(origin text, token uuid, target text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE expiry timestamptz; deadline timestamptz; revision bigint;
BEGIN
    IF token IS NULL THEN RETURN false; END IF;
    SELECT r.expires_at,r.version INTO expiry,revision FROM rights.source r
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
REVOKE ALL ON FUNCTION ingestion.dispatch_allowed(text,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ingestion.dispatch_allowed(text,uuid,text) TO catalog_ingestion;

-- Direct role calls must observe the same deadline as the HTTP worker.
ALTER FUNCTION ingestion.complete(text,uuid,bigint,text,integer,text,jsonb) RENAME TO save_feed;
ALTER FUNCTION ingestion.finish_directory(text,uuid,text,text,text,jsonb,integer) RENAME TO save_directory;
REVOKE ALL ON FUNCTION ingestion.save_feed, ingestion.finish_lease, ingestion.save_directory
    FROM PUBLIC, catalog_ingestion;

CREATE FUNCTION ingestion.complete(origin text, token uuid, revision bigint, outcome text,
    wait_seconds integer, tag text, doc jsonb)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE target text;
BEGIN
    SELECT f.endpoint INTO target FROM ingestion.feed f
        WHERE f.source=origin AND f.lease=token AND f.grant_version=revision;
    IF target IS NULL OR NOT ingestion.dispatch_allowed(origin,token,target) THEN RETURN 'stale'; END IF;
    RETURN ingestion.save_feed(origin,token,revision,outcome,wait_seconds,tag,doc);
END $$;

CREATE FUNCTION ingestion.finish_directory(k text,t uuid,result text,tag text,fingerprint text,items_json jsonb,delay integer)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    IF NOT ingestion.dispatch_allowed(k,t,NULL) THEN RETURN 'stale'; END IF;
    RETURN ingestion.save_directory(k,t,result,tag,fingerprint,items_json,delay);
END $$;
REVOKE ALL ON FUNCTION ingestion.complete, ingestion.finish_directory FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ingestion.complete, ingestion.finish_directory TO catalog_ingestion;

-- An approved provider may expose a compact, public status document per resource.
-- The endpoint and exact resource are reviewed together. Workers cannot enroll targets.
CREATE TABLE ingestion.media_target (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    obligation bytea NOT NULL CHECK (octet_length(obligation)=32),
    source text NOT NULL REFERENCES rights.source ON DELETE CASCADE,
    grant_version bigint NOT NULL CHECK(grant_version>0),
    kind text NOT NULL CHECK(kind IN ('photo','video','product')),
    variant text NOT NULL CHECK(length(variant) BETWEEN 1 AND 128),
    market text NOT NULL CHECK(market ~ '^[A-Z]{2}$'),
    reference text NOT NULL CHECK(reference ~ '^[a-zA-Z0-9_.-]{1,128}$'),
    endpoint text NOT NULL UNIQUE CHECK(length(endpoint)<=2048 AND endpoint ~ '^https://[a-z0-9.-]+/[A-Za-z0-9._/-]+$'),
    lease uuid, lease_end timestamptz,
    next_at timestamptz NOT NULL DEFAULT now(),
    checked_at timestamptz, observed_at timestamptz,
    failures integer NOT NULL DEFAULT 0, status text NOT NULL DEFAULT 'ready',
    UNIQUE(source,kind,variant,market,reference)
);
CREATE INDEX media_due ON ingestion.media_target(next_at,id);
CREATE FUNCTION operations.expect_media() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    -- A new job ID or grant can replace an identical resource, never another URL or variant.
    NEW.obligation:=sha256(convert_to(jsonb_build_array(NEW.source,NEW.kind,NEW.variant,
        NEW.market,NEW.reference,NEW.endpoint)::text,'UTF8'));
    INSERT INTO operations.refresh_target VALUES ('media',NEW.obligation) ON CONFLICT DO NOTHING;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION operations.expect_media() FROM PUBLIC;
CREATE TRIGGER expect_media BEFORE INSERT OR UPDATE OF source,kind,variant,market,reference,endpoint,obligation
    ON ingestion.media_target
    FOR EACH ROW EXECUTE FUNCTION operations.expect_media();

CREATE FUNCTION ingestion.reset_media() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    NEW.checked_at=NULL; NEW.observed_at=NULL; NEW.status='ready'; NEW.failures=0;
    NEW.lease=NULL; NEW.lease_end=NULL; NEW.next_at=clock_timestamp();
    RETURN NEW;
END $$;
CREATE TRIGGER reset_media BEFORE UPDATE OF source,grant_version,kind,variant,market,reference,endpoint
    ON ingestion.media_target FOR EACH ROW EXECUTE FUNCTION ingestion.reset_media();

CREATE VIEW ingestion.active_media AS
SELECT t.* FROM ingestion.media_target t JOIN rights.source r USING(source)
WHERE r.version=t.grant_version AND isfinite(r.expires_at) AND r.expires_at>statement_timestamp()
    AND (r.allowed & 224)=224
    AND CASE t.kind WHEN 'photo' THEN (r.allowed & 17)=17 WHEN 'video' THEN (r.allowed & 513)=513
        ELSE (r.allowed & 1)=1 END;

CREATE FUNCTION ingestion.drop_media_grant() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    DELETE FROM ingestion.media_target WHERE source=OLD.source AND grant_version=OLD.version;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION ingestion.drop_media_grant() FROM PUBLIC;
CREATE TRIGGER drop_media_grant AFTER UPDATE OF version ON rights.source
    FOR EACH ROW WHEN (OLD.version<>NEW.version) EXECUTE FUNCTION ingestion.drop_media_grant();

CREATE FUNCTION ingestion.next_media() RETURNS TABLE (
    task uuid, token uuid, url text, media_kind text, product text, region text, ref text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    DELETE FROM ingestion.media_target t USING rights.source r WHERE t.source=r.source
        AND (t.grant_version<>r.version OR r.expires_at<=statement_timestamp());
    RETURN QUERY
    WITH candidate AS (
        SELECT t.id FROM ingestion.media_target t JOIN ingestion.active_media a USING(id)
        WHERE t.next_at<=statement_timestamp() AND (t.lease_end IS NULL OR t.lease_end<=statement_timestamp())
        ORDER BY t.next_at,t.id LIMIT 1 FOR UPDATE OF t SKIP LOCKED
    )
    UPDATE ingestion.media_target t SET lease=gen_random_uuid(),lease_end=clock_timestamp()+interval '45 seconds'
        FROM candidate c WHERE c.id=t.id
        RETURNING t.id,t.lease,t.endpoint,t.kind,t.variant,t.market,t.reference;
END
$$;

-- Grant changes lock the source before deleting its targets. Take locks in that same order.
CREATE FUNCTION ingestion.media_allowed(task uuid, token uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE expiry timestamptz; deadline timestamptz;
BEGIN
    SELECT r.expires_at INTO expiry FROM rights.source r JOIN ingestion.media_target t USING(source)
        WHERE t.id=task AND t.lease=token AND t.grant_version=r.version AND (r.allowed & 224)=224
        AND CASE t.kind WHEN 'photo' THEN (r.allowed & 17)=17 WHEN 'video' THEN (r.allowed & 513)=513
            ELSE (r.allowed & 1)=1 END FOR SHARE OF r;
    IF NOT FOUND OR NOT isfinite(expiry) THEN RETURN false; END IF;
    SELECT lease_end INTO deadline FROM ingestion.media_target WHERE id=task AND lease=token FOR UPDATE;
    RETURN FOUND AND deadline IS NOT NULL AND least(expiry,deadline)>clock_timestamp();
END $$;
REVOKE ALL ON FUNCTION ingestion.media_allowed(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ingestion.media_allowed(uuid,uuid) TO catalog_ingestion;

CREATE FUNCTION ingestion.finish_media(task uuid, token uuid, result text, observed timestamptz, retry integer)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE pending ingestion.media_target%ROWTYPE; at_time timestamptz; delay integer;
BEGIN
    IF NOT ingestion.media_allowed(task,token) THEN RETURN 'stale'; END IF;
    SELECT * INTO STRICT pending FROM ingestion.media_target WHERE id=task AND lease=token;
    at_time:=clock_timestamp();
    IF result IS NULL OR result NOT IN ('available','unavailable','invalid','busy','timeout','network_error','withdrawn') THEN
        RAISE EXCEPTION 'Invalid resource status' USING ERRCODE='P1004';
    END IF;
    IF result='withdrawn' THEN DELETE FROM ingestion.media_target WHERE id=task; RETURN result; END IF;
    IF result IN ('available','unavailable') AND (observed IS NULL OR NOT isfinite(observed)
        OR observed>at_time OR observed<=at_time-interval '24 hours' OR observed<pending.observed_at)
        THEN result:='invalid'; END IF;
    delay:=greatest(retry,least(21600,300 << least(pending.failures,7)));
    UPDATE ingestion.media_target SET lease=NULL,lease_end=NULL,status=result,
        next_at=CASE WHEN result='available' THEN observed+interval '24 hours'
            ELSE at_time+make_interval(secs=>delay) END,
        checked_at=CASE WHEN result IN ('available','unavailable') THEN at_time ELSE checked_at END,
        observed_at=CASE WHEN result IN ('available','unavailable') THEN observed ELSE observed_at END,
        failures=CASE WHEN result='available' THEN 0 ELSE failures+1 END
        WHERE id=task;
    RETURN result;
END $$;
REVOKE ALL ON FUNCTION ingestion.next_media(),ingestion.finish_media(uuid,uuid,text,timestamptz,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ingestion.next_media(),ingestion.finish_media(uuid,uuid,text,timestamptz,integer) TO catalog_ingestion;

-- Recompute work from durable observations. A restart never queues the same review twice.
CREATE VIEW operations.refresh_state AS
WITH live AS (
    SELECT 'feed' AS kind, f.source, f.checked_at, f.next_at,
        f.failures>0 AS failing, f.lease_end, f.published>0 AND r.event_id IS NULL AS missing_receipt
    FROM ingestion.authorized f LEFT JOIN projection.feed_receipt r
        ON (r.source,r.grant_version,r.revision)=(f.source,f.grant_version,f.published)
    UNION ALL
    SELECT 'directory',d.source,d.checked_at,d.next_at,
        d.status NOT IN ('ready','imported','unchanged'),d.lease_end,false
    FROM ingestion.directory d JOIN rights.source s USING(source)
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

CREATE FUNCTION operations.coverage() RETURNS jsonb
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
        SELECT l.observed_at AS seen FROM projection.listing l JOIN rights.source r USING(source)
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
            JOIN rights.source r USING(source) JOIN projection.hardware d USING(id)
            WHERE v.withdrawn_at IS NULL AND (v.hardware<>d.version OR r.version<>v.grant_version
                OR (r.allowed & 609)<>609 OR v.checked_at<=statement_timestamp()-interval '24 hours'
                OR v.checked_at>statement_timestamp() OR least(v.valid_until,r.expires_at)<=statement_timestamp())),
        'photoGrantsDue',(SELECT count(*) FROM rights.source r WHERE r.source ~ '^photo:[0-9a-f]{64}$'
            AND ((r.allowed & 241)<>241 OR NOT isfinite(r.expires_at)
                OR r.expires_at<=statement_timestamp()+interval '24 hours')))
    FROM summary s CROSS JOIN projection.feed_health h CROSS JOIN media m
$$;
REVOKE ALL ON FUNCTION operations.coverage() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION operations.coverage() TO catalog_observer;
COMMIT;
