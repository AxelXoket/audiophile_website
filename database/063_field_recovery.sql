BEGIN;
SET LOCAL ROLE catalog_migration;

CREATE OR REPLACE FUNCTION projection.record_field(doc jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
    origin text:=doc->>'Source'; code text:=doc->'Variant'->>'Id'; item jsonb:=doc->'Value';
    kind text:=item->>'Kind'; seq bigint:=(doc->>'Sequence')::bigint; seen timestamptz:=(doc->>'ObservedAt')::timestamptz;
    previous projection.evidence%ROWTYPE; last_seq bigint; last_seen timestamptz;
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
    last_seen:=previous.observed_at;
    IF last_seen<timestamptz '0001-01-01 00:00:00+00' OR last_seen>=timestamptz '10000-01-01 00:00:00+00' THEN
        -- A legacy timestamp cannot order new observations. Retain the last usable time in this grant.
        SELECT e.observed_at INTO last_seen
        FROM projection.evidence e
        WHERE e.id=code AND e.field=kind AND e.source=origin AND e.sequence<last_seq
            AND e.field_version=previous.field_version
            AND e.observed_at>=timestamptz '0001-01-01 00:00:00+00'
            AND e.observed_at<timestamptz '10000-01-01 00:00:00+00'
        ORDER BY e.sequence DESC LIMIT 1;
    END IF;
    IF last_seq>=seq OR last_seen>seen THEN RETURN 'older'; END IF;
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

COMMIT;
