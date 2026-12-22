BEGIN;
SET LOCAL ROLE catalog_migration;

-- Publication accepts the typed projection, never arbitrary supplier attributes.
CREATE OR REPLACE FUNCTION projection.valid_item(item jsonb, endpoint text)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
DECLARE v jsonb := item->'Variant'; q jsonb := item->'Quote'; code text := v->>'Id';
BEGIN
    IF jsonb_typeof(item) IS DISTINCT FROM 'object' OR item - ARRAY['Variant','Mpn','Quote','ProductUrl'] <> '{}'
       OR (item ? 'ProductUrl' AND (jsonb_typeof(item->'ProductUrl') <> 'string'
           OR NOT starts_with(item->>'ProductUrl','https://' || split_part(endpoint,'/',3) || '/')
           OR item->>'ProductUrl'=endpoint OR length(item->>'ProductUrl')>1024
           OR item->>'ProductUrl' ~ '[?#[:cntrl:]]'))
       OR NOT (item ?& ARRAY['Variant','Mpn','Quote']) OR jsonb_typeof(v) <> 'object'
       OR v - ARRAY['Id','Brand','Model','Form'] <> '{}'
       OR EXISTS (SELECT FROM jsonb_each(v) WHERE jsonb_typeof(value) <> 'string'
                    OR length(btrim(value #>> '{}')) NOT BETWEEN 1 AND 128)
       OR jsonb_typeof(item->'Mpn') <> 'string' OR length(item->>'Mpn') > 80
       OR item->>'Mpn' !~ '^[A-Za-z0-9][A-Za-z0-9._/-]*[+]?( [A-Z]{2,3})?$'
       OR code !~ '^gtin-[0-9]{14}$' OR code = 'gtin-00000000000000'
       OR (SELECT sum(substr(code,i+5,1)::int * CASE WHEN i%2=1 THEN 3 ELSE 1 END)
           FROM generate_series(1,14) i) % 10 <> 0
    THEN RETURN false; END IF;
    IF q = 'null' THEN RETURN true; END IF;
    RETURN jsonb_typeof(q) = 'object'
       AND q ?& ARRAY['Price','Shipping','Tax','Stock','DeliveryConfirmed','ObservedAt','Url']
       AND q - ARRAY['VariantId','Condition','Destination','Price','Shipping','Tax','Stock','DeliveryConfirmed','ObservedAt','Url'] = '{}'
       AND (NOT (q ? 'Condition') OR (jsonb_typeof(q->'Condition')='string' AND
            q->>'Condition' IN ('new','used','refurbished','damaged')))
       AND jsonb_typeof(q->'Price') = 'number'
       AND NOT EXISTS (SELECT FROM jsonb_each(q) WHERE key IN ('Price','Shipping','Tax')
           AND value <> 'null' AND (jsonb_typeof(value) <> 'number'
                OR (value #>> '{}')::numeric NOT BETWEEN 0 AND 1000000000
                OR scale((value #>> '{}')::numeric) > 4))
       AND (q->'Stock' = 'null' OR (jsonb_typeof(q->'Stock') = 'number' AND (q->>'Stock')::int >= 0))
       AND jsonb_typeof(q->'DeliveryConfirmed') = 'boolean'
       AND (q->>'ObservedAt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]([.][0-9]{1,7})?(Z|[+]00:00)$'
       AND (q->>'ObservedAt')::timestamptz >= '2000-01-01T00:00:00Z'
       AND starts_with(q->>'Url', 'https://' || split_part(endpoint,'/',3) || '/')
       AND length(q->>'Url') <= 1024 AND q->>'Url' !~ '[?#[:cntrl:]]';
END $$;

-- Preserve loose matching. Rank the literal model suffix before punctuation-insensitive matches.
CREATE OR REPLACE FUNCTION read_model.browse(req jsonb,target jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
SET plan_cache_mode=force_custom_plan SET pg_trgm.similarity_threshold=0.1 AS $$
DECLARE
    term text:=req->>'Term';
    digits text:=regexp_replace(term,'[^0-9]','','g');
    model_digits text:=regexp_replace(term COLLATE pg_unicode_fast,'[^[:digit:]]','','g');
    form_alias text:=CASE WHEN term IN ('wireless','kablosuz','kablosuzkulakiçi') THEN 'wirelessinear'
        WHEN term='kulakiçi' THEN 'inear' WHEN term='kulakçevreleyen' THEN 'overear' END;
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
