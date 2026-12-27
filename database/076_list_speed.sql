BEGIN;
SET LOCAL ROLE catalog_migration;

-- The same rule as before, in a form that a query takes in. It no longer runs once for each value of a list.
CREATE OR REPLACE FUNCTION rights.has_text(value text) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT
RETURN btrim(value,U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')<>'';

-- The view of 062. The identity of a model is asked with its key. As a plain join, it was made anew from all models for each value.
CREATE OR REPLACE VIEW projection.current_field AS
SELECT e.*,h.variant,a.root_key,a.host,a.license,a.source_version,a.allowed,a.expires_at,r.accepted
FROM projection.evidence_head p
JOIN projection.evidence e USING(id,field,source,sequence)
JOIN rights.active_field a USING(source,field)
JOIN projection.hardware h USING(id)
CROSS JOIN LATERAL (SELECT FROM projection.identity_record v WHERE v.id=h.id AND v.variant=h.variant OFFSET 0) v
LEFT JOIN projection.review r ON (r.id,r.field,r.source,r.sequence)=(e.id,e.field,e.source,e.sequence)
WHERE e.hardware_version=h.version AND e.field_version=a.version AND (a.allowed & 192)=192
    AND e.observed_at>=timestamptz '0001-01-01 00:00:00+00'
    AND e.observed_at<timestamptz '10000-01-01 00:00:00+00';

-- The rule of 073. The documents of one value stand together, so each is compared with the few others about that value and
-- not with those of the whole list. A caller that needs some kinds alone names them.
DROP FUNCTION projection.verified_fields(text[],integer);
CREATE FUNCTION projection.verified_fields(ids text[], required integer, kinds text[] DEFAULT NULL) RETURNS SETOF jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
    WITH stated AS (
        SELECT array_agg(f) AS documents
        FROM (SELECT DISTINCT unnest(ids) AS id) wanted JOIN projection.current_field f USING(id)
        WHERE accepted IS DISTINCT FROM false AND (kinds IS NULL OR field=ANY(kinds)) GROUP BY id,field
    ), eligible AS (
        SELECT a.* FROM stated s CROSS JOIN LATERAL unnest(s.documents) a WHERE (a.allowed & required)=required
            AND NOT EXISTS(SELECT FROM unnest(s.documents) b WHERE b.body<>a.body
                AND (a.body->'Curve'='null' OR
                    (a.body->'Curve')-ARRAY['Points','Uncertainty']=(b.body->'Curve')-ARRAY['Points','Uncertainty']))
            AND (a.accepted IS TRUE OR a.body->'Curve'='null' AND EXISTS(
                SELECT FROM unnest(s.documents) b WHERE (b.allowed & required)=required
                    AND b.root_key<>a.root_key AND b.host<>a.host AND b.digest<>a.digest))
    )
    SELECT jsonb_build_object('Variant',variant,'Value',body,
        'Proofs',jsonb_agg(jsonb_build_object('Source',source,'Url',url,'SourceVersion',source_version,
            'FieldVersion',field_version,'License',license,'Digest',digest,'ObservedAt',observed_at,
            'ExpiresAt',expires_at) ORDER BY source))
    FROM eligible GROUP BY id,field,variant,body ORDER BY id,field,min(source)
$$;

-- The search extension names the threshold below. A session that has not used the extension yet does not know the name.
SELECT catalog_text.similarity('','');

-- The page of 074. Its plan is made once for a connection. Planning took far longer than the query itself.
CREATE OR REPLACE FUNCTION read_model.catalog_page(req jsonb,target jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
SET plan_cache_mode=force_generic_plan SET pg_trgm.similarity_threshold=0.1 AS $$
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
    kinds text[]:=array_remove(ARRAY[CASE WHEN mass IS NOT NULL THEN 'weight' END,
        CASE WHEN req->'Drivers'<>'[]' THEN 'driver' END,CASE WHEN req->'Enclosures'<>'[]' THEN 'enclosure' END],NULL);
    use_fields boolean:=kinds<>'{}';
    need_price boolean:=price_order OR stock_only OR budget IS NOT NULL;
    required integer:=CASE WHEN term='' THEN 1 ELSE 5 END;
    cutoff timestamptz:=statement_timestamp();
    page_ids text[]; page_brands text[]; page_forms text[]; matches integer;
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
        FROM projection.verified_fields(ARRAY(SELECT id FROM found),37,kinds) value WHERE use_fields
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
        (SELECT count(*) FROM eligible),
        anchor IS NOT NULL AND NOT EXISTS(SELECT FROM prior),
        least(cutoff+interval '5 minutes',
            (SELECT min(expires_at) FROM documents),
            (SELECT min(least(expires,CASE WHEN seen>cutoff THEN seen ELSE seen+interval '30 minutes' END)) FROM prices),
            (SELECT min(least(expires_at,checked_at+interval '2 days')) FROM ingestion.authorized
                WHERE checked_at>cutoff-interval '2 days'),
            (SELECT min(expires_at) FROM rights.active_field WHERE use_fields))
    INTO page_ids,page_brands,page_forms,matches,missing,valid_until;
    snapshot:=read_model.slice(page_ids[1:size],target,false);
    RETURN snapshot || jsonb_build_object('Window',jsonb_build_object('Ids',page_ids[1:size],
        'More',cardinality(page_ids)>size,'Until',valid_until,'Missing',missing,'Brands',page_brands,'Forms',page_forms,'Total',matches));
END $$;

CREATE OR REPLACE FUNCTION read_model.connection_page(req jsonb, target jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET timezone TO 'UTC' AS $$
DECLARE
    page jsonb:=read_model.catalog_page(req,target);
    ids text[]:=ARRAY(SELECT jsonb_array_elements_text(page#>'{Window,Ids}'));
    kinds text[]:=ARRAY['driver','enclosure','weight','device-plug','headphone-plug','wireless'];
BEGIN
    IF NOT EXISTS (SELECT FROM projection.evidence_head WHERE id=ANY(ids) AND field=ANY(kinds))
        THEN RETURN page; END IF;
    RETURN page || jsonb_build_object('Fields',coalesce((
        SELECT jsonb_agg(f ORDER BY f#>>'{Variant,Id}',f#>>'{Value,Kind}')
        FROM projection.verified_fields(ids,37,kinds) f
    ),'[]'::jsonb));
END $$;

COMMIT;
