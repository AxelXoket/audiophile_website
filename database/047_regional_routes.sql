BEGIN;
SET LOCAL ROLE catalog_migration;

CREATE FUNCTION ingestion.market_rank(country text) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
    SELECT coalesce(array_position(ARRAY['TR','DE','GB','NL','SG','ZA','US'],country),8)
$$;
REVOKE ALL ON FUNCTION ingestion.market_rank FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ingestion.market_rank TO catalog_rights;

-- Find directory leads without making a sale, a rights decision or a variant match.
CREATE FUNCTION ingestion.directory_matches(routes jsonb)
RETURNS TABLE (reference jsonb, directory text, external_id text, checked_at timestamptz, digest text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
    SELECT r, d.source, d.external_id, d.checked_at, d.digest
    FROM jsonb_array_elements(routes) r JOIN ingestion.review d
      ON lower(d.brand)=lower(r#>>'{variant,Brand}') AND lower(d.model)=lower(r#>>'{variant,Model}')
    ORDER BY ingestion.market_rank(r->>'market'), r->>'market', r->>'store', d.source, d.external_id
$$;
REVOKE ALL ON FUNCTION ingestion.directory_matches FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ingestion.directory_matches TO catalog_rights;

-- Only fingerprints survive grant rotation. A replacement must renew every binding.
CREATE TABLE ingestion.route_pin (
    source_key bytea NOT NULL, variant_key bytea NOT NULL, contract bytea NOT NULL,
    PRIMARY KEY (source_key,variant_key)
);
CREATE TABLE ingestion.feed_scope (
    source text REFERENCES ingestion.feed ON DELETE CASCADE,
    id text NOT NULL, variant jsonb NOT NULL, mpn text NOT NULL, page text NOT NULL,
    offers jsonb, merchant_rss boolean NOT NULL, PRIMARY KEY (source,id),
    CHECK (projection.valid_item(jsonb_build_object('Variant',variant,'Mpn',mpn,'Quote',null),'') IS TRUE
        AND variant ?& ARRAY['Id','Brand','Model','Form'] AND variant->>'Id'=id
        AND variant->>'Form' IN ('over-ear','in-ear','wireless-in-ear')),
    CHECK (length(page)<=1024 AND page ~ '^https://[a-z0-9.-]+/[^?#[:space:][:cntrl:]]+$'
        AND strpos(page,chr(92))=0)
);
-- The same technical manual may describe several part numbers.
CREATE UNIQUE INDEX one_store_variant ON ingestion.feed_scope(source,page) WHERE offers IS NOT NULL;

-- A pinned source can only add items through pin(), so equal counts cover the full set.

CREATE FUNCTION ingestion.bound(origin text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
    SELECT (SELECT count(*) FROM ingestion.route_pin WHERE source_key=sha256(convert_to(origin,'UTF8')))
        = (SELECT count(*) FROM ingestion.feed_scope WHERE source=origin)
$$;

CREATE FUNCTION ingestion.pin(job ingestion.authorized, v jsonb, part text, address text, links jsonb, rss boolean)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE k bytea := sha256(convert_to(job.source,'UTF8'));
    item bytea := sha256(convert_to(v->>'Id','UTF8'));
    signature bytea := sha256(convert_to(jsonb_build_array(job.manufacturer,job.brand,job.root_key,
        job.market,job.ship_to,job.currency,v,part,address,links,rss)::text,'UTF8'));
BEGIN
    INSERT INTO ingestion.route_pin VALUES(k,item,signature) ON CONFLICT DO NOTHING;
    IF NOT EXISTS (SELECT FROM ingestion.route_pin WHERE source_key=k AND variant_key=item AND contract=signature)
    THEN RAISE EXCEPTION 'Conflicting reviewed route' USING ERRCODE='22023'; END IF;
    IF EXISTS (SELECT FROM ingestion.feed_scope WHERE source=job.source AND id=v->>'Id') THEN RETURN; END IF;
    IF job.status<>'ready' OR job.lease IS NOT NULL OR job.published<>0 THEN
        RAISE EXCEPTION 'Feed already started' USING ERRCODE='22023';
    END IF;
    IF EXISTS (SELECT FROM ingestion.feed_scope WHERE source=job.source AND merchant_rss<>rss)
    THEN RAISE EXCEPTION 'Inconsistent feed format' USING ERRCODE='22023'; END IF;
    INSERT INTO ingestion.feed_scope VALUES(job.source,v->>'Id',v,part,address,links,rss);
    -- A manufacturer item or a base page takes one slot. Each named condition takes its own.
    IF (SELECT count(*) FROM ingestion.feed_scope e
        LEFT JOIN LATERAL jsonb_object_keys(e.offers) ON true
        WHERE e.source=job.source) > 2000 THEN
        RAISE EXCEPTION 'Split the feed before adding another offer' USING ERRCODE='22023';
    END IF;
END $$;
REVOKE ALL ON FUNCTION ingestion.bound, ingestion.pin FROM PUBLIC;

-- Bind two independently approved endpoints before their first leases.
CREATE FUNCTION ingestion.bind_route(maker text, seller text, route jsonb) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m ingestion.authorized%ROWTYPE; s ingestion.authorized%ROWTYPE;
    links jsonb := coalesce(route->'offers','{}');
    rss boolean := route ? 'sellerFormat';
    v jsonb := route->'variant'; a text := route->>'manufacturer'; b text := route->>'store';
BEGIN
    PERFORM 1 FROM rights.source WHERE source IN (maker,seller) ORDER BY source FOR SHARE;
    PERFORM 1 FROM ingestion.feed WHERE source IN (maker,seller) ORDER BY source FOR UPDATE;
    SELECT * INTO m FROM ingestion.authorized WHERE source=maker;
    SELECT * INTO s FROM ingestion.authorized WHERE source=seller;
    IF (m.manufacturer AND NOT s.manufacturer AND m.root_key<>s.root_key
        AND m.brand=v->>'Brand' AND s.brand=m.brand
        AND isfinite(m.expires_at) AND isfinite(s.expires_at)
        AND least(m.expires_at,s.expires_at)>clock_timestamp()
        AND split_part(m.endpoint,'/',3)<>split_part(s.endpoint,'/',3)
        AND split_part(m.endpoint,'/',3)=split_part(a,'/',3) AND m.endpoint<>a
        AND split_part(s.endpoint,'/',3)=split_part(b,'/',3) AND s.endpoint<>b
        AND s.market=route->>'market' AND s.ship_to=route->>'shipTo' AND s.currency=route->>'currency'
        AND jsonb_typeof(route->'mpn')='string') IS NOT TRUE THEN
        RAISE EXCEPTION 'Route does not match both approved feeds' USING ERRCODE='22023';
    END IF;
    IF (rss AND (route->>'sellerFormat' IS DISTINCT FROM 'merchant-rss'
            OR links='{}' OR links ? 'damaged'))
        OR jsonb_typeof(links)<>'object' OR links - ARRAY['new','used','refurbished','damaged'] <> '{}'
        OR EXISTS (SELECT FROM jsonb_each(links)
            WHERE jsonb_typeof(value)<>'string' OR length(value#>>'{}')>1024
              OR NOT starts_with(value#>>'{}','https://'||split_part(b,'/',3)||'/')
              OR value#>>'{}'=s.endpoint OR value#>>'{}' ~ '[?#[:space:][:cntrl:]]'
              OR strpos(value#>>'{}',chr(92))<>0)
        OR EXISTS (SELECT FROM jsonb_each(links) GROUP BY value HAVING count(*)>1) THEN
        RAISE EXCEPTION 'Invalid offer references' USING ERRCODE='22023';
    END IF;
    IF EXISTS (
        SELECT FROM ingestion.feed_scope e
        WHERE e.source=s.source AND e.id<>v->>'Id'
          AND (ARRAY[e.page] || ARRAY(SELECT value FROM jsonb_each_text(e.offers)))
           && (ARRAY[b] || ARRAY(SELECT value FROM jsonb_each_text(links)))
    ) THEN RAISE EXCEPTION 'Conflicting sale pages' USING ERRCODE='22023'; END IF;
    PERFORM ingestion.pin(m,v,route->>'mpn',a,NULL,false);
    PERFORM ingestion.pin(s,v,route->>'mpn',b,links,rss);
END $$;
REVOKE ALL ON FUNCTION ingestion.bind_route FROM PUBLIC;

-- A collector can only see the public item bindings for its own active lease.
CREATE FUNCTION ingestion.feed_plan(origin text, token uuid, target text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb;
BEGIN
    IF target IS NULL OR NOT ingestion.bound(origin)
        OR NOT ingestion.dispatch_allowed(origin,token,target) THEN RETURN NULL; END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'Variant',variant,'Mpn',mpn,'Page',page,'Offers',offers) ORDER BY id),'[]')
    INTO result FROM ingestion.feed_scope WHERE source=origin AND merchant_rss;
    RETURN result;
END $$;
REVOKE ALL ON FUNCTION ingestion.feed_plan FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ingestion.feed_plan TO catalog_ingestion;

-- A partial replacement would silently remove the other reviewed models.
CREATE FUNCTION ingestion.matches_scope(job ingestion.feed, items jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
    WITH expected AS MATERIALIZED (SELECT * FROM ingestion.feed_scope WHERE source=job.source),
    supplied AS MATERIALIZED (SELECT i, i#>>'{Variant,Id}' AS id FROM jsonb_array_elements(items) i),
    totals AS (SELECT id, count(*) AS rows, count(DISTINCT i#>>'{Quote,Condition}') AS states
               FROM supplied GROUP BY id)
    SELECT NOT EXISTS (
        SELECT FROM expected e JOIN totals t USING(id)
        WHERE CASE WHEN e.offers IS NULL OR e.offers='{}' THEN t.rows<>1
            ELSE t.rows<>t.states OR t.states<>(SELECT count(*) FROM jsonb_object_keys(e.offers)) END
    ) AND NOT EXISTS (
        SELECT FROM expected e FULL JOIN supplied s USING(id)
        WHERE (s.i->'Variant'=e.variant AND s.i->>'Mpn'=e.mpn AND s.i->>'ProductUrl'=e.page
            AND CASE WHEN job.manufacturer THEN s.i->'Quote'='null'
                ELSE s.i#>>'{Quote,Url}'=CASE WHEN e.offers='{}' THEN e.page
                         ELSE e.offers->>(s.i#>>'{Quote,Condition}') END
                    AND s.i#>>'{Quote,VariantId}'=e.id
                    AND s.i#>'{Quote,Destination}'=jsonb_build_object(
                        'Market',job.market,'ShipTo',job.ship_to,'Currency',job.currency) END
            ) IS NOT TRUE)
$$;
REVOKE ALL ON FUNCTION ingestion.matches_scope FROM PUBLIC;

CREATE OR REPLACE FUNCTION ingestion.complete(origin text, token uuid, revision bigint, outcome text,
    wait_seconds integer, tag text, doc jsonb)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE job ingestion.feed%ROWTYPE;
BEGIN
    SELECT f.* INTO job FROM ingestion.feed f
        WHERE f.source=origin AND f.lease=token AND f.grant_version=revision;
    IF NOT FOUND OR NOT ingestion.dispatch_allowed(origin,token,job.endpoint)
        OR NOT ingestion.bound(origin) THEN RETURN 'stale'; END IF;
    IF outcome='received' AND EXISTS (SELECT FROM ingestion.feed_scope WHERE source=origin) THEN
        IF jsonb_typeof(doc->'Items') IS DISTINCT FROM 'array'
           OR NOT ingestion.matches_scope(job,doc->'Items') THEN
            outcome := 'invalid';
        END IF;
    END IF;
    RETURN ingestion.save_feed(origin,token,revision,outcome,wait_seconds,tag,doc);
END $$;

-- Give Turkish feeds one minute of priority among due jobs. Older work still wins.
CREATE OR REPLACE FUNCTION ingestion.acquire()
RETURNS TABLE (source_id text, token uuid, endpoint text, brand text, market text, ship_to text,
               currency text, etag text, version bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
    DELETE FROM ingestion.feed f USING rights.source r
    WHERE r.source = f.source AND (r.expires_at <= statement_timestamp() OR r.version <> f.grant_version);
    RETURN QUERY
    WITH candidate AS (
        SELECT f.source FROM ingestion.feed f JOIN ingestion.authorized a USING (source)
        WHERE ingestion.bound(f.source) AND f.next_at <= statement_timestamp()
          AND (f.lease_end IS NULL OR f.lease_end <= statement_timestamp())
          AND NOT EXISTS (SELECT FROM ingestion.outbox e WHERE e.source = f.source)
        ORDER BY f.next_at - CASE WHEN f.market='TR' THEN interval '1 minute' ELSE interval '0' END,
                 f.next_at, ingestion.market_rank(f.market), f.source LIMIT 1 FOR UPDATE OF f SKIP LOCKED
    )
    UPDATE ingestion.feed f SET lease = gen_random_uuid(), lease_end = clock_timestamp() + interval '45 seconds'
    FROM candidate c WHERE f.source = c.source
    RETURNING f.source, f.lease, f.endpoint, f.brand, f.market, f.ship_to, f.currency, f.etag, f.grant_version;
END $$;
COMMIT;
