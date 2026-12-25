BEGIN;
SET LOCAL ROLE catalog_migration;

ALTER TABLE rights.field_grant DROP CONSTRAINT field_grant_field_check,
    ADD CONSTRAINT field_grant_field_check CHECK (field IN ('weight','impedance','sensitivity','driver','enclosure',
        'frequency-response','isolation','distortion','community','expert',
        'compat-audio-sharing','compat-anc','compat-transparency','compat-head-tracking','compat-spatial-audio','compat-multipoint',
        'compat-aac','compat-ldac','compat-aptx','compat-equalizer','compat-microphone',
        'description','keywords','review-excerpt','device-plug','headphone-plug','wireless'));

-- Keep previous decisions, stream ordering and the independent-source rule for each end.
ALTER FUNCTION projection.valid_value(jsonb) RENAME TO valid_measurement;
CREATE FUNCTION projection.valid_value(item jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE
    kind text:=item->>'Kind';
    choices text[]:=CASE kind
        WHEN 'device-plug' THEN ARRAY['2.5mm','3.5mm','4.4mm','6.35mm','lightning','usb-a','usb-c','xlr-4']
        WHEN 'headphone-plug' THEN ARRAY['2.5mm','2.5mm-lock','3.5mm','3.5mm-trrs','a2dc','dual-2.5mm','dual-3.5mm','dual-3.5mm-trs','dual-3.5mm-ts','dual-a2dc','fixed','mmcx','usb-c']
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

-- Limit work to the selected page. Display-only evidence remains available in detail reads.
ALTER FUNCTION read_model.browse(jsonb,jsonb) RENAME TO catalog_page;
REVOKE EXECUTE ON FUNCTION read_model.catalog_page FROM catalog_reader;
CREATE FUNCTION read_model.browse(req jsonb, target jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
    page jsonb:=read_model.catalog_page(req,target);
    ids text[]:=ARRAY(SELECT jsonb_array_elements_text(page#>'{Window,Ids}'));
    kinds text[]:=ARRAY['device-plug','headphone-plug','wireless'];
BEGIN
    IF NOT EXISTS (SELECT FROM projection.evidence_head WHERE id=ANY(ids) AND field=ANY(kinds))
        THEN RETURN page; END IF;
    RETURN page || jsonb_build_object('Fields',coalesce((
        SELECT jsonb_agg(f ORDER BY f#>>'{Variant,Id}',f#>>'{Value,Kind}')
        FROM projection.verified_fields(ids,37) f WHERE f#>>'{Value,Kind}'=ANY(kinds)
    ),'[]'::jsonb));
END $$;
REVOKE EXECUTE ON FUNCTION read_model.browse FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_model.browse TO catalog_reader;

COMMIT;
