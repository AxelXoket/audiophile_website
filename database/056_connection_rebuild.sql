BEGIN;
SET LOCAL ROLE catalog_migration;

-- Use the same whitespace set as the web client. Existing bad names may still be revoked.
CREATE FUNCTION rights.has_text(value text) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
    SELECT btrim(value,U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')<>''
$$;
GRANT EXECUTE ON FUNCTION rights.has_text TO catalog_checks;
ALTER TABLE rights.source ADD CONSTRAINT visible_source_name
    CHECK (allowed=0 OR rights.has_text(source)) NOT VALID;

CREATE OR REPLACE FUNCTION rights.displayable_connection(topic text, parent bigint, version_no bigint, terms text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp
    RETURN topic NOT IN ('device-plug','headphone-plug','wireless')
        OR (parent BETWEEN 1 AND 9007199254740991 AND version_no BETWEEN 1 AND 9007199254740991
            AND rights.has_text(terms));

CREATE OR REPLACE VIEW rights.active_field AS
SELECT f.source,f.field,f.source_version,f.version,f.root_key,f.host,f.license,
    f.allowed & s.allowed AS allowed,least(f.expires_at,s.expires_at) AS expires_at
FROM rights.field_grant f JOIN rights.source s USING(source)
WHERE f.source_version=s.version AND least(f.expires_at,s.expires_at)>statement_timestamp()
    AND rights.has_text(f.source) AND rights.displayable_connection(f.field,f.source_version,f.version,f.license);

-- Retain the journal and its replay cursor. Neither index rebuild may point
-- to a retired sequence, even when the other source is still authorized.
ALTER TABLE projection.field_cursor ADD COLUMN retired_through bigint NOT NULL DEFAULT 0
    CHECK (retired_through BETWEEN 0 AND sequence);

CREATE FUNCTION projection.skip_retired_head() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    IF EXISTS (SELECT FROM projection.field_cursor c
            WHERE (c.id,c.field,c.source)=(NEW.id,NEW.field,NEW.source)
              AND c.retired_through>=NEW.sequence) THEN
        RETURN NULL;
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER active_connection_head BEFORE INSERT OR UPDATE ON projection.evidence_head
    FOR EACH ROW WHEN (NEW.field IN ('device-plug','headphone-plug','wireless'))
    EXECUTE FUNCTION projection.skip_retired_head();

CREATE OR REPLACE FUNCTION rights.reopen_connection(product text, hardware_id bigint, subject text, withdrawal bigint)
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
    UPDATE projection.field_cursor c SET retired_through=greatest(c.retired_through,p.sequence)
        FROM projection.check_proof p
        WHERE (p.id,p.hardware_version,p.field)=(product,hardware_id,subject)
          AND (c.id,c.field,c.source)=(p.id,p.field,p.source);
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

COMMIT;
