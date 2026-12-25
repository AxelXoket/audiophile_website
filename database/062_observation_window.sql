BEGIN;
SET LOCAL ROLE catalog_migration;

CREATE OR REPLACE FUNCTION projection.record_field(doc jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
    origin text:=doc->>'Source'; code text:=doc->'Variant'->>'Id'; item jsonb:=doc->'Value';
    kind text:=item->>'Kind'; seq bigint:=(doc->>'Sequence')::bigint; seen timestamptz:=(doc->>'ObservedAt')::timestamptz;
    previous projection.evidence%ROWTYPE; last_seq bigint;
BEGIN
    PERFORM 1 FROM projection.checkpoint FOR UPDATE;
    IF NOT EXISTS (SELECT FROM rights.active_field a
        WHERE a.source=origin AND a.field=kind AND a.version=(doc->>'FieldVersion')::bigint
        AND a.source_version=(doc->>'SourceVersion')::bigint AND (a.allowed & 192)=192
        AND a.host=split_part(doc->>'Url','/',3) AND a.expires_at>clock_timestamp())
        THEN RETURN 'forbidden'; END IF;
    IF projection.valid_value(item) IS NOT TRUE OR NOT isfinite(seen) OR
        seen<timestamptz '0001-01-01 00:00:00+00' OR seen>clock_timestamp() OR
        NOT EXISTS (SELECT FROM projection.hardware h JOIN projection.identity_record v USING(id,variant)
            WHERE h.id=code AND h.variant=doc->'Variant' AND h.revision=item->>'Revision'
              AND h.version=(doc->>'HardwareVersion')::bigint)
        THEN RETURN 'invalid'; END IF;
    SELECT sequence INTO last_seq FROM projection.field_cursor WHERE id=code AND field=kind AND source=origin;
    SELECT * INTO previous FROM projection.evidence WHERE id=code AND field=kind AND source=origin AND sequence=last_seq;
    IF previous.sequence=seq THEN
        IF previous.digest=doc->>'Digest' AND previous.body=item AND previous.url=doc->>'Url'
            AND previous.observed_at=seen AND previous.field_version=(doc->>'FieldVersion')::bigint
            AND previous.hardware_version=(doc->>'HardwareVersion')::bigint THEN RETURN 'duplicate'; END IF;
        RETURN 'conflict';
    END IF;
    IF last_seq>=seq OR previous.observed_at>seen THEN RETURN 'older'; END IF;
    IF seq IS DISTINCT FROM coalesce(last_seq,0)+1 THEN RETURN 'gap'; END IF;
    INSERT INTO projection.evidence VALUES(origin,code,kind,seq,(doc->>'FieldVersion')::bigint,
        (doc->>'HardwareVersion')::bigint,doc->>'Digest',doc->>'Url',seen,item);
    INSERT INTO projection.field_cursor VALUES(code,kind,origin,seq)
        ON CONFLICT(id,field,source) DO UPDATE SET sequence=excluded.sequence;
    INSERT INTO projection.evidence_head VALUES(code,kind,origin,seq)
        ON CONFLICT(id,field,source) DO UPDATE SET sequence=excluded.sequence;
    UPDATE projection.checkpoint SET refresh_version=refresh_version+1;
    RETURN 'recorded';
EXCEPTION WHEN data_exception OR integrity_constraint_violation THEN RETURN 'invalid';
END $$;

-- Ignore unsupported instants before proof matching. Keep the journal and cursor intact.
CREATE OR REPLACE VIEW projection.current_field AS
SELECT e.*,h.variant,a.root_key,a.host,a.license,a.source_version,a.allowed,a.expires_at,r.accepted
FROM projection.evidence_head p
JOIN projection.evidence e USING(id,field,source,sequence)
JOIN rights.active_field a USING(source,field)
JOIN projection.hardware h USING(id)
JOIN projection.identity_record v ON v.id=h.id AND v.variant=h.variant
LEFT JOIN projection.review r ON (r.id,r.field,r.source,r.sequence)=(e.id,e.field,e.source,e.sequence)
WHERE e.hardware_version=h.version AND e.field_version=a.version AND (a.allowed & 192)=192
    AND e.observed_at>=timestamptz '0001-01-01 00:00:00+00'
    AND e.observed_at<timestamptz '10000-01-01 00:00:00+00';

COMMIT;
