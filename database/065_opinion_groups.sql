BEGIN;
SET LOCAL ROLE catalog_migration;

-- A Reddit post is named by its community and code. A profile, or the community of one user, never matches.
ALTER TABLE projection.opinion DROP CONSTRAINT opinion_url_check,
    ADD CONSTRAINT opinion_url_check CHECK (url ~ '^https://((?!([a-z0-9-]+\.)*reddit\.com/)[a-z0-9.-]+/(reviews|posts|threads)/[1-9][0-9]{0,18}|www\.reddit\.com/r/(?![uU]_)[A-Za-z0-9_]{2,21}/comments/[a-z0-9]{4,10})$'),
    ADD COLUMN summary_en text CHECK (char_length(summary_en) BETWEEN 1 AND 256 AND summary_en=btrim(summary_en) AND summary_en !~ '[[:cntrl:]]' AND summary_en ~ '[A-Za-z]'),
    ADD COLUMN summary_tr text CHECK (char_length(summary_tr) BETWEEN 1 AND 256 AND summary_tr=btrim(summary_tr) AND summary_tr !~ '[[:cntrl:]]' AND summary_tr ~ '[A-Za-z]'),
    ADD CONSTRAINT opinion_summary CHECK ((summary_en IS NULL)=(summary_tr IS NULL)
        AND (summary_en IS NULL OR reviewed_at IS NOT NULL));

CREATE OR REPLACE VIEW projection.current_opinion AS
    SELECT o.key,o.id,o.hardware_version,o.source,o.field,o.field_version,o.digest,o.url,o.topic,o.setting,o.position,
        o.observed_at,o.contributor,o.original,o.reviewed_at,a.source_version,
        least(a.expires_at,o.observed_at+interval '8760 hours') AS expires_at,
        a.allowed,a.license,a.root_key,h.revision,o.summary_en,o.summary_tr
    FROM projection.opinion o JOIN rights.active_field a USING(source,field)
    JOIN projection.hardware h USING(id) JOIN projection.identity_record v ON (h.id,h.variant)=(v.id,v.variant)
    WHERE o.hardware_version=h.version AND o.field_version=a.version AND (a.allowed & 224)=224
        AND o.observed_at>statement_timestamp()-interval '8760 hours';

-- The approval attests to the exact words. Other words need a new submission and a new approval.
DROP FUNCTION rights.review_opinion(uuid,text,uuid,uuid);
CREATE FUNCTION rights.review_opinion(item uuid, hash text, person_group uuid, document_group uuid,
    english text DEFAULT NULL, turkish text DEFAULT NULL) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    PERFORM 1 FROM projection.checkpoint FOR UPDATE;
    IF person_group IS NULL OR document_group IS NULL THEN RETURN false; END IF;
    -- A document has one summary, however many topics it covers.
    IF EXISTS (SELECT FROM projection.opinion n JOIN projection.opinion o USING(id,hardware_version,source,field,digest)
        WHERE n.key=item AND o.key<>item AND o.reviewed_at IS NOT NULL
        AND (o.summary_en IS DISTINCT FROM english OR o.summary_tr IS DISTINCT FROM turkish)) THEN RETURN false; END IF;
    UPDATE projection.opinion SET contributor=person_group,original=document_group,reviewed_at=clock_timestamp(),
            summary_en=english,summary_tr=turkish
        WHERE key=item AND digest=hash AND reviewed_at IS NULL AND EXISTS(
            SELECT FROM projection.current_opinion WHERE key=item AND expires_at>clock_timestamp());
    IF NOT FOUND THEN RETURN false; END IF;
    UPDATE projection.checkpoint SET refresh_version=refresh_version+1;
    RETURN true;
END $$;
GRANT EXECUTE ON FUNCTION rights.review_opinion TO catalog_rights;

-- Private reports and public groups count a review in the same way.
CREATE FUNCTION projection.distinct_opinions(product text, required integer,
    OUT picked projection.current_opinion[], OUT truncated boolean)
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp SET timezone='UTC' AS $$
DECLARE
    item projection.current_opinion;
    seen text[]:='{}'; signatures text[]; scope text;
    examined integer:=0;
BEGIN
    picked:='{}';
    FOR item IN
        SELECT * FROM projection.current_opinion
        WHERE id=product AND reviewed_at IS NOT NULL AND (allowed & required)=required
        ORDER BY observed_at DESC,key LIMIT 121
    LOOP
        examined:=examined+1;
        EXIT WHEN examined>120;
        scope:=item.topic||'/'||item.setting||'/';
        signatures:=ARRAY[scope||'source/'||item.root_key,scope||'person/'||item.contributor,
            scope||'document/'||item.original,scope||'digest/'||item.digest];
        -- A rejected copy cannot suppress an independent, older observation.
        CONTINUE WHEN seen && signatures;
        seen:=seen||signatures;
        picked:=array_append(picked,item);
    END LOOP;
    truncated:=examined>120;
END $$;

CREATE OR REPLACE FUNCTION research.opinions(product text, route text) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp SET timezone='UTC' AS $$
DECLARE
    counted record;
    required integer:=CASE route WHEN 'local' THEN 485 WHEN 'openrouter' THEN 1509 END;
BEGIN
    IF required IS NULL THEN RETURN NULL; END IF;
    SELECT * INTO counted FROM projection.distinct_opinions(product,required);
    RETURN (WITH grouped AS (
        SELECT field,topic,setting,revision,min(observed_at) AS earliest,max(observed_at) AS latest,
            count(*) AS observations,
            count(*) FILTER(WHERE position='positive') AS positive,
            count(*) FILTER(WHERE position='negative') AS negative,
            count(*) FILTER(WHERE position='mixed') AS mixed,
            jsonb_agg(jsonb_build_object('source',source,'url',url,'digest',digest,'position',position,
                'observedAt',observed_at,'expiresAt',expires_at,'grantVersion',source_version,
                'fieldVersion',field_version,'license',license) ORDER BY observed_at DESC,key) AS references
        FROM unnest(counted.picked)
        GROUP BY field,topic,setting,revision
    )
    SELECT jsonb_build_object('truncated',counted.truncated,
        'groups',coalesce(jsonb_agg(to_jsonb(g) ORDER BY field,topic,setting),'[]')) FROM grouped g);
END $$;

-- Publish counts per topic. A document does not carry its position. A group of one, or a unanimous group, still reveals it.
ALTER FUNCTION read_model.detail(text[],jsonb) RENAME TO text_detail;
REVOKE EXECUTE ON FUNCTION read_model.text_detail FROM catalog_reader;
CREATE FUNCTION read_model.detail(ids text[], target jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET timezone TO 'UTC' AS $$
    SELECT read_model.text_detail(ids,target) || jsonb_build_object('Opinions',coalesce((
        SELECT jsonb_agg(jsonb_build_object('VariantId',code,'Revision',revision,'Category',field,'Topic',topic,
            'Setting',setting,'Positive',positive,'Mixed',mixed,'Negative',negative,'References',documents)
            ORDER BY code,field,topic,setting)
        FROM (SELECT DISTINCT unnest(ids) AS code) selected CROSS JOIN LATERAL (
            SELECT field,topic,setting,revision,
                count(*) FILTER(WHERE position='positive') AS positive,
                count(*) FILTER(WHERE position='mixed') AS mixed,
                count(*) FILTER(WHERE position='negative') AS negative,
                jsonb_agg(jsonb_build_object('Source',source,'Url',url,'License',license,'ObservedAt',observed_at,
                    'ExpiresAt',expires_at,'SummaryEn',summary_en,'SummaryTr',summary_tr)
                    ORDER BY observed_at DESC,key) AS documents
            FROM unnest((SELECT picked FROM projection.distinct_opinions(code,225)))
            GROUP BY field,topic,setting,revision
        ) counted
    ),'[]')) WHERE cardinality(ids) BETWEEN 1 AND 5
$$;
GRANT EXECUTE ON FUNCTION read_model.detail TO catalog_reader;
COMMIT;
