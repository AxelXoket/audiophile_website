BEGIN;
SET LOCAL ROLE catalog_migration;

-- Every video needs an explicit playback decision for one hardware version and market.
CREATE TABLE projection.review_video (
    id text NOT NULL REFERENCES projection.hardware ON DELETE CASCADE,
    market text NOT NULL CHECK (market ~ '^[A-Z]{2}$'),
    hardware bigint NOT NULL,
    source text NOT NULL REFERENCES rights.source ON DELETE CASCADE,
    grant_version bigint NOT NULL,
    video text NOT NULL CHECK (video ~ '^[a-zA-Z0-9_-]{11}$'),
    channel text NOT NULL CHECK (length(btrim(channel)) BETWEEN 1 AND 100 AND channel !~ '[[:cntrl:]<>]'),
    lang text NOT NULL CHECK (lang ~ '^[a-z]{2}$'),
    published_at timestamptz NOT NULL,
    checked_at timestamptz NOT NULL,
    valid_until timestamptz NOT NULL,
    method text NOT NULL CHECK (method IN ('listening','measurement','comparison')),
    disclosure text NOT NULL CHECK (disclosure IN ('independent','sample','affiliate','sponsored','unknown')),
    CHECK (published_at BETWEEN timestamptz '2005-01-01Z' AND checked_at AND
        checked_at<valid_until AND valid_until<=checked_at+interval '7 days'),
    withdrawn_at timestamptz,
    PRIMARY KEY (id,market)
);

CREATE FUNCTION rights.review_video(product jsonb, part text, hardware_version bigint, region text,
    origin text, grant_id bigint, clip text, publisher text, language_code text, published timestamptz,
    checked timestamptz, deadline timestamptz, review_method text, relationship text,
    is_public boolean, embeddable boolean, region_allowed boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE code text:=product->>'Id';
BEGIN
    UPDATE projection.checkpoint SET rights=rights+1;
    IF NOT EXISTS (SELECT FROM projection.hardware h JOIN projection.identity_record i USING(id,variant)
        WHERE h.id=code AND h.variant=product AND h.version=hardware_version AND
            h.part_key IS NOT DISTINCT FROM sha256(convert_to(part,'UTF8'))) THEN
        RAISE EXCEPTION 'Wrong hardware' USING ERRCODE='P1004';
    END IF;
    IF is_public IS NOT TRUE OR embeddable IS NOT TRUE OR region_allowed IS NOT TRUE THEN
        UPDATE projection.review_video SET withdrawn_at=clock_timestamp()
            WHERE id=code AND market=region AND video=clip AND hardware=hardware_version
              AND checked_at<=checked;
        RETURN;
    END IF;
    IF checked>clock_timestamp() OR deadline<=clock_timestamp() OR NOT EXISTS (
        SELECT FROM rights.source WHERE source=origin AND version=grant_id AND
        (allowed & 609)=609 AND expires_at>clock_timestamp() AND isfinite(expires_at)) THEN
        RAISE EXCEPTION 'Missing video approval' USING ERRCODE='P1005';
    END IF;
    INSERT INTO projection.review_video AS previous
        VALUES(code,region,hardware_version,origin,grant_id,clip,publisher,language_code,published,
               checked,deadline,review_method,relationship)
    ON CONFLICT (id,market) DO UPDATE SET
        (hardware,source,grant_version,video,channel,lang,published_at,checked_at,valid_until,method,disclosure)=
        (excluded.hardware,excluded.source,excluded.grant_version,excluded.video,excluded.channel,
         excluded.lang,excluded.published_at,excluded.checked_at,excluded.valid_until,excluded.method,excluded.disclosure), withdrawn_at=NULL
        WHERE greatest(previous.checked_at,previous.withdrawn_at)<excluded.checked_at OR previous.hardware<>excluded.hardware;
    IF NOT FOUND THEN RAISE EXCEPTION 'Stale playback check' USING ERRCODE='P1001'; END IF;
END $$;
REVOKE EXECUTE ON FUNCTION rights.review_video FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rights.review_video TO catalog_rights;

-- Read all fields at one statement timestamp, without sharing results across grants or destinations.
CREATE OR REPLACE FUNCTION read_model.slice(ids text[], target jsonb, want_history boolean)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
WITH active AS NOT MATERIALIZED (
    SELECT * FROM rights.source WHERE (allowed & 1)=1 AND expires_at>statement_timestamp()
), approved AS MATERIALIZED (
    SELECT * FROM projection.verified WHERE ids IS NULL OR id=ANY(ids)
), variants AS (
    SELECT id,body AS variant FROM projection.variant WHERE ids IS NULL OR id=ANY(ids)
    UNION ALL SELECT id,variant FROM approved
), offers AS MATERIALIZED (
    SELECT l.source,l.variant_id AS id,l.observed_at,l.body
    FROM projection.listing l JOIN active a USING(source)
    WHERE l.grant_version=a.version AND l.history=want_history AND l.destination=target
      AND (NOT want_history OR (a.allowed & 2)=2) AND (ids IS NULL OR l.variant_id=ANY(ids))
    UNION ALL
    SELECT c.source,c.id,NULL::timestamptz,
        jsonb_build_object('Source',c.source,'GrantVersion',c.grant_version,'Quote',c.quote)
    FROM projection.live_claim c JOIN approved USING(id)
    WHERE NOT want_history AND c.quote->'Destination'=target
    UNION ALL
    SELECT h.source,h.id,h.observed_at,
        jsonb_build_object('Source',h.source,'GrantVersion',c.grant_version,'Quote',h.quote)
    FROM projection.price_sample h JOIN approved USING(id,variant,mpn)
    JOIN ingestion.authorized c USING(source)
    WHERE want_history AND h.id=ANY(ids) AND h.quote->'Destination'=target AND (c.allowed & 2)=2
      AND EXISTS (SELECT FROM projection.live_claim l WHERE l.source=h.source AND l.id=h.id)
)
SELECT jsonb_build_object(
    'PublicationVersion',s.publication+s.refresh_version,'RightsVersion',s.rights,
    'ReviewVideos',coalesce((SELECT jsonb_agg(jsonb_build_object(
        'VariantId',v.id,'Revision',h.revision,'Market',v.market,'VideoId',v.video,'Channel',v.channel,
        'Lang',v.lang,'PublishedAt',v.published_at,'CheckedAt',v.checked_at,
        'ExpiresAt',least(v.valid_until,a.expires_at),'Method',v.method,'Disclosure',v.disclosure))
        FROM projection.review_video v JOIN active a USING(source)
        JOIN projection.hardware h ON h.id=v.id AND h.version=v.hardware
        JOIN projection.identity_record i ON i.id=h.id AND i.variant=h.variant
        WHERE NOT want_history AND cardinality(ids)=1 AND v.id=ids[1] AND v.market=target->>'Market'
          AND a.version=v.grant_version AND (a.allowed & 609)=609 AND v.withdrawn_at IS NULL
          AND v.checked_at<=statement_timestamp() AND v.valid_until>statement_timestamp()),'[]'),
    'Variants',coalesce((SELECT jsonb_agg(variant ORDER BY id) FROM variants),'[]'),
    -- Publish source labels and matching sales pages. A feed endpoint is never a public citation.
    'IdentitySources',coalesce((SELECT jsonb_agg(jsonb_build_object(
        'VariantId',c.id,'Source',c.source,'Manufacturer',c.manufacturer,
        'Url',coalesce(c.product_url,CASE WHEN c.quote->'Destination'=target THEN c.quote->>'Url' END),
        'CheckedAt',a.checked_at,'ExpiresAt',least(a.expires_at,a.checked_at+interval '2 days'))
        ORDER BY c.id,c.manufacturer DESC,c.source)
        FROM (
            SELECT DISTINCT ON (p.id,p.source) p.id,p.source,p.quote,p.product_url,f.manufacturer
            FROM projection.claim p JOIN approved USING(id,variant,mpn) JOIN ingestion.authorized f USING(source)
            WHERE NOT want_history AND target IS NOT NULL AND (f.allowed & 5)=5
                AND f.checked_at>statement_timestamp()-interval '2 days'
            ORDER BY p.id,p.source,p.state_key
        ) c JOIN ingestion.authorized a USING(source)),'[]'),
    'Grants',coalesce((SELECT jsonb_object_agg(source,jsonb_build_object(
        'Version',version,'Allowed',allowed,'ExpiresAt',expires_at)) FROM active
        WHERE source IN (SELECT source FROM offers)),'{}'),
    'Listings',CASE WHEN want_history OR target IS NULL THEN '[]'::jsonb
        ELSE coalesce((SELECT jsonb_agg(body ORDER BY source,id,body#>>'{Quote,Condition}') FROM offers),'[]') END,
    'History',CASE WHEN want_history THEN coalesce(
        (SELECT jsonb_agg(body ORDER BY observed_at,source,body#>>'{Quote,Condition}') FROM offers),'[]') ELSE '[]'::jsonb END
) FROM projection.checkpoint s WHERE s.fingerprint IS NOT NULL OR s.refresh_version>0
$$;

COMMIT;
