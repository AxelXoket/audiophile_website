BEGIN;
SET LOCAL ROLE catalog_migration;

-- What a maker states beside the first kinds: the size of the driver, the range, the cable, the radio and the battery.
ALTER TABLE rights.field_grant DROP CONSTRAINT field_grant_field_check,
    ADD CONSTRAINT field_grant_field_check CHECK (field IN ('weight','impedance','sensitivity','driver','enclosure',
        'frequency-response','isolation','distortion','community','expert',
        'compat-audio-sharing','compat-anc','compat-transparency','compat-head-tracking','compat-spatial-audio','compat-multipoint',
        'compat-aac','compat-ldac','compat-aptx','compat-equalizer','compat-microphone',
        'description','keywords','review-excerpt','device-plug','headphone-plug','wireless',
        'driver-size','frequency-range','cable','bluetooth','codecs','battery'));

ALTER FUNCTION projection.valid_value(jsonb) RENAME TO valid_connection;
CREATE FUNCTION projection.valid_value(item jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE
    kind text:=item->>'Kind'; word text:=item->>'Label';
    unit text:=CASE kind WHEN 'driver-size' THEN 'mm' WHEN 'cable' THEN 'm' WHEN 'battery' THEN 'h' WHEN 'frequency-range' THEN 'Hz'
        WHEN 'bluetooth' THEN 'version' WHEN 'codecs' THEN 'category' WHEN 'sensitivity' THEN 'dB' END;
BEGIN
    IF unit IS NULL OR kind='sensitivity' AND item->>'Unit' IS DISTINCT FROM unit THEN RETURN projection.valid_connection(item); END IF;
    RETURN coalesce(item=jsonb_build_object('Revision',item->>'Revision','Kind',kind,'Unit',unit,'Label',word,
            'Number',(item->>'Number')::numeric,'Curve',NULL)
        AND item->>'Revision' ~ '^[a-zA-Z0-9_.-]{1,96}$'
        AND CASE kind
            WHEN 'frequency-range' THEN item->'Number'='null' AND word ~ '^(0|[1-9][0-9]{0,2})([.][0-9]{1,2})?-[1-9][0-9]{3,5}$'
            WHEN 'bluetooth' THEN item->'Number'='null' AND word ~ '^[1-9][.][0-9]$'
            WHEN 'codecs' THEN item->'Number'='null'
                AND string_to_array(word,'+') <@ ARRAY['aac','aptx','aptx-adaptive','aptx-hd','aptx-ll','lc3','ldac','sbc']
                AND string_to_array(word,'+')=ARRAY(SELECT DISTINCT code COLLATE "C" FROM unnest(string_to_array(word,'+')) code ORDER BY 1)
                AND cardinality(string_to_array(word,'+')) BETWEEN 1 AND 6
            ELSE word IS NULL AND (item->>'Number')::numeric>0 AND (item->>'Number')::numeric<=CASE kind
                WHEN 'sensitivity' THEN 300 WHEN 'driver-size' THEN 200 WHEN 'cable' THEN 100 ELSE 1000 END END,false);
END $$;

-- One reviewed document is enough for a value. Without a review a scalar or a category still needs two independent
-- documents, and a curve is never shown. Another value from any active source hides both.
CREATE OR REPLACE FUNCTION projection.verified_fields(ids text[], required integer) RETURNS SETOF jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
    WITH active AS MATERIALIZED (
        SELECT * FROM projection.current_field WHERE id=ANY(ids) AND accepted IS DISTINCT FROM false
    ), eligible AS (
        SELECT a.* FROM active a WHERE (allowed & required)=required
            AND NOT EXISTS(SELECT FROM active b WHERE b.id=a.id AND b.field=a.field AND b.body<>a.body
                AND (a.body->'Curve'='null' OR
                    (a.body->'Curve')-ARRAY['Points','Uncertainty']=(b.body->'Curve')-ARRAY['Points','Uncertainty']))
            AND (a.accepted IS TRUE OR a.body->'Curve'='null' AND EXISTS(
                SELECT FROM active b WHERE b.id=a.id AND b.field=a.field AND (b.allowed & required)=required
                    AND b.root_key<>a.root_key AND b.host<>a.host AND b.digest<>a.digest))
    )
    SELECT jsonb_build_object('Variant',variant,'Value',body,
        'Proofs',jsonb_agg(jsonb_build_object('Source',source,'Url',url,'SourceVersion',source_version,
            'FieldVersion',field_version,'License',license,'Digest',digest,'ObservedAt',observed_at,
            'ExpiresAt',expires_at) ORDER BY source))
    FROM eligible GROUP BY id,field,variant,body ORDER BY id,field,min(source)
$$;

-- Only the rights desk can attest to a reviewed value. The document takes the next place in the stream of its source, so
-- the desk needs no record of the earlier ones.
CREATE FUNCTION rights.publish_field(doc jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
    code text:=doc#>>'{Variant,Id}'; kind text:=doc#>>'{Value,Kind}'; origin text:=doc->>'Source';
    place bigint; state text;
BEGIN
    PERFORM 1 FROM projection.checkpoint FOR UPDATE;
    SELECT coalesce(max(sequence),0)+1 INTO place FROM projection.field_cursor WHERE id=code AND field=kind AND source=origin;
    state:=projection.record_field(doc||jsonb_build_object('Sequence',place));
    IF state<>'recorded' OR NOT rights.decide_field(code,kind,origin,place,doc->>'Digest',true) THEN
        RAISE EXCEPTION 'Unapproved catalog field' USING ERRCODE='P1004',DETAIL=code||' '||kind||': '||state;
    END IF;
END $$;
GRANT EXECUTE ON FUNCTION rights.publish_field TO catalog_rights;

COMMIT;
