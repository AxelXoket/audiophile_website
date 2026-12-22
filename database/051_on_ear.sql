BEGIN;
SET LOCAL ROLE catalog_migration;

-- Validate existing rows and keep every previously signed route unchanged.
ALTER TABLE ingestion.feed_scope
    DROP CONSTRAINT feed_scope_check,
    ADD CONSTRAINT feed_scope_check CHECK (
        projection.valid_item(jsonb_build_object('Variant',variant,'Mpn',mpn,'Quote',null),'') IS TRUE
        AND variant ?& ARRAY['Id','Brand','Model','Form'] AND variant->>'Id'=id
        AND variant->>'Form' IN ('over-ear','on-ear','in-ear','wireless-in-ear'));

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
               OR item#>>'{Variant,Form}' NOT IN ('in-ear','over-ear','on-ear','wireless-in-ear')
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

CREATE OR REPLACE FUNCTION read_model.browse(req jsonb,target jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
SET plan_cache_mode=force_custom_plan SET pg_trgm.similarity_threshold=0.1 AS $$
DECLARE
    term text:=req->>'Term';
    digits text:=regexp_replace(term,'[^0-9]','','g');
    model_digits text:=regexp_replace(term COLLATE pg_unicode_fast,'[^[:digit:]]','','g');
    form_alias text:=CASE WHEN term IN ('wireless','kablosuz','kablosuzkulakiçi') THEN 'wirelessinear'
        WHEN term='kulakiçi' THEN 'inear' WHEN term='kulakçevreleyen' THEN 'overear'
        WHEN term IN ('kulaküstü','kulaküzerineoturan') THEN 'onear' END;
    anchor text:=req#>>'{After,Id}';
    size integer:=(req->>'Limit')::integer;
    facets boolean:=(req->>'Facets')::boolean;
    price_order boolean:=(req->>'ByPrice')::boolean;
    stock_only boolean:=(req->>'InStock')::boolean;
    budget numeric:=(req->>'MaxTotal')::numeric;
    mass numeric:=(req->>'MaxWeight')::numeric;
    use_fields boolean:=mass IS NOT NULL OR req->'Drivers'<>'[]' OR req->'Enclosures'<>'[]';
    need_price boolean:=price_order OR stock_only OR budget IS NOT NULL;
    required integer:=CASE WHEN term='' THEN 1 ELSE 5 END;
    cutoff timestamptz:=statement_timestamp();
    page_ids text[]; page_brands text[]; page_forms text[];
    valid_until timestamptz; missing boolean; snapshot jsonb;
BEGIN
    IF size NOT BETWEEN 1 AND 50 OR size IS NULL OR term IS NULL OR length(term)>128 OR target IS NULL
        THEN RAISE EXCEPTION 'Invalid page' USING ERRCODE='P1004'; END IF;
    WITH candidates AS NOT MATERIALIZED (
        SELECT id, variant->>'Brand' AS brand, variant->>'Form' AS form, variant->>'Model' AS model,
            brand_key,model_key,form_key,id_key,brand_key||model_key AS name
        FROM projection.search_terms
        WHERE (req->'Brands'='[]' OR req->'Brands' ? lower((variant->>'Brand') COLLATE pg_unicode_fast))
          AND (req->'Forms'='[]' OR req->'Forms' ? lower((variant->>'Form') COLLATE pg_unicode_fast))
          AND (model_digits='' OR id_key=term OR (numbers=digits AND
              regexp_replace(model_key COLLATE pg_unicode_fast,'[^[:digit:]]','','g')=model_digits))
    ), exact AS MATERIALIZED (
        SELECT * FROM candidates WHERE term='' OR name LIKE '%'||term||'%' OR id_key=term
            OR form_key=term OR form_key=form_alias
    ), names AS MATERIALIZED (
        SELECT * FROM exact
        UNION ALL
        SELECT * FROM candidates WHERE length(term)>=5 AND NOT EXISTS(SELECT FROM exact)
            AND (brand_key OPERATOR(catalog_text.%) term OR model_key OPERATOR(catalog_text.%) term
                OR name OPERATOR(catalog_text.%) term)
            AND (projection.near_term(term,brand_key) OR projection.near_term(term,model_key) OR projection.near_term(term,name))
    ), matching_text AS MATERIALIZED (
        -- Match a document before joining permissions. One source can cover thousands of products.
        SELECT id,lang,field FROM projection.editorial
        WHERE term<>'' AND digits='' AND ((req->>'Text') COLLATE pg_unicode_fast) !~ '[[:digit:]]'
            AND (need_price OR use_fields OR NOT EXISTS (SELECT FROM names))
            AND lang=req->>'Lang' AND searchable
            AND terms @@ plainto_tsquery(projection.dictionary(req->>'Lang'),
                projection.words(req->>'Lang',req->>'Text'))
    ), documents AS MATERIALIZED (
        SELECT id,expires_at FROM matching_text JOIN projection.current_text USING(id,lang,field)
        WHERE (allowed & 229)=229
    ), found AS MATERIALIZED (
        SELECT *,false AS from_text FROM names
        UNION ALL
        SELECT *,true AS from_text FROM candidates WHERE id IN (SELECT id FROM documents)
            AND id NOT IN (SELECT id FROM names)
    ), traits AS MATERIALIZED (
        SELECT value#>>'{Variant,Id}' AS id,value->'Value' AS v
        FROM projection.verified_fields(ARRAY(SELECT id FROM found),37) value WHERE use_fields
    ), prices AS MATERIALIZED (
        SELECT * FROM projection.current_prices(target,required) WHERE need_price
    ), best AS (
        SELECT id,min(total) AS amount FROM prices WHERE seen<=cutoff AND stock>0 GROUP BY id
    ), filtered AS MATERIALIZED (
        SELECT f.from_text,f.id,f.brand,f.form,f.model COLLATE "C" AS model,
            CASE WHEN price_order THEN coalesce(b.amount,'Infinity'::numeric) ELSE 0 END AS amount,
            CASE WHEN term<>'' AND term IN (f.model_key,f.name) THEN
                CASE WHEN (right(f.model,1)='+') = (right(req->>'Text',1)='+') THEN 0 ELSE 1 END
                ELSE 2 END AS priority
        FROM found f LEFT JOIN best b ON f.id=b.id
        WHERE (NOT stock_only OR b.id IS NOT NULL) AND (budget IS NULL OR b.amount<=budget)
          AND (mass IS NULL OR f.id IN (SELECT id FROM traits WHERE v->>'Kind'='weight' AND (v->>'Number')::numeric<=mass))
          AND (req->'Drivers'='[]' OR f.id IN
            (SELECT id FROM traits WHERE v->>'Kind'='driver' AND req->'Drivers' ? (v->>'Label')))
          AND (req->'Enclosures'='[]' OR f.id IN
            (SELECT id FROM traits WHERE v->>'Kind'='enclosure' AND req->'Enclosures' ? (v->>'Label')))
    ), eligible AS MATERIALIZED (
        SELECT * FROM filtered WHERE NOT from_text OR NOT EXISTS (SELECT FROM filtered WHERE NOT from_text)
    ), prior AS (
        SELECT * FROM eligible WHERE id=anchor
    ), window_rows AS (
        SELECT e.* FROM eligible e LEFT JOIN prior p ON true
        WHERE NOT facets AND (anchor IS NULL OR (e.amount,e.priority,e.model,e.id COLLATE "C") >
            (p.amount,p.priority,p.model,p.id COLLATE "C"))
        ORDER BY e.amount,e.priority,e.model,e.id COLLATE "C" LIMIT size+1
    )
    SELECT ARRAY(SELECT id FROM window_rows ORDER BY amount,priority,model,id COLLATE "C"),
        ARRAY(SELECT DISTINCT brand COLLATE "C" FROM eligible WHERE facets ORDER BY 1),
        ARRAY(SELECT DISTINCT form COLLATE "C" FROM eligible WHERE facets ORDER BY 1),
        anchor IS NOT NULL AND NOT EXISTS(SELECT FROM prior),
        least(cutoff+interval '5 minutes',
            (SELECT min(expires_at) FROM documents),
            (SELECT min(least(expires,CASE WHEN seen>cutoff THEN seen ELSE seen+interval '30 minutes' END)) FROM prices),
            (SELECT min(least(expires_at,checked_at+interval '2 days')) FROM ingestion.authorized
                WHERE checked_at>cutoff-interval '2 days'),
            (SELECT min(expires_at) FROM rights.active_field WHERE use_fields))
    INTO page_ids,page_brands,page_forms,missing,valid_until;
    snapshot:=read_model.slice(page_ids[1:size],target,false);
    RETURN snapshot || jsonb_build_object('Window',jsonb_build_object('Ids',page_ids[1:size],
        'More',cardinality(page_ids)>size,'Until',valid_until,'Missing',missing,'Brands',page_brands,'Forms',page_forms));
END $$;

COMMIT;
