BEGIN;
SET LOCAL ROLE catalog_migration;

-- The day a document was written, in UTC. The time of the last look says nothing about its age. A record without this day
-- stays valid, and the page then names the last look alone.
ALTER TABLE projection.opinion ADD COLUMN posted date,
    ADD CONSTRAINT opinion_posted CHECK (posted<=(observed_at AT TIME ZONE 'UTC')::date);

CREATE OR REPLACE VIEW projection.current_opinion AS
    SELECT o.key,o.id,o.hardware_version,o.source,o.field,o.field_version,o.digest,o.url,o.topic,o.setting,o.position,
        o.observed_at,o.contributor,o.original,o.reviewed_at,a.source_version,
        least(a.expires_at,o.observed_at+interval '8760 hours') AS expires_at,
        a.allowed,a.license,a.root_key,h.revision,o.summary_en,o.summary_tr,o.posted
    FROM projection.opinion o JOIN rights.active_field a USING(source,field)
    JOIN projection.hardware h USING(id) JOIN projection.identity_record v ON (h.id,h.variant)=(v.id,v.variant)
    WHERE o.hardware_version=h.version AND o.field_version=a.version AND (a.allowed & 224)=224
        AND o.observed_at>statement_timestamp()-interval '8760 hours';
CREATE OR REPLACE VIEW rights.pending_opinion WITH (security_barrier=true) AS
    SELECT key,id,hardware_version,source,field,digest,url,topic,setting,position,observed_at,posted
    FROM projection.current_opinion WHERE reviewed_at IS NULL;

DROP FUNCTION projection.submit_opinion(jsonb,bigint,text,text,bigint,bigint,text,text,text,text,text,timestamptz);
CREATE FUNCTION projection.submit_opinion(product jsonb, revision_id bigint, origin text, category text,
    parent bigint, grant_revision bigint, hash text, link text, subject text, context text, stance text, seen timestamptz,
    written date)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE item uuid;
BEGIN
    PERFORM 1 FROM projection.checkpoint FOR SHARE;
    INSERT INTO projection.opinion(id,hardware_version,source,field,field_version,digest,url,topic,setting,position,observed_at,posted)
        SELECT h.id,h.version,a.source,a.field,a.version,hash,link,subject,context,stance,seen,written
        FROM projection.hardware h JOIN projection.identity_record v USING(id,variant)
        CROSS JOIN rights.active_field a
        WHERE h.id=product->>'Id' AND h.variant=product AND h.version=revision_id
            AND a.source=origin AND a.field=category AND a.version=grant_revision AND a.source_version=parent
            AND split_part(link,'/',3)=a.host AND a.expires_at>clock_timestamp() AND (a.allowed & 224)=224
            AND seen>clock_timestamp()-interval '8760 hours' AND seen<=clock_timestamp()
        ON CONFLICT DO NOTHING RETURNING key INTO item;
    RETURN item;
EXCEPTION WHEN data_exception OR integrity_constraint_violation THEN RETURN NULL;
END $$;
GRANT EXECUTE ON FUNCTION projection.submit_opinion TO catalog_projection;

CREATE OR REPLACE FUNCTION read_model.opinion_detail(ids text[], target jsonb) RETURNS jsonb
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
                    'ExpiresAt',expires_at,'SummaryEn',summary_en,'SummaryTr',summary_tr,'Posted',posted)
                    ORDER BY observed_at DESC,key) AS documents
            FROM unnest((SELECT picked FROM projection.distinct_opinions(code,225)))
            GROUP BY field,topic,setting,revision
        ) counted
    ),'[]')) WHERE cardinality(ids) BETWEEN 1 AND 5
$$;
COMMIT;
