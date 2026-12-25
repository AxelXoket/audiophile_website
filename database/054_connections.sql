BEGIN;
SET LOCAL ROLE catalog_migration;

CREATE OR REPLACE FUNCTION projection.valid_value(item jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE
    kind text:=item->>'Kind';
    choices text[]:=CASE kind
        WHEN 'device-plug' THEN ARRAY['2.5mm','3.5mm','4.4mm','6.35mm','lightning','usb-a','usb-c','walkman-5pole','xlr-4']
        WHEN 'headphone-plug' THEN ARRAY['2.5mm','2.5mm-lock','2pin-0.78mm','2pin-0.78mm-recessed','3.5mm','3.5mm-trrs','a2dc','ath-im-2pin','dual-2.5mm','dual-2.5mm-lock','dual-3.5mm','dual-3.5mm-lock','dual-3.5mm-trs','dual-3.5mm-ts','dual-a2dc','dual-mini-xlr-4','dual-sennheiser-2pin','fixed','lemo','mini-xlr','mini-xlr-3','mmcx','odu','sennheiser-ie-pro','sennheiser-ie40-pro','sony-ex-screw','usb-c']
        WHEN 'wireless' THEN ARRAY['bluetooth','infrared','radio']
    END;
    tokens text[];
BEGIN
    IF choices IS NULL THEN RETURN projection.valid_measurement(item); END IF;
    IF jsonb_typeof(item->'Label') IS DISTINCT FROM 'string'
        OR length(item->>'Label') NOT BETWEEN 1 AND 96 THEN RETURN false; END IF;
    tokens:=string_to_array(item->>'Label','+');
    RETURN item=jsonb_build_object('Revision',item->>'Revision','Kind',kind,'Unit','category',
        'Label',item->>'Label','Number',NULL,'Curve',NULL)
        AND item->>'Revision' ~ '^[a-zA-Z0-9_.-]{1,96}$'
        AND cardinality(tokens) BETWEEN 1 AND 6 AND tokens <@ choices
        AND tokens=ARRAY(SELECT DISTINCT code COLLATE "C" FROM unnest(tokens) code ORDER BY 1);
END $$;

-- Match the public client's safe integers and String.trim character set.
-- Invalid legacy grants must disappear from reads without blocking withdrawal.
CREATE FUNCTION rights.displayable_connection(topic text, parent bigint, version_no bigint, terms text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
    SELECT topic NOT IN ('device-plug','headphone-plug','wireless')
        OR (parent BETWEEN 1 AND 9007199254740991 AND version_no BETWEEN 1 AND 9007199254740991
            AND btrim(terms,U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')<>'')
$$;

ALTER TABLE rights.field_grant ADD CONSTRAINT connection_grant_metadata
    CHECK (allowed=0 OR rights.displayable_connection(field,source_version,version,license)) NOT VALID;

CREATE OR REPLACE VIEW rights.active_field AS
SELECT f.source,f.field,f.source_version,f.version,f.root_key,f.host,f.license,
    f.allowed & s.allowed AS allowed,least(f.expires_at,s.expires_at) AS expires_at
FROM rights.field_grant f JOIN rights.source s USING(source)
WHERE f.source_version=s.version AND least(f.expires_at,s.expires_at)>statement_timestamp()
    AND rights.displayable_connection(f.field,f.source_version,f.version,f.license);

-- Let the trusted pair verifier cover missing connections without an assistant request.
-- Suggestions, directory discovery and write access to the inbox remain unchanged.
ALTER TABLE projection.catalog_check DROP CONSTRAINT catalog_check_topic_check,
    ADD CONSTRAINT catalog_check_topic_check CHECK (topic IN (
        'weight','driver','enclosure','impedance','sensitivity','firmware','price','revision','safety','issue',
        'device-plug','headphone-plug','wireless'));

ALTER FUNCTION projection.verify_check(jsonb,jsonb) RENAME TO verify_existing_check;
REVOKE EXECUTE ON FUNCTION projection.verify_existing_check(jsonb,jsonb) FROM PUBLIC,catalog_checks;
CREATE FUNCTION projection.verify_check(primary_doc jsonb, secondary_doc jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE subject text:=primary_doc#>>'{Value,Kind}'; result text;
BEGIN
    IF subject IN ('device-plug','headphone-plug','wireless') THEN
        PERFORM 1 FROM projection.checkpoint FOR UPDATE;
        INSERT INTO projection.catalog_check(id,hardware_version,topic,decision)
            SELECT h.id,h.version,subject,'open'
            FROM projection.hardware h JOIN projection.identity_record v USING(id,variant)
            WHERE h.id=primary_doc#>>'{Variant,Id}' AND h.variant=primary_doc->'Variant'
                AND h.version=(primary_doc->>'HardwareVersion')::bigint AND h.revision=primary_doc#>>'{Value,Revision}'
            ON CONFLICT DO NOTHING;
        result:=projection.verify_existing_check(primary_doc,secondary_doc);
        -- Never persist even an inbox row or a decision for a failed pair.
        IF result IN ('invalid','unknown') THEN
            RAISE EXCEPTION 'Invalid connection pair' USING ERRCODE='P1054';
        END IF;
        RETURN result;
    END IF;
    RETURN projection.verify_existing_check(primary_doc,secondary_doc);
EXCEPTION WHEN SQLSTATE 'P1054' OR data_exception OR integrity_constraint_violation THEN RETURN 'invalid';
END $$;
REVOKE EXECUTE ON FUNCTION projection.verify_check(jsonb,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION projection.verify_check(jsonb,jsonb) TO catalog_checks;

-- A new grant never revives an old pair. Only the rights role can authorize
-- a fresh attempt against the exact withdrawal receipt on the same hardware.
ALTER TABLE projection.catalog_check ADD COLUMN attempt bigint NOT NULL DEFAULT 1;
ALTER TABLE projection.check_history ADD COLUMN attempt bigint NOT NULL DEFAULT 1,
    DROP CONSTRAINT check_history_pkey,
    ADD PRIMARY KEY(id,hardware_version,topic,decision,attempt);

CREATE OR REPLACE FUNCTION projection.check_changed() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    INSERT INTO projection.check_history(id,hardware_version,topic,decision,attempt)
        VALUES(NEW.id,NEW.hardware_version,NEW.topic,NEW.decision,NEW.attempt);
    RETURN NEW;
END $$;

CREATE FUNCTION rights.reopen_connection(product text, hardware_id bigint, subject text, withdrawal bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    IF subject NOT IN ('device-plug','headphone-plug','wireless') THEN RETURN false; END IF;
    PERFORM 1 FROM projection.checkpoint FOR UPDATE;
    IF NOT EXISTS (
        SELECT FROM projection.catalog_check c
        JOIN projection.hardware h ON (h.id,h.version)=(c.id,c.hardware_version)
        JOIN projection.identity_record i ON (i.id,i.variant)=(h.id,h.variant)
        WHERE (c.id,c.hardware_version,c.topic)=(product,hardware_id,subject)
            AND c.decision='withdrawn' AND withdrawal=(
                SELECT number FROM projection.claim_decision
                WHERE id=product AND topic=subject AND hardware=hardware_id AND kind='check'
                ORDER BY number DESC LIMIT 1)
    ) THEN RETURN false; END IF;

    -- Detach only the retired pair. Preserve source cursors, the journal and unrelated heads.
    DELETE FROM projection.evidence_head e USING projection.check_proof p
        WHERE (p.id,p.hardware_version,p.field)=(product,hardware_id,subject)
          AND (e.id,e.field,e.source,e.sequence)=(p.id,p.field,p.source,p.sequence);
    DELETE FROM projection.check_proof WHERE (id,hardware_version,field)=(product,hardware_id,subject);
    UPDATE projection.catalog_check SET decision='open',attempt=attempt+1,
        opened=(statement_timestamp() AT TIME ZONE 'UTC')::date
        WHERE (id,hardware_version,topic)=(product,hardware_id,subject);
    UPDATE projection.checkpoint SET rights=rights+1;
    RETURN true;
END $$;
REVOKE EXECUTE ON FUNCTION rights.reopen_connection FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rights.reopen_connection TO catalog_rights;

-- Limit claim attribution to the latest decision, even when two attempts share a hardware version.
CREATE OR REPLACE FUNCTION rights.product_claims(product text, target jsonb DEFAULT NULL)
RETURNS TABLE(variant_id text, topic text, value jsonb, unit text, evidence jsonb, risk text,
    observed_at timestamptz,valid_until timestamptz,publication bigint,policy bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
WITH feed AS MATERIALIZED (
    SELECT DISTINCT ON (c.source) c.source,c.variant,a.checked_at,a.grant_version,a.allowed,
        least(a.expires_at,a.checked_at+interval '2 days') AS expiry,
        jsonb_build_object('Source',c.source,'SourceVersion',c.grant_version,'Root',c.root_key,
            'Host',c.origin,'Allowed',c.allowed,'Event',r.event_id,'Revision',a.published,
            'Publication',r.publication,'Policy',r.policy,'CheckedAt',a.checked_at,
            'ExpiresAt',least(a.expires_at,a.checked_at+interval '2 days')) AS proof
    FROM projection.live_claim c JOIN projection.verified v USING(id,variant,mpn)
    JOIN ingestion.authorized a USING(source,grant_version)
    LEFT JOIN projection.feed_receipt r ON (r.source,r.grant_version,r.revision)=(a.source,a.grant_version,a.published)
    WHERE c.id=product ORDER BY c.source
), checked AS MATERIALIZED (
    -- One remaining proof cannot carry the decision for an obsolete pair.
    SELECT p.id,p.field,p.hardware_version,e.body,d.publication
    FROM projection.check_proof p
    JOIN projection.current_field e USING(id,field,source,sequence,hardware_version)
    JOIN projection.catalog_check k ON (k.id,k.topic,k.hardware_version)=(p.id,p.field,p.hardware_version)
    JOIN LATERAL (
        SELECT d.publication,d.state FROM projection.claim_decision d
        WHERE (d.id,d.topic,d.hardware)=(p.id,p.field,p.hardware_version) AND d.kind='check'
        ORDER BY d.number DESC LIMIT 1
    ) d ON d.state='published'
    WHERE p.id=product AND k.decision='published'
        AND e.accepted IS DISTINCT FROM false AND (e.allowed & 225)=225
    GROUP BY p.id,p.field,p.hardware_version,e.body,d.publication HAVING count(*)=2
), entries AS (
    SELECT 'identity' AS topic,f.variant AS value,NULL::text AS unit,
        jsonb_agg(f.proof ORDER BY f.source) AS evidence,'high' AS risk,
        min(f.checked_at) AS observed_at,min(f.expiry) AS valid_until
    FROM feed f GROUP BY f.variant
    UNION ALL
    SELECT 'identity',v.body,NULL,'[]'::jsonb,'curated',NULL,NULL
    FROM projection.variant v WHERE v.id=product
    UNION ALL
    SELECT 'offer',jsonb_build_object('Price',p.quote->'Price','Condition',p.quote->'Condition','Destination',target,'Stock',p.stock,'Total',p.total),
        target->>'Currency',jsonb_build_array(coalesce(f.proof,jsonb_build_object('Source',s.source,
            'SourceVersion',s.version,'Allowed',s.allowed,'ExpiresAt',s.expires_at))),
        'low',p.seen,least(p.expires,p.seen+interval '30 minutes',f.expiry)
    FROM projection.priced_quotes(target,1,ARRAY[product]) p JOIN rights.source s USING(source)
    LEFT JOIN feed f USING(source)
    UNION ALL
    SELECT doc->'Value'->>'Kind',doc->'Value',doc->'Value'->>'Unit',details.proofs,'high',details.seen,details.expiry
    FROM projection.verified_fields(ARRAY[product],33) doc
    CROSS JOIN LATERAL (
        SELECT jsonb_agg(proof||jsonb_build_object('Sequence',e.sequence,'Root',e.root_key,
            'Allowed',e.allowed,'Decision',d.number,'Publication',d.publication,
            'CheckPublication',verified.publication,'ReviewedAt',r.decided_at) ORDER BY e.source) AS proofs,
            min(e.observed_at) AS seen,min(e.expires_at) AS expiry
        FROM jsonb_array_elements(doc->'Proofs') proof
        JOIN projection.current_field e ON e.id=product AND e.field=doc->'Value'->>'Kind'
            AND e.source=proof->>'Source' AND e.digest=proof->>'Digest' AND e.body=doc->'Value'
        LEFT JOIN projection.review r USING(id,field,source,sequence)
        LEFT JOIN projection.check_proof p USING(id,field,source,sequence,hardware_version)
        LEFT JOIN checked verified ON (verified.id,verified.field,verified.hardware_version,verified.body)
            =(p.id,p.field,p.hardware_version,e.body)
        LEFT JOIN LATERAL (
            SELECT b.number,b.publication FROM projection.claim_decision b
            WHERE (b.id,b.topic,b.source,b.evidence_no)=(e.id,e.field,e.source,e.sequence)
                AND b.hardware=e.hardware_version AND b.kind IN ('field','review') AND b.pending IS NULL
            ORDER BY b.number DESC LIMIT 1
        ) d ON true
    ) details
    WHERE jsonb_array_length(details.proofs)=jsonb_array_length(doc->'Proofs')
    UNION ALL
    SELECT e.field,jsonb_build_object('Text',e.body,'Lang',e.lang),NULL,
        jsonb_build_array(jsonb_build_object('Source',e.source,'SourceVersion',a.source_version,
            'FieldVersion',e.field_version,'Ticket',e.ticket,'Digest',e.digest,'Url',e.url,
            'Root',a.root_key,'License',a.license,'Allowed',a.allowed,'Publication',d.publication,
            'ReviewedAt',e.reviewed_at,'ExpiresAt',e.expires_at)), 'editorial',NULL,e.expires_at
    FROM projection.current_text e JOIN rights.active_field a USING(source,field)
    LEFT JOIN projection.claim_decision d ON d.ticket=e.ticket AND d.kind='editorial'
        AND d.source=e.source AND d.topic=e.field AND d.locale=e.lang
        AND d.state='accepted' AND d.id=e.id AND d.hardware=e.hardware_version AND d.pending IS NULL
    WHERE e.id=product
    UNION ALL
    SELECT 'compat-'||(item->>'Feature'),item-'Proofs',NULL,pair.proofs,'high',pair.seen,pair.expiry
    FROM jsonb_array_elements(projection.device_support(ARRAY[product])) device,
        LATERAL jsonb_array_elements(device->'Results') item
    CROSS JOIN LATERAL (
        SELECT jsonb_agg(proof||jsonb_build_object('Ticket',e.key,'Sequence',e.sequence,
            'Root',e.root_key,'Allowed',e.allowed,'Publication',d.publication) ORDER BY e.source) AS proofs,
            min(e.observed_at) AS seen,min(e.expires_at) AS expiry
        FROM jsonb_array_elements(item->'Proofs') proof
        JOIN projection.current_compatibility e ON e.id=product AND e.source=proof->>'Source'
            AND e.field='compat-'||(item->>'Feature') AND e.digest=proof->>'Digest' AND e.approved
            AND e.setup=item->'Setup' AND e.supported=(item->>'Supported')::boolean
        LEFT JOIN projection.claim_decision d ON d.ticket=e.key AND d.kind='compatibility'
            AND d.source=e.source AND d.topic=e.field
            AND d.state='accepted' AND d.hardware=e.hardware_version AND d.id=e.id AND d.pending IS NULL
    ) pair WHERE jsonb_array_length(pair.proofs)=2
)
SELECT product,e.topic,e.value,e.unit,e.evidence,e.risk,e.observed_at,
    least(e.valid_until,(SELECT min(expiry) FROM feed)),s.publication+s.refresh_version,s.rights
FROM entries e CROSS JOIN projection.checkpoint s ORDER BY e.topic,e.evidence->0->>'Source',e.value->>'Condition'
$$;

COMMIT;
